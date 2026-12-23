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
  function setText(el, v) { if (el) el.textContent = v == null ? '' : String(v) }
  function render(d) {
    d = d || {}
    var accent = /^#[0-9a-fA-F]{3,8}$/.test(String(d.accent || '')) ? d.accent : '#3ec98a'
    document.documentElement.style.setProperty('--accent', accent)
    document.body.classList.toggle('playing', !!d.playing)
    if (!d.active) {
      setText(els.song, '星河音乐')
      setText(els.artist, '')
      setText(els.line, '等待播放…')
      setText(els.trans, '')
      setText(els.nextLine, '')
      els.line.classList.add('inactive')
      lastLine = '等待播放…'
      return
    }
    setText(els.song, d.song || '未知歌曲')
    setText(els.artist, d.artist || '')
    var line = d.line || '♪'
    setText(els.line, line)
    els.line.classList.toggle('inactive', !d.line || line === '暂无歌词' || line === '歌词加载中…' || line === '♪')
    setText(els.trans, d.trans || '')
    setText(els.nextLine, d.next ? ('下一句：' + d.next) : '')
    if (lastLine !== line) {
      lastLine = line
      els.line.classList.remove('flash')
      // 触发重排以重播歌词切换动画
      void els.line.offsetWidth
      els.line.classList.add('flash')
    }
  }
  if (api) {
    api.onData(render)
    document.getElementById('prev').addEventListener('click', function () { api.action('prev') })
    document.getElementById('next').addEventListener('click', function () { api.action('next') })
    document.getElementById('toggle').addEventListener('click', function () { api.action('toggle') })
    document.getElementById('close').addEventListener('click', function () { api.disable() })
  }
})()
