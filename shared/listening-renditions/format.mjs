// 听力省流量音轨（F2）：导题时从 playback.mp3 多转一条 Opus 单声道音轨，按 playback 的 sha256
// 绑定存在侧库里（server/listening-renditions），不进封存清单、不改发布摘要。
// 苹果 WebKit 上 Opus 不能用（Owner iPhone 实测 WebM 0/10、Ogg 误差 0.5–1.3 s），苹果另给一条 AAC 32k m4a
// （Owner iPhone 12-11 实测 20/20，句首少 0.16 s 且极稳，不比 MP3 差；Fable 同意）。
// 这个模块只放两边（导题脚本、服务器）共用的常量和 WebM / MP4 头解析，不依赖 node:。

export const LISTENING_RENDITION_SCHEMA = 'listening-rendition-v1'

/**
 * 两档：opus24 给苹果以外的浏览器，aac32 给苹果 WebKit。码率 Owner 12-11 试听后定（MP3 96k / Opus 24k /
 * Opus 32k / AAC 32k 听不出差别）。extension 是侧库和地址里的后缀；container 决定读哪种头。
 */
export const LISTENING_RENDITIONS = Object.freeze({
  opus24: Object.freeze({
    id: 'opus24',
    fileName: 'playback-opus24.webm',
    extension: 'webm',
    container: 'webm',
    mediaType: 'audio/webm',
    codecs: 'audio/webm; codecs="opus"',
    bitrate: 24_000,
  }),
  aac32: Object.freeze({
    id: 'aac32',
    fileName: 'playback-aac32.m4a',
    extension: 'm4a',
    container: 'mp4',
    mediaType: 'audio/mp4',
    codecs: 'audio/mp4; codecs="mp4a.40.2"',
    bitrate: 32_000,
  }),
})

/** 哪个文件名是哪一档（静态路由用）。 */
export function renditionByFileName(fileName) {
  return Object.values(LISTENING_RENDITIONS).find(rendition => rendition.fileName === fileName) || null
}

/** 和 playback 的时长最多差多少秒（规划线程验收要求 0.1 s）。 */
export const RENDITION_DURATION_TOLERANCE_SECONDS = 0.1

/** 大小上限：按码率 ×2 再加 64 KB 头和余量；Opus 是可变码率，纯音调之类的内容会到标称的 1.5 倍以上。 */
export function renditionMaxBytes(rendition, durationSeconds) {
  return Math.ceil(durationSeconds * rendition.bitrate / 8 * 2) + 64 * 1024
}

const ID = Object.freeze({
  EBML: 0x1a45dfa3,
  DocType: 0x4282,
  Segment: 0x18538067,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  Duration: 0x4489,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackType: 0x83,
  CodecID: 0x86,
  Channels: 0x9f,
  Audio: 0xe1,
  Cluster: 0x1f43b675,
})

class WebmError extends Error {}

function readVint(bytes, offset, keepMarker) {
  const first = bytes[offset]
  if (first === undefined || first === 0) throw new WebmError('EBML 变长整数不对')
  let length = 1
  while (length <= 8 && !(first & (0x80 >> (length - 1)))) length += 1
  if (length > 8 || offset + length > bytes.length) throw new WebmError('EBML 变长整数越界')
  let value = keepMarker ? first : first & (0xff >> length)
  let allOnes = (first & (0xff >> length)) === (0xff >> length)
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + bytes[offset + i]
    if (bytes[offset + i] !== 0xff) allOnes = false
  }
  return { value, length, unknown: !keepMarker && allOnes }
}

function* elements(bytes, start, end) {
  let offset = start
  while (offset < end) {
    const id = readVint(bytes, offset, true)
    const size = readVint(bytes, offset + id.length, false)
    const dataStart = offset + id.length + size.length
    const dataEnd = size.unknown ? end : dataStart + size.value
    if (dataEnd > end && !size.unknown) {
      // 只给了文件开头一段也能读头：越界的元素截到给定范围。
      yield { id: id.value, start: dataStart, end: Math.min(dataEnd, end), truncated: true }
      return
    }
    yield { id: id.value, start: dataStart, end: dataEnd, truncated: false }
    offset = dataEnd
  }
}

function uint(bytes, start, end) {
  let value = 0
  for (let i = start; i < end; i += 1) value = value * 256 + bytes[i]
  return value
}

