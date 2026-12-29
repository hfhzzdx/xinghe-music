'use strict'
/**
 * 轻量纯 JS 音频时长探测（只读文件头/帧，不依赖 ffmpeg 或 Web Audio）
 * 支持 MP3（逐帧累计，CBR/VBR 均可）、FLAC、MP4/M4A、OGG(Vorbis/Opus)、WAV；
 * 无法识别返回 null。用于下载时识别音源返回的试听片段（30s / 45s 等）。
 */

function probeAudioDuration(input) {
  try {
    if (!input) return null
    const b = Buffer.isBuffer(input) ? input : Buffer.from(input)
    if (b.length < 16) return null
    if (b.length >= 44 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE') {
      const d = wavDuration(b)
      if (d) return d
    }
    if (b.toString('ascii', 0, 4) === 'fLaC') {
      const d = flacDuration(b)
      if (d) return d
    }
    if (b.toString('ascii', 4, 8) === 'ftyp') {
      const d = mp4Duration(b)
      if (d) return d
    }
    if (b.toString('ascii', 0, 4) === 'OggS') {
      const d = oggDuration(b)
      if (d) return d
    }
    const d = mp3Duration(b)
    if (d) return d
  } catch (e) { }
  return null
}

function wavDuration(b) {
  let pos = 12
  let byteRate = 0
  let dataSize = 0
  let haveFmt = false
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4)
    let size = b.readUInt32LE(pos + 4)
    const body = pos + 8
    if (id === 'fmt ' && body + 16 <= b.length) {
      const blockAlign = b.readUInt16LE(body + 12)
      byteRate = b.readUInt32LE(body + 8) || (b.readUInt32LE(body + 4) * blockAlign)
      haveFmt = true
    } else if (id === 'data') {
      if (size === 0 || size === 0xFFFFFFFF || body + size > b.length) size = b.length - body
      dataSize = size
      if (byteRate > 0) return dataSize / byteRate
      if (!haveFmt) return 0
    }
    if (size === 0xFFFFFFFF) break
    pos = body + size + (size & 1)
  }
  return 0
}

function flacDuration(b) {
  let pos = 4
  while (pos + 4 <= b.length) {
    const isLast = (b[pos] & 0x80) !== 0
    const type = b[pos] & 0x7f
    const len = (b[pos + 1] << 16) | (b[pos + 2] << 8) | b[pos + 3]
    const data = pos + 4
    if (type === 0) {
      if (len < 18 || data + 18 > b.length) return 0
      const hi = b.readUInt32BE(data + 10)
      const lo = b.readUInt32BE(data + 14)
      const sampleRate = hi >>> 12
      const totalSamples = (hi & 0x0f) * 4294967296 + lo
      if (sampleRate > 0 && totalSamples > 0) return totalSamples / sampleRate
      return 0
    }
    pos = data + len
    if (isLast) break
  }
  return 0
}

function mp4Box(b, pos, end) {
  if (pos + 8 > end) return null
  let size = b.readUInt32BE(pos)
  const type = b.toString('ascii', pos + 4, pos + 8)
  let header = 8
  if (size === 1) {
    if (pos + 16 > end) return null
    const hi = b.readUInt32BE(pos + 8)
    const lo = b.readUInt32BE(pos + 12)
    size = hi * 4294967296 + lo
    header = 16
  } else if (size === 0) {
    size = end - pos
  }
  if (size < header || pos + size > end) return null
  return { type: type, size: size, header: header, dataStart: pos + header, end: pos + size }
}

function mp4Duration(b) {
  const end = b.length
  let pos = 0
  let moov = null
  for (let i = 0; i < 500 && pos + 8 <= end; i++) {
    const box = mp4Box(b, pos, end)
    if (!box) break
    if (box.type === 'moov') { moov = box; break }
    pos = box.end
  }
  if (!moov) return 0
  let p = moov.dataStart
  for (let i = 0; i < 800 && p + 8 <= moov.end; i++) {
    const box = mp4Box(b, p, moov.end)
    if (!box) break
    if (box.type === 'mvhd') {
      const d = box.dataStart
      if (d + 4 > box.end) return 0
      const ver = b[d]
      let timescale = 0, duration = 0
      if (ver === 1) {
        if (d + 32 > box.end) return 0
        timescale = b.readUInt32BE(d + 20)
        duration = b.readUInt32BE(d + 24) * 4294967296 + b.readUInt32BE(d + 28)
      } else {
        if (d + 20 > box.end) return 0
        timescale = b.readUInt32BE(d + 12)
        duration = b.readUInt32BE(d + 16)
      }
      if (timescale > 0 && duration > 0) return duration / timescale
      return 0
    }
    p = box.end
  }
  return 0
}

