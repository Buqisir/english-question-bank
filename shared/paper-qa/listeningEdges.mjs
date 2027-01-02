// Listening single-segment edge rules shared by import QA and the online walk-through.
// Calibrated 2026-12-08 on 4 soft-published papers (40 segments) by the walk-through thread:
// the "something before the first word" at a segment head was always the residue of the
// two-tone cue ("叮", ~2.5 kHz + ~2.04 kHz), never Chinese speech; Whisper language ID
// hallucinates English on a pure tone, so the cue is recognized by loudness + dominant frequency.
// 2026-12-08 (2026 Zhejiang Jan, segments 1–3): a spoken Chinese prompt (「回答第一小题」) can also
// spill past the cut. Parakeet hears no Chinese, so Chinese words from any one engine between the
// cut start and the first transcript word fail on their own (L1.cjk-prompt-before-first-word).
//
// 2026-12-29 (BUB-770): a sound, a pause, then the first word is always something that is not the material
// (prompt residue, cue, question number); it fails. Sound that runs into the first word stays a candidate.
//
// v4 (BUB-770): the same at the tail. After the last transcript word, a pause and then something else before
// the cut end is the next announcement or a cue: it fails when it is a cue, Chinese, or both engines hear
// words; a sound without words (a door, laughter) stays a candidate.
//
// v5 (BUB-825): recognition stretches the first or last word over the silence beside it, so 起点切在词中间 and a
// 末词截字 heard by one engine only are not reported when all that the recognition gives that word beside the cut is silent (quietCuts).
//
// Times: a head window starts HEAD_LEAD seconds before the cut start; a tail window starts
// TAIL_LEAD seconds before the cut end. Engine words are { text, start, end } relative to their window.

export const LISTENING_EDGE_RULES_VERSION = 'listening-edge-rules-v5'
export const LISTENING_EDGE = Object.freeze({
  headLeadSeconds: 1, tailLeadSeconds: 4,
  frameSeconds: 0.025, loudDb: -45, minLoudSeconds: 0.15,
  cueLowHz: 1900, cueHighHz: 2700,
  firstWordsMatched: 2, firstWordsLooked: 4, maxFirstWordSeconds: 3,
  // A word ending this close before the cut start is the previous segment's, not an overcut.
  boundaryTolerance: 0.05,
  // At the tail: a pause this long after the last transcript word, and a word starting this far before the cut end.
  trailingPause: 0.25, trailingInside: 0.15,
  // The least that must be silent on both sides of the start and after the end, and how far below the speech that is.
  quietStart: 0.1, quietEnd: 0.15, belowSpeechDb: 25,
})

const norm = (text) => String(text ?? '').toLowerCase().replace(/’/gu, "'").replace(/[^a-z0-9]/gu, '')
const tokens = (text) => String(text ?? '').split(/\s+/u).map(norm).filter(Boolean)

// Transcript shapes seen online: materials[].sentences[].en, or transcript text with "W:"/"M:" prefixes.
export function transcriptSentences(material) {
  if (Array.isArray(material?.sentences)) return material.sentences.map((sentence) => sentence.en).filter(Boolean)
  return String(material?.transcript ?? '').split('\n').map((line) => line.replace(/^\s*[A-Z][a-z]?\s*:\s*/u, '').trim())
    .filter(Boolean)
}

const frameDb = (samples, at, frame) => {
  let sum = 0
  for (let i = at; i < at + frame; i += 1) sum += samples[i] * samples[i]
  return 10 * Math.log10(sum / frame + 1e-12)
}

/**
 * Asks the recording whether nothing is said around a cut. `head`, `tail`: the two windows. Returns
 * { start(from), end(to) } in window seconds: silent from `from` to just after the start, and from the end to `to`.
 * Silent is measured against the speech in the same window, so a quiet recording is not taken for silence.
 */