function float(bytes, start, end) {
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, end - start)
  if (end - start === 4) return view.getFloat32(0)
  if (end - start === 8) return view.getFloat64(0)
  throw new WebmError('Duration 长度不对')
}

function ascii(bytes, start, end) {
  let text = ''
  for (let i = start; i < end; i += 1) if (bytes[i]) text += String.fromCharCode(bytes[i])
  return text
}

/**
 * 读 WebM 头：DocType、时长（秒）、唯一音轨的编码和声道数。读到第一个 Cluster 为止。
 * 不对就抛错，错误信息是给导题 Agent 看的中文。
 * @param {Uint8Array} bytes
 * @returns {{ docType: string, durationSeconds: number, codecId: string, channels: number }}
 */
export function readWebmOpusHeader(bytes) {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.length < 64) throw new WebmError('文件太短')
    let docType = null
    let segment = null
    for (const element of elements(bytes, 0, bytes.length)) {
      if (element.id === ID.EBML) {
        for (const child of elements(bytes, element.start, element.end)) {
          if (child.id === ID.DocType) docType = ascii(bytes, child.start, child.end)
        }
      } else if (element.id === ID.Segment) {
        segment = element
        break
      }
    }
    if (docType !== 'webm') throw new WebmError(`DocType 应为 webm，实际 ${docType ?? '缺失'}`)
    if (!segment) throw new WebmError('没有 Segment')
    let timecodeScale = 1_000_000
    let duration = null
    const tracks = []
    for (const element of elements(bytes, segment.start, segment.end)) {
      if (element.id === ID.Cluster) break
      if (element.id === ID.Info) {
        for (const child of elements(bytes, element.start, element.end)) {
          if (child.id === ID.TimecodeScale) timecodeScale = uint(bytes, child.start, child.end)
          if (child.id === ID.Duration) duration = float(bytes, child.start, child.end)
        }
      } else if (element.id === ID.Tracks) {
        for (const entry of elements(bytes, element.start, element.end)) {
          if (entry.id !== ID.TrackEntry) continue
          const track = { type: null, codecId: null, channels: 1 }
          for (const child of elements(bytes, entry.start, entry.end)) {
            if (child.id === ID.TrackType) track.type = uint(bytes, child.start, child.end)
            if (child.id === ID.CodecID) track.codecId = ascii(bytes, child.start, child.end)
            if (child.id === ID.Audio) {
              for (const audio of elements(bytes, child.start, child.end)) {
                if (audio.id === ID.Channels) track.channels = uint(bytes, audio.start, audio.end)
              }
            }
          }
          tracks.push(track)
        }
      }
    }
    if (tracks.length !== 1) throw new WebmError(`应只有一条音轨，实际 ${tracks.length} 条`)
    const [track] = tracks
    if (track.type !== 2 || track.codecId !== 'A_OPUS') throw new WebmError(`音轨应为 Opus，实际 ${track.codecId ?? '未知'}`)
    if (!Number.isFinite(duration) || duration <= 0) throw new WebmError('没有时长（Duration）')
    const durationSeconds = duration * timecodeScale / 1e9
    return { docType, durationSeconds, codecId: track.codecId, channels: track.channels }
  } catch (error) {
    if (error instanceof WebmError) throw new Error(`Opus 音轨无效：${error.message}`)
    throw new Error(`Opus 音轨无效：${error?.message || error}`)
  }
}

// ---- MP4（m4a）----

class Mp4Error extends Error {}

function* boxes(bytes, start, end) {
  let offset = start
  while (offset + 8 <= end) {
    let size = uint(bytes, offset, offset + 4)
    const type = ascii(bytes, offset + 4, offset + 8)
    let header = 8
    if (size === 1) {
      if (offset + 16 > end) throw new Mp4Error(`${type} 盒子越界`)
      size = uint(bytes, offset + 8, offset + 16)
      header = 16
    } else if (size === 0) size = end - offset
    if (size < header) throw new Mp4Error(`${type} 盒子大小不对`)
    yield { type, start: offset + header, end: Math.min(offset + size, end), boxStart: offset, truncated: offset + size > end }
    offset += size
  }
}

function child(bytes, box, type) {
  for (const item of boxes(bytes, box.start, box.end)) if (item.type === type) return item
  return null
}

/**
 * 读 m4a 头：时长（秒）、唯一音轨的编码（mp4a）和声道数，以及 moov 是否在 mdat 前面（faststart）。
 * iPhone 按 Range 播放要求 moov 在前，否则得先下完整个文件，所以不是 faststart 就判无效。
 * @param {Uint8Array} bytes
 * @returns {{ durationSeconds: number, codec: string, channels: number, faststart: boolean }}
 */
