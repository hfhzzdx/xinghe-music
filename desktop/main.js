/**
 * 星河音乐 · Electron 桌面端主进程
 * 启动时自动拉起内置代理服务（子进程），随机端口，加载前端。
 */
'use strict'
const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, shell, powerSaveBlocker, screen } = require('electron')
const path = require('path')
const fs = require('fs')
const { spawn } = require('child_process')
const net = require('net')
const { probeAudioDuration } = require('./audio-duration')
let tray = null
let trayTipShown = false

let serverProc = null
let serverPort = 0
let mainWindow = null
let lyricsWin = null
let lyricsPayload = null
let lyricsSaveTimer = null

function isDev() { return !app.isPackaged }

// 找空闲端口
function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
  })
}

function startServer(port) {
  const fs = require('fs')
  // 优先用 extraResources 里的独立副本（避免 asar 内路径问题），回退到 asar 内
  const candidates = isDev()
    ? [path.join(__dirname, '..', 'server', 'index.js')]
    : [
        path.join(process.resourcesPath, 'app', 'server', 'index.js'),
        path.join(process.resourcesPath, 'app.asar.unpacked', 'server', 'index.js'),
        path.join(__dirname, '..', 'server', 'index.js')
      ]
  const serverScript = candidates.find(p => { try { return fs.existsSync(p) } catch (e) { return false } })
  if (!serverScript) {
    dialog.showErrorBox('启动失败', '未找到内置服务程序：\n' + candidates.join('\n'))
    return
  }
  const nodeExec = process.execPath // Electron 自带 Node 运行时
  // 数据目录指向 userData（可写），避免安装到 Program Files 后无法写入
  const dataDir = path.join(app.getPath('userData'), 'data')
  try { require('fs').mkdirSync(dataDir, { recursive: true }) } catch (e) {}
  serverProc = spawn(nodeExec, [serverScript, String(port)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', XINGHE_HOST: '127.0.0.1', XINGHE_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const thisProc = serverProc
  serverProc.stdout.on('data', d => console.log('[server]', d.toString().trim()))
  serverProc.stderr.on('data', d => console.error('[server:err]', d.toString().trim()))
  serverProc.on('exit', (code) => {
    console.log('[server] 退出 code=' + code)
    if (serverProc !== thisProc) return // 主动停止（退出应用/关闭窗口）
    serverProc = null
    if (app.isQuitting) return
    // 非预期退出（例如第三方音源脚本异常导致）：自动在同端口重启服务并刷新页面，避免白屏卡死
    const now = Date.now()
    restartTimes = restartTimes.filter(t => now - t < 60000)
    if (restartTimes.length >= 5) { console.error('[server] 一分钟内频繁退出，停止自动重启'); return }
    restartTimes.push(now)
    setTimeout(async () => {
      if (app.isQuitting || serverProc) return
      startServer(port)
      if (await waitHealth(port)) {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(`http://127.0.0.1:${port}/`)
      }
    }, 800)
  })
}

// 主动停止内置服务（不让上面的退出监听触发自动重启）
function stopServer() {
  const p = serverProc
  serverProc = null
  if (p) { try { p.kill() } catch (e) { /* 忽略 */ } }
}
let restartTimes = []

async function waitHealth(port, tries) {
  tries = tries || 40
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) })
      const d = await r.json()
      if (d.code === 0) return true
    } catch (e) { /* 等待 */ }
    await new Promise(r => setTimeout(r, 250))
  }
  return false
}