function oggDuration(b) {
  let granuleRate = 0
  const vi = b.indexOf(Buffer.from([1, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73])) // \x01vorbis
  if (vi >= 0 && vi + 16 <= b.length) {
    granuleRate = b.readUInt32LE(vi + 12)
  } else {
    const oi = b.indexOf(Buffer.from('OpusHead', 'ascii'))
    if (oi >= 0) granuleRate = 48000 // Opus granule 固定 48kHz
  }
  if (!(granuleRate > 0)) return 0
  let from = b.length
  for (let i = 0; i < 16; i++) {
    const q = b.lastIndexOf('OggS', from)
    if (q < 0 || q + 14 > b.length) break
    const lo = b.readUInt32LE(q + 6)
    const hi = b.readUInt32LE(q + 10)
    const g = hi * 4294967296 + lo
    if (g > 0 && g < 4294967296 * 100000) return g / granuleRate
    from = q - 1
  }
  return 0
}

const MP3_BR = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], // MPEG1 Layer I
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], // MPEG1 Layer II
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], // MPEG1 Layer III
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], // MPEG2/2.5 Layer I
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
}
const MP3_SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }

function mp3Header(b, pos) {
  if (pos + 4 > b.length) return null
  if (b[pos] !== 0xFF || (b[pos + 1] & 0xE0) !== 0xE0) return null
  const hdr = ((b[pos] << 24) | (b[pos + 1] << 16) | (b[pos + 2] << 8) | b[pos + 3]) >>> 0
  const v = (hdr >>> 19) & 3 // 3=MPEG1, 2=MPEG2, 0=MPEG2.5, 1=保留
  const layer = (hdr >>> 17) & 3 // 1=III, 2=II, 3=I
  if (v === 1 || layer === 0) return null
  const brIdx = (hdr >>> 12) & 0x0f
  const srIdx = (hdr >>> 10) & 3
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) return null
  const padding = (hdr >>> 9) & 1
  const layerKey = layer === 3 ? 1 : (layer === 2 ? 2 : 3)
  const table = MP3_BR[(v === 3 ? '1-' : '2-') + layerKey]
  if (!table) return null
  const bitrate = table[brIdx] * 1000
  const sampleRate = MP3_SR[v][srIdx]
  if (!bitrate || !sampleRate) return null
  let spf, frameLen
  if (layerKey === 1) {
    spf = 384
    frameLen = Math.floor((12 * bitrate / sampleRate + padding) * 4)
  } else if (layerKey === 2) {
    spf = 1152
    frameLen = Math.floor(144 * bitrate / sampleRate + padding)
  } else {
    spf = v === 3 ? 1152 : 576
    const coef = v === 3 ? 144 : 72
    frameLen = Math.floor(coef * bitrate / sampleRate + padding)
  }
  if (!(frameLen >= 24)) return null
  return { spf: spf, sampleRate: sampleRate, frameLen: frameLen }
}

function mp3Duration(b) {
  let start = 0
  if (b.length >= 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) { // 'ID3'
    const sz = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f)
    start = 10 + sz
    if (b[5] & 0x10) start += 10
    if (start >= b.length) return 0
  }
  const limit = Math.min(b.length, start + 512 * 1024)
  let pos = -1
  for (let i = start; i + 4 <= limit; i++) {
    if (b[i] !== 0xFF || (b[i + 1] & 0xE0) !== 0xE0) continue
    if (mp3Header(b, i)) { pos = i; break }
  }
  if (pos < 0) return 0
  let total = 0, frames = 0, p = pos, misses = 0
  while (p + 4 <= b.length && frames < 2000000) {
    const hd = mp3Header(b, p)
    if (!hd) {
      misses++
      if (misses > 4096) break
      p++
      continue
    }
    if (p + hd.frameLen > b.length + 128) break
    total += hd.spf / hd.sampleRate
    frames++
    misses = 0
    p += hd.frameLen
  }
  return frames >= 2 ? total : 0
}

module.exports = { probeAudioDuration: probeAudioDuration }