export function readMp4AacHeader(bytes) {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.length < 64) throw new Mp4Error('文件太短')
    let ftyp = false
    let moov = null
    let mdat = null
    let mdatFirst = false
    for (const box of boxes(bytes, 0, bytes.length)) {
      if (box.type === 'ftyp') ftyp = true
      if (box.type === 'mdat') { if (!moov) mdatFirst = true; mdat ??= box }
      if (box.type === 'moov') moov ??= box
    }
    if (!ftyp) throw new Mp4Error('没有 ftyp，不是 MP4')
    if (!moov) throw new Mp4Error('没有 moov')
    if (mdatFirst) throw new Mp4Error('moov 在 mdat 后面（转码要加 -movflags +faststart）')
    // 截断的文件（只传了开头）头部也可能完整：moov 和 mdat 都要完整在文件里。
    if (moov.truncated) throw new Mp4Error('moov 不完整（文件被截断）')
    if (!mdat || mdat.truncated) throw new Mp4Error('没有完整的 mdat（文件被截断）')
    const traks = []
    let durationSeconds = null
    for (const box of boxes(bytes, moov.start, moov.end)) {
      if (box.type === 'mvhd') {
        const version = bytes[box.start]
        const timescale = version === 1 ? uint(bytes, box.start + 20, box.start + 24) : uint(bytes, box.start + 12, box.start + 16)
        const duration = version === 1 ? uint(bytes, box.start + 24, box.start + 32) : uint(bytes, box.start + 16, box.start + 20)
        if (timescale > 0) durationSeconds = duration / timescale
      }
      if (box.type === 'trak') traks.push(box)
    }
    if (traks.length !== 1) throw new Mp4Error(`应只有一条音轨，实际 ${traks.length} 条`)
    const mdia = child(bytes, traks[0], 'mdia')
    const hdlr = mdia && child(bytes, mdia, 'hdlr')
    if (!hdlr || ascii(bytes, hdlr.start + 8, hdlr.start + 12) !== 'soun') throw new Mp4Error('音轨类型不是音频')
    const mdhd = child(bytes, mdia, 'mdhd')
    if (mdhd && !(durationSeconds > 0)) {
      // mvhd 是减掉编码器前置采样（edit list）后的播放时长，和浏览器报的一致；没有时才退到媒体时长。
      const version = bytes[mdhd.start]
      const timescale = version === 1 ? uint(bytes, mdhd.start + 20, mdhd.start + 24) : uint(bytes, mdhd.start + 12, mdhd.start + 16)
      const duration = version === 1 ? uint(bytes, mdhd.start + 24, mdhd.start + 32) : uint(bytes, mdhd.start + 16, mdhd.start + 20)
      if (timescale > 0 && duration > 0) durationSeconds = duration / timescale
    }
    const minf = child(bytes, mdia, 'minf')
    const stbl = minf && child(bytes, minf, 'stbl')
    const stsd = stbl && child(bytes, stbl, 'stsd')
    if (!stsd) throw new Mp4Error('没有 stsd')
    // stsd：版本/标志 4 字节 + 条目数 4 字节，然后是第一条样本描述盒子。
    const entries = [...boxes(bytes, stsd.start + 8, stsd.end)]
    if (entries.length !== 1) throw new Mp4Error(`样本描述应为 1 条，实际 ${entries.length} 条`)
    const [entry] = entries
    if (entry.type !== 'mp4a') throw new Mp4Error(`音轨应为 AAC（mp4a），实际 ${entry.type}`)
    // AudioSampleEntry：6 保留 + 2 dref + 8 保留 + 2 声道数。
    if (entry.end - entry.start < 18) throw new Mp4Error('mp4a 样本描述太短')
    const channels = uint(bytes, entry.start + 16, entry.start + 18)
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new Mp4Error('没有时长')
    return { durationSeconds, codec: 'mp4a', channels, faststart: true }
  } catch (error) {
    throw new Error(`AAC 音轨无效：${error?.message || error}`)
  }
}

/** 按这一档的容器读头；返回 { durationSeconds, channels }，不对就抛「… 音轨无效：…」。 */
export function readRenditionHeader(rendition, bytes) {
  return rendition.container === 'mp4' ? readMp4AacHeader(bytes) : readWebmOpusHeader(bytes)
}
