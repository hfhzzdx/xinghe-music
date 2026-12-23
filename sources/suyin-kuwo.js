/*!
 * @name 溯音酷我
 * @description 溯音酷我音乐源：酷我搜索接口解析，严格校验歌名 / 歌手 / 时长，支持 128K、192K、320K、FLAC；全平台列表均可按歌名+歌手匹配
 * @version 1.0.0
 * @author 星河音乐
 * @homepage https://github.com/hfhzzdx/xinghe-music
 */
(function () {
  'use strict'
  var lx = typeof globalThis !== 'undefined' ? globalThis.lx : null
  if (!lx) return
  var EVENT_NAMES = lx.EVENT_NAMES || { request: 'request', inited: 'inited' }
  var API = 'https://oiapi.net/api/Kuwo'
  var BR = { '128k': 7, '192k': 5, '320k': 3, 'flac': 1, 'flac24bit': 1, 'hires': 1, 'ape': 1, 'wav': 1 }
  var QUALITYS = ['128k', '192k', '320k', 'flac', 'flac24bit']
  var cache = {}
  var cacheCount = 0

  function getJson(url) {
    return new Promise(function (resolve, reject) {
      var done = false
      var timer = setTimeout(function () {
        if (done) return
        done = true
        reject(new Error('请求超时'))
      }, 9000)
      function finish(err, data) {
        if (done) return
        done = true
        clearTimeout(timer)
        if (err) reject(err)
        else resolve(data)
      }
      try {
        lx.request(url, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)' } }, function (err, resp) {
          if (err) return finish(err instanceof Error ? err : new Error(String((err && err.message) || err || '网络错误')))
          if (!resp) return finish(new Error('空响应'))
          if (resp.statusCode && resp.statusCode >= 400) return finish(new Error('HTTP ' + resp.statusCode))
          var body = resp.body
          if (body && typeof body !== 'string') {
            if (typeof body === 'object') return finish(null, body)
            try { body = String(body) } catch (e) { return finish(new Error('响应格式异常')) }
          }
          try { finish(null, JSON.parse(String(body || ''))) } catch (e) { finish(new Error('响应解析失败')) }
        })
      } catch (e) {
        finish(e)
      }
    })
  }

  function norm(s) {
    return String(s || '')
      .replace(/\([^)]*\)|（[^）]*）/g, '')
      .replace(/\s+/g, '')
      .replace(/[^\p{L}\p{N}]/gu, '')
      .toLowerCase()
  }
  function titleMatch(a, b) {
    var x = norm(a), y = norm(b)
    if (!x || !y) return true
    return x === y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0
  }
  function artistParts(s) {
    return String(s || '').toLowerCase().split(/[\/,&、;；]+/).map(norm).filter(Boolean)
  }
  function artistMatch(a, b) {
    var x = artistParts(a), y = artistParts(b)
    if (!x.length || !y.length) return true
    for (var i = 0; i < x.length; i++) {
      for (var j = 0; j < y.length; j++) {
        var p = x[i], q = y[j]
        if (p === q || p.indexOf(q) >= 0 || q.indexOf(p) >= 0) return true
      }
    }
    return false
  }
  function pickLink(d) {
    var data = d && d.data
    if (!data) return { err: (d && d.message) ? String(d.message).slice(0, 80) : '无结果' }
    var link = data.url || ''
    if (!link && d.message) {
      var m = String(d.message).match(/音乐链接[：:]\s*(\S+)/)
      if (m) link = m[1]
    }
    if (!link || !/^https?:\/\//i.test(link)) return { err: '无播放链接' }
    return { data: data, link: link.replace(/&amp;/g, '&') }
  }

  function resolveMusicUrl(req) {
    return new Promise(function (resolve, reject) {
      Promise.resolve().then(function () {
        if (!req || req.action !== 'musicUrl') throw new Error('不支持的操作')
        var info = req.info || {}
        var type = String(info.type || '128k').toLowerCase()
        if (!BR[type]) type = '128k'
        var mi = info.musicInfo || {}
        var name = mi.name || mi.songName || mi.title || ''
        var singer = mi.singer || mi.artist || (Array.isArray(mi.artists) ? mi.artists.join(' ') : '') || ''
        var dur = Number(mi.interval || mi.duration || 0)
        if (dur > 10000) dur = dur / 1000
        if (!name) throw new Error('缺少歌曲名')
        var key = name + '|' + singer + '|' + type
        if (cache[key]) return cache[key]
        var simple = String(name).replace(/\([^)]*\)|（[^）]*）/g, '').trim()
        var queries = []
        if (singer) queries.push(name + ' ' + singer)
        queries.push(name)
        if (simple && simple !== name) queries.push(simple + (singer ? ' ' + singer : ''))
        var lastErr = null
        var chain = Promise.reject(new Error('init'))
        queries.forEach(function (kw) {
          chain = chain.catch(function () {
            var url = API + '?msg=' + encodeURIComponent(kw) + '&n=1&br=' + BR[type]
            return getJson(url).then(function (d) {
              var picked = pickLink(d)
              if (picked.err) throw new Error(picked.err)
              var data = picked.data
              if (data.song && !titleMatch(data.song, name)) throw new Error('歌曲不匹配')
              if (data.singer && singer && !artistMatch(data.singer, singer)) throw new Error('歌手不匹配')
              var t = Number(data.time || 0)
              if (dur > 0 && t > 0 && Math.abs(t - dur) > 15) throw new Error('时长不匹配')
              if (cacheCount > 200) { cache = {}; cacheCount = 0 }
              cache[key] = picked.link
              cacheCount++
              return picked.link
            })
          })
        })
        return chain
      }).then(resolve, reject)
    })
  }

  lx.on(EVENT_NAMES.request, function (req) {
    if (!req || req.action !== 'musicUrl') return Promise.reject(new Error('不支持的操作'))
    return resolveMusicUrl(req)
  })

  var sources = {}
  ;['kw', 'wy', 'tx', 'kg', 'mg'].forEach(function (k) {
    sources[k] = { name: '溯音酷我', type: 'music', actions: ['musicUrl'], qualitys: QUALITYS.slice() }
  })
  lx.send(EVENT_NAMES.inited, { status: true, openDevTools: false, sources: sources })
})()
