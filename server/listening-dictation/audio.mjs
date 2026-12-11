// 听写单的紧凑音频（BUB-483）：只把选中句子的第一遍朗读剪出来，句前垫一段静音，接成一条 MP3。
//
// 为什么剪：公开路由不暴露整段录音（原文前后的句子、别的题），学生手机上 10 句约 40 秒、几百 KB。
// 为什么垫静音：苹果设备跳到某秒起播会吞掉开头一点（sentenceLeadSeconds），播放页提前一点起播，
// 提前量落在静音里，不会带出上一句的尾巴；句末停晚一两帧也只是静音。
// 怎么跑（规划线程 12-11 定）：生产机内存小，转码排队、一次只跑一个、带超时；结果落盘缓存，可重建、不进备份。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { readBoundPublicationPlayback } from '../paper-canonical/publication.mjs'
import { dictationError } from './store.mjs'

export const DICTATION_AUDIO_ENCODING = Object.freeze({ codec: 'mp3', sampleRate: 24000, bitrate: 64000, version: 'dict-audio-1' })
/** 每句前垫的静音（秒）。 */
export const DICTATION_AUDIO_PAD = 0.5
/** 句首前多留的原声（秒），不越过上一句的结尾。 */
const PRE_ROLL = 0.12
/** 句末后多留的原声（秒），不越过下一句的开头。 */
const POST_ROLL = 0.08
const maxPlaybackBytes = 64 * 1024 * 1024
const maxChunks = 15
const maxChunkSeconds = 20

export function audioUnavailable() {
  return dictationError(503, 'LISTENING_DICTATION_AUDIO_UNAVAILABLE', '听写音频暂时准备不好，请稍后重试。')
}

/**
 * 按句子算剪哪几截、剪完每句在新音频里的起止。
 * sources：[{ key, sha256, byteLength, path }]；sentences：[{ sourceKey, start, end, previousEnd, nextStart }]（秒，原录音时间）。
 */
export function planDictationAudio(sentences) {
  if (!sentences.length || sentences.length > maxChunks) return null
  let offset = 0
  const chunks = []
  const timings = []
  for (const sentence of sentences) {
    const { sourceKey, start, end } = sentence
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > maxChunkSeconds) return null
    const from = round(Math.max(0, start - PRE_ROLL, Number.isFinite(sentence.previousEnd) ? Math.min(start, sentence.previousEnd) : 0))
    const to = round(Math.min(end + POST_ROLL, Number.isFinite(sentence.nextStart) ? Math.max(end, sentence.nextStart) : end + POST_ROLL))
    const audioAt = offset + DICTATION_AUDIO_PAD
    chunks.push({ sourceKey, from, to })
    timings.push({ start: round(audioAt + (start - from)), end: round(audioAt + (end - from)) })
    offset = round(audioAt + (to - from))
  }
  return { chunks, timings, duration: offset }
}

function round(value) { return Math.round(value * 1000) / 1000 }

export function dictationClipIdentity(plan, sources) {
  return digestJson({
    chunks: plan.chunks,
    sources: sources.map(({ key, sha256: digest, byteLength }) => ({ key, sha256: digest, byteLength })),
    pad: DICTATION_AUDIO_PAD,
    encoding: DICTATION_AUDIO_ENCODING,
  }).slice('sha256:'.length)
}