async function createWindow() {
  const port = await freePort()
  serverPort = port
  startServer(port)
  const ok = await waitHealth(port)
  if (!ok) dialog.showErrorBox('启动失败', '内置代理服务未能启动，请检查日志。')

  mainWindow = new BrowserWindow({
    width: 1100, height: 760, minWidth: 360, minHeight: 560,
    title: '星河音乐',
    autoHideMenuBar: true, // 隐藏默认菜单栏（File/Edit/View/Window/Help）
    webPreferences: {
      nodeIntegration: false, contextIsolation: true, webSecurity: true,
      // 关闭后台节流：最小化/隐藏到托盘时也保持定时器正常，卡顿后才能自动换源续播
      backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.js')
    }
  })
  // 彻底移除应用菜单栏（落雪无此栏）
  Menu.setApplicationMenu(null)
  mainWindow.setMenuBarVisibility(false)
  // 同源加载：前端与 API 同一端口，无需 CORS 配置
  mainWindow.loadURL(`http://127.0.0.1:${port}/`)
  // 导航安全：禁止打开新窗口与跳转到外部站点，只允许本地服务地址
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (e, url) => {
    try {
      const u = new URL(url)
      if ((u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') || u.protocol !== 'http:') e.preventDefault()
    } catch (er) { e.preventDefault() }
  })
  // 关闭窗口时最小化到托盘（可配置），否则退出
  mainWindow.on('close', (e) => {
    const minToTray = loadMinToTray()
    if (minToTray && !app.isQuitting) {
      e.preventDefault()
      mainWindow.hide()
      // 关闭播放器（最小化到托盘）时同步收起桌面歌词，避免歌词窗孤零零留在桌面
      if (lyricsWin && !lyricsWin.isDestroyed()) {
        try { lyricsWin.hide() } catch (er) {}
      }
      if (!trayTipShown && tray && !tray.isDestroyed()) {
        trayTipShown = true
        try {
          tray.displayBalloon({ title: '星河音乐', content: '已最小化到系统托盘，点击托盘图标可重新打开', iconType: 'info' })
        } catch (er) {}
      }
    }
  })
  // 从托盘重新显示播放器时，把随播放器收起的桌面歌词一并恢复
  mainWindow.on('show', () => {
    if (lyricsWin && !lyricsWin.isDestroyed() && !lyricsWin.isVisible()) {
      try { lyricsWin.showInactive() } catch (er) {}
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
    // 主窗口真正关闭（未最小化到托盘）时一并关闭桌面歌词并退出应用：
    // 之前歌词窗作为独立窗口存活，导致关掉播放器后歌词还不退、window-all-closed 也不触发
    closeLyricsWindow()
    try { if (!app.isQuitting) app.quit() } catch (er) {}
  })
}

function loadMinToTray() {
  try {
    const p = path.join(app.getPath('userData'), 'pref.json')
    if (fs.existsSync(p)) {
      const d = JSON.parse(fs.readFileSync(p, 'utf8'))
      if (d && Object.prototype.hasOwnProperty.call(d, 'minToTray')) return !!d.minToTray
    }
  } catch (e) {}
  // 兜底：早期版本只在 store.json 里保存过该开关
  try {
    const s = readStore()
    if (Object.prototype.hasOwnProperty.call(s, 'xinghe_minToTray')) return JSON.parse(s['xinghe_minToTray']) === true
  } catch (e) {}
  return false
}

// ---------- 桌面歌词悬浮窗（无边框、透明、置顶、可拖动，位置记忆） ----------
function sanitizeLyrics(p) {
  p = p && typeof p === 'object' ? p : {}
  const cut = (v, n) => String(v == null ? '' : v).slice(0, n || 300)
  return {
    active: !!p.active,
    song: cut(p.song, 120), artist: cut(p.artist, 120),
    line: cut(p.line, 300), trans: cut(p.trans, 300), next: cut(p.next, 300),
    playing: !!p.playing,
    syncing: !!p.syncing,
    size: Math.max(16, Math.min(48, Math.round(Number(p.size) || 26))),
    accent: /^#[0-9a-fA-F]{3,8}$/.test(String(p.accent || '')) ? String(p.accent) : '#3ec98a',
    opacity: Math.max(0.2, Math.min(1, Number(p.opacity) || 1)),
    time: Math.max(0, Math.min(86400, Number(p.time) || 0)),
    lineStart: Math.max(0, Math.min(86400, Number(p.lineStart) || 0)),
    lineEnd: Math.max(0, Math.min(86400, Number(p.lineEnd) || 0)),
    lineSingEnd: Math.max(0, Math.min(86400, Number(p.lineSingEnd) || 0)),
    lineIndex: Math.max(0, Math.min(100000, Math.round(Number(p.lineIndex) || 0)))
  }
}
function clampLyricsPos(pos, width, height) {
  let x = pos && Number.isFinite(pos.x) ? pos.x : null
  let y = pos && Number.isFinite(pos.y) ? pos.y : null
  let w = pos && Number.isFinite(pos.width) ? Math.max(360, Math.min(1400, pos.width)) : width
  let h = pos && Number.isFinite(pos.height) ? Math.max(96, Math.min(300, pos.height)) : height
  if (x == null || y == null) {
    const wa = screen.getPrimaryDisplay().workArea
    x = Math.round(wa.x + (wa.width - w) / 2)
    y = Math.round(wa.y + wa.height - h - 76)
  } else {
    // 多显示器/分辨率变化后仍保证窗口至少有一部分可见
    const displays = screen.getAllDisplays()
    const visible = displays.some(d => {
      const a = d.workArea
      return x + w > a.x + 60 && x < a.x + a.width - 60 && y + h > a.y + 20 && y < a.y + a.height - 20
    })
    if (!visible) {
      const wa = screen.getPrimaryDisplay().workArea
      x = Math.round(wa.x + (wa.width - w) / 2)
      y = Math.round(wa.y + wa.height - h - 76)
    }
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) }
}
let lastLyricsSize = 0
// 字号变大时自动保证窗口高度足够（只增高不缩小，用户手动拉大过的尺寸保持不变）
function ensureLyricsHeight(size) {
  if (!lyricsWin || lyricsWin.isDestroyed()) return
  const minH = Math.min(300, Math.max(120, Math.round((Number(size) || 26) * 2.7 + 84)))
  try {
    const b = lyricsWin.getBounds()
    if (b.height >= minH) return
    const grow = minH - b.height
    const area = screen.getDisplayMatching(b).workArea
    let y = b.y - grow
    if (y < area.y) y = area.y
    lyricsWin.setBounds({ x: b.x, y, width: b.width, height: minH })
  } catch (e) {}
}
function openLyricsWindow() {
  if (lyricsWin && !lyricsWin.isDestroyed()) {
    if (!lyricsWin.isVisible()) lyricsWin.showInactive()
    return
  }
  const pos = clampLyricsPos(readPref().lyricsPos, 860, 150)
  lyricsWin = new BrowserWindow({
    width: pos.width, height: pos.height, x: pos.x, y: pos.y,
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    alwaysOnTop: true, skipTaskbar: true, resizable: true, minimizable: false, maximizable: false, fullscreenable: false,
    show: false, title: '星河音乐 · 桌面歌词',
    webPreferences: {
      preload: path.join(__dirname, 'lyrics-preload.js'),
      contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false
    }
  })
  try { lyricsWin.setAlwaysOnTop(true, 'screen-saver') } catch (e) { /* 旧系统忽略 */ }
  try { lyricsWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }) } catch (e) {}
  try { lyricsWin.setMenuBarVisibility(false) } catch (e) {}
  lyricsWin.loadFile(path.join(__dirname, 'lyrics.html'))
  lyricsWin.once('ready-to-show', () => {
    if (lyricsWin && !lyricsWin.isDestroyed()) lyricsWin.showInactive()
    lastLyricsSize = lyricsPayload ? lyricsPayload.size : 0
    ensureLyricsHeight(lyricsPayload ? lyricsPayload.size : 26)
    // 首帧渲染时窗口可能尚未完成布局（填充层宽度为 0）；显示后补发几次，确保暂停状态下也能正确画出进度条
    const pushPayload = () => {
      if (!lyricsWin || lyricsWin.isDestroyed() || !lyricsPayload) return
      try { if (!lyricsWin.webContents.isLoading()) lyricsWin.webContents.send('lyrics-data', lyricsPayload) } catch (e) {}
    }
    pushPayload()
    setTimeout(pushPayload, 160)
    setTimeout(pushPayload, 600)
    setTimeout(pushPayload, 1600)
  })
  const persistPos = () => {
    clearTimeout(lyricsSaveTimer)
    lyricsSaveTimer = setTimeout(() => {
      if (!lyricsWin || lyricsWin.isDestroyed()) return
      try {
        const b = lyricsWin.getBounds()
        writePref({ lyricsPos: { x: b.x, y: b.y, width: b.width, height: b.height } })
      } catch (e) {}
    }, 400)
  }
  lyricsWin.on('move', persistPos)
  lyricsWin.on('resize', persistPos)
  lyricsWin.on('closed', () => {
    const wasQuitting = app.isQuitting
    lyricsWin = null
    clearTimeout(lyricsSaveTimer)
    if (!wasQuitting && mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.send('lyrics-state', false) } catch (e) {}
    }
  })
  lyricsWin.webContents.on('will-navigate', (e) => e.preventDefault())
  lyricsWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // 系统长时间卡顿/歌词窗渲染进程异常退出后自动恢复，避免进度条一直“丢失”
  lyricsWin.webContents.on('render-process-gone', () => {
    if (!lyricsWin || lyricsWin.isDestroyed()) return
    setTimeout(() => {
      if (!lyricsWin || lyricsWin.isDestroyed() || !lyricsWin.webContents) return
      try { lyricsWin.webContents.reload() } catch (e) {}
    }, 800)
  })
}
function closeLyricsWindow() {
  const w = lyricsWin
  lyricsWin = null
  if (w && !w.isDestroyed()) { try { w.destroy() } catch (e) {} }
}
ipcMain.on('lyrics-toggle', (e, open) => {
  if (!mainWindow || mainWindow.isDestroyed() || e.sender !== mainWindow.webContents) return
  if (open) openLyricsWindow()
  else closeLyricsWindow()
})
ipcMain.on('lyrics-update', (e, payload) => {
  if (!mainWindow || mainWindow.isDestroyed() || e.sender !== mainWindow.webContents) return
  const prevSize = lyricsPayload ? lyricsPayload.size : 0
  lyricsPayload = sanitizeLyrics(payload)
  if (lyricsWin && !lyricsWin.isDestroyed()) {
    if (lyricsPayload.size !== prevSize || lyricsPayload.size !== lastLyricsSize) {
      lastLyricsSize = lyricsPayload.size
      ensureLyricsHeight(lyricsPayload.size)
    }
    if (!lyricsWin.webContents.isLoading()) {
      try { lyricsWin.webContents.send('lyrics-data', lyricsPayload) } catch (er) {}
    }
  }
})
ipcMain.on('lyrics-ready', (e) => {
  if (!lyricsWin || e.sender !== lyricsWin.webContents) return
  if (lyricsPayload) { try { e.sender.send('lyrics-data', lyricsPayload) } catch (er) {} }
})
ipcMain.on('lyrics-command', (e, action) => {
  if (!lyricsWin || e.sender !== lyricsWin.webContents) return
  const a = String(action || '')
  if (['prev', 'next', 'toggle'].indexOf(a) < 0) return
  if (mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.webContents.send('lyrics-command', a) } catch (er) {}
  }
  if (lyricsWin && !lyricsWin.isDestroyed()) {
    // 让歌词窗即时给出反馈（播放状态随后由主窗口同步回来）
    if (a === 'toggle' && lyricsPayload) {
      lyricsPayload = Object.assign({}, lyricsPayload, { playing: !lyricsPayload.playing })
      try { lyricsWin.webContents.send('lyrics-data', lyricsPayload) } catch (er) {}
    }
  }
})
ipcMain.on('lyrics-disable', (e) => {
  if (!lyricsWin || e.sender !== lyricsWin.webContents) return
  // 用户主动点歌词窗 X 关闭：即使主窗口已关闭/不可用，也持久化关闭状态，避免重启软件后歌词又自动弹出
  try {
    const store = readStore()
    if (store['xinghe_desktopLyricOn'] !== 'false') {
      store['xinghe_desktopLyricOn'] = 'false'
      writeStore(store)
    }
  } catch (er) {}
  closeLyricsWindow()
  if (mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.webContents.send('lyrics-state', false) } catch (er) {}
  }
})

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  try { mainWindow.show(); mainWindow.focus() } catch (e) {}
}
function createTray() {
  try {
    const icon = path.join(__dirname, 'icon.png')
    tray = new Tray(require('fs').existsSync(icon) ? icon : process.execPath)
    tray.setToolTip('星河音乐')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => showMainWindow() },
      { label: '退出', click: () => { app.isQuitting = true; app.quit() } }
    ]))
    // Windows 习惯：单击托盘图标即恢复窗口（双击也保留）
    tray.on('click', () => showMainWindow())
    tray.on('double-click', () => showMainWindow())
  } catch (e) { console.log('托盘创建失败（不影响主功能）', e.message) }
}

