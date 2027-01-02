import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeListeningEdges, measureHeadSpill, quietCuts, transcriptSentences } from './listeningEdges.mjs'

const rate = 16000
function tone(seconds, hz, amplitude = 0.3) {
  return Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / rate))
}
function concat(...parts) {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}
const silence = (seconds) => new Float32Array(Math.round(seconds * rate))
const words = (list) => list.map(([text, start, end]) => ({ text, start, end }))

test('a cue-tone residue after the cut start is recognized by its frequency', () => {
  const samples = concat(silence(1), tone(0.5, 2500), silence(1))
  const spill = measureHeadSpill(samples, rate, 1, 2.4)
  assert.ok(spill.loudSeconds >= 0.45 && spill.loudSeconds <= 0.55, String(spill.loudSeconds))
  assert.ok(Math.abs(spill.peakHz - 2500) < 20, String(spill.peakHz))
  const { findings } = judgeListeningEdges({ sentences: ['Hello there, Tom.'], engines: {}, spill })
  assert.deepEqual(findings.map((f) => [f.ruleId, f.level]), [['L1.cue-tone-residue', 'fail']])
})

test('low-frequency sound before the first word is only a candidate', () => {
  const spill = measureHeadSpill(concat(silence(1), tone(0.4, 300), silence(1)), rate, 1, 2.3)
  const { findings } = judgeListeningEdges({ sentences: ['Hello there.'], engines: {}, spill })
  assert.deepEqual(findings.map((f) => [f.ruleId, f.level]), [['L1.sound-before-first-word', 'candidate']])
  assert.equal(measureHeadSpill(silence(2), rate, 1, 2).loudSeconds, 0)
  // BUB-770: with a pause between that sound and the first word it cannot be the material.
  const [found] = judgeListeningEdges({ sentences: ['Hello there.'], engines: {}, spill, intrusion: { seconds: 0.58, start: 205.55 } }).findings
  assert.deepEqual([found.ruleId, found.level], ['L1.sound-before-first-word', 'fail'])
  assert.match(found.message, /多出 0.58 秒.*205.55 秒/u)
})

const sentences = ['Rose, are you coming to the party?', 'Yes, I will be there at eight.']
const clean = {
  head: words([['rose', 1.3, 1.6], ['are', 1.62, 1.75], ['you', 1.76, 1.9], ['coming', 1.9, 2.3]]),
  tail: words([['there', 3.1, 3.4], ['at', 3.42, 3.5], ['eight', 3.52, 3.85]]),
}

test('a clean cut passes; one engine mishearing the first name still matches', () => {
  const misheard = { ...clean, head: words([['ruth', 1.3, 1.6], ['are', 1.62, 1.75], ['you', 1.76, 1.9], ['coming', 1.9, 2.3]]) }
  assert.deepEqual(judgeListeningEdges({ sentences, engines: { P: clean, W: misheard }, spill: null }).findings, [])
})

test('extra words before the first transcript word fail only when both engines hear them', () => {
  const extra = { ...clean, head: words([['text', 1.05, 1.3], ['two', 1.32, 1.5], ...clean.head.map((w) => [w.text, w.start + 0.6, w.end + 0.6])]) }
  const both = judgeListeningEdges({ sentences, engines: { P: extra, W: extra }, spill: null }).findings
  assert.deepEqual(both.map((f) => [f.ruleId, f.level]), [['L1.words-before-first-word', 'fail']])
  const one = judgeListeningEdges({ sentences, engines: { P: extra, W: clean }, spill: null }).findings
  assert.deepEqual(one.map((f) => [f.ruleId, f.level]), [['L1.words-before-first-word', 'candidate']])
  // The previous segment's last word ending before the cut start is not an overcut.
  const previous = { ...clean, head: words([['bye', 0.4, 0.9], ...clean.head.map((w) => [w.text, w.start, w.end])]) }
  assert.deepEqual(judgeListeningEdges({ sentences, engines: { P: previous, W: previous }, spill: null }).findings, [])
})

test('missing first words and a clipped tail', () => {
  const late = { ...clean, head: words([['coming', 1.1, 1.4], ['to', 1.4, 1.5], ['the', 1.5, 1.6]]) }
  const head = judgeListeningEdges({ sentences, engines: { P: late, W: late }, spill: null }).findings
  assert.deepEqual(head.map((f) => [f.ruleId, f.level]), [['L2.first-words-missing', 'fail']])
  const clipped = { ...clean, tail: words([['there', 3.3, 3.6], ['at', 3.62, 3.7], ['eight', 3.72, 4.2]]) }
  const tail = judgeListeningEdges({ sentences, engines: { P: clipped, W: clipped }, spill: null }).findings
  assert.deepEqual(tail.map((f) => [f.ruleId, f.level]), [['L3.tail-clipped', 'fail']])
  const oneTail = judgeListeningEdges({ sentences, engines: { P: clipped, W: clean }, spill: null }).findings
  assert.deepEqual(oneTail.map((f) => [f.ruleId, f.level]), [['L3.tail-clipped', 'candidate']])
})

