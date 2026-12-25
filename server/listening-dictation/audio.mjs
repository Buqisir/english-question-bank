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
import { dictationError } from '../user-data/listeningDictationStore.mjs'

export const DICTATION_AUDIO_ENCODING = Object.freeze({ codec: 'mp3', sampleRate: 24000, bitrate: 64000, version: 'dict-audio-2' })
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
 * sources：[{ key, sha256, byteLength, path }]；sentences：[{ sourceKey, start, end, previousEnd, nextStart, fitted }]（秒，原录音时间）。
 * fitted：起止已经按整卷录音的停顿定好（server/listening-edges，BUB-669），直接照着剪。
 */
export function planDictationAudio(sentences) {
  if (!sentences.length || sentences.length > maxChunks) return null
  let offset = 0
  const chunks = []
  const timings = []
  const marks = []
  for (const sentence of sentences) {
    const { sourceKey, start, end } = sentence
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > maxChunkSeconds) return null
    const from = round(Math.max(0, start - PRE_ROLL, Number.isFinite(sentence.previousEnd) ? Math.min(start, sentence.previousEnd) : 0))
    const to = round(Math.min(end + POST_ROLL, Number.isFinite(sentence.nextStart) ? Math.max(end, sentence.nextStart) : end + POST_ROLL))
    const audioAt = offset + DICTATION_AUDIO_PAD
    chunks.push({ sourceKey, from, to })
    marks.push({ start, end, previousEnd: finiteOrNull(sentence.previousEnd), nextStart: finiteOrNull(sentence.nextStart),
      ...(sentence.fitted && { fitted: true }) })
    timings.push({ start: round(audioAt + (start - from)), end: round(audioAt + (end - from)) })
    offset = round(audioAt + (to - from))
  }
  return { chunks, timings, duration: offset, marks }
}

function round(value) { return Math.round(value * 1000) / 1000 }
function finiteOrNull(value) { return Number.isFinite(value) ? value : null }

// ── 句子边界吸到停顿上 ─────────────────────────────────────────
// 讲评逐句时间是对齐出来的，常差几十到几百毫秒：照它剪，开头会带出上一句的尾音，结尾会切掉最后一个音
// （2024 新课标 I 卷 88 句实测：开头 41 句、结尾 65 句剪口上有人声）。所以剪之前看一眼波形，
// 把剪口挪到离标注最近的一段停顿里：开头留 60 ms 静音、结尾留 100 ms。找不到停顿就退到最安静的 10 ms，
// 每截再加 15 ms 淡入淡出，不出咔哒声。
// 只看这一小截，会把词尾 t、p、k 爆破前的停顿当成句末（8 份卷 745 句里 242 句少了最后一个音），
// 所以整卷录音算过起止的句子（fitted）不走这里，这套只给还没算好的卷兜底（dict-cut-2）。
export const DICTATION_REFINE_VERSION = 'dict-cut-2'
const FRAME = 0.01
const MIN_GAP_FRAMES = 7
const HEAD_KEEP = 0.06
const TAIL_KEEP = 0.1
const WINDOW_PAD = 0.6
const LARGE_MOVE = 0.5

function frameEnergy(samples, rate) {
  const size = Math.round(rate * FRAME)
  const frames = []
  for (let at = 0; at + size <= samples.length; at += size) {
    let sum = 0
    for (let index = at; index < at + size; index += 1) sum += samples[index] * samples[index]
    frames.push(Math.sqrt(sum / size))
  }
  return frames
}

function silentGaps(frames) {
  const sorted = [...frames].sort((a, b) => a - b)
  const loud = sorted[Math.floor(sorted.length * 0.95)] ?? 0
  const threshold = Math.max(150, loud * 0.08)
  const gaps = []
  let runStart = -1
  frames.forEach((energy, index) => {
    if (energy < threshold) { if (runStart < 0) runStart = index }
    else if (runStart >= 0) { if (index - runStart >= MIN_GAP_FRAMES) gaps.push([runStart, index]); runStart = -1 }
  })
  if (runStart >= 0 && frames.length - runStart >= MIN_GAP_FRAMES) gaps.push([runStart, frames.length])
  return gaps
}

function quietestFrame(frames, from, to) {
  let best = -1
  for (let index = Math.max(0, from); index < Math.min(frames.length, to); index += 1) if (best < 0 || frames[index] < frames[best]) best = index
  return best
}

/**
 * 一句的剪口：samples 是 [windowStart, …) 的单声道 PCM（rate Hz）。返回原录音里的 { from, to }（秒）。
 * mark：{ start, end, previousEnd, nextStart }（标注的句首句末和相邻句）。
 */