// 单实例锁：避免重复启动
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus() } })
}

// ---------- 前端本地数据持久化（隐藏的本地存储） ----------
// Electron 每次启动使用随机端口，页面 origin 随之变化，localStorage 无法跨次启动保留，
// 因此把前端的键值数据落到 userData/store.json，跨重启、跨升级保留（导入列表/收藏/历史/设置等）。
function storePath() { return path.join(app.getPath('userData'), 'store.json') }
function readStore() {
  try {
    const d = JSON.parse(fs.readFileSync(storePath(), 'utf8'))
    return (d && typeof d === 'object' && !Array.isArray(d)) ? d : {}
  } catch (e) { return {} }
}
function writeStore(data) {
  try {
    fs.mkdirSync(path.dirname(storePath()), { recursive: true })
    fs.writeFileSync(storePath(), JSON.stringify(data))
  } catch (e) { console.log('保存本地数据失败', e.message) }
}
ipcMain.on('store-get-all', (e) => { e.returnValue = readStore() })
ipcMain.on('store-set', (e, key, value) => {
  if (typeof key !== 'string' || !key) return
  const d = readStore()
  if (value === undefined || value === null) delete d[key]
  else d[key] = String(value)
  writeStore(d)
})

// 播放期间阻止系统休眠（前端播放/暂停时通过 preload 通知），避免睡眠导致播放卡死
let powerBlockerId = -1
ipcMain.on('set-playing', (e, playing) => {
  try {
    if (playing) {
      if (powerBlockerId < 0 || !powerSaveBlocker.isStarted(powerBlockerId)) {
        powerBlockerId = powerSaveBlocker.start('prevent-app-suspension')
      }
    } else if (powerBlockerId >= 0) {
      powerSaveBlocker.stop(powerBlockerId)
      powerBlockerId = -1
    }
  } catch (er) { /* 忽略 */ }
})

