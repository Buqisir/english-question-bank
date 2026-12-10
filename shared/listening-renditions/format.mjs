// 听力省流量音轨（F2）：导题时从 playback.mp3 多转一条 Opus 单声道音轨，按 playback 的 sha256
// 绑定存在侧库里（server/listening-renditions），不进封存清单、不改发布摘要。
// 这个模块只放两边（导题脚本、服务器）共用的常量和 WebM 头解析，不依赖 node:。

export const LISTENING_RENDITION_SCHEMA = 'listening-rendition-v1'

/** 现在只有一档。码率等 Owner 听过试听页再定，改这里一处。 */
export const LISTENING_RENDITIONS = Object.freeze({
  opus24: Object.freeze({
    id: 'opus24',
    fileName: 'playback-opus24.webm',
    mediaType: 'audio/webm',
    codecs: 'audio/webm; codecs="opus"',
    bitrate: 24_000,
  }),
})

/** 和 playback 的时长最多差多少秒（规划线程验收要求 0.1 s）。 */
export const RENDITION_DURATION_TOLERANCE_SECONDS = 0.1

/** 大小上限：按码率 ×1.5 再加 64 KB 头和余量；Opus 是可变码率，偶尔会超标称码率。 */
export function renditionMaxBytes(rendition, durationSeconds) {
  return Math.ceil(durationSeconds * rendition.bitrate / 8 * 1.5) + 64 * 1024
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
