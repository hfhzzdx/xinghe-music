/**
 * 星河音乐 · 轻量代理服务
 * 零第三方依赖，仅用 Node 内置模块（http / fetch / crypto / vm）。
 * 职责：绕过 CORS、封装各平台歌单/搜索 API、解析真实播放链接、运行自定义音源脚本。
 *
 * 启动：node server/index.js [port]   默认 8765
 */
'use strict'

const http = require('http')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const PORT = Number(process.argv[2] || process.env.XINGHE_PORT || 8765)
const HOST = process.env.XINGHE_HOST || '0.0.0.0'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const UA_MOBILE = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36'
const DATA_DIR = process.env.XINGHE_DATA_DIR || path.join(__dirname, 'data')
const SOURCES_FILE = path.join(DATA_DIR, 'custom_sources.json')

// ---------------- 工具 ----------------
function send(res, code, data, type) {
  res.writeHead(code, {
    'Content-Type': (type || 'application/json') + '; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Cache-Control': 'no-cache'
  })
  res.end(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
}
function ok(res, data) { send(res, 200, { code: 0, data }) }
function fail(res, msg, code) { send(res, 200, { code: code || -1, message: String(msg) }) }

async function fetchText(url, opts = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || 12000)
  try {
    const r = await fetch(url, {
      method: opts.method || 'GET',
      headers: Object.assign({ 'User-Agent': opts.mobile ? UA_MOBILE : UA }, opts.headers || {}),
      body: opts.body,
      redirect: 'follow',
      signal: ctrl.signal
    })
    const buf = Buffer.from(await r.arrayBuffer())
    return { status: r.status, headers: r.headers, url: r.url, text: () => buf.toString('utf8'), buffer: () => buf }
  } finally { clearTimeout(timer) }
}
async function fetchJson(url, opts) {
  const r = await fetchText(url, opts)
  const t = r.text()
  try { return JSON.parse(t) } catch (e) { throw new Error('响应非JSON: ' + t.slice(0, 80)) }
}

// ---------------- 歌单分享链接解析 ----------------
// 从任意分享文本 / URL 中提取 { platform, id }
async function parseShare(raw) {
  const text = String(raw || '').trim()
  const m = text.match(/https?:\/\/[^\s，,）)】]+/i)
  if (!m) throw new Error('未找到链接')
  let url = m[0]

  let finalUrl = url
  try {
    const r = await fetchText(url, { mobile: true, timeout: 10000 })
    finalUrl = r.url || url
  } catch (e) { /* 跟随失败则用原链接继续解析 */ }

  // 网易：playlist?id= 或 /playlist/{id}
  let mm = finalUrl.match(/[?&]id=(\d+)/) || finalUrl.match(/music\.163\.com\/(?:m\/)?playlist\/(\d+)/)
  if (mm || /music\.163\.com/.test(finalUrl) || /163cn\.tv/.test(url)) {
    if (mm) return { platform: 'wy', id: mm[1], url: finalUrl }
  }
  // QQ：/playlist/{id} 或 disstid=
  mm = finalUrl.match(/[?&](?:disstid|id)=(\d+)/) || finalUrl.match(/y\.qq\.com\/[^/]*playlist\/(\d+)/)
  if (mm && /qq\.com/.test(finalUrl)) return { platform: 'qq', id: mm[1], url: finalUrl }
  // 喜马拉雅：/album/{id} 或 albumId=
  mm = finalUrl.match(/\/album\/(\d+)/) || finalUrl.match(/[?&]albumId=(\d+)/)
  if (mm && /ximalaya\.com/i.test(finalUrl)) return { platform: 'ximalaya', id: mm[1], url: finalUrl }
  // 汽水音乐（抖音系）：分享链接常为 v.douyin.com 短链或 qishui.douyin.com
  if (/qishui\.douyin\.com|v\.douyin\.com|douyin\.com/i.test(finalUrl)) {
    mm = finalUrl.match(/[?&](?:id|music_id|playlist_id|sec_user_id)=([^&]+)/)
    return { platform: 'qishui', id: mm ? mm[1] : '', url: finalUrl }
  }
  // 酷狗 / 酷我
  mm = finalUrl.match(/[?&]id=(\d+)/)
  if (/kugou\.com/.test(finalUrl)) return { platform: 'kg', id: mm ? mm[1] : '', url: finalUrl }
  if (/kuwo\.cn/.test(finalUrl)) return { platform: 'kw', id: mm ? mm[1] : '', url: finalUrl }
  throw new Error('无法识别的歌单链接: ' + finalUrl)
}

