(function () {
  'use strict'
  var api = window.lyricsAPI
  var els = {
    wrap: document.getElementById('wrap'),
    song: document.getElementById('song'),
    artist: document.getElementById('artist'),
    lineBlock: document.getElementById('lineBlock'),
    line: document.getElementById('line'),
    lineBase: document.getElementById('lineBase'),
    lineFill: document.getElementById('lineFill'),
    trans: document.getElementById('trans'),
    nextLine: document.getElementById('nextLine')
  }
  var lastLine = null
  var lastNext = null
  var lastPos = null
  // 播放进度状态：主应用每 500ms 校准一次，歌词窗本地按 rAF 插值实现平滑逐字高亮
  // singEnd 为估算的“演唱结束时间”（不含句尾间奏），优先用于逐字填充进度
  var state = { active: false, playing: false, time: 0, lineStart: 0, lineEnd: 0, singEnd: 0, recvAt: 0 }
  var charInfo = null
  var lastMeasureKey = ''
  var measureCanvas = document.createElement('canvas')
  var measureCtx = measureCanvas.getContext('2d')
  // 性能相关：缓存填充层宽度（避免每帧强制回流）、按需 rAF（暂停/隐藏时零开销）、限制 ~30fps
  var layerW = 0
  var needMeasureW = true
  var lastFilled = -1
  var rafId = 0
  var lastFrameAt = 0
  var MAX_FRAME_MS = 32
  var measureRetryTimer = 0
  var measureTries = 0
  var kickId = 0
  // 系统卡顿/主应用长时间未校准时，本地外推最多 2 秒，防止进度跑飞
  var MAX_EXTRAPOLATE_MS = 2000

  function setText(el, v) {
    if (!el) return
    var s = v == null ? '' : String(v)
    if (el.textContent !== s) el.textContent = s
  }
  function setAccent(v) {
    var accent = /^#[0-9a-fA-F]{3,8}$/.test(String(v || '')) ? String(v) : '#3ec98a'
    if (document.documentElement.style.getPropertyValue('--accent') !== accent) {
      document.documentElement.style.setProperty('--accent', accent)
    }
  }
  function setOpacity(v) {
    var op = Number(v)
    if (!(op >= 0.2 && op <= 1)) op = 1
    var s = String(op)
    if (document.documentElement.style.getPropertyValue('--op') !== s) {
      document.documentElement.style.setProperty('--op', s)
    }
  }
  function setFontSize(v) {
    var size = Math.round(Number(v) || 26)
    if (size < 16) size = 16
    if (size > 48) size = 48
    var next = size + 'px'
    if (document.documentElement.style.getPropertyValue('--fs') !== next) {
      document.documentElement.style.setProperty('--fs', next)
      lastMeasureKey = ''
      needMeasureW = true
      lastFilled = -1
    }
  }

  // 按实际字体测量每个字符宽度（用于把逐字进度换算为填充位置）
  function measureLine(text) {
    var cs = els.line ? getComputedStyle(els.line) : null
    var font = cs ? (cs.font || ((cs.fontWeight || '800') + ' ' + (cs.fontSize || '26px') + ' ' + (cs.fontFamily || 'sans-serif'))) : ''
    var key = String(text || '') + '|' + font
    if (charInfo && key === lastMeasureKey) return charInfo
    var chars = Array.from(String(text || ''))
    var widths = [], total = 0
    if (measureCtx) {
      try { measureCtx.font = font } catch (e) {}
      for (var i = 0; i < chars.length; i++) {
        var w = 0
        try { w = measureCtx.measureText(chars[i]).width || 0 } catch (e) {}
        widths.push(w)
        total += w
      }
    }
    // canvas 测量失败兜底：按字号估算中英文字宽，保证逐字填充仍能推进
    if (!(total > 0.5)) {
      var fs = parseFloat((cs && cs.fontSize) || '26') || 26
      widths = []
      total = 0
      for (var j = 0; j < chars.length; j++) {
        var ch = chars[j]
        var ew = /[\u2E80-\uFFFF]/.test(ch) ? fs : (/\s/.test(ch) ? fs * 0.28 : fs * 0.55)
        widths.push(ew)
        total += ew
      }
    }
    charInfo = { widths: widths, total: total || 1 }
    lastMeasureKey = key
    return charInfo
  }

  // 进度 p（0~1）→ 已唱字符累计像素宽度：先把进度映射到字符位置，再按字符宽度累加，使高亮推进与字对齐
  function computeFilledPx(p, text, maxWidth) {
    if (!(p > 0)) return 0
    if (p > 1) p = 1
    var info = measureLine(text)
    var n = info.widths.length
    var limit = Math.max(0, Number(maxWidth) || info.total)
    if (!n) return Math.min(limit, p * limit)
    var pos = p * n
    var idx = Math.min(n - 1, Math.floor(pos))
    var frac = pos - idx
    var filled = 0
    for (var i = 0; i < idx; i++) filled += info.widths[i]
    filled += info.widths[idx] * frac
    if (p >= 1) filled = info.total
    // 文本超长被省略号截断时，按实际可见宽度截断填充位置
    var cap = Math.min(info.total, limit)
    if (filled > cap) filled = cap
    if (filled < 0) filled = 0
    return filled
  }

  function clearMeasureRetry() {
    if (measureRetryTimer) { clearTimeout(measureRetryTimer); measureRetryTimer = 0 }
    measureTries = 0
  }
  // 窗口刚打开/恢复时填充层宽度可能尚未就绪（clientWidth=0）：短间隔重试测量，直到拿到有效宽度再写裁剪
  // 否则默认裁剪 100% 会一直停在"全白无填充"（暂停状态又没有后续帧来纠正）
  function retryMeasure() {
    if (measureRetryTimer || measureTries >= 20) return
    measureTries++
    measureRetryTimer = setTimeout(function () {
      measureRetryTimer = 0
      if (!state.active) { measureTries = 0; return }
      needMeasureW = true
      lastFilled = -1
      updateProgress(true)
      if (needMeasureW && measureTries < 20) retryMeasure()
      else if (!needMeasureW) measureTries = 0
    }, 80)
  }
  // 渲染后下一帧强制校准一次（等布局完成），暂停/播放都生效
  function kickLayout() {
    if (kickId) return
    kickId = requestAnimationFrame(function () {
      kickId = 0
      if (!state.active) return
      needMeasureW = true
      lastFilled = -1
      updateProgress(true)
      if (needMeasureW) retryMeasure()
    })
  }

  function setFillPx(filledPx, force) {
    if (!els.lineFill) return
    if (needMeasureW || layerW < 8) {
      var w = els.lineFill.clientWidth || (els.line && els.line.clientWidth) || 0
      if (w >= 8) { layerW = w; needMeasureW = false; measureTries = 0 }
      else { retryMeasure(); return } // 宽度暂不可用（窗口首帧/最小化/系统卡顿中）：安排重试，避免整行文字被裁掉、进度条"消失"
    }
    var f = Math.max(0, Math.min(layerW, Number(filledPx) || 0))
    if (!force && lastFilled >= 0 && Math.abs(f - lastFilled) < 0.35) return
    lastFilled = f
    var right = Math.max(0, layerW - f)
    els.lineFill.style.clipPath = 'inset(-6px ' + right.toFixed(2) + 'px -10px -2px)'
  }

  function updateProgress(force) {
    if (!state.active) { setFillPx(0, true); return }
    if (!layerW && needMeasureW) {
      var w = els.lineFill ? (els.lineFill.clientWidth || (els.line && els.line.clientWidth) || 0) : 0
      if (w >= 8) { layerW = w; needMeasureW = false }
    }
    var elapsed = state.time
    if (state.playing) {
      var dt = Math.max(0, performance.now() - state.recvAt)
      if (dt > MAX_EXTRAPOLATE_MS) dt = MAX_EXTRAPOLATE_MS
      elapsed += dt / 1000
    }
    var bound = state.singEnd > state.lineStart ? state.singEnd : state.lineEnd
    var dur = bound - state.lineStart
    var p = dur > 0 ? (elapsed - state.lineStart) / dur : 1
    if (!isFinite(p)) p = 0
    if (p < 0) p = 0
    if (p > 1) p = 1
    var text = els.lineBase ? els.lineBase.textContent : ''
    setFillPx(computeFilledPx(p, text, layerW > 0 ? layerW : 0), force)
  }

  // 仅播放中才跑 rAF：暂停/空闲/窗口不可见时完全停止动画循环，避免常驻 60fps 占用 CPU/GPU
  function schedule() {
    if (rafId || document.hidden) return
    rafId = requestAnimationFrame(onFrame)
  }
  function stopFrames() {
    if (rafId) { try { cancelAnimationFrame(rafId) } catch (e) {} rafId = 0 }
  }
  function onFrame(now) {
    rafId = 0
    if (!state.active || !state.playing) return
    if (!lastFrameAt || now - lastFrameAt >= MAX_FRAME_MS) {
      lastFrameAt = now
      updateProgress(false)
    }
    schedule()
  }

  function setPositions(pos) {
    var other = pos === 'tl' ? 'br' : 'tl'
    if (els.lineBlock && !els.lineBlock.classList.contains('pos-' + pos)) {
      els.lineBlock.classList.remove('pos-tl', 'pos-br')
      els.lineBlock.classList.add('pos-' + pos)
    }
    if (els.nextLine && !els.nextLine.classList.contains('pos-' + other)) {
      els.nextLine.classList.remove('pos-tl', 'pos-br')
      els.nextLine.classList.add('pos-' + other)
    }
  }

  function render(d) {
    d = d || {}
    setAccent(d.accent)
    setOpacity(d.opacity)
    setFontSize(d.size)
    var playingCls = !!d.playing
    if (document.body.classList.contains('playing') !== playingCls) {
      document.body.classList.toggle('playing', playingCls)
    }
    if (!d.active) {
      stopFrames()
      clearMeasureRetry()
      setText(els.song, '星河音乐')
      setText(els.artist, '')
      setText(els.lineBase, '等待播放…')
      setText(els.lineFill, '等待播放…')
      if (!els.line.classList.contains('inactive')) els.line.classList.add('inactive')
      if (els.lineBlock) els.lineBlock.classList.remove('switch-tl', 'switch-br')
      setPositions('tl')
      setText(els.trans, '')
      setText(els.nextLine, '')
      if (els.nextLine) els.nextLine.classList.remove('swap')
      lastLine = '等待播放…'
      lastNext = ''
      lastPos = 'tl'
      state.active = false; state.playing = false; state.time = 0; state.lineStart = 0; state.lineEnd = 0; state.singEnd = 0
      needMeasureW = true; lastFilled = -1
      setFillPx(0, true)
      return
    }
    setText(els.song, d.song || '未知歌曲')
    setText(els.artist, d.artist || '')
    var line = d.line || '♪'
    var inactive = !d.line || line === '暂无歌词' || line === '歌词加载中…' || line === '♪' || line === '正在解析音源…'
    // 句序奇偶决定高亮行/下一句分别位于左上还是右下：左上→右下→左上循环
    var pos = ((Number(d.lineIndex) || 0) % 2 === 0) ? 'tl' : 'br'
    setPositions(pos)
    setText(els.lineBase, line)
    setText(els.lineFill, line)
    if (els.line.classList.contains('inactive') !== inactive) els.line.classList.toggle('inactive', inactive)
    state.active = !inactive
    state.playing = !!d.playing && !d.syncing
    state.time = Number(d.time) || 0
    state.lineStart = Number(d.lineStart) || 0
    state.lineEnd = Number(d.lineEnd) || 0
    state.singEnd = Number(d.lineSingEnd) || 0
    state.recvAt = performance.now()
    var switched = (lastLine !== line) || (lastPos !== pos)
    if (switched) {
      lastLine = line
      lastPos = pos
      lastMeasureKey = ''
      needMeasureW = true
      lastFilled = -1
      measureTries = 0
      if (!inactive) {
        if (els.lineBlock) {
          els.lineBlock.classList.remove('switch-tl', 'switch-br')
          void els.lineBlock.offsetWidth
          els.lineBlock.classList.add('switch-' + pos)
        }
        if (els.nextLine) {
          els.nextLine.classList.remove('swap')
          void els.nextLine.offsetWidth
          els.nextLine.classList.add('swap')
        }
      }
    }
    setText(els.trans, d.trans || '')
    var nextText = d.next || ''
    if (lastNext !== nextText && nextText && !inactive) {
      if (els.nextLine) {
        els.nextLine.classList.remove('swap')
        void els.nextLine.offsetWidth
        els.nextLine.classList.add('swap')
      }
    }
    lastNext = nextText
    setText(els.nextLine, nextText)
    updateProgress(true)
    kickLayout()
    if (state.active && state.playing) {
      lastFrameAt = 0
      schedule()
    } else {
      stopFrames()
    }
  }

  window.addEventListener('resize', function () {
    needMeasureW = true
    lastFilled = -1
    if (state.active) updateProgress(true)
  })
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      stopFrames()
    } else if (state.active) {
      needMeasureW = true
      lastFilled = -1
      updateProgress(true)
      if (state.playing) { lastFrameAt = 0; schedule() }
    }
  })

  if (api) {
    api.onData(render)
    document.getElementById('prev').addEventListener('click', function () { api.action('prev') })
    document.getElementById('next').addEventListener('click', function () { api.action('next') })
    document.getElementById('toggle').addEventListener('click', function () { api.action('toggle') })
    document.getElementById('close').addEventListener('click', function () { api.disable() })
  }
})()
