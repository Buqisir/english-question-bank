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

/** 边收 PCM 边算响度（dBFS，每 10 毫秒一个）和过零次数（分得出提示音和人声），不把整卷留在内存里。 */
export function createEnvelope(sampleRate) {
  const size = Math.round(sampleRate * FRAME_SECONDS)
  let values = new Float32Array(120_000)
  let crossed = new Uint8Array(120_000)
  let count = 0
  let filled = 0
  let sum = 0
  let squares = 0
  let crossings = 0
  let previous = 0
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
        if (sample < 0 !== previous < 0) crossings += 1
        previous = sample
        filled += 1
        if (filled < size) continue
        const mean = sum / size
        if (count === values.length) {
          const larger = new Float32Array(count * 2); larger.set(values); values = larger
          const more = new Uint8Array(count * 2); more.set(crossed); crossed = more
        }
        values[count] = 10 * Math.log10(Math.max(0, squares / size - mean * mean) + 1e-12)
        crossed[count] = Math.min(255, crossings)
        count += 1
        crossings = 0
        filled = 0
        sum = 0
        squares = 0
      }
    },
    values: () => values.subarray(0, count),
    crossings: () => crossed.subarray(0, count),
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

/** 量起点要的一小截录音：起点前一点，到首句开口后这么久（定人声多响）；不知道首句在哪就从起点往后量 blind 秒。 */
export const HEAD_WINDOW = { before: 0.3, after: 2.5, blind: 5 }
/** 报题和对话之间的停顿至少这么久；首句从哪放已经带 0.12 秒，再往前留这么多，点开不急（Owner 12-29：缓冲一下）。 */
const HEAD_PAUSE = 0.25
const HEAD_LEAD = 0.2
/** 不知道首句在哪时：声音要跨着起点，1.2 秒内念完，后面停这么久，才当报题。 */
const BLIND_REACH = 1.2
const BLIND_PAUSE = 0.5
/** 起点落在一句话中间时，那半句后面跟着提示音就是报题，可以长到这么久。 */
const CUT_REACH = 2
/** 起点后念得比这还久的不是半句报题，可能是第一遍对话：不去掉。 */
const CUT_SPOKEN = 3.5
/** 短于这个的响动当静音里的杂点。 */
const SPECK = 0.03
/** 首句两遍的长短差得比这多，说明首句的起点没找准，不拿它定段头。 */
const PASSES_AGREE = 0.3
/**
 * 开头叫一声名字（Linda, I need you…）常隔着停顿，会被当成首句前的另一截声音。短于 CALLED 秒又对得上这种句子的，算对话，不去掉；
 * 「Text 3」「回答第 3 小题」都比它长。开口不早于识别给的首词 SAID 秒的那一截也算对话。
 */
const CALLED = 0.7
const SAID = 0.3
const SAID_LATE = 0.5

/** 起点前后这截声音够不够响、够不够长：比人声低不到这么多分贝的加起来有 HEARD 秒，才听得出来；更轻更短的是底噪和杂点。 */
const HEARD_BELOW_SPEECH_DB = 25
const HEARD = 0.1
/** 挪得比这还多，说明存着的起点或首句时间本身错位，不自动挪。 */
const HEAD_REACH = 8
/** 不知道首句在哪时只敢挪这么多：再远就可能把第一句整句跳过去。 */
const BLIND_MOVE = 2.5
/** 从提示音后面放起不怕跳过首句，量得到的范围里都敢挪。 */
const TONE_MOVE = 4.8
/** 起点到首句之间除了那句报题只有提示音（读题的空档），可以挪这么远。 */
const WAIT_REACH = 30
const UNSURE = '不知道首句在哪，不挪这么远'
/** 真开口比首句的时间晚这么多，才算首词被拉长、盖住了提示音。 */
const COVERED = 0.3
const LONG_CUT = '起点后念了太久，不像报题'
/** 提示音是 1900–2700 赫兹的单音（shared/paper-qa/listeningEdges.mjs 量过）：每 10 毫秒过零 38–54 次。这样的帧占到八成、够 0.1 秒，就不是人声。 */
const TONE_CROSSINGS = [38, 54]
const TONE_SHARE = 0.8
const TONE = 0.1