// ---------- 应用内更新（下载更新包 → 校验 sha256 → 启动安装程序） ----------
function isAllowedUpdateUrl(raw) {
  try {
    const u = new URL(String(raw || ''))
    if (u.protocol !== 'https:') return false
    const allowed = ['github.com', 'objects.githubusercontent.com', 'raw.githubusercontent.com']
    const host = u.hostname.toLowerCase()
    if (allowed.indexOf(host) >= 0) return true
    if (host === 'gh-proxy.org') {
      const rest = u.pathname.replace(/^\/+/, '') + (u.search || '')
      try {
        const inner = new URL(rest)
        return inner.protocol === 'https:' && allowed.indexOf(inner.hostname.toLowerCase()) >= 0
      } catch (e) { return false }
    }
    return false
  } catch (e) { return false }
}

function downloadUpdateFile(url, dest, onProgress, redirects) {
  redirects = redirects == null ? 6 : redirects
  return new Promise((resolve, reject) => {
    const mod = url.indexOf('https:') === 0 ? require('https') : require('http')
    const req = mod.get(url, { headers: { 'User-Agent': 'XingheMusic-Updater/1.0', 'Accept': '*/*' } }, (res) => {
      const code = res.statusCode || 0
      if (code >= 300 && code < 400 && res.headers.location && redirects > 0) {
        res.resume()
        let nextUrl
        try { nextUrl = new URL(res.headers.location, url).toString() } catch (e) { reject(new Error('更新地址无效')); return }
        resolve(downloadUpdateFile(nextUrl, dest, onProgress, redirects - 1))
        return
      }
      if (code !== 200) { res.resume(); reject(new Error('下载失败（HTTP ' + code + '）')); return }
      const total = Number(res.headers['content-length']) || 0
      let got = 0, done = false
      const hash = require('crypto').createHash('sha256')
      const out = fs.createWriteStream(dest)
      const fail = (err) => {
        if (done) return
        done = true
        try { out.destroy() } catch (e) {}
        reject(err)
      }
      res.on('data', (chunk) => {
        got += chunk.length
        if (got > 500 * 1024 * 1024) { try { req.destroy() } catch (e) {}; fail(new Error('更新包过大')); return }
        hash.update(chunk)
        if (total && onProgress) onProgress(Math.min(99, Math.round(got / total * 100)))
      })
      res.on('error', fail)
      out.on('error', fail)
      out.on('finish', () => {
        if (done) return
        done = true
        out.close(() => resolve({ sha256: hash.digest('hex'), size: got }))
      })
      res.pipe(out)
    })
    req.on('error', reject)
    req.setTimeout(300000, () => { try { req.destroy(new Error('下载超时')) } catch (e) {} })
  })
}

