// 每句该从哪放到哪（BUB-669）：讲评里的逐句时间是导题时用语音识别的词时间对出来的，没有人逐句校过，句末普遍早 0.1–0.4 秒，
// 停顿也常算在下一句头上。照它停，最后一个音被切掉；照它起，先听到上一句的尾巴和大半秒空白。
// 这里看整卷录音每 10 毫秒的响度，在标注的句界附近找两句之间真正的停顿：句末放到停顿开始后一点，句首从停顿结束前一点起。
// 听力录音句间停顿多在 0.5–1 秒，词里的停顿（t、p、k 爆破前）不到 0.15 秒，所以取附近最长的那段，不取最近的。
// 改了规则要同时换版本号和前端地址里的 ?sentences=（浏览器把那个地址记一年）。
import { drainSteps } from '../search/libraryScan.mjs'

export const EDGE_RULE_VERSION = 'listening-edges-1'
export const FRAME_SECONDS = 0.01

const QUIET_BELOW_SPEECH_DB = 35
const QUIET_FLOOR_DB = -60
/** 有背景声（餐厅、街道）的录音停顿不干净：一档找不到就放宽再找。 */
const RELAX_DB = [0, 6, 12]
const MIN_PAUSE = 0.1
/** 比这更长的停顿不再加分，免得被段落间的长空白吸走。 */
const LONG_PAUSE = 0.8
const DISTANCE_WEIGHT = 0.6
const SEARCH_BACK = 0.3
const SEARCH_AHEAD = 0.9
/** 停顿起点已经比人声低 35 dB；再留一点给收尾的气声。 */
const TAIL_KEEP = 0.2
const LEAD_KEEP = 0.12
/** 没有停顿时，离标注每远 0.1 秒要安静 20 dB 才值得挪过去。 */
const SPLIT_DB_PER_SECOND = 200
/** 每秒念不到这么多字符；放出来比这还短，说明标注本身错位，不挪。 */
const MAX_CHARS_PER_SECOND = 30

/** 边收 PCM 边算响度（dBFS，每 10 毫秒一个），不把整卷留在内存里。 */
export function createEnvelope(sampleRate) {
  const size = Math.round(sampleRate * FRAME_SECONDS)
  let values = new Float32Array(120_000)
  let count = 0
  let filled = 0
  let sum = 0
  let squares = 0
  let odd = null
  return {
    push(chunk) {
      const bytes = odd ? Buffer.concat([odd, chunk]) : chunk
      const end = bytes.length - bytes.length % 2
      odd = end < bytes.length ? Buffer.from([bytes[end]]) : null
      // 逐个 readInt16LE 要慢几倍；这里只在小端机器上跑（x86、ARM）。
      const samples = new Int16Array(new Uint8Array(bytes.subarray(0, end)).buffer)
      for (let at = 0; at < samples.length; at += 1) {
        const sample = samples[at] / 32768
        sum += sample
        squares += sample * sample
        filled += 1
        if (filled < size) continue
        const mean = sum / size
        if (count === values.length) { const larger = new Float32Array(count * 2); larger.set(values); values = larger }
        values[count] = 10 * Math.log10(Math.max(0, squares / size - mean * mean) + 1e-12)
        count += 1
        filled = 0
        sum = 0
        squares = 0
      }
    },
    values: () => values.subarray(0, count),
  }
}

const frameAt = seconds => Math.round(seconds / FRAME_SECONDS)

function speechLevel(envelope, { start, end }) {
  const from = frameAt(start)
  const sorted = Float32Array.from(envelope.subarray(from, Math.max(from + 10, frameAt(end)))).sort()
  return sorted.length ? sorted[Math.floor(sorted.length * 0.9)] : -20
}