/** 句子开头几个词以内就断开（「Linda, …」「Good morning. …」），开口后可能停一下。 */
const breaksWithin = (text, words) => new RegExp(`^[^\\s,.?!]+(?: [^\\s,.?!]+){0,${words - 1}}[,.?!]`, 'u').test(String(text ?? '').replace(/^\s*(?:\d+\.\s*)?(?:[A-Z][a-z]*\s*:\s*)?/u, ''))

/**
 * 存着的讲评 → { 段 id: { start: 首句第一遍从哪放, said: 识别给的首词, called: 开头像不像叫人 } }。
 * 没有逐句时间、首句两遍长短对不上的段，start 是 null，called 放宽到开头六个词以内断开。
 */
export function segmentHeads(analysis, edges) {
  const out = {}
  for (const [id, material] of Object.entries(analysis?.materials ?? {})) {
    const first = (material?.sentences ?? []).find(sentence => sentence?.passes?.length)
    const passes = first && edges?.[first.id]
    const seconds = passes?.length === first?.passes.length ? passes?.map(([start, end]) => end - start) : null
    const text = first?.en ?? material?.transcript
    out[id] = seconds?.length && Math.max(...seconds) - Math.min(...seconds) <= PASSES_AGREE
      ? { start: passes[0][0], said: first.passes[0].start, called: breaksWithin(text, 2) }
      : { start: null, called: !text || breaksWithin(text, 6) }
  }
  return out
}

/**
 * 段的起点是「首词前 1 秒」，报题念得近的会把「回答第 1 小题」的「小题」两个字带进来。首句开口前有一段静音、
 * 静音前面起点后面还有声音，就从静音里开始放。envelope 是从 start - HEAD_WINDOW.before 起的一小截，head 是 segmentHeads 给的这一段。
 * 找不到够长的静音就不动，给 { kept: 原因 }。
 *
 * 不知道首句在哪（head 没有 start）：声音跨着起点，说明是前面一句话的后半截；不跨着的，只有原文开头不会停顿时才不算对话。
 * 给了 crossings（每帧过零次数）还认得出提示音：提示音不会是对话，首句的时间靠不住时就从最后一声提示音后面放起。
 */