// ---------------- 平台 API ----------------
async function wyPlaylist(id) {
  const d = await fetchJson(`https://music.163.com/api/v6/playlist/detail?id=${id}`, {
    headers: { 'Referer': 'https://music.163.com/' }
  })
  if (d.code !== 200 || !d.playlist) throw new Error('网易歌单获取失败: ' + (d.message || d.code))
  const pl = d.playlist
  let tracks = pl.tracks || []
  const ids = (pl.trackIds || []).map(t => t.id)
  if (ids.length > tracks.length) {
    try {
      const all = []
      for (let i = 0; i < ids.length; i += 100) {
        const batch = ids.slice(i, i + 100)
        const d = await fetchJson(`https://music.163.com/api/song/detail?ids=${encodeURIComponent(JSON.stringify(batch))}`, {
          headers: { 'Referer': 'https://music.163.com/' }
        })
        if (d.songs && d.songs.length) all.push(...d.songs)
      }
      if (all.length) tracks = all
    } catch (e) { /* 补全失败则用已有 tracks */ }
  }
  return {
    platform: 'wy', id: pl.id, name: pl.name,
    creator: (pl.creator || {}).nickname || '',
    cover: (pl.coverImgUrl || pl.cover || '').replace(/^http:/, 'https:'),
    description: pl.description || '',
    total: pl.trackCount || tracks.length,
    songs: tracks.map(t => ({
      id: String(t.id), name: t.name,
      artists: (t.artists || t.ar || []).map(a => a.name).join('/'),
      album: (t.album || t.al).name || '',
      duration: Math.floor((t.duration || t.dt || 0) / 1000),
      pic: (t.album && t.album.picUrl || '').replace(/^http:/, 'https:')
    }))
  }
}

async function wySearch(keyword, limit) {
  limit = Math.min(Number(limit) || 20, 50)
  const url = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(keyword)}&type=1&offset=0&total=true&limit=${limit}`
  const d = await fetchJson(url, { headers: { 'Referer': 'https://music.163.com/' } })
  const songs = ((d.result || {}).songs || []).map(t => ({
    id: String(t.id), name: t.name,
    artists: (t.artists || []).map(a => a.name).join('/'),
    album: (t.album || {}).name || '',
    duration: Math.floor((t.duration || 0) / 1000),
    pic: (t.album && t.album.picUrl || '').replace(/^http:/, 'https:')
  }))
  return { platform: 'wy', keyword, songs }
}

// ---------------- 歌词（网易） ----------------
const lyricCache = new Map()
async function wyLyricById(id) {
  if (!id) return { lyric: '', tlyric: '' }
  const hit = lyricCache.get(String(id))
  if (hit) return hit
  const d = await fetchJson(`https://music.163.com/api/song/lyric?id=${id}&lv=1&kv=1&tv=-1`, {
    headers: { 'Referer': 'https://music.163.com/' }, timeout: 10000
  })
  let lyric = (d.lrc && d.lrc.lyric) || ''
  // 少数歌曲返回 JSON 形式歌词，统一转成 LRC 文本
  if (lyric.trim().startsWith('{')) {
    try {
      const j = JSON.parse(lyric)
      lyric = j.lyric || (Array.isArray(j.c) ? j.c.map(x => x.tx || '').join('') : '')
    } catch (e) { lyric = '' }
  }
  const out = { lyric, tlyric: (d.tlyric && d.tlyric.lyric) || '' }
  lyricCache.set(String(id), out)
  if (lyricCache.size > 300) lyricCache.delete(lyricCache.keys().next().value)
  return out
}
// 解析歌词：网易平台数字 id 直接取；其余平台按「歌名 歌手」搜索匹配网易歌曲
async function getLyric(song) {
  const platform = song.platform || 'wy'
  let wyId = (platform === 'wy' && /^\d+$/.test(String(song.id))) ? String(song.id) : ''
  if (!wyId && song.name) {
    try {
      const r = await wySearch((song.name + ' ' + (song.artists || '')).trim(), 5)
      const target = normKw(song.name)
      const hit = r.songs.find(x => normKw(x.name) === target) ||
        r.songs.find(x => titleMatch(x.name, song.name)) || r.songs[0]
      if (hit) wyId = String(hit.id)
    } catch (e) { /* 搜索失败按无歌词处理 */ }
  }
  if (!wyId) return { lyric: '', tlyric: '', matched: null }
  try {
    const r = await wyLyricById(wyId)
    return { lyric: r.lyric, tlyric: r.tlyric, matched: wyId }
  } catch (e) {
    return { lyric: '', tlyric: '', matched: wyId }
  }
}