test('something after the last word and a pause fails on a cue, Chinese or two engines; a sound alone is a reminder (BUB-770)', () => {
  const level = (P, W, trailing = null) => judgeListeningEdges({ sentences, engines: { P: { ...clean, tail: words(P) }, W: { ...clean, tail: words(W) } }, spill: null, trailing }).findings.map((f) => [f.ruleId, f.level])
  const said = [['there', 1.1, 1.4], ['at', 1.42, 1.5], ['eight', 1.52, 1.85]]
  const next = [...said, ['Text', 2.9, 3.2], ['four', 3.2, 3.6]]
  assert.deepEqual(level(said, said), [])
  assert.deepEqual(level(next, next), [['L3.sound-after-last-word', 'fail']])
  assert.deepEqual(level(next, said), [['L3.sound-after-last-word', 'candidate']])
  assert.deepEqual(level(said, [...said, ['回答第四小题', 2.9, 3.6]]), [['L3.sound-after-last-word', 'fail']])
  assert.deepEqual(level(said, said, { seconds: 1, tone: true }), [['L3.sound-after-last-word', 'fail']])
  assert.deepEqual(level(said, said, { seconds: 1, tone: false }), [['L3.sound-after-last-word', 'candidate']])
  // A misheard last word that runs on, and the next segment's first word at the cut end, are not leftovers.
  assert.deepEqual(level([...said, ['ish', 1.9, 2.2]], said), [])
  assert.deepEqual(level([...said, ['Text', 3.9, 4.3]], [...said, ['Text', 3.9, 4.3]]), [])
})

test('both transcript shapes give sentences', () => {
  assert.deepEqual(transcriptSentences({ sentences: [{ en: 'Hi.' }, { en: 'Bye.' }] }), ['Hi.', 'Bye.'])
  assert.deepEqual(transcriptSentences({ transcript: 'W: Hi, Tom.\nM: Bye.\n' }), ['Hi, Tom.', 'Bye.'])
})

test('a Chinese prompt heard by one engine fails on its own', () => {
  // 2026 Zhejiang Jan segment 2: Whisper hears 「回答第二小题」 from 0.1 s before to 0.5 s after
  // the cut; Parakeet outputs nothing there.
  const whisper = { ...clean, head: words([['回答第二小题', 0.9, 1.5], ...clean.head.map((w) => [w.text, w.start + 0.6, w.end + 0.6])]) }
  const parakeet = { ...clean, head: words(clean.head.map((w) => [w.text, w.start + 0.6, w.end + 0.6])) }
  const findings = judgeListeningEdges({ sentences, engines: { P: parakeet, W: whisper }, spill: null }).findings
  assert.deepEqual(findings.map((f) => [f.ruleId, f.level]), [['L1.cjk-prompt-before-first-word', 'fail']])
  assert.deepEqual(findings[0].detail, { P: [], W: ['回答第二小题'] })
  // Segment 1: Parakeet misheard the same prompt as English across the cut; not reported again.
  const misheard = { ...clean, head: words([['With', 0.95, 1.2], ['a', 1.2, 1.25], ['teacher', 1.25, 1.45], ...clean.head.map((w) => [w.text, w.start + 0.6, w.end + 0.6])]) }
  const one = judgeListeningEdges({ sentences, engines: { P: misheard, W: whisper }, spill: null }).findings
  assert.deepEqual(one.map((f) => [f.ruleId, f.level]), [['L1.cjk-prompt-before-first-word', 'fail']])
  // A Chinese word that ended before the cut start belongs to the previous segment.
  const before = { ...clean, head: words([['回答', 0.2, 0.9], ...clean.head.map((w) => [w.text, w.start, w.end])]) }
  assert.deepEqual(judgeListeningEdges({ sentences, engines: { P: clean, W: before }, spill: null }).findings, [])
})

test('a word stretched over silence at the cut is not a cut word (BUB-825)', () => {
  const sentences = ['Do you like it?', 'Yes, very much.']
  const sound = (seconds, spans, amplitude = 0.3) => Float32Array.from({ length: seconds * rate }, (_, i) => spans.some(([from, to]) => i >= from * rate && i < to * rate) ? amplitude * Math.sin(i * 0.12) : 0)
  const clean = { head: words([['Do', 1.3, 1.5], ['you', 1.5, 1.7]]), tail: words([['very', 3.3, 3.6], ['much.', 3.6, 3.9]]) }
  const long = { head: words([['Do', 0.6, 1.5], ['you', 1.5, 1.7]]), tail: words([['very', 3.3, 3.6], ['much.', 3.6, 4.3]]) }
  const rules = (engines, head, tail) => judgeListeningEdges({ sentences, engines, spill: null, quiet: quietCuts({ head, tail }) }).findings.map(finding => finding.ruleId)
  const [head, tail] = [sound(9, [[1.3, 4]]), sound(5, [[2, 4.01]])]
  const both = ['L2.start-inside-word', 'L3.tail-clipped']
  assert.deepEqual(rules({ P: clean, W: long }, head, tail), [])
  // Both engines hear the last word run past the cut: silence there does not excuse it.
  assert.deepEqual(rules({ P: long, W: long }, head, tail), ['L3.tail-clipped'])
  assert.deepEqual(rules({ P: clean, W: long }, sound(9, [[0.9, 4]]), sound(5, [[2, 4.2]])), both)
  assert.deepEqual(rules({ P: clean, W: long }), both)
  // The cut falls in the pause after the first word, or before the last one: that word is gone.
  assert.deepEqual(rules({ P: clean, W: long }, sound(9, [[0.6, 0.88], [1.5, 4]]), sound(5, [[2, 3.6], [4.25, 4.6]])), both)
  const later = { ...long, tail: words([['very', 3.3, 4.1], ['much.', 4.35, 4.7]]) }
  assert.deepEqual(rules({ P: { ...clean, tail: words([['very', 3.3, 3.6], ['much.', 4.35, 4.7]]) }, W: later }, head, sound(5, [[2, 3.6], [4.35, 4.7]])), ['L3.tail-clipped'])
  // A recording that is quiet all through.
  assert.deepEqual(rules({ P: clean, W: long }, sound(9, [[0.6, 4]], 0.006), sound(5, [[2, 4.3]], 0.006)), both)
})