export function quietCuts({ head, tail }, rate = 16000) {
  const { frameSeconds, loudDb, belowSpeechDb, headLeadSeconds, tailLeadSeconds, quietStart, quietEnd } = LISTENING_EDGE
  const frame = Math.round(frameSeconds * rate)
  const measure = samples => {
    const levels = []
    for (let at = 0; at + frame <= (samples?.length ?? 0); at += frame) levels.push(frameDb(samples, at, frame))
    const speech = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.9)]
    const silent = Math.min(loudDb, speech - belowSpeechDb)
    return (from, to) => {
      const span = levels.slice(Math.max(0, Math.round(from / frameSeconds)), Math.round(to / frameSeconds))
      return span.length > 0 && to / frameSeconds <= levels.length && span.every(level => level < silent)
    }
  }
  const [before, after] = [measure(head), measure(tail)]
  return { start: from => before(Math.min(from, headLeadSeconds - quietStart), headLeadSeconds + quietStart),
    // The sound may still be dying away in the first frame.
    end: to => after(tailLeadSeconds + frameSeconds, Math.max(to, tailLeadSeconds + quietEnd)) }
}

// samples: mono PCM in [-1, 1] at `rate`; the span [from, to] seconds is the stretch between the
// cut start and just before the first transcript word.
export function measureHeadSpill(samples, rate, from, to) {
  const { frameSeconds, loudDb } = LISTENING_EDGE
  const frame = Math.round(frameSeconds * rate)
  const start = Math.max(0, Math.round(from * rate))
  const stop = Math.min(samples.length, Math.round(to * rate))
  const loud = []
  for (let at = start; at + frame <= stop; at += frame) {
    let sum = 0
    for (let i = at; i < at + frame; i += 1) sum += samples[i] * samples[i]
    if (20 * Math.log10(Math.sqrt(sum / frame) + 1e-9) > loudDb) loud.push(at)
  }
  if (!loud.length) return { loudSeconds: 0, lastLoudSeconds: 0, peakHz: null }
  const chunk = samples.subarray(loud[0], loud.at(-1) + frame)
  return { loudSeconds: round(loud.length * frameSeconds), lastLoudSeconds: round((loud.at(-1) + frame - start) / rate),
    peakHz: Math.round(dominantFrequency(chunk, rate)) }
}

function round(value) { return Math.round(value * 100) / 100 }

// Hann-windowed power spectrum on the next power of two; returns the strongest bin's frequency.
function dominantFrequency(chunk, rate) {
  let size = 1
  while (size < chunk.length) size *= 2
  const re = new Float64Array(size)
  const im = new Float64Array(size)
  for (let i = 0; i < chunk.length; i += 1) re[i] = chunk[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, chunk.length - 1)))
  fft(re, im)
  let best = 1
  for (let k = 2; k < size / 2; k += 1) if (re[k] ** 2 + im[k] ** 2 > re[best] ** 2 + im[best] ** 2) best = k
  return (best * rate) / size
}

function fft(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]] }
  }
  for (let len = 2; len <= n; len *= 2) {
    const angle = (-2 * Math.PI) / len
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k += 1) {
        const wr = Math.cos(angle * k)
        const wi = Math.sin(angle * k)
        const a = i + k
        const b = a + len / 2
        const tr = re[b] * wr - im[b] * wi
        const ti = re[b] * wi + im[b] * wr
        re[b] = re[a] - tr; im[b] = im[a] - ti
        re[a] += tr; im[a] += ti
      }
    }
  }
}

const CJK_WORD = /[\p{Script=Han}]/u

// Chinese words that end after the cut start and begin before the first transcript word (or
// within the first-word limit when the first words were not found).
function cjkBeforeFirst(words, head) {
  const { headLeadSeconds: lead, boundaryTolerance, maxFirstWordSeconds } = LISTENING_EDGE
  const limit = lead + (head ? head.firstStart : maxFirstWordSeconds)
  return words.filter((word) => CJK_WORD.test(word.text) && word.end > lead + boundaryTolerance && word.start < limit)
}

