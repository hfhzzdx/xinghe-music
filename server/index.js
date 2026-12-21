/**
 * 星河音乐 · 轻量代理服务
 * 零第三方依赖，仅用 Node 22 内置模块（http / fetch / crypto）。
 * 职责：绕过 CORS、封装各平台歌单/搜索 API、解析真实播放链接。
 *
 * 启动：node server/index.js [port]   默认 8765
 */
'use strict'

const http = require('http')
const fs = require('fs')
const path = require('path')

const PORT = Number(process.argv[2] || process.env.XINGHE_PORT || 8765)
const HOST = process.env.XINGHE_HOST || '0.0.0.0'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const UA_MOBILE = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36'

// ---------------- 工具 ----------------
function send(res, code, data, type) {
  res.writeHead(code, {
    'Content-Type': (type || 'application/json') + '; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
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
  // 先抽出第一个 URL（兼容「分享xxx: https://... (来自@xxx)」）
  const m = text.match(/https?:\/\/[^\s，,）)】]+/i)
  if (!m) throw new Error('未找到链接')
  let url = m[0]

  // 短链：163cn.tv / music.163.com/dj 等，跟随重定向拿最终 id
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
  if (mm) return { platform: 'qq', id: mm[1], url: finalUrl }
  // 酷狗 / 酷我
  mm = finalUrl.match(/[?&]id=(\d+)/)
  if (/kugou\.com/.test(finalUrl)) return { platform: 'kg', id: mm ? mm[1] : '', url: finalUrl }
  if (/kuwo\.cn/.test(finalUrl)) return { platform: 'kw', id: mm ? mm[1] : '', url: finalUrl }
  throw new Error('无法识别的歌单链接: ' + finalUrl)
}

// ---------------- 平台 API ----------------
// 网易歌单详情（v6，实测 2026-12 可用）
async function wyPlaylist(id) {
  const d = await fetchJson(`https://music.163.com/api/v6/playlist/detail?id=${id}`, {
    headers: { 'Referer': 'https://music.163.com/' }
  })
  if (d.code !== 200 || !d.playlist) throw new Error('网易歌单获取失败: ' + (d.message || d.code))
  const pl = d.playlist
  let tracks = pl.tracks || []
  // v6 详情只返回部分曲目(通常6首)，用 trackIds + /api/song/detail 分批补全全部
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
    platform: 'wy',
    id: pl.id,
    name: pl.name,
    creator: (pl.creator || {}).nickname || '',
    cover: (pl.coverImgUrl || pl.cover || '').replace(/^http:/, 'https:'),
    description: pl.description || '',
    total: pl.trackCount || tracks.length,
    songs: tracks.map(t => ({
      id: String(t.id),
      name: t.name,
      artists: (t.artists || t.ar || []).map(a => a.name).join('/'),
      album: (t.album || t.al).name || '',
      duration: Math.floor((t.duration || t.dt || 0) / 1000),
      pic: (t.album && t.album.picUrl || '').replace(/^http:/, 'https:')
    }))
  }
}

// 网易搜索（实测可用）
async function wySearch(keyword, limit) {
  limit = Math.min(Number(limit) || 20, 50)
  const url = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(keyword)}&type=1&offset=0&total=true&limit=${limit}`
  const d = await fetchJson(url, { headers: { 'Referer': 'https://music.163.com/' } })
  const songs = ((d.result || {}).songs || []).map(t => ({
    id: String(t.id),
    name: t.name,
    artists: (t.artists || []).map(a => a.name).join('/'),
    album: (t.album || {}).name || '',
    duration: Math.floor((t.duration || 0) / 1000),
    pic: (t.album && t.album.picUrl || '').replace(/^http:/, 'https:')
  }))
  return { platform: 'wy', keyword, songs }
}

// 网易排行榜列表（实测可用）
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

// 歌单分类标签（落雪"默认/最新/最热"+标签筛选的数据来源）
const PLAYLIST_CATS = {
  '热门标签': ['短视频', '经典', '情歌', '伤感', '怀旧', '古风', '网络', '轻音乐'],
  '专区': ['经典老歌专区', '网红专区', 'DJ专区', '轻音乐专区', '国风专区', '影视专区', '铃声专区', '动漫专区', 'K歌专区', '小说专区'],
  '主题': ['短视频', '经典', '情歌', 'BGM', '演唱会', '游戏', '怀旧', '合唱', '网络', '儿童', 'ACG', '影视', '春节', '翻唱', '轻音助眠'],
  '心情': ['伤感', '解压', '励志', '开心', '甜蜜', '兴奋', '安静', '思念']
}
const CAT_ALIAS = { '经典老歌专区': '经典', '网红专区': '网红', 'DJ专区': 'DJ', '轻音乐专区': '轻音乐', '国风专区': '国风', '影视专区': '影视', '铃声专区': '铃声', '动漫专区': '动漫', 'K歌专区': 'K歌', '小说专区': '小说', '轻音助眠': '轻音乐' }

// 歌单广场：按分类/排序拉取歌单卡片
async function wyPlaylists(cat, order, limit, offset) {
  cat = cat || '全部'
  if (CAT_ALIAS[cat]) cat = CAT_ALIAS[cat]
  order = order || 'hot'
  const url = `https://music.163.com/api/playlist/list?cat=${encodeURIComponent(cat)}&order=${order}&limit=${Math.min(Number(limit) || 30, 50)}&offset=${Number(offset) || 0}`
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

