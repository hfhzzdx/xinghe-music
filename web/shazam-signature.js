/**
 * 星河音乐 · 听歌识曲（Shazam 音频指纹协议，零依赖实现）
 * 仅把频谱峰值指纹（不含原始声音）发送给 Shazam 服务做匹配。
 * 浏览器与 Node 共用：window.XingheShazam / module.exports
 */
(function (global) {
  'use strict'

  var SR = 16000
  var FFT_SIZE = 2048
  var HOP = 128
  var BINS = 1025
  var SIG_LEN = 12 * SR
  var DATA_URI_PREFIX = 'data:audio/vnd.shazam.sig;base64,'

  // 标准 Hanning 窗（2048 点，首尾趋近 0）
  var HANNING = new Float32Array(FFT_SIZE)
  for (var hi = 0; hi < FFT_SIZE; hi++) {
    HANNING[hi] = 0.5 * (1 - Math.cos(2 * Math.PI * hi / (FFT_SIZE - 1)))
  }

  // CRC-32 (IEEE 802.3)
  var CRC_TABLE = new Uint32Array(256)
  for (var ci = 0; ci < 256; ci++) {
    var c = ci
    for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    CRC_TABLE[ci] = c >>> 0
  }
  function crc32(bytes, start) {
    var crc = 0xffffffff
    for (var i = start || 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
    return (crc ^ 0xffffffff) >>> 0
  }

  // 2048 点原地基-2 复数 FFT（实部/虚部分离数组）
  function fft2048(re, im) {
    for (var i = 1, j = 0; i < FFT_SIZE; i++) {
      var bit = FFT_SIZE >> 1
      for (; j & bit; bit >>= 1) j ^= bit
      j ^= bit
      if (i < j) {
        var tr = re[i]; re[i] = re[j]; re[j] = tr
        var ti = im[i]; im[i] = im[j]; im[j] = ti
      }
    }
    for (var len = 2; len <= FFT_SIZE; len <<= 1) {
      var ang = -2 * Math.PI / len
      var wr = Math.cos(ang), wi = Math.sin(ang)
      var half = len >> 1
      for (var start = 0; start < FFT_SIZE; start += len) {
        var cr = 1, cii = 0
        for (var n = 0; n < half; n++) {
          var a = start + n, b = a + half
          var vr = re[b] * cr - im[b] * cii
          var vi = re[b] * cii + im[b] * cr
          re[b] = re[a] - vr; im[b] = im[a] - vi
          re[a] += vr; im[a] += vi
          var ncr = cr * wr - cii * wi
          cii = cr * wi + cii * wr
          cr = ncr
        }
      }
    }
  }

  function toMono16k(input, sampleRate) {
    var src = input
    var rate = Number(sampleRate) || SR
    var isFloat = (input instanceof Float32Array) || (input && input.constructor && input.constructor.name === 'Float32Array')
    // 重采样到 16 kHz（线性插值）
    if (rate !== SR) {
      var ratio = rate / SR
      var outLen = Math.max(0, Math.floor((isFloat ? input.length : input.length / 2) / ratio))
      var res = new Float32Array(outLen)
      for (var i = 0; i < outLen; i++) {
        var pos = i * ratio
        var p0 = Math.floor(pos), p1 = Math.min(p0 + 1, (isFloat ? input.length : input.length / 2) - 1)
        var f = pos - p0
        if (isFloat) res[i] = input[p0] * (1 - f) + input[p1] * f
        else res[i] = (input[p0 * 2] * (1 - f) + input[p1 * 2] * f) / 32768
      }
      return res
    }
    if (isFloat) return input
    if (input instanceof Int16Array) {
      var fl = new Float32Array(input.length)
      for (var j = 0; j < input.length; j++) fl[j] = input[j] / 32768
      return fl
    }
    // 交错立体声 Int16（byteOffset 起）
    var bytes = new Int16Array(input.buffer || input, input.byteOffset || 0, Math.floor((input.byteLength || input.length) / 2))
    var channels = Number(arguments[2]) || 1
    var mono = new Float32Array(Math.floor(bytes.length / channels))
    for (var m = 0; m < mono.length; m++) {
      var sum = 0
      for (var ch = 0; ch < channels; ch++) sum += bytes[m * channels + ch]
      mono[m] = sum / channels / 32768
    }
    return mono
  }

  // 由 16kHz 单声道 PCM 生成 Shazam 二进制签名
  function makeSignature(pcmFloat, numSamples) {
    var samples = pcmFloat.length < SIG_LEN
      ? (function () { var a = new Float32Array(SIG_LEN); a.set(pcmFloat); return a })()
      : (pcmFloat.length > SIG_LEN
          ? pcmFloat.subarray(Math.floor((pcmFloat.length - SIG_LEN) / 2), Math.floor((pcmFloat.length - SIG_LEN) / 2) + SIG_LEN)
          : pcmFloat)
    var nSamples = numSamples || samples.length

    var ring = new Int16Array(FFT_SIZE)
    var ringIdx = 0
    var fftOut = new Float32Array(256 * BINS)
    var spreadOut = new Float32Array(256 * BINS)
    var fftIdx = 0
    var spreadIdx = 0
    var numSpread = 0
    var bands = [[], [], [], []]
    var re = new Float32Array(FFT_SIZE)
    var im = new Float32Array(FFT_SIZE)
    var usedBins = BINS // 1025 点，索引 0..1024，与 2048 点实 FFT 一致

    function doFft(offset) {
      for (var i = 0; i < HOP; i++) {
        var v = samples[offset + i]
        ring[ringIdx + i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)))
      }
      ringIdx = (ringIdx + HOP) & 2047
      for (var p = 0; p < FFT_SIZE; p++) {
        re[p] = ring[(p + ringIdx) & 2047] * HANNING[p]
        im[p] = 0
      }
      fft2048(re, im)
      var base = fftIdx * BINS
      for (var b = 0; b < usedBins; b++) {
        var m = (re[b] * re[b] + im[b] * im[b]) / 131072
        fftOut[base + b] = m > 1e-10 ? m : 1e-10
      }
      fftIdx = (fftIdx + 1) & 255
    }

    function doSpreading() {
      var cur = ((fftIdx - 1) & 255) * BINS
      var dst = spreadIdx * BINS
      for (var p = 0; p < BINS; p++) spreadOut[dst + p] = fftOut[cur + p]
      for (var q = 0; q <= 1022; q++) {
        var v = spreadOut[dst + q]
        var v1 = spreadOut[dst + q + 1]
        var v2 = spreadOut[dst + q + 2]
        spreadOut[dst + q] = Math.max(v, v1, v2)
      }
      var snap = spreadOut.slice(dst, dst + BINS)
      var offs = [1, 3, 6]
      for (var t = 0; t < offs.length; t++) {
        var prev = ((spreadIdx - offs[t]) & 255) * BINS
        for (var r = 0; r < BINS; r++) {
          if (snap[r] > spreadOut[prev + r]) spreadOut[prev + r] = snap[r]
        }
      }
      spreadIdx = (spreadIdx + 1) & 255
    }

    var neighOffsets = [-10, -7, -4, -3, 1, 2, 5, 8]
    var otherOffsets = [-53, -45, 165, 172, 179, 186, 193, 200, 214, 221, 228, 235, 242, 249]
    function doPeakRecognition() {
      var base46 = ((fftIdx - 46) & 255) * BINS
      var base49 = ((spreadIdx - 49) & 255) * BINS
      for (var bin = 10; bin <= 1014; bin++) {
        var val = fftOut[base46 + bin]
        if (val < 1 / 64 || val < spreadOut[base49 + bin - 1]) continue
        var maxNeigh = 0
        for (var ni = 0; ni < neighOffsets.length; ni++) {
          var nv = spreadOut[base49 + bin + neighOffsets[ni]]
          if (nv > maxNeigh) maxNeigh = nv
        }
        if (val <= maxNeigh) continue
        var maxOther = maxNeigh
        for (var oi = 0; oi < otherOffsets.length; oi++) {
          var ob = (((spreadIdx + otherOffsets[oi]) & 255) * BINS) + bin - 1
          if (spreadOut[ob] > maxOther) maxOther = spreadOut[ob]
        }
        if (val <= maxOther) continue

        var fftPass = numSpread - 46
        var mag = Math.log(val)
        var before = Math.log(fftOut[base46 + bin - 1])
        var after = Math.log(fftOut[base46 + bin + 1])
        var minLog = 1 / 64
        if (mag < minLog) mag = minLog
        if (before < minLog) before = minLog
        if (after < minLog) after = minLog
        var peakMag = mag * 1477.3 + 6144.0
        var peakBefore = before * 1477.3 + 6144.0
        var peakAfter = after * 1477.3 + 6144.0
        var var1 = peakMag * 2 - peakBefore - peakAfter
        var var2 = var1 > 0 ? (peakAfter - peakBefore) * 32 / var1 : 0
        var correctedBin = ((bin * 64) + (var2 | 0)) & 0xffff
        var freqHz = correctedBin * (16000 / 2 / 1024 / 64)
        var band = -1
        if (freqHz >= 250 && freqHz <= 519) band = 0
        else if (freqHz >= 520 && freqHz <= 1449) band = 1
        else if (freqHz >= 1450 && freqHz <= 3499) band = 2
        else if (freqHz >= 3500 && freqHz <= 5500) band = 3
        if (band < 0) continue
        bands[band].push({ pass: fftPass, mag: peakMag | 0, bin: correctedBin })
      }
    }

    for (var off = 0; off + HOP <= samples.length; off += HOP) {
      doFft(off)
      doSpreading()
      numSpread++
      if (numSpread >= 46) doPeakRecognition()
    }

    // 二进制打包（小端）
    var chunks = []
    for (var bi = 0; bi < 4; bi++) {
      var peaks = bands[bi]
      if (!peaks.length) continue
      var out = []
      var lastPass = 0
      for (var pi = 0; pi < peaks.length; pi++) {
        var pk = peaks[pi]
        if (pk.pass - lastPass >= 255) {
          out.push(0xff, pk.pass & 255, (pk.pass >>> 8) & 255, (pk.pass >>> 16) & 255, (pk.pass >>> 24) & 255)
          lastPass = pk.pass
        }
        out.push((pk.pass - lastPass) & 255, pk.mag & 255, (pk.mag >>> 8) & 255, pk.bin & 255, (pk.bin >>> 8) & 255)
        lastPass = pk.pass
      }
      var pad = (4 - (out.length % 4)) % 4
      var chunk = new Uint8Array(8 + out.length + pad)
      var dv = new DataView(chunk.buffer)
      dv.setUint32(0, 0x60030040 + bi, true)
      dv.setUint32(4, out.length, true)
      chunk.set(out, 8)
      chunks.push(chunk)
    }
    var contentLen = 0
    for (var cc = 0; cc < chunks.length; cc++) contentLen += chunks[cc].length
    var buf = new Uint8Array(56 + contentLen)
    var view = new DataView(buf.buffer)
    view.setUint32(0, 0xcafe2580, true)
    view.setUint32(12, 0x94119c00, true)
    view.setUint32(28, 3 << 27, true) // 16000 Hz 的采样率 id = 3
    view.setUint32(40, (nSamples + Math.floor(SR * 0.24)) >>> 0, true)
    view.setUint32(44, (15 << 19) + 0x40000, true)
    view.setUint32(48, 0x40000000, true)
    view.setUint32(52, 8 + contentLen, true) // size_minus_header
    var pos = 56
    for (var ci2 = 0; ci2 < chunks.length; ci2++) {
      buf.set(chunks[ci2], pos)
      pos += chunks[ci2].length
    }
    view.setUint32(8, buf.length - 48, true)
    view.setUint32(4, crc32(buf, 8), true)
    return buf
  }

  function base64Encode(bytes) {
    if (typeof btoa === 'function') {
      var s = ''
      for (var i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192))
      return btoa(s)
    }
    return Buffer.from(bytes).toString('base64')
  }
  function uuid() {
    var s = ''
    for (var i = 0; i < 16; i++) s += Math.floor(Math.random() * 256).toString(16).padStart(2, '0')
    return s.slice(0, 8) + '-' + s.slice(8, 12) + '-' + s.slice(12, 16) + '-' + s.slice(16, 20) + '-' + s.slice(20)
  }

  var UAS = [
    'Dalvik/2.1.0 (Linux; U; Android 9; SM-G960F Build/PPR1.180610.011)',
    'Dalvik/2.1.0 (Linux; U; Android 10; SM-G973F Build/QP1A.190711.020)',
    'Dalvik/2.1.0 (Linux; U; Android 11; Pixel 4 Build/RQ2A.210305.006)',
    'Dalvik/2.1.0 (Linux; U; Android 12; SM-A525F Build/SP1A.210812.016)'
  ]

  async function recognizePcm(input, sampleRate, channels, transport) {
    var pcm = toMono16k(input, sampleRate, channels)
    if (pcm.length < SR * 3) throw new Error('录音时间太短，请至少采集 3 秒声音')
    var sig = makeSignature(pcm, pcm.length)
    var dataUri = DATA_URI_PREFIX + base64Encode(sig)
    var fn = transport || (typeof fetch === 'function' ? fetch : null)
    if (!fn) throw new Error('当前环境不支持网络请求')
    var lastError = ''
    // Shazam 偶发只回 fingerprints、不回 track 元数据，换一组 UUID 最多重试 2 次
    for (var attempt = 0; attempt < 2; attempt++) {
      var ts = Date.now()
      var body = {
        geolocation: { altitude: 300, latitude: 45, longitude: 2 },
        signature: { samplems: Math.round(pcm.length / SR * 1000), timestamp: ts, uri: dataUri },
        timestamp: ts,
        timezone: 'Europe/Paris'
      }
      var url = 'https://amp.shazam.com/discovery/v5/en/US/android/-/tag/' +
        uuid().toUpperCase() + '/' + uuid() +
        '?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&video=v3'
      var headers = {
        'Content-Type': 'application/json',
        'Content-Language': 'en_US',
        'User-Agent': UAS[Math.floor(Math.random() * UAS.length)]
      }
      var r = await fn(url, { method: 'POST', headers: headers, body: JSON.stringify(body) })
      if (r.status === 429) throw new Error('识别服务繁忙，请稍后再试')
      if (!r.ok) throw new Error('识别服务返回 HTTP ' + r.status)
      var data = await r.json()
      var track = (data && data.track) || ((data && data.matches && data.matches[0] && data.matches[0].track) || null)
      if (track && track.title) {
        var img = (track.images && (track.images.coverarthq || track.images.coverart || track.images.background)) || ''
        var album = (track.section && track.section.metadata && track.section.metadata.album && track.section.metadata.album.name) || ''
        return {
          matched: true,
          title: track.title || '',
          artist: track.subtitle || '',
          album: album,
          cover: img,
          key: String(track.key || ''),
          shazamUrl: (track.share && track.share.href) || ('https://www.shazam.com/track/' + (track.key || '') + '/' + encodeURIComponent(track.title || '').toLowerCase().replace(/\s+/g, '-'))
        }
      }
      lastError = '未匹配到歌曲'
    }
    return { matched: false, reason: lastError }
  }

  var api = { makeSignature: makeSignature, recognizePcm: recognizePcm, toMono16k: toMono16k }
  global.XingheShazam = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})(typeof window !== 'undefined' ? window : globalThis)