export function startAfterSound(envelope, start, head = null, crossings = null) {
  const from = Math.max(0, start - HEAD_WINDOW.before)
  const at = frameAt(start - from)
  const known = Number.isFinite(head?.start)
  const first = known && frameAt(head.start - from)
  if (known && !(first > at)) return { kept: '起点就是首句' }
  const speech = speechLevel(envelope, { start: known ? head.start - from : 0, end: Math.min(envelope.length * FRAME_SECONDS, known ? head.start - from + HEAD_WINDOW.after : Infinity) })
  const silent = Math.max(QUIET_FLOOR_DB, speech - QUIET_BELOW_SPEECH_DB)
  const speck = Math.round(SPECK / FRAME_SECONDS)
  const move = (quiet, voice, reach = known ? HEAD_REACH : BLIND_MOVE) => {
    if (envelope.subarray(at, quiet).filter(value => value > speech - HEARD_BELOW_SPEECH_DB).length * FRAME_SECONDS < HEARD) return { kept: '开头只有杂点' }
    const moved = cents(from + Math.max(quiet * FRAME_SECONDS + 0.05, voice * FRAME_SECONDS - HEAD_LEAD))
    if (moved - start > reach) return { kept: known ? '离首句太远' : UNSURE }
    return { start: moved, after: cents(from + quiet * FRAME_SECONDS - start) }
  }
  const tone = sound => isTone(envelope, crossings, sound, silent)
  /** 起点落在一句话中间：声音跨着起点，或者起点正好在两个字的缝里。给这截声音在起点后念完的那一帧，不是就给 null。 */
  const cutSound = relax => {
    const heard = soundsBetween(envelope, 0, envelope.length, silent + relax, Math.round(HEAD_PAUSE / FRAME_SECONDS), speck)
    const sound = heard.find(entry => entry.to > at + speck)
    return sound && sound.from < at - speck ? { ...sound, next: heard[heard.indexOf(sound) + 1] ?? null } : null
  }
  const cut = cutSound(0)
  /** 从最后一声提示音后面放起；没有提示音给 null。 */
  const afterTones = () => {
    for (const relax of crossings ? RELAX_DB : []) {
      const sounds = soundsBetween(envelope, at, envelope.length, silent + relax, Math.round(TONE / FRAME_SECONDS), speck)
      let last = -1
      for (const [index, sound] of sounds.entries()) {
        if (tone(sound)) last = index
        else if (last >= 0 || sound.to - at > Math.round((index || !cut ? BLIND_REACH : CUT_REACH) / FRAME_SECONDS)) break
      }
      const next = sounds[last + 1]
      const open = next && next.from - Math.round(LEAD_KEEP / FRAME_SECONDS)
      if (last >= 0 && next && next.from - sounds[last].to >= Math.round(HEAD_PAUSE / FRAME_SECONDS)
        && !(known && open > first && (relax || sounds.slice(0, last).some(entry => !tone(entry) && entry.to > first)))) return move(sounds[last].to, open, TONE_MOVE)
    }
    return null
  }
  const crosses = !envelope.subarray(Math.max(0, at - speck), at + speck).some(value => value < silent)
  if (!known) {
    const toned = afterTones()
    if (toned?.start || toned?.kept === UNSURE) return toned
    if (!crosses && (head?.called ?? true)) return { kept: '没有声音跨着起点' }
    for (const relax of RELAX_DB) {
      const begins = envelope.findIndex((value, index) => index >= at && value >= silent + relax)
      const gap = longQuiet(envelope, crosses ? at : Math.max(begins, at), silent + relax, Math.round(BLIND_PAUSE / FRAME_SECONDS), speck)
      if (gap && gap.from - at <= Math.round(BLIND_REACH / FRAME_SECONDS)) return move(gap.from, gap.to - Math.round(LEAD_KEEP / FRAME_SECONDS))
    }
    // 报题念完是读题的空档，量到头都没有再开口：从报题后面放起，空档留着。
    const quiet = cut && !cut.next && cut.to - at <= Math.round(BLIND_REACH / FRAME_SECONDS) && envelope.length - cut.to >= Math.round(1 / FRAME_SECONDS) ? cut.to : null
    return quiet === null ? { kept: '声音后没有够长的停顿' } : move(quiet, quiet)
  }
  const pause = Math.round(HEAD_PAUSE / FRAME_SECONDS)
  // 识别把首词拉长盖住了提示音：首句的时间落在提示音上或它后面的静音里，真开口在后面。
  const covered = afterTones()
  if (covered?.start > head.start + COVERED) return covered
  /** 首句的时间用不上时，只去掉起点落在中间的那半句：它在首句之前早就念完了。 */
  const short = sound => (sound.to - at) * FRAME_SECONDS <= CUT_SPOKEN
  const afterCut = () => {
    for (const relax of RELAX_DB) {
      const sound = cutSound(relax)
      if (sound?.next && sound.to <= first - pause && short(sound)) return move(sound.to, sound.next.from - Math.round(LEAD_KEEP / FRAME_SECONDS))
    }
    return null
  }
  for (const relax of RELAX_DB) {
    const sounds = soundsBetween(envelope, at, first, silent + relax, pause, speck)
    let open = first
    let near = false
    while (sounds.length) {
      const sound = sounds.at(-1)
      if (open - sound.to < pause) { near = true; break }
      const begins = from + sound.from * FRAME_SECONDS
      const spoken = !tone(sound) && !((crosses || cut) && sound.from <= (cut?.to ?? at) + speck) && (begins >= head.said - SAID || (head.called && (sound.to - sound.from) * FRAME_SECONDS < CALLED))
      if (!spoken) {
        if (!tone(sound) && !short(sound) && (crosses || cut) && sound.from <= (cut?.to ?? at) + speck) return { kept: LONG_CUT }
        // 中间只有提示音，是读题的空档；还有人声就可能是第一遍，不能跳。
        const waiting = sounds.some(tone) && sounds.every(entry => tone(entry) || (cut && entry.from <= cut.to && short(entry)))
        const found = move(sound.to, open, waiting ? WAIT_REACH : HEAD_REACH)
        return found.start ? found : afterCut() ?? found
      }
      open = sound.from - Math.round(LEAD_KEEP / FRAME_SECONDS)
      sounds.pop()
    }
    if (!near) return { kept: '开头没有别的声音' }
  }
  const found = afterTones()
  return found?.start ? found : afterCut() ?? found ?? { kept: '首句前没有静音' }
}