// 酷我搜索（作为第二音源，落雪式多音源标签）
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
  // message 文本里可能含多首，尝试解析
  const msg = String(d.message || '')
  const re = /歌名：([^\n]+)\n歌手：([^\n]+)/g
  let m
  while ((m = re.exec(msg))) {
    if (!songs.some(s => s.name === m[1].trim())) songs.push({ id: '', name: m[1].trim(), artists: m[2].trim(), platform: 'kw' })
    if (songs.length >= limit) break
  }
  return { platform: 'kw', keyword, songs }
}

// QQ 歌单（尽力解析；QQ 官方接口常变动，返回可读错误）
async function qqPlaylist(id) {
  const endpoints = [
    `https://c.y.qq.com/v8/fcg-bin/fcg_playlist_songlist.fcg?disstid=${id}&type=1&format=json`,
    `https://c.y.qq.com/qqmusic/fcgi-bin/plei_query.fcg?disstid=${id}&format=json`
  ]
  for (const u of endpoints) {
    try {
      const d = await fetchJson(u, { headers: { 'Referer': 'https://y.qq.com/' } })
      if (d.data && Array.isArray(d.data.list)) {
        return {
          platform: 'qq', id, name: d.data.info && d.data.info.disstitle || 'QQ歌单',
          creator: (d.data.info && d.data.info.creator && d.data.info.creator.nick) || '',
          cover: d.data.info && d.data.info.cover || '',
          total: d.data.list.length,
          songs: d.data.list.map(t => ({
            id: String(t.songmid || t.songid), name: t.songname || t.title,
            artists: (t.singer || []).map(s => s.name).join('/'), album: t.albumname || '',
            duration: t.interval || 0, pic: ''
          }))
        }
      }
    } catch (e) { /* 试下一个 */ }
  }
  throw new Error('QQ歌单接口当前不可用，请稍后重试或改用网易歌单')
}

// ---------------- 播放链接解析（迁移自落雪音源） ----------------
const KUWO_BR = { '128k': 7, '192k': 5, '320k': 3, flac: 1 }
const cache = new Map()
const CACHE_TTL = 6 * 3600e3
function cacheGet(k) { const e = cache.get(k); if (!e) return null; if (Date.now() - e.t > CACHE_TTL) { cache.delete(k); return null } return e.v }
function cacheSet(k, v) { cache.set(k, { v, t: Date.now() }); if (cache.size > 800) cache.delete(cache.keys().next().value) }

function normKw(s) { return String(s || '').replace(/\([^)]*\)|（[^）]*）/g, '').replace(/\s+/g, '').replace(/[^\w\u4e00-\u9fa5]/g, '').toLowerCase() }
function titleMatch(a, b) { const x = normKw(a), y = normKw(b); return !x || !y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0 }

// 溯音酷我：全平台兜底，按「歌名 歌手」搜索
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
      if (!url && d && d.message) {
        const um = String(d.message).match(/音乐链接[：:](\S+)/); if (um) url = um[1]
        const sm = String(d.message).match(/歌名[：:]([^\n]+)/); if (sm) apiSong = sm[1].trim()
        const gm = String(d.message).match(/歌手[：:]([^\n]+)/); if (gm) apiSinger = gm[1].trim()
      }
      if (!url) throw new Error('无链接')
      if (kw.indexOf(' ') > 0 && !titleMatch(apiSong, song.name)) throw new Error('歌曲不匹配')
      if (!/^https?:\/\//i.test(url)) throw new Error('非法URL')
      return { url, quality: q, source: '溯音酷我' }
    } catch (e) { last = e }
  }
  throw last || new Error('溯音酷我失败')
}

// 酷我官方：搜索→rid→convert，128k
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

// 溯音163：网易免费歌
async function suyin163(song) {
  if (!/^\d+$/.test(String(song.id))) throw new Error('需要数字ID')
  const d = await fetchJson(`https://oiapi.net/api/Music_163?id=${song.id}`, { timeout: 8000 })
  const items = (d.data && (d.data.items || d.data)) || []
  const first = Array.isArray(items) ? items[0] : null
  if (!first || !first.url) throw new Error('付费歌或无链接')
  return { url: first.url, quality: '128k', source: '溯音163' }
}