function findPause(envelope, low, high, near, threshold) {
  const last = Math.min(envelope.length, frameAt(high))
  let best = null
  let run = -1
  // 停顿要在窗口里开始；到窗口边上还没完的，往后跟到它结束，免得把下一句的句首算早。
  for (let index = Math.max(0, frameAt(low)); index <= last || run >= 0; index += 1) {
    const quiet = index < envelope.length && (index < last || run >= 0) && envelope[index] < threshold
    if (quiet && run < 0) run = index
    if (quiet || run < 0) continue
    const start = run * FRAME_SECONDS
    const end = index * FRAME_SECONDS
    run = -1
    if (end - start < MIN_PAUSE - 1e-9) continue
    const distance = near < start ? start - near : Math.max(0, near - end)
    const score = Math.min(end - start, LONG_PAUSE) - distance * DISTANCE_WEIGHT
    if (!best || score > best.score) best = { start, end, score }
  }
  return best
}

/**
 * 两句连着说、中间没有停顿：在标注附近最安静的 30 毫秒处分开。离标注越远扣分越多，
 * 不然会找到下一句第一个词后面去（「No. | I didn't」）。
 */
function quietestPoint(envelope, low, high, near) {
  let best = low
  let least = Infinity
  for (let index = Math.max(1, frameAt(low)); index < Math.min(envelope.length - 1, frameAt(high)); index += 1) {
    const level = (envelope[index - 1] + envelope[index] + envelope[index + 1]) / 3
      + Math.abs(index * FRAME_SECONDS - near) * SPLIT_DB_PER_SECOND
    if (level < least) { least = level; best = index * FRAME_SECONDS }
  }
  return best
}

const cents = value => Math.round(value * 100) / 100

/**
 * 一段材料读一遍的各句：marks 是 [{ start, end, chars }]（按先后）。返回等长的 [{ start, end }]。
 * 前后两句共用一个句界，所以不会互相压着。
 */
export function sentenceEdges(envelope, marks) {
  const levels = marks.map(mark => speechLevel(envelope, mark))
  const out = marks.map(({ start, end }) => ({ start, end }))
  for (let index = 0; index <= marks.length; index += 1) {
    const before = marks[index - 1]
    const after = marks[index]
    const left = before?.end ?? after.start
    const right = after?.start ?? before.end
    const quiet = Math.max(QUIET_FLOOR_DB, Math.min(levels[index - 1] ?? Infinity, levels[index] ?? Infinity) - QUIET_BELOW_SPEECH_DB)
    const low = Math.max(left - SEARCH_BACK, before ? (before.start + before.end) / 2 : 0)
    const high = Math.min(right + SEARCH_AHEAD, after ? Math.max(right + 0.1, after.end - 0.15) : Infinity)
    let pause = null
    for (const relax of RELAX_DB) if ((pause = findPause(envelope, low, high, left + 0.15, quiet + relax))) break
    if (pause) {
      if (before) out[index - 1].end = after ? Math.min(pause.start + TAIL_KEEP, (pause.start + pause.end) / 2) : pause.start + TAIL_KEEP
      if (after) out[index].start = Math.max(pause.end - LEAD_KEEP, before ? (pause.start + pause.end) / 2 : 0)
    } else {
      const split = quietestPoint(envelope, left - 0.05, Math.max(left, right) + 0.4, left)
      // 录音掐头去尾、段落两头没有停顿：至少放满标注的那一截。
      if (before) out[index - 1].end = after ? split : Math.max(split, before.end)
      if (after) out[index].start = before ? split : Math.min(split, after.start)
    }
  }
  // 标注错位的句子不挪起点，只把句尾放宽到不碰下一句。
  out.forEach((edge, index) => {
    const mark = marks[index]
    if (edge.end - edge.start >= Math.max(0.2, (mark.chars ?? 0) / MAX_CHARS_PER_SECOND)) return
    edge.start = Math.max(mark.start, out[index - 1]?.end ?? 0)
    edge.end = Math.max(mark.end, Math.min(mark.end + TAIL_KEEP, out[index + 1]?.start ?? Infinity))
  })
  for (let index = 0; index < out.length; index += 1) {
    const edge = { start: cents(Math.max(out[index].start, out[index - 1]?.end ?? 0)), end: cents(out[index].end) }
    out[index] = edge.end > edge.start ? edge : { start: marks[index].start, end: marks[index].end }
  }
  return out
}

