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
// 返回值里的 candidates 为「跟随跳转后的地址 + 原始分享地址」，兼容 QQ 新版分享页（i2.y.qq.com / y.qq.com/n/ryqq_v2）等
function normalizeShareUrl(u) {
  return String(u || '').trim().replace(/&amp;/gi, '&').replace(/[.,;:!?，。；：！？）)】」』]+$/g, '')
}
async function parseShare(raw) {
  const text = String(raw || '').trim().replace(/&amp;/gi, '&')
  const m = text.match(/https?:\/\/[^\s，,）)】」』]+/i)
  if (!m) throw new Error('未找到链接')
  const url = normalizeShareUrl(m[0])

  let finalUrl = url
  let bodyText = ''
  try {
    const r = await fetchText(url, { mobile: true, timeout: 10000 })
    finalUrl = normalizeShareUrl(cleanInterceptUrl(r.url || url))
    try { bodyText = r.text() || '' } catch (e) {}
  } catch (e) { /* 跟随失败则用原链接继续解析 */ }
  const urls = finalUrl && finalUrl !== url ? [finalUrl, url] : [url]
  const find = (re) => { for (const u of urls) { const mm = u.match(re); if (mm) return mm } return null }
  const has = (re) => urls.some(u => re.test(u))

  // 网易云：music.163.com / 163cn.tv 短链
  if (has(/music\.163\.com|163cn\.tv|163\.com/i)) {
    const mm = find(/[?&#]id=(\d+)/) || find(/playlist\/(\d+)/)
    if (mm) return { platform: 'wy', id: mm[1], url: finalUrl }
  }
  // QQ音乐：y.qq.com/...playlist/{id}、i2.y.qq.com/.../playlist.html?...&id={id}、disstid={id}
  if (has(/(^|\/\/|\.)qq\.com/i) || /qq\.com/i.test(finalUrl)) {
    const mm = find(/[?&#](?:disstid|id)=(\d+)/) || find(/playlist\/(\d+)/) || find(/taoge\/(\d+)/) || find(/dissid=(\w+)/)
    if (mm) return { platform: 'qq', id: mm[1], url: finalUrl }
  }
  // 喜马拉雅：/album/{id} 或 albumId=
  if (has(/ximalaya\.com/i)) {
    const mm = find(/\/album\/(\d+)/) || find(/[?&#]albumId=(\d+)/)
    if (mm) return { platform: 'ximalaya', id: mm[1], url: finalUrl }
  }
  // 汽水音乐（抖音系）：分享链接常为 qishui.douyin.com 短链，需跟随跳转拿到 playlist_id
  if (has(/qishui\.douyin\.com|v\.douyin\.com|douyin\.com/i) || /qishui|music\.douyin\.com/.test(bodyText)) {
    let qid = ''
    const mm = find(/[?&#]playlist_id=(\d+)/) || find(/[?&#](?:id|music_id)=(\d+)/)
    if (mm) qid = mm[1]
    if (!qid && bodyText) qid = extractQishuiId(bodyText)
    if (qid) {
      const qurl = /[?&]playlist_id=\d+/.test(finalUrl) ? finalUrl : `https://music.douyin.com/qishui/share/playlist?playlist_id=${qid}`
      return { platform: 'qishui', id: qid, url: qurl }
    }
    // 短链页面在部分环境（如 CapacitorHttp）拿不到最终跳转地址，保留原短链交给 qishuiPlaylist 再解析
    return { platform: 'qishui', id: '', url: /qishui|douyin/.test(finalUrl) ? finalUrl : url }
  }
  // 酷狗 / 酷我
  const idm = find(/[?&#]id=(\d+)/)
  if (has(/kugou\.com/i)) return { platform: 'kg', id: idm ? idm[1] : '', url: finalUrl }
  if (has(/kuwo\.cn/i)) return { platform: 'kw', id: idm ? idm[1] : '', url: finalUrl }
  throw new Error('无法识别的歌单链接: ' + finalUrl)
}
// 安卓 WebView 下 CapacitorHttp 可能把响应 URL 改写为拦截器地址，这里还原真实目标地址
function cleanInterceptUrl(u) {
  const s = String(u || '')
  if (!/_capacitor_http_interceptor_/i.test(s)) return s
  const mm = s.match(/[?&]u=([^&]+)/i)
  if (mm) { try { return decodeURIComponent(mm[1]) } catch (e) { /* ignore */ } }
  return s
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
    
    })).filter(s => s.name && !isJunkSong(s) && !(s.duration > 0 && s.duration < 45))
  }
}

// 搜索结果去噪：过滤 KTV / 翻唱 / 试听 / 伴奏 / 钢琴版 / DJ 版等翻录、改编结果
const JUNK_SONG_RE = /(ktv|karaoke|伴奏|消音|试听|铃声|翻唱|翻自|cover|原唱|女声|女生|男声|男生|女版|男版|piano|钢琴|吉他版|吉他曲|古筝|纯音乐|纯享|弦乐|史诗版|史詩版|爵士版|民谣版|电音版|清唱|戏腔|烟嗓|空灵|治愈版|温柔版|氛围版|dj版|dj mix|remix|串烧|片段|高潮版|抖音版|降调|升调|变速|降速|加速版|sped up|slowed|慢摇|舞曲|夜店|车载|环绕声|3d环绕|粤语版|粤语抖音|粤语翻|粤语女|粤语男|戏曲版|深情版|尤克里里|指弹|娃娃音|童声|热播)/i
const JUNK_BRACKET_RE = /[（(【\[]\s*(?:dj|ktv|翻唱|伴奏|试听|粤语|女声|男声|女版|男版|钢琴|吉他|古筝|戏曲|深情|纯音乐)[^）)】\]]*[）)】\]]/i
const JUNK_ARTIST_RE = /^\s*dj(?![a-z])/i
function isJunkSong(t) {
  const text = String(t.name || '') + ' ' + String(t.album || '')
  if (JUNK_SONG_RE.test(text) || JUNK_BRACKET_RE.test(text)) return true
  return String(t.artists || '').split('/').some(a => JUNK_ARTIST_RE.test(a))
}
function dedupeSongs(list) {
  const seen = new Set(); const out = []
  for (const s of list) {
    const k = (s.id || '') + '|' + normKw(s.name) + '|' + normKw(s.artists)
    if (seen.has(k)) continue
    seen.add(k); out.push(s)
  }
  return out
}
function mapWySong(t) {
  return {
    id: String(t.id), name: t.name,
    artists: (t.artists || []).map(a => a.name).join('/'),
    album: (t.album || {}).name || '',
    duration: Math.floor((t.duration || 0) / 1000),
    pic: (t.album && t.album.picUrl || '').replace(/^http:/, 'https:')
  }
}

async function wySearch(keyword, limit, keepJunk) {
  limit = Math.min(Number(limit) || 20, 50)
  const fetchN = keepJunk ? limit : Math.min(50, limit * 2 + 10)
  const headers = { 'Referer': 'https://music.163.com/' }
  const d = await fetchJson(`https://music.163.com/api/search/get/web?s=${encodeURIComponent(keyword)}&type=1&offset=0&total=true&limit=${fetchN}`, { headers })
  let songs = ((d.result || {}).songs || []).map(mapWySong)
  if (!keepJunk) {
    songs = songs.filter(s => !isJunkSong(s))
    // 过滤后数量偏少时再补一页（最多两页），尽量给出足够的干净结果
    if (songs.length < Math.max(8, Math.floor(limit * 0.6))) {
      try {
        const d2 = await fetchJson(`https://music.163.com/api/search/get/web?s=${encodeURIComponent(keyword)}&type=1&offset=${fetchN}&total=true&limit=50`, { headers })
        songs = songs.concat(((d2.result || {}).songs || []).map(mapWySong).filter(s => !isJunkSong(s)))
      } catch (e) { /* 补页失败忽略 */ }
    }
    songs = dedupeSongs(songs)
  }
  return { platform: 'wy', keyword, songs: songs.slice(0, limit) }
}

// 歌单搜索（网易云 type=1000）
async function wyPlaylistSearch(keyword, limit) {
  limit = Math.min(Number(limit) || 20, 50)
  const d = await fetchJson(`https://music.163.com/api/search/get/web?s=${encodeURIComponent(keyword)}&type=1000&offset=0&total=true&limit=${limit}`, {
    headers: { 'Referer': 'https://music.163.com/' }
  })
  const r = d.result || {}
  const list = (r.playlists || []).map(x => ({
    id: String(x.id), name: x.name,
    cover: (x.coverImgUrl || x.cover || '').replace(/^http:/, 'https:'),
    creator: ((x.creator || {}).nickname) || '',
    playCount: x.playCount || x.playcount || 0,
    trackCount: x.trackCount || 0,
    description: x.description || ''
  }))
  return { platform: 'wy', keyword, total: r.playlistCount || list.length, list }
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
      const r = await wySearch((song.name + ' ' + (song.artists || '')).trim(), 5, true)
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
  const sortMode = (order === 'new' || order === '最新') ? 'new' : 'hot'
  // 接口自带的排序并不可靠，且「全部」下最热/最新返回完全相同；
  // 这里取回 100 条候选，严格按「最新=发布时间倒序」「最热=播放次数倒序」本地排序后再分页返回。
  const apiOrder = sortMode === 'new' ? '最新' : '最热'
  const url = `https://music.163.com/api/playlist/list?cat=${encodeURIComponent(cat)}&order=${encodeURIComponent(apiOrder)}&limit=100&offset=0`
  const d = await fetchJson(url, { headers: { 'Referer': 'https://music.163.com/' } })
  const seen = new Set()
  let list = (d.playlists || []).map(x => ({
    id: String(x.id), name: x.name,
    cover: (x.coverImgUrl || x.cover || '').replace(/^http:/, 'https:'),
    creator: ((x.creator || {}).nickname) || '',
    playCount: Number(x.playCount) || 0,
    trackCount: Number(x.trackCount) || 0,
    createTime: Number(x.createTime) || 0,
    updateTime: Number(x.updateTime) || 0,
    description: x.description || ''
  })).filter(x => { if (seen.has(x.id)) return false; seen.add(x.id); return true })
  if (sortMode === 'new') {
    list.sort((a, b) => (b.createTime - a.createTime) || (b.playCount - a.playCount) || (String(b.id) > String(a.id) ? 1 : -1))
  } else {
    list.sort((a, b) => (b.playCount - a.playCount) || (b.createTime - a.createTime) || (String(b.id) > String(a.id) ? 1 : -1))
  }
  const total = list.length
  const off = Math.max(0, Number(offset) || 0)
  const lim = Math.min(Number(limit) || 30, 50)
  return { platform: 'wy', cat, order: sortMode, total, list: list.slice(off, off + lim) }
}

async function kwSearch(keyword, limit) {
  limit = Math.min(Number(limit) || 20, 30)
  const d = await fetchJson(`https://oiapi.net/api/Kuwo?msg=${encodeURIComponent(keyword)}&n=${Math.min(limit + 8, 30)}&br=7`, { mobile: true, timeout: 10000 })
  const data = d.data || {}
  const raw = []
  // 新格式：data.items[]（n>1 时）；旧格式：data 为单曲
  if (Array.isArray(data.items)) raw.push(...data.items)
  if (data.song) raw.unshift(data)
  const msg = String(d.message || '')
  // 兜底：从 message 文本列表解析（"1. 歌名    ——    歌手" 或 "歌名：xx\n歌手：xx"）
  const reA = /^\s*\d+[\.、]\s*(.+?)\s*[—\-–]{2,}\s*(.+?)\s*$/gm
  let m
  while ((m = reA.exec(msg))) raw.push({ song: m[1].trim(), singer: m[2].trim() })
  const reB = /歌名：([^\n]+)\n歌手：([^\n]+)/g
  while ((m = reB.exec(msg))) raw.push({ song: m[1].trim(), singer: m[2].trim() })
  const songs = []
  for (const it of raw) {
    const name = String(it.song || it.name || '').trim()
    if (!name) continue
    if (songs.some(s => s.name === name && s.artists === (it.singer || it.artist || ''))) continue
    songs.push({
      id: String(it.rid || ''),
      name,
      artists: String(it.singer || it.artist || ''),
      album: String(it.album || ''),
      duration: Number(it.time || it.duration) || 0,
      pic: String(it.picture || it.pic || ''),
      platform: 'kw'
    })
    if (songs.length >= 40) break
  }
  return { platform: 'kw', keyword, songs: songs.filter(s => !isJunkSong(s)).slice(0, limit) }
}


// 聚合搜索：网易云 + 酷我同时搜，按名次交替合并并去重（优先保留网易结果）
async function allSearch(keyword, limit) {
  limit = Math.min(Number(limit) || 30, 40)
  const [wyRes, kwRes] = await Promise.allSettled([
    wySearch(keyword, limit),
    kwSearch(keyword, Math.min(limit, 30))
  ])
  const lists = []
  const errs = []
  if (wyRes.status === 'fulfilled' && wyRes.value && wyRes.value.songs) lists.push(wyRes.value.songs)
  else if (wyRes.status === 'rejected') errs.push(wyRes.reason)
  if (kwRes.status === 'fulfilled' && kwRes.value && kwRes.value.songs) lists.push(kwRes.value.songs)
  else if (kwRes.status === 'rejected') errs.push(kwRes.reason)
  if (!lists.length) throw (errs[0] || new Error('搜索失败'))
  const seen = new Set()
  const songs = []
  const maxLen = Math.max(...lists.map(l => l.length))
  for (let i = 0; i < maxLen && songs.length < limit; i++) {
    for (const l of lists) {
      const s = l[i]
      if (!s || !s.name) continue
      const key = normKw(s.name) + '|' + normKw(s.artists)
      if (seen.has(key)) continue
      seen.add(key)
      songs.push(Object.assign({ platform: 'wy' }, s))
      if (songs.length >= limit) break
    }
  }
  return { platform: 'all', keyword, songs }
}
// QQ 音乐歌单：musicu.fcg（music.srfDissInfo.aiDissInfo / uniform_get_Dissinfo）
// 兼容新版分享页：i2.y.qq.com/n3/.../playlist.html?id=xxx、y.qq.com/n/ryqq_v2/playlist/xxx
async function qqPlaylist(id) {
  const endpoint = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
  const buildBody = (begin, num) => ({
    comm: { ct: 24, cv: 0 },
    req_1: {
      module: 'music.srfDissInfo.aiDissInfo', method: 'uniform_get_Dissinfo',
      param: { disstid: Number(id), enc_host_uin: '', tag: 1, userinfo: 1, song_begin: begin, song_num: num }
    }
  })
  const call = async (begin, num) => {
    const d = await fetchJson(endpoint, {
      method: 'POST',
      headers: { 'Referer': 'https://y.qq.com/', 'Content-Type': 'application/json' },
      body: JSON.stringify(buildBody(begin, num)), timeout: 15000
    })
    const req = d && d.req_1
    if (!req || req.code !== 0 || !req.data || !req.data.dirinfo) {
      const code = req && req.code != null ? req.code : (d && d.code)
      if (code === 1902 || code === 1901) throw new Error('QQ音乐歌单不存在或未公开')
      throw new Error('QQ音乐歌单获取失败' + (code != null ? '（code ' + code + '）' : '') + '，请确认歌单为公开歌单')
    }
    return req.data
  }
  const first = await call(0, 1000)
  const dir = first.dirinfo || {}
  const total = Number(first.total_song_num || dir.songnum || 0)
  let list = Array.isArray(first.songlist) ? first.songlist : []
  // 超过 1000 首时分页补全
  let guard = 0
  while (list.length > 0 && total > list.length && guard < 12) {
    guard++
    try {
      const more = await call(list.length, Math.min(1000, total - list.length))
      const sl = Array.isArray(more.songlist) ? more.songlist : []
      if (!sl.length) break
      list = list.concat(sl)
    } catch (e) { break }
  }
  if (!list.length && total === 0) throw new Error('该QQ音乐歌单为空或无法访问')
  const songs = dedupeSongs(list.map(t => {
    const al = t.album || {}
    const name = String(t.name || t.title || '').trim()
    return {
      id: String(t.mid || (t.file && t.file.media_mid) || t.id || ''),
      name: name || String(t.title || ''),
      artists: (t.singer || []).map(s => s.name).filter(Boolean).join('/'),
      album: String(al.name || al.title || ''),
      duration: Number(t.interval) || 0,
      pic: al.mid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${al.mid}.jpg` : ''
    }
  }).filter(s => s.name && !isJunkSong(s) && !(s.duration > 0 && s.duration < 45)))
  return {
    platform: 'qq', id: String(dir.id || id), name: dir.title || 'QQ歌单',
    creator: dir.host_nick || (dir.creator && dir.creator.nick) || '',
    cover: (dir.picurl || dir.picurl2 || '').replace(/^http:/, 'https:'),
    description: dir.desc || '',
    total: total || songs.length, songs
  }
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

// 汽水音乐歌单：分享页 SSR 数据（music.douyin.com/qishui/share/playlist?playlist_id=...）
function extractBalancedJson(text, start) {
  let depth = 0, inStr = false, esc = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
    } else if (ch === '"') inStr = true
    else if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) return text.slice(start, i + 1) }
  }
  return ''
}
function qishuiCover(c) {
  if (!c) return ''
  if (typeof c === 'string') return c.replace(/^http:/, 'https:')
  const base = (c.urls && c.urls[0]) || ''
  if (!c.uri || !base) return ''
  const tpl = c.template_prefix ? '~' + c.template_prefix + '-crop-center:500:500.jpg' : ''
  return (base + c.uri + tpl).replace(/^http:/, 'https:')
}
function extractQishuiId(text) {
  const t = String(text || '')
  let m = t.match(/[?&]playlist_id=(\d+)/) || t.match(/"playlist_id"\s*:\s*"?(\d+)/)
  if (m) return m[1]
  const k = t.match(/_ROUTER_DATA\s*=\s*/)
  if (k) {
    try {
      const d = JSON.parse(extractBalancedJson(t, k.index + k[0].length))
      const pp = d && d.loaderData && d.loaderData.playlist_page
      const pid = pp && pp.playlistInfo && pp.playlistInfo.id
      if (pid) return String(pid)
    } catch (e) { /* 忽略 */ }
  }
  return ''
}
async function qishuiPlaylist(id, url) {
  const cleanUrl = url ? String(url).replace(/&amp;/g, '&') : ''
  let pageUrl = ''
  if (cleanUrl && /[?&]playlist_id=\d+/.test(cleanUrl)) pageUrl = cleanUrl
  else if (id) pageUrl = `https://music.douyin.com/qishui/share/playlist?playlist_id=${encodeURIComponent(id)}`
  else if (cleanUrl && /^https?:\/\//i.test(cleanUrl)) pageUrl = cleanUrl
  else throw new Error('缺少汽水歌单ID')
  const fetchPage = async (u) => {
    let cur = u
    for (let i = 0; i < 4; i++) {
      const r = await fetchText(cur, { mobile: true, timeout: 15000, headers: { 'Referer': 'https://music.douyin.com/' } })
      if (r.status >= 300 && r.status < 400) {
        let loc = ''
        try { loc = r.headers && typeof r.headers.get === 'function' ? (r.headers.get('location') || '') : '' } catch (e) {}
        if (loc) { try { cur = new URL(loc, cur).toString(); continue } catch (e) {} }
      }
      return r.text()
    }
    return ''
  }
  let html = await fetchPage(pageUrl)
  // 拿到的若是短链跳转页 / 无 SSR 数据，尝试提取 playlist_id 后请求正式分享页
  if (!/_ROUTER_DATA\s*=/.test(html)) {
    const pid = extractQishuiId(html) || id
    if (!pid) throw new Error('汽水歌单链接解析失败（未获取到歌单ID），请重新从汽水音乐分享歌单链接')
    const rush = `https://music.douyin.com/qishui/share/playlist?playlist_id=${encodeURIComponent(pid)}`
    if (rush !== pageUrl) html = await fetchPage(rush)
  }
  const key = html.match(/_ROUTER_DATA\s*=\s*/)
  if (!key) throw new Error('汽水歌单页面无法解析（未找到歌单数据），请确认链接是公开歌单分享链接')
  const jsonText = extractBalancedJson(html, key.index + key[0].length)
  let d
  try { d = JSON.parse(jsonText) } catch (e) { throw new Error('汽水歌单数据解析失败') }
  const pp = d && d.loaderData && d.loaderData.playlist_page
  if (!pp) throw new Error('汽水歌单页面未返回歌单数据，可能歌单已删除或未公开')
  const info = pp.playlistInfo || {}
  const owner = info.owner || {}
  const plCover = qishuiCover(info.url_cover)
  const songs = []
  for (const m of (pp.medias || [])) {
    const en = (m && m.entity) || {}
    let s = null
    if (m.type === 'track' && en.track) {
      const t = en.track
      s = {
        id: String(t.id || ''), name: String(t.name || '').trim(),
        artists: (t.artists || []).map(a => a.name).filter(Boolean).join('/'),
        album: (t.album && t.album.name) || '',
        duration: Math.round((t.duration || 0) / 1000),
        pic: qishuiCover(t.album && t.album.url_cover) || plCover
      }
    } else if (m.type === 'video' && en.video) {
      const v = en.video
      s = {
        id: String(v.video_id || v.id || m.id || ''), name: String(v.title || '').trim(),
        artists: (v.artists || []).map(a => a.name).filter(Boolean).join('/'),
        album: '',
        duration: Math.round((v.duration || 0) / 1000),
        pic: qishuiCover(v.cover_url) || qishuiCover(v.share_cover_url) || (typeof v.image_url === 'string' ? v.image_url : '') || plCover
      }
    }
    if (s && s.name && !isJunkSong(s) && !(s.duration > 0 && s.duration < 45)) { s.platform = 'qishui'; songs.push(s) }
  }
  if (!songs.length) throw new Error('汽水歌单为空或页面结构已变化')
  return {
    platform: 'qishui', id: String(info.id || id || ''), name: info.title || '汽水歌单',
    creator: owner.nickname || '', cover: plCover || songs[0].pic || '',
    description: '', total: info.count_tracks || songs.length, songs
  }
}

// ---------------- 播放链接解析（内置源，迁移自落雪音源） ----------------
const KUWO_BR = { '128k': 7, '192k': 5, '320k': 3, flac: 1 }
const cache = new Map()
const CACHE_TTL = 6 * 3600e3
function cacheGet(k) { const e = cache.get(k); if (!e) return null; if (Date.now() - e.t > CACHE_TTL) { cache.delete(k); return null } return e.v }
function cacheSet(k, v) { cache.set(k, { v, t: Date.now() }); if (cache.size > 800) cache.delete(cache.keys().next().value) }

function normKw(s) { return String(s || '').replace(/\([^)]*\)|（[^）]*）/g, '').replace(/\s+/g, '').replace(/[^\w\u4e00-\u9fa5]/g, '').toLowerCase() }
function titleMatch(a, b) { const x = normKw(a), y = normKw(b); return !x || !y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0 }
function decodeEnt(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\\+u0026/g, '&')
    .replace(/&#(\d+);/g, (m, n) => { try { return String.fromCharCode(Number(n)) } catch (e) { return m } })
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}
function artistMatch(target, item) {
  const x = normKw(target).replace(/_/g, '')
  const y = normKw(item).replace(/_/g, '')
  if (!x || !y) return true
  return x === y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0
}
// 识别试听/铃声片段：短于 45 秒，或明显短于原曲时长（<55%）
function isPreviewDuration(dur, expected) {
  const d = Number(dur) || 0, e = Number(expected) || 0
  if (!d) return false
  if (d < 45) return true
  if (e >= 90 && d < e * 0.55) return true
  return false
}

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
      let apiSinger = d && d.data && d.data.singer
      let apiTime = d && d.data && d.data.time
      if (!url && d && d.message) {
        const um = String(d.message).match(/音乐链接[：:](\S+)/); if (um) url = um[1]
        const sm = String(d.message).match(/歌名[：:]([^\n]+)/); if (sm) apiSong = sm[1].trim()
        const gm = String(d.message).match(/歌手[：:]([^\n]+)/); if (gm) apiSinger = gm[1].trim()
      }
      if (!url) throw new Error('无链接')
      if (kw.indexOf(' ') > 0 && !titleMatch(apiSong, song.name)) throw new Error('歌曲不匹配')
      if (apiSinger && !artistMatch(song.artists, apiSinger)) throw new Error('歌手不匹配')
      if (isPreviewDuration(apiTime, song.duration)) throw new Error('返回试听片段')
      if (isJunkSong({ name: apiSong || song.name, artists: apiSinger || song.artists, album: '' })) throw new Error('非原曲')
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
    items = (d.abslist || []).map(it => ({
      rid: String(it.MP3RID || '').replace(/MP3_/, ''),
      name: decodeEnt(it.NAME || ''),
      singer: decodeEnt(it.ARTIST || ''),
      album: decodeEnt(it.ALBUM || ''),
      duration: Number(it.DURATION) || 0,
      format: String(it.FORMAT || '')
    })).filter(x => x.rid)
  } catch (e) {
    const re = /MP3RID['":]+MP3_?(\d+)/g; let m
    while ((m = re.exec(raw.text()))) items.push({ rid: m[1], name: '', singer: '', album: '', duration: 0, format: '' })
  }
  if (!items.length) throw new Error('酷我搜索无结果')
  const target = normKw(song.name)
  const exact = (x) => !!target && normKw(x.name) === target
  const contains = (x) => { const n = normKw(x.name); return !!target && !!n && (n.indexOf(target) >= 0 || target.indexOf(n) >= 0) }
  // 过滤试听片段、伴奏/翻唱/铃声等；优先同歌名+同歌手+时长接近原曲的完整版本
  const valid = items.filter(x => !isJunkSong({ name: x.name, artists: x.singer, album: x.album }) && !isPreviewDuration(x.duration, song.duration))
  const strong = valid.filter(x => exact(x) && artistMatch(song.artists, x.singer))
  const weak = valid.filter(x => exact(x) || contains(x))
  const pool = strong.length ? strong : (weak.length ? weak : valid)
  if (!pool.length) throw new Error('酷我搜索无可用原曲')
  pool.sort((a, b) => {
    const ea = exact(a) ? 0 : 1, eb = exact(b) ? 0 : 1
    if (ea !== eb) return ea - eb
    const aa = artistMatch(song.artists, a.singer) ? 0 : 1, ab = artistMatch(song.artists, b.singer) ? 0 : 1
    if (aa !== ab) return aa - ab
    if (song.duration && a.duration && b.duration) {
      const da = Math.abs(a.duration - song.duration), db = Math.abs(b.duration - song.duration)
      if (da !== db) return da - db
    }
    return (b.duration || 0) - (a.duration || 0)
  })
  const pick = pool[0]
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

async function callCustomSources(song, quality, platform, exclude) {
  const results = []
  for (const s of sourceStore.values()) {
    if (s.enabled === false || !s.handler) continue
    if (exclude && exclude.has('自定义源·' + s.name)) continue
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
// excludeList: 已失败/卡顿的音源名称列表，用于「换源重试」（跳过这些源，尝试下一个）
async function resolveUrl(song, quality, platform, forceRefresh, excludeList) {
  const exclude = new Set((excludeList || []).map(x => String(x || '').trim()).filter(Boolean))
  const ck = [song.id, song.name, song.artists, quality].join('|')
  if (!forceRefresh) {
    const hit = cacheGet(ck)
    if (hit && hit.url && !exclude.has(hit.source)) return hit
  }
  const q = String(quality || 'flac').toLowerCase()
  const qLevels = q === '128k' ? ['128k'] : ['flac', '320k', '128k']

  for (const level of qLevels) {
    const chain = []
    if (level === 'flac' || level === '320k') chain.push(() => suyinKuwo(song, level))
    else {
      if (platform === 'wy') chain.push(() => suyin163(song))
      chain.push(() => kuwoOfficial(song))
      chain.push(() => suyinKuwo(song, '128k'))
    }
    for (const fn of chain) {
      try {
        const r = await fn()
        if (r && r.url) {
          if (exclude.has(r.source)) continue
          cacheSet(ck, r); return r
        }
      } catch (e) { /* 下一个源 */ }
    }
  }
  // 内置源全部失败 / 被排除 → 自定义源兜底
  const custom = await callCustomSources(song, q, platform, exclude)
  if (custom) { cacheSet(ck, custom); return custom }
  throw new Error('没有可用的音源（已尝试全部音源）')
}

// ---------------- 路由 ----------------
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, '')
  const u = new URL(req.url, 'http://localhost')
  const p = u.pathname
  const q = u.searchParams

  try {
    if (p === '/api/health') return ok(res, { status: 'ok', version: '2.4.3', time: Date.now(), customSources: sourceStore.size })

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
      const type = q.get('type') || 'song'
      if (type === 'playlist') return ok(res, await wyPlaylistSearch(keyword, q.get('limit')))
      const source = q.get('source') || 'all'
      if (source === 'wy') return ok(res, await wySearch(keyword, q.get('limit')))
      if (source === 'kw') return ok(res, await kwSearch(keyword, q.get('limit')))
      return ok(res, await allSearch(keyword, q.get('limit')))
    }

    if (p === '/api/toplist') return ok(res, await wyToplist())
    if (p === '/api/categories') return ok(res, PLAYLIST_CATS)
    if (p === '/api/playlists') return ok(res, await wyPlaylists(q.get('cat'), q.get('order'), q.get('limit'), q.get('offset')))

    if (p === '/api/url') {
      const song = { id: q.get('id') || '', name: q.get('name') || '', artists: q.get('artists') || q.get('artist') || '', album: q.get('album') || '', duration: Number(q.get('duration')) || 0 }
      if (!song.name) throw new Error('缺少歌曲名')
      const ex = String(q.get('exclude') || '').split(',').map(s => s.trim()).filter(Boolean)
      return ok(res, await resolveUrl(song, q.get('quality') || 'flac', q.get('platform') || 'wy', q.get('refresh') === '1', ex))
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