/**
 * 导题和走查用同一把尺子（BUB-770）：samples 是从 clipStart 起的 16 kHz 单声道录音（-1 到 1），said 是识别给的首词，都按整卷的秒。
 * 起点后先有一截够长的声音、停一下、再开口，给 { seconds: 起点后多久才静下来, start: 该从哪起 }，没有就是 null。
 */
export function soundBeforeVoice({ samples, clipStart, start, said, text }) {
  const envelope = createEnvelope(16_000)
  envelope.push(Buffer.from(Int16Array.from(samples, value => Math.max(-32768, Math.min(32767, Math.round(value * 32768)))).buffer))
  const from = Math.max(0, start - HEAD_WINDOW.before)
  const [levels, crossings] = [envelope.values(), envelope.crossings()].map(frames => frames.subarray(frameAt(from - clipStart), frameAt(said + HEAD_WINDOW.after - clipStart)))
  const begins = voiceBegins(levels, said - from)
  const found = startAfterSound(levels, start, { start: from + begins, said, called: breaksWithin(text, 2) }, crossings)
  return found.start ? { seconds: found.after, start: found.start } : null
}

/**
 * 末词念完、停了一下之后，到止点之间还有没有别的声音（下一段的报题、提示音）。samples 从录音的 clipStart 秒起，said 是识别给的末词念完的时刻。
 * 给 { seconds 离末词多远, tone 是不是提示音 }；没有给 null。
 */
export function soundAfterVoice({ samples, clipStart, end, said }) {
  const envelope = createEnvelope(16_000)
  envelope.push(Buffer.from(Int16Array.from(samples, value => Math.max(-32768, Math.min(32767, Math.round(value * 32768)))).buffer))
  const [levels, crossings] = [envelope.values(), envelope.crossings()]
  const at = Math.max(0, frameAt(said - clipStart) - 1)
  const speech = speechLevel(levels, { start: Math.max(0, said - clipStart - 2.5), end: said - clipStart })
  const silent = Math.max(QUIET_FLOOR_DB, speech - QUIET_BELOW_SPEECH_DB)
  const pause = Math.round(HEAD_PAUSE / FRAME_SECONDS)
  // 紧跟末词的那截是末词自己的尾音，和它之间停够了才算别的声音。
  let quiet = at
  while (quiet < levels.length && levels.subarray(quiet, quiet + pause).some(value => value >= silent)) quiet += 1
  const found = soundsBetween(levels, quiet, Math.min(levels.length, frameAt(end - clipStart)), silent, pause, Math.round(SPECK / FRAME_SECONDS))
    .find(sound => levels.subarray(sound.from, sound.to).filter(value => value > speech - HEARD_BELOW_SPEECH_DB).length * FRAME_SECONDS >= HEARD)
  return found ? { seconds: cents(found.from * FRAME_SECONDS + clipStart - said), tone: isTone(levels, crossings, found, silent) } : null
}

/** 这一截是不是提示音那样的单音。 */
function isTone(envelope, crossings, sound, silent) {
  const loud = Array.from({ length: sound.to - sound.from }, (_, index) => sound.from + index).filter(index => envelope[index] >= silent)
  return Boolean(crossings) && loud.length * FRAME_SECONDS >= TONE
    && loud.filter(index => crossings[index] >= TONE_CROSSINGS[0] && crossings[index] <= TONE_CROSSINGS[1]).length >= loud.length * TONE_SHARE
}