ipcMain.handle('install-update', async (e, opts) => {
  try {
    const url = String((opts && opts.url) || '')
    if (!isAllowedUpdateUrl(url)) return { ok: false, error: '拒绝不受信任的更新地址' }
    const tmpDir = path.join(app.getPath('temp'), 'xinghe-update')
    fs.mkdirSync(tmpDir, { recursive: true })
    const rawName = String((opts && opts.filename) || 'XingheMusic-update.exe')
    const dest = path.join(tmpDir, rawName.replace(/[^A-Za-z0-9._-]/g, '_'))
    try { if (fs.existsSync(dest)) fs.unlinkSync(dest) } catch (er) {}
    const sendProgress = (pct) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-progress', pct)
    }
    sendProgress(0)
    const meta = await downloadUpdateFile(url, dest, sendProgress)
    const expect = String((opts && opts.sha256) || '').trim().toLowerCase()
    if (expect && meta.sha256.toLowerCase() !== expect) {
      try { fs.unlinkSync(dest) } catch (er) {}
      return { ok: false, error: '更新包校验失败（sha256 不匹配）' }
    }
    sendProgress(100)
    const child = spawn(dest, [], { detached: true, stdio: 'ignore' })
    child.unref()
    setTimeout(() => { try { app.isQuitting = true; app.quit() } catch (er) {} }, 1500)
    return { ok: true, sha256: meta.sha256, size: meta.size }
  } catch (err) {
    return { ok: false, error: (err && err.message) || '下载更新失败' }
  }
})

