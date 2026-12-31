// 听力省流量音轨侧库（F2，线程「做省流量听力音轨」）。
// 照连读标注的做法：导题机器从 playback.mp3 转好 Opus，按卷上传；这里只校验、不转码（不在生产主机转码）。
// 文件按 playback 的 sha256 存：<dir>/<hex>.<renditionId>.<webm|m4a> + .json。卷子重发但录音没变时音轨照样能用；
// 录音变了 sha 就变，旧音轨自然对不上，不会放错。目录在 listening-rec 下，备份脚本已整目录备份。
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  LISTENING_RENDITION_SCHEMA,
  LISTENING_RENDITIONS,
  RENDITION_DURATION_TOLERANCE_SECONDS,
  readRenditionHeader,
  renditionMaxBytes,
} from '../../shared/listening-renditions/format.mjs'

const PLAYBACK_SHA = /^sha256:([0-9a-f]{64})$/

export class ListeningRenditionError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function renditionOf(renditionId) {
  const rendition = Object.hasOwn(LISTENING_RENDITIONS, renditionId) ? LISTENING_RENDITIONS[renditionId] : null
  if (!rendition) throw new ListeningRenditionError(`不认识的音轨档 ${renditionId}`)
  return rendition
}

function playbackHex(playbackSha256) {
  const match = PLAYBACK_SHA.exec(String(playbackSha256 || ''))
  if (!match) throw new ListeningRenditionError('playback sha256 格式不对')
  return match[1]
}

/**
 * 校验一条上传的音轨，返回要记的元数据。playback 是当前发布里的 listeningAudio。
 * 规则：opus24 是 WebM + 唯一 Opus 音轨，aac32 是 faststart 的 m4a + 唯一 AAC 音轨；都要单声道；
 * 时长和 playback 差 ≤ 0.1 s；大小不超过码率 ×2（加 64 KB）。
 */
export function validateRendition(bytes, playback, renditionId) {
  const rendition = renditionOf(renditionId)
  const hex = playbackHex(playback?.sha256)
  const playbackDuration = Number(playback?.durationSeconds)
  if (!Number.isFinite(playbackDuration) || playbackDuration <= 0) throw new ListeningRenditionError('这份卷子的录音没有时长')
  const label = rendition.container === 'mp4' ? 'AAC' : 'Opus'
  let header
  try {
    header = readRenditionHeader(rendition, bytes)
  } catch (error) {
    throw new ListeningRenditionError(error.message)
  }
  if (header.channels !== 1) throw new ListeningRenditionError(`${label} 音轨应为单声道，实际 ${header.channels} 声道`)
  const drift = Math.abs(header.durationSeconds - playbackDuration)
  if (drift > RENDITION_DURATION_TOLERANCE_SECONDS) {
    throw new ListeningRenditionError(`${label} 音轨时长 ${header.durationSeconds.toFixed(3)} s 和录音 ${playbackDuration.toFixed(3)} s 差 ${drift.toFixed(3)} s，超过 ${RENDITION_DURATION_TOLERANCE_SECONDS} s`)
  }
  const max = renditionMaxBytes(rendition, playbackDuration)
  if (bytes.length > max) throw new ListeningRenditionError(`${label} 音轨 ${bytes.length} 字节，超过上限 ${max}`)
  return {
    schemaVersion: LISTENING_RENDITION_SCHEMA,
    playbackSha256: `sha256:${hex}`,
    rendition: rendition.id,
    mediaType: rendition.mediaType,
    sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    byteLength: bytes.length,
    durationSeconds: Math.round(header.durationSeconds * 1000) / 1000,
  }
}

/** @param {{ dir: string, enabled?: boolean, warn?: Function }} options */
export function createListeningRenditionStore({ dir, enabled = false, warn = console.warn }) {
  const files = (hex, renditionId) => ({
    audio: path.join(dir, `${hex}.${renditionId}.${LISTENING_RENDITIONS[renditionId].extension}`),
    meta: path.join(dir, `${hex}.${renditionId}.json`),
  })

  function write(playback, renditionId, bytes) {
    const meta = validateRendition(bytes, playback, renditionId)
    const target = files(playbackHex(meta.playbackSha256), meta.rendition)
    mkdirSync(dir, { recursive: true })
    const stamp = `${process.pid}-${Date.now()}`
    const tempAudio = `${target.audio}.tmp-${stamp}`
    const tempMeta = `${target.meta}.tmp-${stamp}`
    try {
      // 先换音频再换元数据：读的一方以元数据为准，并核对文件大小，中途读到也不会配错。
      writeFileSync(tempAudio, bytes)
      writeFileSync(tempMeta, `${JSON.stringify({ ...meta, uploadedAt: new Date().toISOString() })}\n`)
      renameSync(tempAudio, target.audio)
      renameSync(tempMeta, target.meta)
    } catch (error) {
      rmSync(tempAudio, { force: true })
      rmSync(tempMeta, { force: true })
      throw error
    }
    return meta
  }

  /** 有就返回元数据，没有或文件对不上返回 null。 */
  function read(playbackSha256, renditionId) {
    const match = PLAYBACK_SHA.exec(String(playbackSha256 || ''))
    if (!match || !Object.hasOwn(LISTENING_RENDITIONS, renditionId)) return null
    const target = files(match[1], renditionId)
    if (!existsSync(target.meta) || !existsSync(target.audio)) return null
    try {
      const meta = JSON.parse(readFileSync(target.meta, 'utf8'))
      if (meta.schemaVersion !== LISTENING_RENDITION_SCHEMA || meta.playbackSha256 !== playbackSha256
        || meta.rendition !== renditionId || statSync(target.audio).size !== meta.byteLength) return null
      return { ...meta, file: target.audio }
    } catch (error) {
      warn(`[listening-renditions] 忽略 ${target.meta}：${error.message}`)
      return null
    }
  }

  /** sendListeningAudio 用的字节范围源。 */
  function source(meta) {
    return { byteLength: meta.byteLength, open: (start, end) => createReadStream(meta.file, { start, end }) }
  }

  /**
   * 给前端的 listeningAudio 加上 renditions（开关关着时原样返回）。不改传进来的对象：
   * consumption 可能是缓存里的同一份。url 和 MP3 同目录，走同一个可见性检查。
   */
  function decorate(listeningAudio) {
    if (!enabled || !listeningAudio?.url || !/\/playback\.mp3$/.test(listeningAudio.url)) return listeningAudio
    const renditions = []
    for (const rendition of Object.values(LISTENING_RENDITIONS)) {
      const meta = read(listeningAudio.sha256, rendition.id)
      if (!meta) continue
      renditions.push({
        id: rendition.id,
        url: listeningAudio.url.replace(/playback\.mp3$/, rendition.fileName),
        mediaType: rendition.codecs,
        byteLength: meta.byteLength,
      })
    }
    return renditions.length ? { ...listeningAudio, renditions } : listeningAudio
  }

  return { enabled, write, read, source, decorate }
}

/** 静态路由用：/paper-assets/<paper>/(latest|versions/vN)/listening/<fileName> 对应哪一档音轨。 */
export function renditionForAssetPath(urlPath) {
  const match = /^\/paper-assets\/([a-z0-9][a-z0-9._-]{0,127})\/(?:versions\/v[1-9]\d*|latest)\/listening\/([a-z0-9-]+\.(?:webm|m4a))$/.exec(urlPath)
  if (!match) return null
  const rendition = Object.values(LISTENING_RENDITIONS).find(entry => entry.fileName === match[2])
  return rendition ? { paperId: match[1], rendition } : null
}
