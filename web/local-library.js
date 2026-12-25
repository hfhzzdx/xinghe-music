/* 星河音乐 · 本地音乐库
 * 扫描终端（电脑 / 手机 / 平板）本地音乐文件并离线播放，不走音源解析、不联网。
 * - 支持 File System Access 的浏览器（桌面 Chrome/Edge 等）：选择文件夹后递归扫描，
 *   目录句柄存入 IndexedDB，下次打开自动重新扫描（需浏览器授权时点一次允许）。
 * - 安卓 App（Capacitor）：由原生插件 XingheLocal 通过 SAF 选择音乐文件夹 / 多选导入音频与 .lrc，
 *   原生递归扫描并持久化目录授权，下次打开自动重扫；音频经本机回环 HTTP 流式播放（支持拖动）。
 * - 不支持的终端（iOS Safari 等）：用文件选择器导入文件夹/文件，本次打开期间可播放。
 * 同目录同名 .lrc 歌词文件会被自动匹配（支持 UTF-8 / GBK 歌词文件）；
 * 兼容旧版安卓下载被系统改名为同名 .txt 的 LRC 歌词（仅内容含时间轴时生效，.lrc 优先）。
 */
(function (global) {
  'use strict'

  var AUDIO_EXTS = ['mp3', 'flac', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'wma', 'aiff', 'aif', 'ape', 'mka']
  var DB_NAME = 'xinghe-local-library'
  var STORE = 'handles'
  var ROOT_KEY = 'rootDir'

  function extOf(name) {
    var m = /\.([a-z0-9]+)$/i.exec(String(name || ''))
    return m ? m[1].toLowerCase() : ''
  }
  function isAudioFile(name) { return AUDIO_EXTS.indexOf(extOf(name)) >= 0 }
  function isLyricFile(name) { return extOf(name) === 'lrc' }
  // 旧版安卓下载把歌词存成了同名 .txt；只有内容像 LRC（含 [mm:ss 时间轴）才算歌词
  function isTxtLyricFile(name) { return extOf(name) === 'txt' }
  function baseName(name) { return String(name || '').replace(/\.[^.]+$/, '') }

  // 文件名解析：「歌手 - 歌名」「01. 歌手 - 歌名」「01 - 歌名」等常见命名
  function parseFileName(fileName) {
    var base = baseName(fileName).trim()
    base = base.replace(/^\d{1,3}\s*[.、)\]]\s*/, '') // 去掉曲目序号 01. / 01、
    var parts = base.split(/\s+-\s+/)
    if (parts.length >= 2 && !/^\d+$/.test(parts[0].trim())) {
      return { artists: parts[0].trim(), name: parts.slice(1).join(' - ').trim() || base }
    }
    if (parts.length >= 2) {
      // 「01 - 歌名」：序号已在上面未去掉（无点号），这里丢掉纯数字段
      return { artists: '', name: parts.slice(1).join(' - ').trim() || base }
    }
    return { artists: '', name: base }
  }

  function parentFolder(relPath) {
    var seg = String(relPath || '').split('/').filter(Boolean)
    return seg.length >= 2 ? seg[seg.length - 2] : ''
  }

  // 生成与在线歌曲同构的歌曲对象（platform='local'），文件句柄/File 本体不放进对象，
  // 由调用方按 localPath 在内存 Map 中保管，避免进入收藏/历史/播放状态持久化时序列化失败。
  function songFromPath(relPath, size, lastModified) {
    var fileName = String(relPath || '').split('/').pop() || ''
    var meta = parseFileName(fileName)
    return {
      id: 'local:' + relPath,
      name: meta.name || fileName,
      artists: meta.artists || '未知歌手',
      album: parentFolder(relPath),
      duration: 0,
      platform: 'local',
      local: true,
      localPath: relPath,
      size: Number(size) || 0,
      lastModified: Number(lastModified) || 0
    }
  }

  function sortSongs(songs) {
    return songs.sort(function (a, b) {
      var ka = (a.artists || '') + '\u0000' + (a.name || '')
      var kb = (b.artists || '') + '\u0000' + (b.name || '')
      return ka.localeCompare(kb, 'zh-Hans-CN')
    })
  }

  // 递归扫描目录句柄。返回 { songs, files: Map<localPath,{handle,lyricHandle}> }
  async function scanDirectoryHandle(dirHandle, onProgress) {
    var songs = []
    var files = new Map()
    var lyrics = new Map() // 目录+主文件名 -> .lrc 歌词句柄
    var txtLyrics = new Map() // 目录+主文件名 -> 同名 .txt 歌词句柄（兼容旧版被改名的歌词）
    var scanned = 0

    async function walk(handle, prefix) {
      for await (var entry of handle.values()) {
        var rel = prefix ? prefix + '/' + entry.name : entry.name
        if (entry.kind === 'directory') {
          if (entry.name.startsWith('.')) continue // 跳过隐藏目录
          await walk(entry, rel)
        } else if (entry.kind === 'file') {
          scanned++
          if (onProgress && scanned % 200 === 0) onProgress(scanned)
          if (isAudioFile(entry.name)) {
            var size = 0, mtime = 0
            try { var f = await entry.getFile(); size = f.size; mtime = f.lastModified } catch (e) { /* 无权限时仍列出，播放时再报错 */ }
            var song = songFromPath(rel, size, mtime)
            songs.push(song)
            files.set(rel, { handle: entry, lyricHandle: null })
          } else if (isLyricFile(entry.name)) {
            lyrics.set(rel.replace(/\.[^.]+$/, ''), entry)
          } else if (isTxtLyricFile(entry.name)) {
            txtLyrics.set(rel.replace(/\.[^.]+$/, ''), entry)
          }
        }
      }
    }
    await walk(dirHandle, '')
    files.forEach(function (rec, rel) {
      var key = rel.replace(/\.[^.]+$/, '')
      var lh = lyrics.get(key) || txtLyrics.get(key)
      if (lh) rec.lyricHandle = lh
    })
    return { songs: sortSongs(songs), files: files, scanned: scanned }
  }

  // 文件选择器导入（webkitdirectory / 多选文件）。返回同 scanDirectoryHandle 结构，
  // files 中保管 File 本体（本次打开期间有效）。
  function scanFileList(fileList) {
    var songs = []
    var files = new Map()
    var lyrics = new Map()
    var txtLyrics = new Map()
    var list = Array.prototype.slice.call(fileList || [])
    list.forEach(function (f) {
      var rel = f.webkitRelativePath || f.name
      if (isLyricFile(f.name)) lyrics.set(rel.replace(/\.[^.]+$/, ''), f)
      else if (isTxtLyricFile(f.name)) txtLyrics.set(rel.replace(/\.[^.]+$/, ''), f)
    })
    list.forEach(function (f) {
      if (!isAudioFile(f.name)) return
      var srcRel = f.webkitRelativePath || f.name
      var rel = srcRel
      if (files.has(rel)) rel = rel + ' (' + files.size + ')' // 同名文件去重，避免互相覆盖
      var key = srcRel.replace(/\.[^.]+$/, '')
      songs.push(songFromPath(rel, f.size, f.lastModified))
      files.set(rel, { file: f, lyricFile: lyrics.get(key) || txtLyrics.get(key) || null })
    })
    return { songs: sortSongs(songs), files: files, scanned: list.length }
  }

  // 读取文本文件（歌词）：优先严格 UTF-8，失败回退 GBK（大量中文 .lrc 为 GBK/GB2312）
  async function readFileText(file) {
    if (!file) return ''
    try {
      var buf = await file.arrayBuffer()
      try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '') } catch (e) {}
      try { return new TextDecoder('gbk').decode(buf).replace(/^\uFEFF/, '') } catch (e2) {}
      return new TextDecoder('utf-8').decode(buf).replace(/^\uFEFF/, '')
    } catch (e) {
      try { return await file.text() } catch (e2) { return '' }
    }
  }

  function supportsDirectoryPicker() {
    return typeof global.showDirectoryPicker === 'function'
  }

  // ---- 目录句柄持久化（IndexedDB，可结构化克隆 FileSystemHandle）----
  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) { reject(new Error('IndexedDB 不可用')); return }
      var req = global.indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = function () { req.result.createObjectStore(STORE) }
      req.onsuccess = function () { resolve(req.result) }
      req.onerror = function () { reject(req.error) }
    })
  }
  function idbOp(mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, mode)
        var req = fn(tx.objectStore(STORE))
        tx.oncomplete = function () { db.close(); resolve(req && req.result) }
        tx.onerror = function () { db.close(); reject(tx.error) }
      })
    })
  }
  function saveRootHandle(handle) { return idbOp('readwrite', function (s) { return s.put(handle, ROOT_KEY) }) }
  function loadRootHandle() { return idbOp('readonly', function (s) { return s.get(ROOT_KEY) }).catch(function () { return null }) }
  function clearRootHandle() { return idbOp('readwrite', function (s) { return s.delete(ROOT_KEY) }).catch(function () {}) }

  // 目录句柄权限：'granted' 直接扫；'prompt' 需用户手势里 requestPermission
  async function queryPermission(handle) {
    if (!handle || typeof handle.queryPermission !== 'function') return 'granted'
    try { return await handle.queryPermission({ mode: 'read' }) } catch (e) { return 'denied' }
  }
  async function requestPermission(handle) {
    if (!handle || typeof handle.requestPermission !== 'function') return 'granted'
    try { return await handle.requestPermission({ mode: 'read' }) } catch (e) { return 'denied' }
  }

  var api = {
    AUDIO_EXTS: AUDIO_EXTS,
    extOf: extOf,
    isAudioFile: isAudioFile,
    isLyricFile: isLyricFile,
    parseFileName: parseFileName,
    songFromPath: songFromPath,
    sortSongs: sortSongs,
    readFileText: readFileText,
    scanDirectoryHandle: scanDirectoryHandle,
    scanFileList: scanFileList,
    supportsDirectoryPicker: supportsDirectoryPicker,
    saveRootHandle: saveRootHandle,
    loadRootHandle: loadRootHandle,
    clearRootHandle: clearRootHandle,
    queryPermission: queryPermission,
    requestPermission: requestPermission
  }
  global.XingheLocal = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})(typeof window !== 'undefined' ? window : globalThis)