export function refineSentenceCut(samples, rate, windowStart, mark) {
  const frames = frameEnergy(samples, rate)
  if (!frames.length) return null
  const at = seconds => Math.round((seconds - windowStart) / FRAME)
  const time = frame => windowStart + frame * FRAME
  const gaps = silentGaps(frames)
  const headLow = Math.max(mark.start - 0.5, mark.previousEnd === null ? -Infinity : mark.previousEnd - 0.2)
  const headHigh = mark.start + 0.35
  const tailLow = mark.end - 0.35
  const tailHigh = Math.min(mark.end + 0.5, mark.nextStart === null ? Infinity : mark.nextStart + 0.2)

  // 开头：说话开始（停顿的尾）离标注句首最近的那段停顿。
  let from = null
  let bestHead = Infinity
  for (const [gapStart, gapEnd] of gaps) {
    const onset = time(gapEnd)
    if (time(gapStart) > headHigh || onset < headLow) continue
    const distance = Math.abs(onset - mark.start)
    if (distance < bestHead) { bestHead = distance; from = Math.max(time(gapStart), onset - HEAD_KEEP) }
  }
  if (from === null) {
    const quiet = quietestFrame(frames, at(mark.start - 0.2), at(mark.start + 0.1))
    from = quiet >= 0 ? time(quiet) : mark.start
  }
  // 结尾：说话结束（停顿的头）离标注句末最近的那段停顿。
  let to = null
  let bestTail = Infinity
  for (const [gapStart, gapEnd] of gaps) {
    const offset = time(gapStart)
    if (offset > tailHigh || time(gapEnd) < tailLow) continue
    const distance = Math.abs(offset - mark.end)
    if (distance < bestTail) { bestTail = distance; to = Math.min(time(gapEnd), offset + TAIL_KEEP) }
  }
  if (to === null) {
    const quiet = quietestFrame(frames, at(mark.end - 0.1), at(mark.end + 0.2))
    to = quiet >= 0 ? time(quiet + 1) : mark.end
  }
  if (!(to - from > 0.3) || to - from > maxChunkSeconds) return null
  return { from: round(from), to: round(to) }
}

/** 用剪口重算整条的截和每句起止。cuts[i] 为 null 的句子照原来的剪法。 */
export function applyDictationCuts(plan, cuts) {
  let offset = 0
  const chunks = []
  const timings = []
  plan.chunks.forEach((chunk, index) => {
    const cut = cuts[index]
    const from = cut ? cut.from : chunk.from
    const to = cut ? cut.to : chunk.to
    const audioAt = offset + DICTATION_AUDIO_PAD
    chunks.push({ sourceKey: chunk.sourceKey, from, to })
    // 吸过的截两头都是停顿：整截就是这一句。没吸的照标注算。
    timings.push(cut ? { start: round(audioAt), end: round(audioAt + (to - from)) } : plan.timings[index] && {
      start: round(audioAt + (plan.marks[index].start - from)), end: round(audioAt + (plan.marks[index].end - from)),
    })
    offset = round(audioAt + (to - from))
  })
  // 剪口比标注挪了 0.5 s 以上的句子记下来（随剪口一起落盘），方便日后抽听核对（规划线程 12-11）。
  const largeMoves = []
  cuts.forEach((cut, index) => {
    const mark = plan.marks?.[index]
    if (!cut || !mark) return
    const head = round(cut.from - mark.start)
    const tail = round(cut.to - mark.end)
    if (Math.abs(head) > LARGE_MOVE || Math.abs(tail) > LARGE_MOVE) largeMoves.push({ chunk: index, head, tail })
  })
  return { chunks, timings, duration: offset, marks: plan.marks, refined: DICTATION_REFINE_VERSION, largeMoves }
}

function decodeWindow(file, from, seconds, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', [
      '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file',
      '-ss', from.toFixed(3), '-t', seconds.toFixed(3), '-i', file,
      '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1',
    ], { shell: false, stdio: ['ignore', 'pipe', 'ignore'] })
    const parts = []
    let failed = false
    const timer = setTimeout(() => { failed = true; child.kill('SIGKILL') }, timeoutMs)
    child.stdout.on('data', part => parts.push(part))
    child.on('error', () => { failed = true })
    child.once('close', code => {
      clearTimeout(timer)
      if (failed || code !== 0) return reject(audioUnavailable())
      const bytes = Buffer.concat(parts)
      resolve(new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2)))
    })
  })
}

function withVerifiedSources(sources, task) {
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-dictation-clip-'))
  const files = new Map()
  const run = async () => {
    for (const [index, source] of sources.entries()) {
      const bytes = readBoundPublicationPlayback(source.root, source.path, source.byteLength, maxPlaybackBytes)
      if (!bytes || sha256(bytes) !== source.sha256) throw audioUnavailable()
      const file = path.join(directory, `source-${index}.mp3`)
      writeFileSync(file, bytes)
      files.set(source.key, file)
    }
    return task(files, directory)
  }
  return run().finally(() => rmSync(directory, { recursive: true, force: true }))
}