// 接收前端偏好设置（最小化到托盘等）
ipcMain.on('set-pref', (e, pref) => {
  try {
    const fs = require('fs')
    const p = path.join(app.getPath('userData'), 'pref.json')
    let cur = {}
    try { cur = JSON.parse(fs.readFileSync(p, 'utf8')) } catch (er) {}
    fs.writeFileSync(p, JSON.stringify({ ...cur, ...pref }))
  } catch (er) { console.log('保存偏好失败', er.message) }
})

// ---------- 下载目录与文件保存 ----------
function prefPath() { return path.join(app.getPath('userData'), 'pref.json') }
function readPref() { try { return JSON.parse(fs.readFileSync(prefPath(), 'utf8')) } catch (e) { return {} } }
function writePref(p) { try { fs.mkdirSync(path.dirname(prefPath()), { recursive: true }); fs.writeFileSync(prefPath(), JSON.stringify({ ...readPref(), ...p })) } catch (e) {} }
function defaultDownloadDir() { return path.join(app.getPath('downloads'), '星河音乐') }

function safeName(n) { return String(n || '未命名').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) }

// 选择下载目录
ipcMain.handle('choose-download-dir', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择下载目录', properties: ['openDirectory', 'createDirectory']
  })
  if (r.canceled || !r.filePaths.length) return null
  const dir = r.filePaths[0]
  writePref({ downloadDir: dir })
  return dir
})
ipcMain.handle('get-download-dir', async () => readPref().downloadDir || defaultDownloadDir())
ipcMain.handle('set-download-dir', async (e, dir) => { if (dir) writePref({ downloadDir: dir }); return dir })
ipcMain.handle('open-download-dir', async () => {
  const dir = readPref().downloadDir || defaultDownloadDir()
  try { fs.mkdirSync(dir, { recursive: true }) } catch (e) {}
  return shell.openPath(dir)
})