/** 整份讲评（存着的原样）→ { 句 id: [[起, 止], …每一遍] }。每算完一段的一遍让一次。 */
export function* analysisEdgeSteps(envelope, analysis) {
  const out = {}
  const seconds = envelope.length * FRAME_SECONDS
  for (const material of Object.values(analysis?.materials ?? {})) {
    const sentences = (material?.sentences ?? []).filter(sentence => sentence?.passes?.length)
    const passes = sentences[0]?.passes.length ?? 0
    if (sentences.some(sentence => sentence.passes.length !== passes)) continue
    for (const sentence of sentences) out[sentence.id] = []
    for (let pass = 0; pass < passes; pass += 1) {
      if (sentences.at(-1).passes[pass].end > seconds + 1) throw new Error('录音比逐句时间短，没有解完')
      const marks = sentences.map(sentence => ({ ...sentence.passes[pass], chars: String(sentence.en ?? '').length }))
      sentenceEdges(envelope, marks).forEach(({ start, end }, index) => out[sentences[index].id].push([start, end]))
      yield 'material'
    }
  }
  return out
}

/** 一口气算完：脚本和检查用，服务里走 analysisEdgeSteps。 */
export const analysisEdges = (envelope, analysis) => drainSteps(analysisEdgeSteps(envelope, analysis))

/**
 * 读出的句子（印刷折行可能已合成一句，mergedIds 是原句 id）换上播放用的起止，标 fitted。
 * bounds：这一段录音的起止，分享题本只有这一截，不许越过。有一句对不上，整段原样。
 */
export function sentencesWithEdges(sentences, edges, bounds = null) {
  if (!edges || !Array.isArray(sentences) || !sentences.length) return sentences
  const last = []
  const out = []
  for (const sentence of sentences) {
    const head = edges[sentence?.id]
    const tail = edges[sentence?.mergedIds?.at(-1) ?? sentence?.id]
    if (!sentence?.passes?.length || head?.length !== sentence.passes.length || tail?.length !== head.length) return sentences
    const passes = sentence.passes.map((_pass, index) => {
      const start = Math.max(head[index][0], bounds?.startSeconds ?? 0, last[index] ?? 0)
      const end = Math.min(tail[index][1], bounds?.endSeconds ?? Infinity)
      last[index] = end
      return { start, end }
    })
    out.push({ ...sentence, passes, fitted: true })
  }
  // 第一遍的最后一句不能压到第二遍的第一句。
  const [first] = out.at(-1).passes
  if (out[0].passes[1]) first.end = Math.min(first.end, out[0].passes[1].start)
  return out.every(({ passes }) => passes.every(({ start, end }) => end > start)) ? out : sentences
}

/** 整份讲评（已经整理成给人看的样子）换上播放用的起止。boundsOf(segmentId) 可给每段录音的起止。 */
export function analysisWithEdges(analysis, edges, boundsOf = () => null) {
  if (!edges || !analysis?.materials) return analysis
  return { ...analysis, materials: Object.fromEntries(Object.entries(analysis.materials).map(([id, material]) => [id,
    Array.isArray(material?.sentences) ? { ...material, sentences: sentencesWithEdges(material.sentences, edges, boundsOf(id)) } : material])) }
}

/** 单段播放最多比存着的止点多放这么久（BUB-740）。 */
const TAIL_REACH = 1

/** 存着的讲评 → { 段 id: 末句最后一遍放到哪 }。末句和算好的遍数对不上的段不给。 */
export function segmentTails(analysis, edges) {
  const out = {}
  for (const [id, material] of Object.entries(analysis?.materials ?? {})) {
    const last = (material?.sentences ?? []).filter(sentence => sentence?.passes?.length).at(-1)
    const passes = last && edges?.[last.id]
    if (passes?.length && passes.length === last.passes.length) out[id] = passes.at(-1)[1]
  }
  return out
}