async function refineWithFiles(plan, files, timeoutMs) {
  const started = Date.now()
  const cuts = []
  for (const [index, chunk] of plan.chunks.entries()) {
    const mark = plan.marks?.[index]
    if (!mark) { cuts.push(null); continue }
    if (mark.fitted) { cuts.push({ from: mark.start, to: mark.end }); continue }
    const windowStart = Math.max(0, mark.start - WINDOW_PAD)
    const remaining = timeoutMs - (Date.now() - started)
    if (remaining <= 0) throw audioUnavailable()
    const samples = await decodeWindow(files.get(chunk.sourceKey), windowStart, mark.end + WINDOW_PAD - windowStart, remaining)
    cuts.push(refineSentenceCut(samples, 8000, windowStart, mark))
  }
  return applyDictationCuts(plan, cuts)
}

/** 只算剪口（播放页要每句的起止）：读原录音几个小窗口，不转码。 */
export function refineDictationPlan({ plan, sources }, timeoutMs) {
  return withVerifiedSources(sources, files => refineWithFiles(plan, files, timeoutMs))
}

export function dictationClipIdentity(plan, sources) {
  return digestJson({
    chunks: plan.chunks,
    sources: sources.map(({ key, sha256: digest, byteLength }) => ({ key, sha256: digest, byteLength })),
    pad: DICTATION_AUDIO_PAD,
    cut: DICTATION_REFINE_VERSION,
    encoding: DICTATION_AUDIO_ENCODING,
  }).slice('sha256:'.length)
}

export async function encodeDictationAudio({ plan, sources }, timeoutMs) {
  return withVerifiedSources(sources, async (files, directory) => {
    const inputs = []
    const filters = []
    const delay = Math.round(DICTATION_AUDIO_PAD * 1000)
    for (const [index, chunk] of plan.chunks.entries()) {
      const length = chunk.to - chunk.from
      inputs.push('-ss', chunk.from.toFixed(3), '-t', length.toFixed(3), '-i', files.get(chunk.sourceKey))
      const fades = `afade=t=in:st=0:d=0.015,afade=t=out:st=${Math.max(0, length - 0.015).toFixed(3)}:d=0.015`
      filters.push(`[${index}:a:0]aformat=channel_layouts=mono,aresample=${DICTATION_AUDIO_ENCODING.sampleRate},${fades},adelay=${delay}[c${index}]`)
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
  })
}

/**
 * 缓存：剪口（<key>.json）和音频（<key>.mp3）都是内存里留最近几条，磁盘上按内容指纹落一份（cacheDir 可删，删了按需重算）。
 * 排队：读波形和转码都要 ffmpeg，同一时间只跑一个，队里最多等 queueLimit 个，再多直接回 503（学生稍后重试）。
 * 同一个 key 正在算时，后来的人等同一份结果（一个班同时扫码只剪一次）。
 */
export function createDictationAudioCache({
  cacheDir = null, maxEntries = 16, queueLimit = 4, timeoutMs = 15_000,
  encoder = encodeDictationAudio, refiner = refineDictationPlan,
} = {}) {
  let chain = Promise.resolve()
  let queued = 0

  function store(extension, encode, decode) {
    const memory = new Map()
    const pending = new Map()
    const remember = (key, value) => {
      memory.delete(key)
      memory.set(key, value)
      if (memory.size > maxEntries) memory.delete(memory.keys().next().value)
      return value
    }
    const file = key => path.join(cacheDir, `${key}.${extension}`)
    const fromDisk = key => {
      if (!cacheDir || !existsSync(file(key))) return null
      try { return decode(readFileSync(file(key))) } catch { return null }
    }
    const toDisk = (key, value) => {
      if (!cacheDir) return
      try {
        mkdirSync(cacheDir, { recursive: true })
        const temp = `${file(key)}.tmp-${process.pid}-${Date.now()}`
        writeFileSync(temp, encode(value))
        renameSync(temp, file(key))
      } catch { /* 缓存写不进去不影响这次播放 */ }
    }
    return {
      size: () => memory.size,
      pending: () => pending.size,
      async get(key, compute) {
        const hit = memory.get(key)
        if (hit) return remember(key, hit)
        const disk = fromDisk(key)
        if (disk) return remember(key, disk)
        const running = pending.get(key)
        if (running) return running
        if (queued >= queueLimit) throw audioUnavailable()
        queued += 1
        const work = chain.then(compute).then(value => {
          toDisk(key, value)
          return remember(key, value)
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

  const plans = store('json', value => JSON.stringify(value), bytes => JSON.parse(bytes.toString('utf8')))
  const clips = store('mp3', value => value, bytes => bytes)

  async function plan(key, job) {
    return plans.get(key, () => {
      const { plan: nominal, sources } = job()
      return nominal.marks ? refiner({ plan: nominal, sources }, timeoutMs) : nominal
    })
  }

  return {
    stats: () => ({ memory: clips.size(), plans: plans.size(), pending: clips.pending() + plans.pending(), queued }),
    /** 吸过停顿的剪法（播放页的每句起止用它）。 */
    plan,
    async get(key, job) {
      const refined = await plan(key, job)
      return clips.get(key, () => encoder({ plan: refined, sources: job().sources }, timeoutMs))
    },
  }
}
