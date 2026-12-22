/* 星河音乐 · 内嵌解析引擎（安卓 / WebView 端）
 * 与 server/index.js 的 /api/* 协议完全一致，但直接运行在页面内，不需要本地服务器。
 * - Android（Capacitor）：capacitor.config.json 已启用 CapacitorHttp，window.fetch 走原生 HTTP，绕过跨域。
 * - 桌面端（Electron）仍然使用 Node 代理服务，不会调用本文件。
 * - 可在 Node 中 require 后通过 globalThis.XingheEmbedded.call(path, params) 直接测试。
 */
(function (global) {
  'use strict'

  const VERSION = '2.2.0'
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
  const UA_MOBILE = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36'

  function ok(data) { return { code: 0, data } }
  function fail(msg) { return { code: -1, message: String(msg) } }

  // ---------------- 网络工具（使用全局 fetch；Android 上被 CapacitorHttp 接管） ----------------
  async function fetchText(url, opts) {
    opts = opts || {}
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
    let timer = null
    if (ctrl) timer = setTimeout(() => { try { ctrl.abort() } catch (e) {} }, opts.timeout || 12000)
    try {
      const r = await fetch(url, {
        method: opts.method || 'GET',
        headers: Object.assign({ 'User-Agent': opts.mobile ? UA_MOBILE : UA }, opts.headers || {}),
        body: opts.body,
        redirect: 'follow',
        signal: ctrl ? ctrl.signal : undefined
      })
      // 优先 text()：在 CapacitorHttp patch 的 fetch 下兼容性最好
      let text = ''
      try { text = await r.text() } catch (e) { text = '' }
      if (!text) {
        try {
          const ab = await r.arrayBuffer()
          text = new TextDecoder('utf-8').decode(ab)
        } catch (e) { /* 空响应 */ }
      }
      return {
        status: r.status,
        headers: r.headers || { get: function () { return null } },
        url: r.url || url,
        text: () => text,
        buffer: () => (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text) : new Uint8Array())
      }
    } finally { if (timer) clearTimeout(timer) }
  }
  async function fetchJson(url, opts) {
    const r = await fetchText(url, opts)
    const t = r.text()
    try { return JSON.parse(t) } catch (e) { throw new Error('响应非JSON: ' + t.slice(0, 80)) }
  }

  // ---------------- 歌单分享链接解析 ----------------
  async function parseShare(raw) {
    const text = String(raw || '').trim()
    const m = text.match(/https?:\/\/[^\s，,）)】]+/i)
    if (!m) throw new Error('未找到链接')
    const url = m[0]
    let finalUrl = url
    let bodyText = ''
    try {
      const r = await fetchText(url, { mobile: true, timeout: 10000 })
      finalUrl = r.url || url
      try { bodyText = r.text() || '' } catch (e) {}
    } catch (e) { /* 跟随失败则用原链接继续解析 */ }

    const isWy = /music\.163\.com/.test(finalUrl) || /163cn\.tv/.test(url)
    // 网易：playlist?id= 或 /playlist/{id}
    let mm = finalUrl.match(/[?&]id=(\d+)/) || finalUrl.match(/music\.163\.com\/(?:m\/)?playlist\/(\d+)/)
    if (!mm && isWy && bodyText) {
      mm = bodyText.match(/playlist[^"'<>\s]{0,90}[?&]id=(\d+)/) ||
        bodyText.match(/music\.163\.com\/(?:m\/)?playlist\/(\d+)/) ||
        bodyText.match(/[?&]id=(\d{6,})/)
    }
    if (mm && isWy) return { platform: 'wy', id: mm[1], url: finalUrl }

    // QQ：/playlist/{id} 或 disstid=
    mm = finalUrl.match(/[?&](?:disstid|id)=(\d+)/) || finalUrl.match(/y\.qq\.com\/[^/]*playlist\/(\d+)/)
    if (mm && /qq\.com/.test(finalUrl)) return { platform: 'qq', id: mm[1], url: finalUrl }
    // 喜马拉雅：/album/{id} 或 albumId=
    mm = finalUrl.match(/\/album\/(\d+)/) || finalUrl.match(/[?&]albumId=(\d+)/)
    if (mm && /ximalaya\.com/i.test(finalUrl)) return { platform: 'ximalaya', id: mm[1], url: finalUrl }
    // 汽水音乐（抖音系）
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

  // ---------------- 网易 API ----------------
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
          const dt = await fetchJson(`https://music.163.com/api/song/detail?ids=${encodeURIComponent(JSON.stringify(batch))}`, {
            headers: { 'Referer': 'https://music.163.com/' }
          })
          if (dt.songs && dt.songs.length) all.push(...dt.songs)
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
  function normKw(s) { return String(s || '').replace(/\([^)]*\)|（[^）]*）/g, '').replace(/\s+/g, '').replace(/[^\w\u4e00-\u9fa5]/g, '').toLowerCase() }
  function titleMatch(a, b) { const x = normKw(a), y = normKw(b); return !x || !y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0 }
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

  // ---------------- 酷我搜索 ----------------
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

  // ---------------- QQ / 喜马拉雅 / 汽水 歌单 ----------------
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
    throw new Error('QQ音乐歌单接口当前不可用（官方接口已限制）。可尝试在QQ音乐客户端打开歌单→分享→复制链接；或用网易/喜马拉雅歌单。')
  }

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

  async function qishuiPlaylist() {
    throw new Error('汽水音乐歌单暂无公开解析接口。建议：在汽水/抖音中打开歌单→分享→用网易云或QQ音乐打开同名单曲；或直接粘贴网易云歌单链接。')
  }

  // ---------------- 播放链接解析（内置源） ----------------
  const KUWO_BR = { '128k': 7, '192k': 5, '320k': 3, flac: 1 }
  const cache = new Map()
  const CACHE_TTL = 6 * 3600e3
  function cacheGet(k) { const e = cache.get(k); if (!e) return null; if (Date.now() - e.t > CACHE_TTL) { cache.delete(k); return null } return e.v }
  function cacheSet(k, v) { cache.set(k, { v, t: Date.now() }); if (cache.size > 800) cache.delete(cache.keys().next().value) }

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

  // ---------------- 自定义音源（落雪协议，页面内执行） ----------------
  const sourceStore = new Map()
  const SOURCES_KEY = 'xinghe_embedded_sources'

  function lxRequest(url, options, cb) {
    if (typeof options === 'function') { cb = options; options = {} }
    const o = options || {}
    fetchText(url, {
      method: o.method || (o.body ? 'POST' : 'GET'),
      headers: o.headers || {},
      body: typeof o.body === 'string' ? o.body : (o.body ? JSON.stringify(o.body) : undefined),
      timeout: o.timeout || 10000
    }).then(r => cb(null, { statusCode: r.status, headers: r.headers, body: r.text() }))
      .catch(e => cb(e))
  }

  function loadSourceCode(id, code, label) {
    const handlers = {}
    let inited = null
    const lx = {
      EVENT_NAMES: { request: 'request', inited: 'inited' },
      request: lxRequest,
      on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn) },
      send(ev, payload) { if (ev === 'inited') inited = payload },
      utils: {}, env: {}, version: '1.0.0'
    }
    const hadLx = ('lx' in global)
    const prevLx = global.lx
    global.lx = lx
    try {
      // 落雪音源脚本通常从 globalThis.lx 解构 on/send/request
      const runner = new Function('lx', code)
      runner.call(global, lx)
    } catch (e) {
      console.error('[星河内嵌] 自定义音源执行失败', e)
      try { if (hadLx) global.lx = prevLx; else delete global.lx } catch (e2) {}
      throw new Error('音源脚本执行失败: ' + (e && e.message ? e.message : e))
    }
    // 保留 lx 全局引用，兼容在异步回调中访问 globalThis.lx 的脚本
    const rec = {
      id, code, label: label || id, lx,
      name: (inited && inited.name) || label || id,
      version: (inited && inited.version) || '',
      platforms: (inited && inited.sources && Object.keys(inited.sources)) || [],
      handler: (handlers.request || [])[0] || null,
      enabled: true
    }
    sourceStore.set(id, rec)
    return rec
  }

  function loadPersistedSources() {
    try {
      const raw = global.localStorage && global.localStorage.getItem(SOURCES_KEY)
      if (!raw) return
      const arr = JSON.parse(raw)
      arr.forEach(s => {
        try { const r = loadSourceCode(s.id, s.code, s.label); r.enabled = s.enabled !== false }
        catch (e) { /* 忽略损坏的音源 */ }
      })
    } catch (e) { /* localStorage 不可用 */ }
  }
  function persistSources() {
    try {
      if (!global.localStorage) return
      const arr = [...sourceStore.values()].map(s => ({ id: s.id, code: s.code, label: s.label, enabled: s.enabled !== false }))
      global.localStorage.setItem(SOURCES_KEY, JSON.stringify(arr))
    } catch (e) { /* 忽略存储失败 */ }
  }

  async function callCustomSources(song, quality, platform) {
    const results = []
    for (const s of sourceStore.values()) {
      if (s.enabled === false || !s.handler) continue
      const info = { musicInfo: { id: song.id, name: song.name, artists: song.artists, album: song.album, duration: song.duration }, type: quality }
      results.push(
        Promise.race([
          Promise.resolve().then(() => { if (s.lx) global.lx = s.lx; return s.handler({ action: 'musicUrl', source: platform, info }) })
            .then(v => ({ v, name: s.name })).catch(() => null),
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
    const custom = await callCustomSources(song, q, platform)
    if (custom) { cacheSet(ck, custom); return custom }
    throw new Error('所有音源均失败')
  }

  // ---------------- 路由 ----------------
  const routes = {
    '/api/health': async () => ok({ status: 'ok', version: VERSION, time: Date.now(), customSources: sourceStore.size, embedded: true }),
    '/api/share': async (p) => ok(await parseShare(p.url || p.text)),
    '/api/playlist': async (p) => {
      let platform = p.platform, id = p.id
      if (!platform || !id) {
        const info = await parseShare(p.url || p.text)
        platform = info.platform; id = info.id
      }
      let data
      if (platform === 'wy') data = await wyPlaylist(id)
      else if (platform === 'qq') data = await qqPlaylist(id)
      else if (platform === 'ximalaya') data = await ximalayaPlaylist(id)
      else if (platform === 'qishui') data = await qishuiPlaylist(id, p.url)
      else throw new Error('暂不支持的歌单平台: ' + platform)
      return ok(data)
    },
    '/api/search': async (p) => {
      const keyword = p.q || p.keyword
      if (!keyword) throw new Error('缺少搜索关键词')
      const source = p.source || 'wy'
      return ok(source === 'kw' ? await kwSearch(keyword, p.limit) : await wySearch(keyword, p.limit))
    },
    '/api/toplist': async () => ok(await wyToplist()),
    '/api/categories': async () => ok(PLAYLIST_CATS),
    '/api/playlists': async (p) => ok(await wyPlaylists(p.cat, p.order, p.limit, p.offset)),
    '/api/url': async (p) => {
      const song = { id: p.id || '', name: p.name || '', artists: p.artists || p.artist || '', album: p.album || '' }
      if (!song.name) throw new Error('缺少歌曲名')
      return ok(await resolveUrl(song, p.quality || 'flac', p.platform || 'wy', p.refresh === '1'))
    },
    '/api/lyric': async (p) => {
      const song = { id: p.id || '', name: p.name || '', artists: p.artists || p.artist || '', platform: p.platform || 'wy' }
      if (!song.name && !song.id) throw new Error('缺少歌曲信息')
      return ok(await getLyric(song))
    },
    '/api/source/fetch': async (p) => {
      const target = p.url
      if (!target || !/^https?:\/\//i.test(target)) throw new Error('非法URL')
      const r = await fetchText(target, { timeout: 15000 })
      return ok({ code: r.status, url: r.url, text: r.text() })
    },
    '/api/source/list': async () => ok([...sourceStore.values()].map(s => ({ id: s.id, name: s.name, version: s.version, platforms: s.platforms, enabled: s.enabled !== false }))),
    '/api/source/register': async (p) => {
      if (!p.code || !String(p.code).trim()) throw new Error('音源代码为空')
      const id = String(p.id || ('custom_' + Date.now()))
      const rec = loadSourceCode(id, p.code, p.label || p.name || id)
      rec.enabled = p.enabled !== false
      persistSources()
      return ok({ id: rec.id, name: rec.name, version: rec.version, platforms: rec.platforms, enabled: rec.enabled })
    },
    '/api/source/toggle': async (p) => {
      const rec = sourceStore.get(String(p.id))
      if (!rec) throw new Error('音源不存在')
      rec.enabled = p.enabled !== false
      persistSources()
      return ok({ id: rec.id, enabled: rec.enabled })
    },
    '/api/source/remove': async (p) => {
      sourceStore.delete(String(p.id)); persistSources()
      return ok({ removed: true })
    }
  }

  async function call(path, params) {
    const fn = routes[path]
    if (!fn) return fail('未知接口: ' + path)
    try { return await fn(params || {}) } catch (e) { return fail(e && e.message ? e.message : String(e)) }
  }
  function has(path) { return typeof routes[path] === 'function' }

  // 启动时恢复已保存的自定义音源
  try { loadPersistedSources() } catch (e) {}

  global.XingheEmbedded = { call, has, version: VERSION }
})(typeof window !== 'undefined' ? window : globalThis)