/** 识别给的首词常比真开口晚零点几秒：那一刻已经有声音，就退到这截声音的开头，最多退 SAID_LATE 秒。 */
function voiceBegins(envelope, said) {
  const silent = Math.max(QUIET_FLOOR_DB, speechLevel(envelope, { start: said, end: envelope.length * FRAME_SECONDS }) - QUIET_BELOW_SPEECH_DB)
  const at = frameAt(said)
  for (const relax of RELAX_DB) {
    let from = at
    while (from > 0 && envelope[from - 1] >= silent + relax) from -= 1
    if (from > 0 && (at - from) * FRAME_SECONDS <= SAID_LATE) return from * FRAME_SECONDS
  }
  return said
}

/** at 到 end 之间的一截截声音 { from, to }：隔得不到 pause 的算一截，短杂点不算。 */
function soundsBetween(envelope, at, end, threshold, pause, speck) {
  const out = []
  for (let index = at; index < end; index += 1) {
    if (envelope[index] < threshold) continue
    let to = index
    while (to < end && envelope[to] >= threshold) to += 1
    if (to - index > speck) {
      const last = out.at(-1)
      if (last && index - last.to < pause) last.to = to
      else out.push({ from: index, to })
    }
    index = to
  }
  return out
}

/** 从 at 往后第一处够长、后面还有声音的静音 { from, to }；短杂点不算打断。 */
function longQuiet(envelope, at, threshold, need, speck) {
  let from = null
  for (let index = at, loud = 0; index < envelope.length; index += 1) {
    if (envelope[index] < threshold) { from ??= index; loud = 0; continue }
    loud += 1
    if (from === null || loud <= speck) continue
    const to = index - loud + 1
    if (to - from >= need) return { from, to }
    from = null
  }
  return null
}

/** 下一段从哪起，没有下一段就是录音末尾。 */
export const segmentLimit = (audio, segment) => Math.min(audio.durationSeconds ?? Infinity,
  ...audio.segments.filter(other => other !== segment && other.startSeconds > segment.startSeconds).map(other => other.startSeconds))

/**
 * 单段播放放到最后一个词念完（BUB-740）：旧切点有的正好压在识别给的词尾上，词还有 0.2–0.7 秒没念完。
 * 止点取「存着的」和「末句放到哪」（末句时间到不了的段是「止点后哪里静下来」）里较晚的，最多多放 1 秒，不越过下一段的起点和录音末尾，只会放长。
 * 起点取「存着的」和「漏进的声音后面」里较晚的，只会往后挪。
 * 挪过的段带 storedStartSeconds、storedEndSeconds，走查这类要按存着的切点干活的脚本用 storedListeningAudio 换回去。
 */
export function listeningAudioWithEdges(audio, { starts = {}, ends = {} } = {}) {
  if (!Array.isArray(audio?.segments)) return audio
  let moved = false
  const segments = audio.segments.map(segment => {
    const { segmentId, startSeconds, endSeconds } = segment
    const end = Math.min(ends[segmentId] ?? endSeconds, cents(endSeconds + TAIL_REACH), segmentLimit(audio, segment))
    const start = starts[segmentId]
    const later = start > startSeconds && start < endSeconds
    const longer = end > endSeconds
    if (!later && !longer) return segment
    moved = true
    return { ...segment, ...(later && { startSeconds: start, storedStartSeconds: startSeconds }), ...(longer && { endSeconds: end, storedEndSeconds: endSeconds }) }
  })
  return moved ? { ...audio, segments } : audio
}

export function storedListeningAudio(audio) {
  if (!audio?.segments?.some(segment => segment.storedStartSeconds !== undefined || segment.storedEndSeconds !== undefined)) return audio
  return { ...audio, segments: audio.segments.map(({ storedStartSeconds, storedEndSeconds, ...segment }) => ({
    ...segment, startSeconds: storedStartSeconds ?? segment.startSeconds, endSeconds: storedEndSeconds ?? segment.endSeconds })) }
}