async function wyToplist() {
  const d = await fetchJson('https://music.163.com/api/toplist/detail', { headers: { 'Referer': 'https://music.163.com/' } })
  const list = (d.list || []).map(x => ({
    id: String(x.id), name: x.name,
    cover: (x.coverImgUrl || x.cover || '').replace(/^http:/, 'https:'),
    description: x.description || '',
    updateFrequency: x.updateFrequency || '',
    trackCount: x.trackCount || 0
  }))
  return { platform: 'wy', list }
}

const PLAYLIST_CATS = {
  '热门标签': ['短视频', '经典', '情歌', '伤感', '怀旧', '古风', '网络', '轻音乐'],
  '专区': ['经典老歌专区', '网红专区', 'DJ专区', '轻音乐专区', '国风专区', '影视专区', '铃声专区', '动漫专区', 'K歌专区', '小说专区'],
  '主题': ['短视频', '经典', '情歌', 'BGM', '演唱会', '游戏', '怀旧', '合唱', '网络', '儿童', 'ACG', '影视', '春节', '翻唱', '轻音助眠'],
  '心情': ['伤感', '解压', '励志', '开心', '甜蜜', '兴奋', '安静', '思念']
}
const CAT_ALIAS = { '经典老歌专区': '经典', '网红专区': '网红', 'DJ专区': 'DJ', '轻音乐专区': '轻音乐', '国风专区': '国风', '影视专区': '影视', '铃声专区': '铃声', '动漫专区': '动漫', 'K歌专区': 'K歌', '小说专区': '小说', '轻音助眠': '轻音乐' }

async function wyPlaylists(cat, order, limit, offset) {
  cat = cat || '全部'
  if (CAT_ALIAS[cat]) cat = CAT_ALIAS[cat]
  order = order || 'hot'
  // 修复：网易 API 不认 'new'，必须传中文「最新」/「最热」
  if (order === 'new') order = '最新'
  if (order === 'hot') order = '最热'
  const url = `https://music.163.com/api/playlist/list?cat=${encodeURIComponent(cat)}&order=${encodeURIComponent(order)}&limit=${Math.min(Number(limit) || 30, 50)}&offset=${Number(offset) || 0}`
  const d = await fetchJson(url, { headers: { 'Referer': 'https://music.163.com/' } })
  const list = (d.playlists || []).map(x => ({
    id: String(x.id), name: x.name,
    cover: (x.coverImgUrl || x.cover || '').replace(/^http:/, 'https:'),
    creator: ((x.creator || {}).nickname) || '',
    playCount: x.playCount || 0,
    trackCount: x.trackCount || 0,
    description: x.description || ''
  }))
  return { platform: 'wy', cat, order, list }
}