// 统一解析：音质降级链 + 多源竞速（顺序兜底）
async function resolveUrl(song, quality, platform) {
  const ck = [song.id, song.name, song.artists, quality].join('|')
  const hit = cacheGet(ck); if (hit) return hit
  const q = String(quality || 'flac').toLowerCase()
  const chain = []
  const qLevels = q === '128k' ? ['128k'] : ['flac', '320k', '128k']

  for (const level of qLevels) {
    // 每个音质级别构建可用源
    if (level === 'flac' || level === '320k') chain.push(() => suyinKuwo(song, level))
    else {
      if (platform === 'wy') chain.push(() => suyin163(song))
      if (platform === 'kw') chain.push(() => kuwoOfficial(song))
      chain.push(() => suyinKuwo(song, '128k'))
    }
    const errors = []
    for (const fn of chain) {
      try {
        const r = await fn()
        if (r && r.url) { cacheSet(ck, r); return r }
      } catch (e) { errors.push(e.message) }
    }
    chain.length = 0
  }
  throw new Error('所有音源均失败')
}

// ---------------- 路由 ----------------
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, '')
  const u = new URL(req.url, 'http://localhost')
  const p = u.pathname
  const q = u.searchParams

  try {
    if (p === '/api/health') return ok(res, { status: 'ok', version: '1.0.0', time: Date.now() })

    if (p === '/api/share') {
      const info = await parseShare(q.get('url') || q.get('text'))
      return ok(res, info)
    }

    if (p === '/api/playlist') {
      let platform = q.get('platform'), id = q.get('id')
      if (!platform || !id) {
        const info = await parseShare(q.get('url') || q.get('text'))
        platform = info.platform; id = info.id
      }
      let data
      if (platform === 'wy') data = await wyPlaylist(id)
      else if (platform === 'qq') data = await qqPlaylist(id)
      else throw new Error('暂不支持的歌单平台: ' + platform)
      return ok(res, data)
    }

    if (p === '/api/search') {
      const keyword = q.get('q') || q.get('keyword')
      if (!keyword) throw new Error('缺少搜索关键词')
      const source = q.get('source') || 'wy'
      const data = source === 'kw' ? await kwSearch(keyword, q.get('limit')) : await wySearch(keyword, q.get('limit'))
      return ok(res, data)
    }

    if (p === '/api/toplist') {
      const data = await wyToplist()
      return ok(res, data)
    }

    if (p === '/api/categories') {
      return ok(res, PLAYLIST_CATS)
    }

    if (p === '/api/playlists') {
      const data = await wyPlaylists(q.get('cat'), q.get('order'), q.get('limit'), q.get('offset'))
      return ok(res, data)
    }

    if (p === '/api/url') {
      const song = {
        id: q.get('id') || '', name: q.get('name') || '',
        artists: q.get('artists') || q.get('artist') || '', album: q.get('album') || ''
      }
      if (!song.name) throw new Error('缺少歌曲名')
      const data = await resolveUrl(song, q.get('quality') || 'flac', q.get('platform') || 'wy')
      return ok(res, data)
    }

    // 图片代理（解决封面跨域）
    if (p === '/api/img') {
      const target = q.get('url')
      if (!target || !/^https?:\/\//i.test(target)) throw new Error('非法图片URL')
      const r = await fetchText(target, { timeout: 10000 })
      const buf = r.buffer()
      res.writeHead(200, {
        'Content-Type': r.headers.get('content-type') || 'image/jpeg',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400'
      })
      return res.end(buf)
    }

    // 下载代理：解析播放链接后回传音频流，触发浏览器另存
    if (p === '/api/download') {
      const song = {
        id: q.get('id') || '', name: q.get('name') || '',
        artists: q.get('artists') || q.get('artist') || '', album: q.get('album') || ''
      }
      if (!song.name) throw new Error('缺少歌曲名')
      const quality = q.get('quality') || '128k'
      const platform = q.get('platform') || 'wy'
      const r = await resolveUrl(song, quality, platform)
      const ar = await fetchText(r.url, { timeout: 30000 })
      const buf = ar.buffer()
      const safe = String(song.name).replace(/[\\/:*?"<>|]/g, '_')
      const ct = ar.headers.get('content-type') || 'audio/mpeg'
      res.writeHead(200, {
        'Content-Type': ct,
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(safe + (quality === 'flac' ? '.flac' : '.mp3')),
        'Content-Length': buf.length
      })
      return res.end(buf)
    }

    // 静态前端（桌面端内置 / 开发预览）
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
    if (p === '/') return send(res, '星河音乐代理服务已启动。前端请使用 web/index.html', 'text/plain')

    fail(res, '未知接口: ' + p, 404)
  } catch (e) {
    fail(res, e.message || String(e))
  }
})

server.listen(PORT, HOST, () => {
  console.log(`星河音乐代理服务已启动: http://${HOST}:${PORT}`)
  console.log(`健康检查: http://127.0.0.1:${PORT}/api/health`)
})
