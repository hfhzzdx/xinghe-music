(function () {
  'use strict'
  var api = window.lyricsAPI
  var els = {
    wrap: document.getElementById('wrap'),
    song: document.getElementById('song'),
    artist: document.getElementById('artist'),
    line: document.getElementById('line'),
    trans: document.getElementById('trans'),
    nextLine: document.getElementById('nextLine')
  }
  var lastLine = null
  var lastNext = null

  function setText(el, v) { if (el) el.textContent = v == null ? '' : String(v) }
  function retrigger(el, cls) {
    if (!el) return
    el.classList.remove(cls)
    void el.offsetWidth // 触发重排以重播动画
    el.classList.add(cls)
  }
  function setAccent(v) {
    var accent = /^#[0-9a-fA-F]{3,8}$/.test(String(v || '')) ? String(v) : '#3ec98a'
    document.documentElement.style.setProperty('--accent', accent)
  }
  function setFontSize(v) {
    var size = Math.round(Number(v) || 26)
    if (size < 16) size = 16
    if (size > 48) size = 48
    document.documentElement.style.setProperty('--fs', size + 'px')
  }

  function render(d) {
    d = d || {}
    setAccent(d.accent)
    setFontSize(d.size)
    document.body.classList.toggle('playing', !!d.playing)
    if (!d.active) {
      setText(els.song, '星河音乐')
      setText(els.artist, '')
      setText(els.line, '等待播放…')
      els.line.classList.add('inactive')
      els.line.classList.remove('lift')
      setText(els.trans, '')
      setText(els.nextLine, '')
      els.nextLine.classList.remove('swap')
      lastLine = '等待播放…'
      lastNext = ''
      return
    }
    setText(els.song, d.song || '未知歌曲')
    setText(els.artist, d.artist || '')
    var line = d.line || '♪'
    var inactive = !d.line || line === '暂无歌词' || line === '歌词加载中…' || line === '♪'
    setText(els.line, line)
    els.line.classList.toggle('inactive', inactive)
    // 当前句变化 → 从右下方向「提升」到左上区域
    if (lastLine !== line && !inactive) retrigger(els.line, 'lift')
    lastLine = line
    setText(els.trans, d.trans || '')
    var nextText = d.next ? ('下一句：' + d.next) : ''
    // 下一句变化 → 淡入右下区域
    if (lastNext !== nextText && nextText && !inactive) retrigger(els.nextLine, 'swap')
    lastNext = nextText
    setText(els.nextLine, nextText)
  }

  if (api) {
    api.onData(render)
    document.getElementById('prev').addEventListener('click', function () { api.action('prev') })
    document.getElementById('next').addEventListener('click', function () { api.action('next') })
    document.getElementById('toggle').addEventListener('click', function () { api.action('toggle') })
    document.getElementById('close').addEventListener('click', function () { api.disable() })
  }
})()