async function kwSearch(keyword, limit) {
  limit = Math.min(Number(limit) || 20, 30)
  const d = await fetchJson(`https://oiapi.net/api/Kuwo?msg=${encodeURIComponent(keyword)}&n=${limit}&br=7`, { mobile: true, timeout: 10000 })
  const songs = []
  const data = d.data || {}
  const item = {
    id: data.rid || '', name: data.song || '', artists: data.singer || '',
    album: data.album || '', duration: Number(data.time) || 0,
    pic: data.picture || '', platform: 'kw'
  }
  if (item.name) songs.push(item)
  const msg = String(d.message || '')
  const re = /歌名：([^\n]+)\n歌手：([^\n]+)/g
  let m
  while ((m = re.exec(msg))) {
    if (!songs.some(s => s.name === m[1].trim())) songs.push({ id: '', name: m[1].trim(), artists: m[2].trim(), platform: 'kw' })
    if (songs.length >= limit) break
  }
  return { platform: 'kw', keyword, songs }
}

// QQ 歌单：官方接口当前多不可用，尽力尝试，失败给明确提示
async function qqPlaylist(id) {
  const endpoints = [
    `https://c.y.qq.com/v8/fcg-bin/fcg_playlist_songlist.fcg?disstid=${id}&type=1&format=json&inCharset=utf-8&outCharset=utf-8`,
    `https://c.y.qq.com/qqmusic/fcgi-bin/plei_query.fcg?disstid=${id}&format=json`,
    `https://c.y.qq.com/v8/fcg-bin/fcg_playlist_detail.fcg?disstid=${id}&format=json`
  ]
  for (const u of endpoints) {
    try {
      const r = await fetchText(u, { headers: { 'Referer': 'https://y.qq.com/' }, timeout: 8000 })
      if (r.status !== 200) continue
      const d = JSON.parse(r.text())
      const list = (d.data && d.data.list) || d.songlist || []
      if (list.length) {
        return {
          platform: 'qq', id, name: (d.data && d.data.info && d.data.info.disstitle) || 'QQ歌单',
          creator: (d.data && d.data.info && d.data.info.creator && d.data.info.creator.nick) || '',
          cover: (d.data && d.data.info && d.data.info.cover) || '',
          total: list.length,
          songs: list.map(t => ({
            id: String(t.songmid || t.songid || t.mid || ''), name: t.songname || t.title || t.name,
            artists: (t.singer || []).map(s => s.name).join('/'), album: t.albumname || '',
            duration: t.interval || 0, pic: ''
          }))
        }
      }
    } catch (e) { /* 试下一个 */ }
  }
  throw new Error('QQ音乐歌单接口当前不可用（官方接口已限制）。可尝试：在QQ音乐客户端打开歌单→分享→复制链接；或用网易/喜马拉雅歌单。')
}