// 真实下载：主进程 fetch 音频直链（或接收本地文件内容）并写入指定目录，同时保存同名 .lrc 歌词
ipcMain.handle('save-download', async (e, task) => {
  const { url, name, artists, quality, raw, filename, lyricText, duration } = task || {}
  const isLocalRaw = raw != null
  if (!isLocalRaw && (!url || !/^https?:\/\//i.test(url))) throw new Error('无效下载链接')
  const dir = readPref().downloadDir || defaultDownloadDir()
  fs.mkdirSync(dir, { recursive: true })
  const fileExt = (() => {
    const m = /\.([a-z0-9]+)$/i.exec(String(filename || '').trim())
    if (m) return '.' + m[1].toLowerCase()
    return /flac|ape|wav|lossless/i.test(quality || '') ? '.flac' : '.mp3'
  })()
  const base = safeName(artists ? artists + ' - ' + name : name) + fileExt
  let file = path.join(dir, base)
  let i = 1
  while (fs.existsSync(file)) { file = path.join(dir, safeName(base.replace(/\.[^.]+$/, '')) + ' (' + (i++) + ')' + fileExt) }
  try {
    let buf
    if (isLocalRaw) {
      buf = Buffer.isBuffer(raw) ? raw : (raw instanceof Uint8Array ? Buffer.from(raw) : Buffer.from(raw))
      if (buf.length < 128) throw new Error('本地文件内容无效')
    } else {
      const fetchBuf = async (u) => {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 120000)
        const res = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: ctrl.signal })
        clearTimeout(timer)
        if (!res.ok) throw new Error('HTTP ' + res.status)
        return Buffer.from(await res.arrayBuffer())
      }
      try { buf = await fetchBuf(url) }
      catch (er) {
        // 直链过期 → 请求后端强制刷新重解析
        const base = `http://127.0.0.1:${serverPort}`
        const u = new URL(base + '/api/url')
        u.searchParams.set('id', task.id || ''); u.searchParams.set('name', name)
        u.searchParams.set('artists', artists || ''); u.searchParams.set('quality', quality || '')
        u.searchParams.set('platform', task.platform || 'wy'); u.searchParams.set('refresh', '1')
        const fresh = await fetch(u.toString()).then(r => r.json())
        if (fresh.code !== 0 || !fresh.data.url) throw new Error('直链过期且刷新失败')
        buf = await fetchBuf(fresh.data.url)
      }
      if (buf.length < 1024) throw new Error('下载内容过小')
      // 试听片段校验：原曲时长正常（≥80 秒或未知）但实际音频不足 60 秒 → 判定为试听，不写盘，交由前端换下一个音源
      const gotDur = probeAudioDuration(buf)
      const expectDur = Number(duration) || 0
      if (gotDur && gotDur > 0 && gotDur < 60 && (!expectDur || expectDur >= 80)) {
        return { ok: false, trial: true, duration: Math.round(gotDur), error: '音源仅返回试听片段（' + Math.round(gotDur) + ' 秒）' }
      }
    }
    fs.writeFileSync(file, buf)
    // 同名 .lrc 歌词与音频保存在同一目录，本地音乐库扫描时会自动匹配
    let lyricPath = ''
    let lyricOk = false
    const lrc = String(lyricText || '').trim()
    if (lrc && /\[\d{1,3}:\d{1,2}/.test(lrc) && lrc.length < 2 * 1024 * 1024) {
      try {
        lyricPath = file.replace(/\.[^.]+$/, '') + '.lrc'
        fs.writeFileSync(lyricPath, lrc, 'utf8')
        lyricOk = true
      } catch (er) { lyricPath = '' }
    }
    return { ok: true, path: file, size: buf.length, lyricPath, lyricOk }
  } catch (err) {
    return { ok: false, error: err.message }
  }
})

app.whenReady().then(() => {
  createWindow()
  createTray()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

app.on('window-all-closed', () => {
  stopServer()
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', () => { app.isQuitting = true; closeLyricsWindow(); stopServer() })