function headOf(words, first) {
  const { headLeadSeconds: lead, firstWordsMatched, boundaryTolerance } = LISTENING_EDGE
  for (let i = 0; i < words.length; i += 1) {
    if (words[i].end <= lead - 0.1) continue
    const score = first.reduce((sum, token, k) => sum + (norm(words[i + k]?.text) === token ? 1 : 0), 0)
    if (score >= Math.min(firstWordsMatched, first.length)) {
      return {
        firstStart: round(words[i].start - lead),
        extra: words.slice(0, i).filter((word) => word.end > lead + boundaryTolerance),
        // A Chinese prompt across the cut is reported by L1.cjk-prompt-before-first-word.
        straddle: words.filter((word) => word.start < lead - boundaryTolerance && word.end > lead + boundaryTolerance
          && !CJK_WORD.test(word.text)),
      }
    }
  }
  return null
}

function tailOf(words, last) {
  const lead = LISTENING_EDGE.tailLeadSeconds
  let found = null
  for (const word of words) if (last.includes(norm(word.text)) && word.start < lead) found = word
  return found ? round(found.end - lead) : null
}

// Words between the last transcript word and the cut end that come after a pause.
function trailingOf(words, tailEnd) {
  const { tailLeadSeconds: lead, trailingPause, trailingInside } = LISTENING_EDGE
  if (tailEnd === null) return []
  const after = words.filter((word) => word.start >= lead + tailEnd - 0.01)
  const at = after.findIndex((word, i) => word.start - (i ? after[i - 1].end : lead + tailEnd) >= trailingPause)
  return at < 0 ? [] : after.slice(at).filter((word) => word.start < lead - trailingInside)
}