export async function encodeDictationAudio({ plan, sources }, timeoutMs) {
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-dictation-clip-'))
  try {
    const files = new Map()
    for (const [index, source] of sources.entries()) {
      const bytes = readBoundPublicationPlayback(source.root, source.path, source.byteLength, maxPlaybackBytes)
      if (!bytes || sha256(bytes) !== source.sha256) throw audioUnavailable()
      const file = path.join(directory, `source-${index}.mp3`)
      writeFileSync(file, bytes)
      files.set(source.key, file)
    }
    const inputs = []
    const filters = []
    const delay = Math.round(DICTATION_AUDIO_PAD * 1000)
    for (const [index, chunk] of plan.chunks.entries()) {
      inputs.push('-ss', chunk.from.toFixed(3), '-t', (chunk.to - chunk.from).toFixed(3), '-i', files.get(chunk.sourceKey))
      filters.push(`[${index}:a:0]aformat=channel_layouts=mono,aresample=${DICTATION_AUDIO_ENCODING.sampleRate},adelay=${delay}[c${index}]`)
    }
    const labels = plan.chunks.map((_, index) => `[c${index}]`).join('')
    filters.push(`${labels}concat=n=${plan.chunks.length}:v=0:a=1[out]`)
    const output = path.join(directory, 'clip.mp3')
    await new Promise((resolve, reject) => {
      const child = spawn('ffmpeg', [
        '-nostdin', '-loglevel', 'error', '-xerror', '-n', '-protocol_whitelist', 'file',
        ...inputs,
        '-filter_complex', filters.join(';'), '-map', '[out]', '-map_metadata', '-1',
        '-ac', '1', '-ar', String(DICTATION_AUDIO_ENCODING.sampleRate), '-c:a', 'libmp3lame',
        '-b:a', String(DICTATION_AUDIO_ENCODING.bitrate), '-f', 'mp3', output,
      ], { shell: false, stdio: ['ignore', 'ignore', 'ignore'] })
      let failed = false
      const timer = setTimeout(() => { failed = true; child.kill('SIGKILL') }, timeoutMs)
      child.on('error', () => { failed = true })
      child.once('close', code => {
        clearTimeout(timer)
        if (failed || code !== 0) reject(audioUnavailable())
        else resolve()
      })
    })
    const bytes = readFileSync(output)
    if (!bytes.length) throw audioUnavailable()
    return bytes
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/**
 * 缓存：内存里留最近几条，磁盘上按内容指纹落一份（cacheDir 可删，删了按需重剪）。
 * 转码排队：同一时间只跑一个，队里最多等 queueLimit 个，再多直接回 503（学生稍后重试）。
 */
export function createDictationAudioCache({ cacheDir = null, maxEntries = 16, queueLimit = 4, timeoutMs = 15_000, encoder = encodeDictationAudio } = {}) {
  const memory = new Map()
  const pending = new Map()
  let chain = Promise.resolve()
  let queued = 0

  function remember(key, bytes) {
    memory.delete(key)
    memory.set(key, bytes)
    if (memory.size > maxEntries) memory.delete(memory.keys().next().value)
    return bytes
  }

  function fromDisk(key) {
    if (!cacheDir) return null
    const file = path.join(cacheDir, `${key}.mp3`)
    return existsSync(file) ? readFileSync(file) : null
  }

  function toDisk(key, bytes) {
    if (!cacheDir) return
    try {
      mkdirSync(cacheDir, { recursive: true })
      const file = path.join(cacheDir, `${key}.mp3`)
      const temp = `${file}.tmp-${process.pid}-${Date.now()}`
      writeFileSync(temp, bytes)
      renameSync(temp, file)
    } catch { /* 缓存写不进去不影响这次播放 */ }
  }

  return {
    stats: () => ({ memory: memory.size, pending: pending.size, queued }),
    async get(key, job) {
      const hit = memory.get(key)
      if (hit) return remember(key, hit)
      const disk = fromDisk(key)
      if (disk) return remember(key, disk)
      const running = pending.get(key)
      if (running) return running
      if (queued >= queueLimit) throw audioUnavailable()
      queued += 1
      const work = chain.then(() => encoder(job(), timeoutMs)).then(bytes => {
        toDisk(key, bytes)
        return remember(key, bytes)
      }).finally(() => {
        queued -= 1
        pending.delete(key)
      })
      chain = work.catch(() => {})
      pending.set(key, work)
      return work
    },
  }
}
