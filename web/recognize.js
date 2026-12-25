/**
 * 星河音乐 · 听歌识曲采集模块
 * 麦克风 / 本地音频文件 → 16kHz 单声道 Int16 PCM（仅在本地处理，交给指纹模块生成峰值指纹）
 */
(function (global) {
  'use strict'

  function resampleTo16k(channels, sampleRate) {
    var rate = Number(sampleRate) || 16000
    var len = channels.length ? channels[0].length : 0
    var mono = new Float32Array(len)
    for (var i = 0; i < len; i++) {
      var s = 0
      for (var c = 0; c < channels.length; c++) s += channels[c][i] || 0
      mono[i] = s / channels.length
    }
    if (rate === 16000) return mono
    var ratio = rate / 16000
    var outLen = Math.floor(len / ratio)
    var out = new Float32Array(outLen)
    for (var j = 0; j < outLen; j++) {
      var pos = j * ratio
      var p0 = Math.floor(pos), p1 = Math.min(p0 + 1, len - 1)
      var f = pos - p0
      out[j] = mono[p0] * (1 - f) + mono[p1] * f
    }
    return out
  }

  function toInt16AndTrim(mono) {
    var maxLen = 12 * 16000
    var start = mono.length > maxLen ? Math.floor((mono.length - maxLen) / 2) : 0
    var len = Math.min(mono.length - start, maxLen)
    var out = new Int16Array(len)
    for (var i = 0; i < len; i++) {
      var v = mono[start + i]
      out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)))
    }
    return out
  }

  function int16ToBase64(int16) {
    var bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength)
    var s = ''
    for (var i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192))
    return btoa(s)
  }

  // 录音 durationSec 秒（默认 10 秒），返回 16k 单声道 Int16 PCM
  async function captureMic(durationSec, onLevel, onTick, shouldAbort) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('当前浏览器不支持麦克风录音，请改用「从文件识别」')
    }
    var stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      })
    } catch (e) {
      var ename = (e && e.name) || ''
      var emsg = (e && e.message) || ''
      if (/NotAllowed|Permission/i.test(ename + ' ' + emsg)) emsg = '请到系统设置中开启本应用的「麦克风」权限后重试，或改用「从音频文件识别」'
      throw new Error('未获得麦克风权限：' + (emsg || '请在系统设置中允许录音'))
    }
    var AC = global.AudioContext || global.webkitAudioContext
    var ctx = new AC()
    var chunks = []
    var proc = null, src = null, gain = null
    var stopped = false
    try {
      await ctx.resume()
      src = ctx.createMediaStreamSource(stream)
      proc = ctx.createScriptProcessor(4096, 1, 1)
      gain = ctx.createGain()
      gain.gain.value = 0
      proc.onaudioprocess = function (ev) {
        if (stopped) return
        var d = ev.inputBuffer.getChannelData(0)
        chunks.push(new Float32Array(d))
        if (onLevel) {
          var sum = 0
          for (var i = 0; i < d.length; i += 8) sum += d[i] * d[i]
          onLevel(Math.min(1, Math.sqrt(sum / (d.length / 8)) * 8))
        }
      }
      src.connect(proc)
      proc.connect(gain)
      gain.connect(ctx.destination)
      var total = Math.floor((Number(durationSec) || 10) * 1000)
      var t0 = Date.now()
      await new Promise(function (resolve) {
        var timer = setInterval(function () {
          var elapsed = Date.now() - t0
          if (onTick) onTick(Math.max(0, Math.ceil((total - elapsed) / 1000)))
          if (elapsed >= total || (shouldAbort && shouldAbort())) {
            clearInterval(timer)
            resolve()
          }
        }, 200)
      })
    } finally {
      stopped = true
      try { if (src) src.disconnect() } catch (e) {}
      try { if (proc) { proc.onaudioprocess = null; proc.disconnect() } } catch (e) {}
      try { if (gain) gain.disconnect() } catch (e) {}
      try { stream.getTracks().forEach(function (t) { t.stop() }) } catch (e) {}
      try { await ctx.close() } catch (e) {}
    }
    var totalSamples = 0
    for (var k = 0; k < chunks.length; k++) totalSamples += chunks[k].length
    var all = new Float32Array(totalSamples)
    var off = 0
    for (var m = 0; m < chunks.length; m++) { all.set(chunks[m], off); off += chunks[m].length }
    var mono = resampleTo16k([all], ctx.sampleRate)
    return toInt16AndTrim(mono)
  }

  // 纯 JS 解析常见 PCM / IEEE-Float WAV（避免某些 Electron 环境下 decodeAudioData 卡住）
  function parseWav(buf) {
    var dv = new DataView(buf)
    if (buf.byteLength < 44 || dv.getUint32(0, true) !== 0x46464952 || dv.getUint32(8, true) !== 0x45564157) return null
    var fmt = null, dataOff = 0, dataLen = 0, pos = 12
    while (pos + 8 <= buf.byteLength) {
      var id = dv.getUint32(pos, true), len = dv.getUint32(pos + 4, true)
      if (id === 0x20746d66 && len >= 16) {
        fmt = {
          tag: dv.getUint16(pos + 8, true), channels: dv.getUint16(pos + 10, true),
          rate: dv.getUint32(pos + 12, true), bits: dv.getUint16(pos + 22, true)
        }
      } else if (id === 0x61746164) {
        dataOff = pos + 8; dataLen = Math.min(len, buf.byteLength - dataOff); break
      }
      pos += 8 + len + (len & 1)
    }
    if (!fmt || !fmt.channels || !fmt.rate || !dataLen) return null
    var ch = fmt.channels, bytesPerSample = fmt.bits / 8, frameSize = ch * bytesPerSample
    var frames = Math.floor(dataLen / frameSize)
    if (frames <= 0 || (fmt.tag !== 1 && fmt.tag !== 3) || ![8, 16, 24, 32].includes(fmt.bits)) return null
    var out = []
    for (var c = 0; c < ch; c++) out.push(new Float32Array(frames))
    for (var i = 0; i < frames; i++) {
      for (var k = 0; k < ch; k++) {
        var off = dataOff + i * frameSize + k * bytesPerSample, v = 0
        if (fmt.tag === 3 && fmt.bits === 32) v = dv.getFloat32(off, true)
        else if (fmt.bits === 8) v = (dv.getUint8(off) - 128) / 128
        else if (fmt.bits === 16) v = dv.getInt16(off, true) / 32768
        else if (fmt.bits === 24) v = (dv.getUint8(off) | (dv.getUint8(off + 1) << 8) | (dv.getUint8(off + 2) << 16) | (dv.getUint8(off + 2) & 128 ? 0xff000000 : 0)) / 8388608
        else if (fmt.bits === 32) v = dv.getInt32(off, true) / 2147483648
        out[k][i] = v
      }
    }
    return { channels: out, sampleRate: fmt.rate }
  }

  // 解码本地音频文件 → 16k 单声道 Int16 PCM（最长取中间 12 秒）
  async function fileToPcm(file) {
    if (!file) throw new Error('请选择音频文件')
    var buf = await file.arrayBuffer()
    var wav = parseWav(buf)
    var channels, sampleRate
    if (wav) {
      channels = wav.channels; sampleRate = wav.sampleRate
    } else {
      var AC = global.AudioContext || global.webkitAudioContext
      var ctx = new AC()
      try {
        var decoded = await ctx.decodeAudioData(buf)
        channels = []
        for (var c = 0; c < decoded.numberOfChannels; c++) channels.push(decoded.getChannelData(c))
        sampleRate = decoded.sampleRate
      } catch (e) {
        throw new Error('无法解码该音频文件，请换 mp3 / wav / m4a / flac 格式')
      } finally {
        try { await ctx.close() } catch (e) {}
      }
    }
    var mono = resampleTo16k(channels, sampleRate)
    var pcm = toInt16AndTrim(mono)
    if (pcm.length < 16000 * 3) throw new Error('音频文件太短，请至少选择 3 秒的音频')
    return pcm
  }

  global.XingheRecognize = {
    captureMic: captureMic,
    fileToPcm: fileToPcm,
    int16ToBase64: int16ToBase64
  }
})(window)
