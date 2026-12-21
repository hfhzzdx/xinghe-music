/**
 * 星河音乐 · Electron 桌面端主进程
 * 启动时自动拉起内置代理服务（子进程），随机端口，加载前端。
 */
'use strict'
const { app, BrowserWindow, ipcMain, dialog, Tray, Menu } = require('electron')
const path = require('path')
const { spawn } = require('child_process')
const net = require('net')
let tray = null

let serverProc = null
let serverPort = 0
let mainWindow = null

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
  serverProc = spawn(nodeExec, [serverScript, String(port)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', XINGHE_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  serverProc.stdout.on('data', d => console.log('[server]', d.toString().trim()))
  serverProc.stderr.on('data', d => console.error('[server:err]', d.toString().trim()))
  serverProc.on('exit', code => console.log('[server] 退出 code=' + code))
}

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
    webPreferences: {
      nodeIntegration: false, contextIsolation: true, webSecurity: false,
      preload: path.join(__dirname, 'preload.js')
    }
  })
  // 同源加载：前端与 API 同一端口，无需 CORS 配置
  mainWindow.loadURL(`http://127.0.0.1:${port}/`)
  // 关闭窗口时最小化到托盘（可配置），否则退出
  mainWindow.on('close', (e) => {
    const minToTray = loadMinToTray()
    if (minToTray && !app.isQuitting) {
      e.preventDefault()
      mainWindow.hide()
    }
  })
  mainWindow.on('closed', () => { mainWindow = null })
}

function loadMinToTray() {
  try {
    const fs = require('fs')
    const p = path.join(app.getPath('userData'), 'pref.json')
    if (fs.existsSync(p)) return !!JSON.parse(fs.readFileSync(p, 'utf8')).minToTray
  } catch (e) {}
  return false
}

function createTray() {
  try {
    const icon = path.join(__dirname, 'icon.png')
    tray = new Tray(require('fs').existsSync(icon) ? icon : process.execPath)
    tray.setToolTip('星河音乐')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => mainWindow && mainWindow.show() },
      { label: '退出', click: () => { app.isQuitting = true; app.quit() } }
    ]))
    tray.on('double-click', () => mainWindow && mainWindow.show())
  } catch (e) { console.log('托盘创建失败（不影响主功能）', e.message) }
}

// 单实例锁：避免重复启动
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus() } })
}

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

app.whenReady().then(() => {
  createWindow()
  createTray()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

app.on('window-all-closed', () => {
  if (serverProc) { try { serverProc.kill() } catch (e) {} }
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', () => { if (serverProc) { try { serverProc.kill() } catch (e) {} } })