// 喜马拉雅专辑（实测 revision/album 可用，含 tracksInfo.tracks）
async function ximalayaPlaylist(id) {
  const d = await fetchJson(`https://www.ximalaya.com/revision/album?albumId=${id}`, {
    headers: { 'Referer': 'https://www.ximalaya.com/' }, timeout: 12000
  })
  if (d.ret !== 200 || !d.data) throw new Error('喜马拉雅专辑获取失败: ' + (d.msg || d.ret))
  const data = d.data
  const main = data.mainInfo || {}
  const anchor = data.anchorInfo || {}
  const ti = data.tracksInfo || {}
  const cover = (main.cover || '').replace(/^\/\//, 'https://')
  const mapTrack = (t) => ({
    id: String(t.trackId), name: t.title,
    artists: anchor.anchorName || '喜马拉雅', album: main.albumTitle || '',
    duration: Math.floor((t.duration || 0) / 1000),
    pic: String(t.cover || cover).replace(/^\/\//, 'https://')
  })
  let tracks = ti.tracks || []
  // 尝试补全更多曲目（revision 分页接口若可用）
  const total = ti.trackTotalCount || tracks.length
  if (total > tracks.length) {
    try {
      const more = await fetchJson(`https://www.ximalaya.com/revision/album/tracks?albumId=${id}&pageNum=1&pageSize=${Math.min(total, 100)}&sort=asc`, {
        headers: { 'Referer': 'https://www.ximalaya.com/' }, timeout: 8000
      })
      const list = (more.data && (more.data.tracks || (more.data.tracksInfo && more.data.tracksInfo.tracks))) || []
      if (list.length > tracks.length) tracks = list
    } catch (e) { /* 用 revision/album 已返回的曲目 */ }
  }
  return {
    platform: 'ximalaya', id, name: main.albumTitle || '喜马拉雅专辑',
    creator: anchor.anchorName || '', cover,
    description: Array.isArray(main.crumbs) ? main.crumbs.join(' / ') : String(main.crumbs || ''),
    total, songs: tracks.map(mapTrack)
  }
}

// 汽水音乐：抖音系封闭生态，无公开歌单 API，给出明确引导
async function qishuiPlaylist(id, url) {
  throw new Error('汽水音乐歌单暂无公开解析接口。建议：在汽水/抖音中打开歌单→分享→用网易云或QQ音乐打开同名单曲；或直接粘贴网易云歌单链接。')
}

// ---------------- 播放链接解析（内置源，迁移自落雪音源） ----------------
const KUWO_BR = { '128k': 7, '192k': 5, '320k': 3, flac: 1 }
const cache = new Map()
const CACHE_TTL = 6 * 3600e3
function cacheGet(k) { const e = cache.get(k); if (!e) return null; if (Date.now() - e.t > CACHE_TTL) { cache.delete(k); return null } return e.v }
function cacheSet(k, v) { cache.set(k, { v, t: Date.now() }); if (cache.size > 800) cache.delete(cache.keys().next().value) }

function normKw(s) { return String(s || '').replace(/\([^)]*\)|（[^）]*）/g, '').replace(/\s+/g, '').replace(/[^\w\u4e00-\u9fa5]/g, '').toLowerCase() }
function titleMatch(a, b) { const x = normKw(a), y = normKw(b); return !x || !y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0 }

async function suyinKuwo(song, quality) {
  const q = ['flac', '320k', '128k'].indexOf(quality) >= 0 ? quality : '128k'
  const br = KUWO_BR[q] || 7
  const keys = []
  if (song.name && song.artists) keys.push(song.name + ' ' + song.artists)
  if (song.name) keys.push(song.name)
  let last
  for (const kw of keys) {
    try {
      const d = await fetchJson(`https://oiapi.net/api/Kuwo?msg=${encodeURIComponent(kw)}&n=1&br=${br}`, { mobile: true, timeout: 8000 })
      let url = d && d.data && d.data.url
      let apiSong = d && d.data && d.data.song
      if (!url && d && d.message) {
        const um = String(d.message).match(/音乐链接[：:](\S+)/); if (um) url = um[1]
        const sm = String(d.message).match(/歌名[：:]([^\n]+)/); if (sm) apiSong = sm[1].trim()
      }
      if (!url) throw new Error('无链接')
      if (kw.indexOf(' ') > 0 && !titleMatch(apiSong, song.name)) throw new Error('歌曲不匹配')
      if (!/^https?:\/\//i.test(url)) throw new Error('非法URL')
      return { url, quality: q, source: '溯音酷我' }
    } catch (e) { last = e }
  }
  throw last || new Error('溯音酷我失败')
}

async function kuwoOfficial(song) {
  const raw = await fetchText(`http://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(song.name + ' ' + (song.artists || ''))}&pn=0&rn=8&ft=music&rformat=json&encoding=utf8`, { mobile: true, timeout: 8000 })
  let items = []
  try {
    const d = JSON.parse(raw.text().replace(/'/g, '"'))
    items = (d.abslist || []).map(it => ({ rid: String(it.MP3RID || '').replace('MP3_', ''), name: it.NAME || '', singer: it.ARTIST || '' })).filter(x => x.rid)
  } catch (e) {
    const re = /MP3RID['":]+MP3_?(\d+)/g; let m
    while ((m = re.exec(raw.text()))) items.push({ rid: m[1], name: '', singer: '' })
  }
  if (!items.length) throw new Error('酷我搜索无结果')
  const target = normKw(song.name)
  const pick = items.find(x => normKw(x.name) === target) || items.find(x => normKw(x.name).indexOf(target) >= 0) || items[0]
  const conv = await fetchText(`http://antiserver.kuwo.cn/anti.s?type=convert_url&rid=${encodeURIComponent(pick.rid)}&format=mp3&response=url`, { mobile: true, timeout: 8000 })
  const url = conv.text().trim()
  if (!/^https?:\/\//i.test(url)) throw new Error('酷我convert未返回链接')
  return { url, quality: '128k', source: '酷我官方' }
}

async function suyin163(song) {
  if (!/^\d+$/.test(String(song.id))) throw new Error('需要数字ID')
  const d = await fetchJson(`https://oiapi.net/api/Music_163?id=${song.id}`, { timeout: 8000 })
  const items = (d.data && (d.data.items || d.data)) || []
  const first = Array.isArray(items) ? items[0] : null
  if (!first || !first.url) throw new Error('付费歌或无链接')
  return { url: first.url, quality: '128k', source: '溯音163' }
}

// ---------------- 自定义音源沙箱引擎 ----------------
// 在 vm 沙箱中运行用户导入的落雪协议 JS，注入 globalThis.lx，捕获 request handler
const sourceStore = new Map() // id -> {id, code, name, version, platforms, enabled, handler}

function loadSourceCode(id, code, label) {
  const handlers = {}
  let inited = null
  const sandbox = {
    console: { log: (...a) => {}, warn: (...a) => {}, error: (...a) => {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    URL, encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
    JSON, Math, Date, RegExp, Promise, Buffer, String, Number, Boolean, Array, Object, Error, parseInt, parseFloat, isNaN,
   AbortController, fetch
  }
  sandbox.globalThis = sandbox
  sandbox.lx = {
    EVENT_NAMES: { request: 'request', inited: 'inited' },
    request(url, options, cb) {
      if (typeof options === 'function') { cb = options; options = {} }
      const o = options || {}
      fetchText(url, {
        method: o.method || (o.body ? 'POST' : 'GET'),
        headers: o.headers || {},
        body: typeof o.body === 'string' ? o.body : (o.body ? JSON.stringify(o.body) : undefined),
        timeout: o.timeout || 10000
      }).then(r => cb(null, { statusCode: r.status, headers: r.headers, body: r.text() }))
        .catch(e => cb(e))
    },
    on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn) },
    send(ev, payload) { if (ev === 'inited') inited = payload },
    utils: {}, env: {}, version: '1.0.0'
  }
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox, { timeout: 5000 })
  const rec = {
    id, code, label: label || id,
    name: (inited && inited.name) || label || id,
    version: (inited && inited.version) || '',
    platforms: (inited && inited.sources && Object.keys(inited.sources)) || [],
    handler: (handlers.request || [])[0] || null
  }
  sourceStore.set(id, rec)
  return rec
}

function loadPersistedSources() {
  try {
    if (!fs.existsSync(SOURCES_FILE)) return
    const arr = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8'))
    arr.forEach(s => {
      try { const r = loadSourceCode(s.id, s.code, s.label); r.enabled = s.enabled !== false }
      catch (e) { console.error('加载自定义源失败', s.id, e.message) }
    })
    console.log('已加载自定义音源', sourceStore.size, '个')
  } catch (e) { console.error('读取自定义源配置失败', e.message) }
}
function persistSources() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    const arr = [...sourceStore.values()].map(s => ({ id: s.id, code: s.code, label: s.label, enabled: s.enabled !== false }))
    fs.writeFileSync(SOURCES_FILE, JSON.stringify(arr))
  } catch (e) { console.error('保存自定义源失败', e.message) }
}

async function callCustomSources(song, quality, platform) {
  const results = []
  for (const s of sourceStore.values()) {
    if (s.enabled === false || !s.handler) continue
    const info = { musicInfo: { id: song.id, name: song.name, artists: song.artists, album: song.album, duration: song.duration }, type: quality }
    results.push(
      Promise.race([
        Promise.resolve(s.handler({ action: 'musicUrl', source: platform, info })).then(v => ({ v, name: s.name })).catch(() => null),
        new Promise(r => setTimeout(() => r(null), 12000))
      ])
    )
  }
  if (!results.length) return null
  const settled = await Promise.all(results)
  for (const r of settled) {
    if (r && /^https?:\/\//i.test(String(r.v))) return { url: String(r.v), quality, source: '自定义源·' + r.name }
  }
  return null
}

// 统一解析：内置源音质降级链 + 自定义源兜底
// forceRefresh=true 时跳过缓存（用于下载遇到过期直链时重试）
async function resolveUrl(song, quality, platform, forceRefresh) {
  const ck = [song.id, song.name, song.artists, quality].join('|')
  if (!forceRefresh) { const hit = cacheGet(ck); if (hit) return hit }
  const q = String(quality || 'flac').toLowerCase()
  const qLevels = q === '128k' ? ['128k'] : ['flac', '320k', '128k']

  for (const level of qLevels) {
    const chain = []
    if (level === 'flac' || level === '320k') chain.push(() => suyinKuwo(song, level))
    else {
      if (platform === 'wy') chain.push(() => suyin163(song))
      if (platform === 'kw') chain.push(() => kuwoOfficial(song))
      chain.push(() => suyinKuwo(song, '128k'))
    }
    for (const fn of chain) {
      try {
        const r = await fn()
        if (r && r.url) { cacheSet(ck, r); return r }
      } catch (e) { /* 下一个源 */ }
    }
  }
  // 内置源全部失败 → 自定义源兜底
  const custom = await callCustomSources(song, q, platform)
  if (custom) { cacheSet(ck, custom); return custom }
  throw new Error('所有音源均失败')
}

// ---------------- 路由 ----------------
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, '')
  const u = new URL(req.url, 'http://localhost')
  const p = u.pathname
  const q = u.searchParams

  try {
    if (p === '/api/health') return ok(res, { status: 'ok', version: '2.1.0', time: Date.now(), customSources: sourceStore.size })

    if (p === '/api/share') return ok(res, await parseShare(q.get('url') || q.get('text')))

    if (p === '/api/playlist') {
      let platform = q.get('platform'), id = q.get('id')
      if (!platform || !id) {
        const info = await parseShare(q.get('url') || q.get('text'))
        platform = info.platform; id = info.id
      }
      let data
      if (platform === 'wy') data = await wyPlaylist(id)
      else if (platform === 'qq') data = await qqPlaylist(id)
      else if (platform === 'ximalaya') data = await ximalayaPlaylist(id)
      else if (platform === 'qishui') data = await qishuiPlaylist(id, q.get('url'))
      else throw new Error('暂不支持的歌单平台: ' + platform)
      return ok(res, data)
    }

    if (p === '/api/search') {
      const keyword = q.get('q') || q.get('keyword')
      if (!keyword) throw new Error('缺少搜索关键词')
      const source = q.get('source') || 'wy'
      return ok(res, source === 'kw' ? await kwSearch(keyword, q.get('limit')) : await wySearch(keyword, q.get('limit')))
    }

    if (p === '/api/toplist') return ok(res, await wyToplist())
    if (p === '/api/categories') return ok(res, PLAYLIST_CATS)
    if (p === '/api/playlists') return ok(res, await wyPlaylists(q.get('cat'), q.get('order'), q.get('limit'), q.get('offset')))

    if (p === '/api/url') {
      const song = { id: q.get('id') || '', name: q.get('name') || '', artists: q.get('artists') || q.get('artist') || '', album: q.get('album') || '' }
      if (!song.name) throw new Error('缺少歌曲名')
      return ok(res, await resolveUrl(song, q.get('quality') || 'flac', q.get('platform') || 'wy', q.get('refresh') === '1'))
    }

    if (p === '/api/lyric') {
      const song = { id: q.get('id') || '', name: q.get('name') || '', artists: q.get('artists') || q.get('artist') || '', platform: q.get('platform') || 'wy' }
      if (!song.name && !song.id) throw new Error('缺少歌曲信息')
      return ok(res, await getLyric(song))
    }

    // ---------- 自定义音源管理 ----------
    if (p === '/api/source/fetch') {
      const target = q.get('url')
      if (!target || !/^https?:\/\//i.test(target)) throw new Error('非法URL')
      const r = await fetchText(target, { timeout: 15000 })
      return ok(res, { code: r.status, url: r.url, text: r.text() })
    }
    if (p === '/api/source/list') {
      return ok(res, [...sourceStore.values()].map(s => ({ id: s.id, name: s.name, version: s.version, platforms: s.platforms, enabled: s.enabled !== false })))
    }
    if (p === '/api/source/register' && req.method === 'POST') {
      const chunks = []; for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!body.code || !body.code.trim()) throw new Error('音源代码为空')
      const id = String(body.id || ('custom_' + Date.now()))
      const rec = loadSourceCode(id, body.code, body.label || body.name || id)
      rec.enabled = body.enabled !== false
      persistSources()
      return ok(res, { id: rec.id, name: rec.name, version: rec.version, platforms: rec.platforms, enabled: rec.enabled })
    }
    if (p === '/api/source/toggle' && req.method === 'POST') {
      const chunks = []; for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const rec = sourceStore.get(String(body.id))
      if (!rec) throw new Error('音源不存在')
      rec.enabled = body.enabled !== false
      persistSources()
      return ok(res, { id: rec.id, enabled: rec.enabled })
    }
    if (p === '/api/source/remove' && req.method === 'POST') {
      const chunks = []; for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      sourceStore.delete(String(body.id)); persistSources()
      return ok(res, { removed: true })
    }

    // 图片代理（解决封面跨域）
    if (p === '/api/img') {
      const target = q.get('url')
      if (!target || !/^https?:\/\//i.test(target)) throw new Error('非法图片URL')
      const r = await fetchText(target, { timeout: 10000 })
      res.writeHead(200, {
        'Content-Type': r.headers.get('content-type') || 'image/jpeg',
        'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=86400'
      })
      return res.end(r.buffer())
    }

    // 下载代理（浏览器模式兜底；桌面端用 IPC 直接写文件）
    if (p === '/api/download') {
      const song = { id: q.get('id') || '', name: q.get('name') || '', artists: q.get('artists') || q.get('artist') || '', album: q.get('album') || '' }
      if (!song.name) throw new Error('缺少歌曲名')
      const quality = q.get('quality') || '128k'
      const platform = q.get('platform') || 'wy'
      let r = await resolveUrl(song, quality, platform)
      let ar = await fetchText(r.url, { timeout: 30000 })
      let buf = ar.buffer()
      // 直链过期（410/空内容）→ 清缓存强制刷新重解析一次
      if (ar.status >= 400 || buf.length < 1024) {
        cache.delete([song.id, song.name, song.artists, quality].join('|'))
        r = await resolveUrl(song, quality, platform, true)
        ar = await fetchText(r.url, { timeout: 30000 })
        buf = ar.buffer()
      }
      const safe = String(song.name).replace(/[\\/:*?"<>|]/g, '_')
      const ext = /flac/i.test(r.quality) ? '.flac' : '.mp3'
      res.writeHead(200, {
        'Content-Type': ar.headers.get('content-type') || 'audio/mpeg',
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(safe + ext),
        'Content-Length': buf.length
      })
      return res.end(buf)
    }

    // 静态前端
    const webDir = path.join(__dirname, '..', 'web')
    let rel = p === '/' ? '/index.html' : p
    rel = decodeURIComponent(rel).replace(/^\/+/, '')
    const safePath = path.normalize(rel).replace(/^(\.\.[/\\])+/, '')
    const file = path.join(webDir, safePath)
    if (file.startsWith(webDir) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      const ext = path.extname(file).toLowerCase()
      const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
        '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' }
      res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' })
      return res.end(fs.readFileSync(file))
    }
    if (p === '/') return send(res, '星河音乐服务已启动', 'text/plain')
    fail(res, '未知接口: ' + p, 404)
  } catch (e) {
    fail(res, e.message || String(e))
  }
})

loadPersistedSources()
server.listen(PORT, HOST, () => {
  console.log(`星河音乐代理服务已启动: http://${HOST}:${PORT}`)
  console.log(`健康检查: http://127.0.0.1:${PORT}/api/health`)
})