// engines: { [name]: { head: words[], tail: words[] } }; spill: measureHeadSpill() result or null;
// quiet: quietCuts() result. intrusion, trailing: soundBeforeVoice(), soundAfterVoice() results (server/listening-edges/rule.mjs) or null.
export function judgeListeningEdges({ sentences, engines, spill, intrusion = null, trailing = null, quiet = null }) {
  const first = tokens(sentences[0]).slice(0, LISTENING_EDGE.firstWordsLooked)
  const last = tokens(sentences.at(-1)).slice(-3)
  const names = Object.keys(engines)
  const per = Object.fromEntries(names.map((name) => {
    const head = headOf(engines[name].head || [], first)
    return [name, { head, cjk: cjkBeforeFirst(engines[name].head || [], head), tailEnd: tailOf(engines[name].tail || [], last) }]
  }))
  const findings = []
  const byAll = (test) => names.length > 0 && names.every((name) => test(per[name]))
  const bySome = (test) => names.some((name) => test(per[name]))
  const add = (ruleId, all, message, detail) => findings.push({ ruleId, level: all ? 'fail' : 'candidate', message, detail })

  const { minLoudSeconds, cueLowHz, cueHighHz, maxFirstWordSeconds } = LISTENING_EDGE
  const loud = spill && spill.loudSeconds >= minLoudSeconds
  if (loud || intrusion) {
    const cue = loud && spill.peakHz !== null && spill.peakHz > cueLowHz && spill.peakHz < cueHighHz
    findings.push({ ruleId: cue ? 'L1.cue-tone-residue' : 'L1.sound-before-first-word', level: cue || intrusion ? 'fail' : 'candidate',
      message: cue ? `开头残留提示音 ${spill.loudSeconds} 秒` : intrusion ? `开头多出 ${intrusion.seconds} 秒别的声音，停一下才开口，起点应在 ${intrusion.start} 秒` : `开头首词前有 ${spill.loudSeconds} 秒人声或杂音`,
      detail: { ...spill, ...(intrusion && { intrusion }) } })
  }
  // One engine is enough: the English-only engine cannot hear Chinese at all.
  const cjk = (entry) => entry.cjk.length > 0
  const texts = (list) => list?.map((word) => word.text)
  if (bySome(cjk)) findings.push({ ruleId: 'L1.cjk-prompt-before-first-word', level: 'fail', message: '开头混入中文提示语',
    detail: Object.fromEntries(names.map((name) => [name, texts(per[name].cjk)])) })
  // Once a Chinese prompt is found, any engine's words in the same time span are that prompt
  // misheard (Parakeet: 「With a teacher tea.」), not separate findings.
  const prompt = names.flatMap((name) => per[name].cjk)
  const inPrompt = (word) => prompt.some((cue) => word.start < cue.end && cue.start < word.end)
  for (const name of names) {
    const head = per[name].head
    if (head) per[name].head = { ...head, extra: head.extra.filter((word) => !inPrompt(word)), straddle: head.straddle.filter((word) => !inPrompt(word)) }
  }
  const extra = (entry) => entry.head?.extra.length > 0
  if (bySome(extra)) add('L1.words-before-first-word', byAll(extra), '起点到原文稿首词之间识别出别的词',
    Object.fromEntries(names.map((name) => [name, texts(per[name].head?.extra)])))
  const missing = (entry) => !entry.head || entry.head.firstStart > maxFirstWordSeconds
  if (bySome(missing)) add('L2.first-words-missing', byAll(missing), '原文稿首句前几个词不在起点后 3 秒内，疑似开头少切',
    Object.fromEntries(names.map((name) => [name, per[name].head?.firstStart ?? null])))
  const straddle = (entry) => entry.head?.straddle.length > 0
  const stretched = names.flatMap((name) => per[name].head?.straddle ?? [])
  if (bySome(straddle) && !quiet?.start(Math.min(...stretched.map((word) => word.start)))) findings.push({ ruleId: 'L2.start-inside-word', level: 'candidate', message: '起点切在词中间',
    detail: Object.fromEntries(names.map((name) => [name, texts(per[name].head?.straddle)])) })
  const clipped = (entry) => entry.tailEnd !== null && entry.tailEnd > 0
  // Every closing word any engine hears, so one that is said after the cut is not taken for silence.
  const closing = names.flatMap((name) => (engines[name].tail || []).filter((word) => last.includes(norm(word.text))).map((word) => word.end))
  if (bySome(clipped) && (byAll(clipped) || !quiet?.end(Math.max(...closing)))) add('L3.tail-clipped', byAll(clipped), '末词结束晚于切点终点，疑似截字',
    Object.fromEntries(names.map((name) => [name, per[name].tailEnd])))
  const later = Object.fromEntries(names.map((name) => [name, trailingOf(engines[name].tail || [], per[name].tailEnd)]))
  const heardAfter = names.filter((name) => later[name].length)
  if (heardAfter.length || trailing) {
    const fail = trailing?.tone || heardAfter.some((name) => later[name].some((word) => CJK_WORD.test(word.text))) || (names.length > 0 && heardAfter.length === names.length)
    findings.push({ ruleId: 'L3.sound-after-last-word', level: fail ? 'fail' : 'candidate',
      message: trailing?.tone ? '末词念完停了一下，止点前又有提示音' : heardAfter.length ? '末词念完停了一下，止点前又有别的话' : '末词念完停了一下，止点前又有别的声音',
      detail: { ...(trailing ?? {}), ...Object.fromEntries(names.map((name) => [name, texts(later[name])])) } })
  }
  const noTail = (entry) => entry.tailEnd === null
  if (bySome(noTail)) findings.push({ ruleId: 'L3.last-words-not-found', level: 'candidate', message: '终点前找不到原文稿末句的词',
    detail: Object.fromEntries(names.map((name) => [name, per[name].tailEnd])) })
  return { firstStart: Object.fromEntries(names.map((name) => [name, per[name].head?.firstStart ?? null])),
    tailEnd: Object.fromEntries(names.map((name) => [name, per[name].tailEnd])), findings }
}