/** 量止点要的一小截录音：止点前这么久（定人声多响）、止点后这么久（找静音，含停顿本身的长度）。 */
export const TAIL_WINDOW = { before: 2.5, after: TAIL_REACH + 0.3 }

/**
 * 末句时间到不了止点的段：没有逐句时间，或者只记了第一遍。它们不能靠 segmentTails 放长，要听止点上的声音。
 * 到得了的（末句放到止点前 1 秒以内或更晚）不在这里，照旧按末句放。
 */
export function unreachedSegments(audio, tails) {
  return (audio?.segments ?? []).filter(({ segmentId, endSeconds }) => !(tails?.[segmentId] >= endSeconds - TAIL_REACH))
}

/**
 * 止点压在声音上，就放到后面第一处静音的开头（BUB-740）。envelope 是从 end - TAIL_WINDOW.before 起的一小截，
 * limit 是下一段起点或录音末尾。1 秒内、limit 之前没有静音就不动，给 { kept: 原因 }，不拿 1 秒顶满。
 */
export function quietAfter(envelope, end, limit = Infinity) {
  const from = Math.max(0, end - TAIL_WINDOW.before)
  const at = frameAt(end - from)
  if (envelope.length < at + 10) return { kept: '录音到头' }
  const speech = speechLevel(envelope, { start: 0, end: end - from })
  const silent = Math.max(QUIET_FLOOR_DB, speech - QUIET_BELOW_SPEECH_DB)
  for (let index = at - 5; index < at + 10; index += 5) {
    const block = envelope.subarray(Math.max(0, index), index + 5)
    if (block.reduce((sum, value) => sum + value, 0) / block.length < silent) return { kept: '止点已静音' }
  }
  const need = Math.round(MIN_PAUSE / FRAME_SECONDS)
  for (const relax of RELAX_DB) {
    const threshold = silent + relax
    let run = 0
    for (let index = at; index < envelope.length; index += 1) {
      run = envelope[index] < threshold ? run + 1 : 0
      if (run < need) continue
      const quiet = cents(from + (index - need + 1) * FRAME_SECONDS)
      if (quiet > end + TAIL_REACH) break
      return quiet > limit ? { kept: '静音前就到下一段' } : quiet > end ? { end: quiet } : { kept: '止点已静音' }
    }
  }
  return { kept: '1 秒内没有静音' }
}

/** 下一段从哪起，没有下一段就是录音末尾。 */
export const segmentLimit = (audio, segment) => Math.min(audio.durationSeconds ?? Infinity,
  ...audio.segments.filter(other => other !== segment && other.startSeconds > segment.startSeconds).map(other => other.startSeconds))

/**
 * 单段播放放到最后一个词念完（BUB-740）：旧切点有的正好压在识别给的词尾上，词还有 0.2–0.7 秒没念完。
 * 止点取「存着的」和「末句放到哪」（末句时间到不了的段是「止点后哪里静下来」）里较晚的，最多多放 1 秒，不越过下一段的起点和录音末尾；起点不动，只会放长。
 * 挪过的段带 storedEndSeconds，走查这类要按存着的切点干活的脚本用 storedListeningAudio 换回去。
 */
export function listeningAudioWithTails(audio, tails) {
  if (!tails || !Array.isArray(audio?.segments)) return audio
  let moved = false
  const segments = audio.segments.map(segment => {
    const { segmentId, endSeconds } = segment
    const end = Math.min(tails[segmentId] ?? endSeconds, cents(endSeconds + TAIL_REACH), segmentLimit(audio, segment))
    if (!(end > endSeconds)) return segment
    moved = true
    return { ...segment, endSeconds: end, storedEndSeconds: endSeconds }
  })
  return moved ? { ...audio, segments } : audio
}

export function storedListeningAudio(audio) {
  if (!audio?.segments?.some(segment => segment.storedEndSeconds !== undefined)) return audio
  return { ...audio, segments: audio.segments.map(({ storedEndSeconds, ...segment }) => storedEndSeconds === undefined ? segment : { ...segment, endSeconds: storedEndSeconds }) }
}
