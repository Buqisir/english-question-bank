import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { validateListeningReview } from '../../server/paper-import/listeningReview.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { sentencesFollowAlignment } from '../../server/paper-import-ai/analyzeListening.mjs'
import { alignReviewedListeningSentences } from './listening-sentence-align.mjs'
import { assertApart, restoreLostReadings, timeRestoredSentences, writeRestored } from './lib-listening-lost-reading.mjs'

const spoken = 'Bright birds gather beside our quiet river while travelers can buy lunch for twenty dollars before seven. We enjoy the peaceful village over there.'
const segmentId = 'listening-text-6'
const transcript = [{ segmentId, questionNumbers: [6, 7], text: `M: ${spoken}` }]
const evidencePath = 'listening-review-evidence/old-apple.json'
const ownerPath = 'listening-review-evidence/owner-listening-x.json'
const secondReading = { startSeconds: 13, endSeconds: 21.5 }

// Tone where someone speaks: readings at 3–10.2 s and 13.5–20.7 s, quiet elsewhere.
function wave(pause) {
  const rate = 8000, samples = rate * 30, bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40)
  for (const from of [3, 13.5]) for (let i = rate * from; i < rate * (from + 7.2); i++) {
    bytes.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + Math.floor(i) * 2)
  }
  // The quiet after the first sentence of the first reading.
  bytes.fill(0, 44 + rate * 8.4 * 2, 44 + rate * (8.4 + pause) * 2)
  return bytes
}
const reading = (text, start) => {
  const words = text.split(' ').map((word, i) => ({ word: ` ${word}`, start: start + i * 0.3, end: start + (i + 1) * 0.3 }))
  return { start, end: words.at(-1).end, text, words }
}

const firstReading = (text, pause) => {
  if (!pause) return [reading(text, 3)]
  const cut = text.indexOf('. ') + 1
  return [reading(text.slice(0, cut), 3), reading(text.slice(cut + 1), 8.4 + pause)]
}

function paper(t, { firstHead = 'Blazing', announced = false, pause = 0, method = 'retained_navigation', playback = secondReading, ranges = [secondReading], heard = 'both', owner = false } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'lost-reading-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const audio = wave(pause)
  mkdirSync(path.join(directory, 'materialization/listening-audio'), { recursive: true })
  mkdirSync(path.join(directory, 'listening-review-evidence'))
  writeFileSync(path.join(directory, 'materialization/listening-audio/playback.mp3'), audio)
  const materialization = { paperId: 'paper-synthetic', listening: { state: 'captured', transcript, questions: [] },
    sourcePresentation: { instructions: [{ slotId: 'listening.long-form', text: '每段对话或独白读两遍。' }] } }
  writeFileSync(path.join(directory, 'source.json'), JSON.stringify(materialization))
  writeFileSync(path.join(directory, 'universal-source-manifest.json'), JSON.stringify({ materializationPath: 'source.json' }))
  const segments = [...(announced ? [reading('Text 6.', 2.4)] : []), ...(heard === 'both' ? firstReading(spoken.replace('Bright', firstHead), pause) : []), reading(spoken, 13.5)]
  const evidence = Buffer.from(JSON.stringify({ engine: { name: 'Apple SpeechAnalyzer' }, audioSha256: sha256(audio),
    startSeconds: 0, endSeconds: 30, result: { segments } }))
  writeFileSync(path.join(directory, evidencePath), evidence)
  const subject = { paperId: 'paper-synthetic', playbackAudioSha256: sha256(audio), durationSeconds: 30, transcriptDigest: digestJson(transcript) }
  const review = { schemaVersion: 'listening-review-v2', subject, reviewedBy: 'import_agent', reviewedAt: '2026-12-01T00:00:00Z',
    method, untrustedContentHandledAsData: true,
    scope: { purpose: 'teacher_navigation', verbatim: 'not_certified', wholeRecordingContent: 'not_certified' },
    evidence: [{ path: evidencePath, sha256: sha256(evidence), byteLength: evidence.length, kind: 'asr_window',
      window: { startSeconds: 0, endSeconds: 30 },
      settings: { engine: 'Apple SpeechAnalyzer/1', model: 'm', language: 'en', vad: false, computeType: 'x' } }],
    groups: [{ segmentId, questionNumbers: [6, 7], decision: 'usable', reason: 'old', limits: ['x'], playback,
      occurrences: ranges.map(range => ({ ...range, evidencePaths: [evidencePath, ...(owner ? [ownerPath] : [])] })) }] }
  if (owner) {
    const note = Buffer.from(JSON.stringify({ status: 'x' }))
    writeFileSync(path.join(directory, ownerPath), note)
    review.evidence.push({ path: ownerPath, sha256: sha256(note), byteLength: note.length, kind: 'review_notes', window: null, settings: null })
  }
  writeFileSync(path.join(directory, 'listening-review-v1.json'), JSON.stringify(review))
  const run = (startSeconds, segment = segmentId, copies = 1) => restoreLostReadings({ directory, loaded: { materialization }, subject,
    findings: Array.from({ length: copies }, () => ({ key: 'k', detail: { segmentId: segment, startSeconds } })) })
  const recut = () => restoreLostReadings({ directory, loaded: { materialization }, subject, findings: [], recut: new Set([segmentId]) })
  return { directory, subject, run, recut, loaded: { materialization } }
}

test('the first reading comes back: one clip with both readings, times for each sentence, the old evidence name kept', t => {
  const { directory, subject, run } = paper(t)
  const result = run(2.2)
  const [group] = result.review.groups
  assert.deepEqual(group.playback, { startSeconds: 2.2, endSeconds: 21.5 })
  assert.equal(group.boundaryJudgment.start.words[0].text, ' Blazing')
  // Corrections of the listening text cite the recognition file by name.
  assert.deepEqual(group.occurrences[0].evidencePaths, [evidencePath])
  assert.deepEqual(result.dropped, [])
  const files = writeRestored(directory, result)
  assert.ok(!files.includes(evidencePath) && files.every(file => existsSync(path.join(directory, file))))
  const written = JSON.parse(readFileSync(path.join(directory, 'listening-review-v1.json'), 'utf8'))
  validateListeningReview(directory, written, subject, transcript)

  const analysis = { questions: {}, materials: { [segmentId]: { segmentId, questionIds: [], transcript: transcript[0].text },
    other: { segmentId: 'other', sentences: ['kept'] } } }
  timeRestoredSentences(analysis, result.aligned, [{ detail: { segmentId, sentencesZh: { [`${segmentId}:1`]: '第一句。', [`${segmentId}:2`]: '第二句。' } } }])
  const { sentences } = analysis.materials[segmentId]
  assert.deepEqual(sentences.map(sentence => [sentence.zh, sentence.passes.length]), [['第一句。', 2], ['第二句。', 2]])
  assert.ok(sentences[0].passes[0].start < 4 && sentences[0].passes[1].start > 13)
  assert.deepEqual(analysis.materials.other.sentences, ['kept'])
})

test('two readings an older rule wrote as two ranges become the one range the rule records now; what plays is the same', t => {
  const both = { startSeconds: 2, endSeconds: 21.7 }
  const ranges = [{ startSeconds: 2, endSeconds: 10.8 }, { startSeconds: 13, endSeconds: 21.7 }]
  const { directory, subject, loaded } = paper(t, { firstHead: 'Bright', method: 'asr_source_comparison', playback: both, ranges })
  const occurrences = ranges.map(range => ({ ...range, evidencePaths: [evidencePath] }))
  const clip = { evidence: { path: evidencePath }, playback: both, occurrences, reason: 'r', limits: ['x'] }
  for (const clips of [new Map(), new Map([[segmentId, clip]])]) {
    const { review: { groups: [group] }, moved } = restoreLostReadings({ directory, loaded, subject, findings: [], clips })
    assert.deepEqual([group.playback, group.occurrences, moved], [both, [{ ...both, evidencePaths: [evidencePath] }], []])
  }
})

test('a segment nobody named is not cut down to its second reading when the recognition lost the first', t => {
  const playback = { startSeconds: 2, endSeconds: 21.7 }
  const { directory, subject, loaded } = paper(t, { heard: 'second', method: 'asr_source_comparison', playback })
  assert.throws(() => restoreLostReadings({ directory, loaded, subject, findings: [] }), /剪掉的地方有人声/u)
})

test('an old edge on speech moves out to the rule\'s cut, never far, never where the Owner listened (BUB-682)', t => {
  const cut = (endSeconds, extra) => {
    const playback = { startSeconds: 2, endSeconds }
    const { directory, subject, loaded } = paper(t, { firstHead: 'Bright', method: 'asr_source_comparison', playback, ranges: [playback], ...extra })
    return () => restoreLostReadings({ directory, loaded, subject, findings: [] })
  }
  // The last word is spoken until 20.7 s.
  const { review: { groups: [{ playback }] }, moved } = cut(20.4)()
  assert.ok(playback.startSeconds === 2 && playback.endSeconds >= 20.7 && playback.endSeconds <= 21.9, JSON.stringify(playback))
  assert.deepEqual(moved.map(({ to }) => to), [playback])
  assert.throws(cut(19), /超过 1\.5 秒/u)
  assert.throws(cut(20.4, { owner: true }), /Owner 听过/u)
  const group = (segmentId, startSeconds, endSeconds) => ({ segmentId, playback: { startSeconds, endSeconds } })
  assert.throws(() => assertApart([group('a', 1, 5.2), { segmentId: 'b', playback: null }, group('c', 5, 9)]), /c 的播放范围压到上一段/u)
  assertApart([group('a', 1, 5), group('b', 5, 9)])
})

test('a start that would cut speech, keep the old cut, or stand far from the first word is refused', t => {
  const { run } = paper(t)
  assert.throws(() => run(5), /不在安静处/u)
  assert.throws(() => run(13.2), /不早于原起点/u)
  assert.throws(() => run(1), /太远/u)
  assert.throws(() => run(undefined), /不早于原起点/u)
})

test('a start inside the first reading is refused, and stored sentences are never dropped', t => {
  // The first sentence ends at 8.4 s; a second of quiet follows.
  const { run } = paper(t, { pause: 1 })
  assert.throws(() => run(8.7), /起点可能落在第一遍中间/u)
  const { aligned } = run(2.2)
  const analysis = sentences => ({ questions: {}, materials: { [segmentId]: { segmentId, questionIds: [], ...(sentences ? { sentences } : {}) } } })
  const finding = sentencesZh => [{ detail: { segmentId, sentencesZh } }]
  assert.throws(() => timeRestoredSentences(analysis(), aligned, finding({ [`${segmentId}:1`]: '第一句。' })), /逐句写全/u)
  const degraded = [{ ...aligned[0], degraded: true, reasons: ['why'] }]
  assert.throws(() => timeRestoredSentences(analysis([{ id: 'x' }]), degraded, finding({})), /会丢掉现有的分句/u)
  assert.deepEqual(timeRestoredSentences(analysis(), degraded, finding({})), [`${segmentId}：why`])
})

test('another segment with a lost reading, a review by ear, or two entries for one segment stops the repair', t => {
  assert.throws(() => paper(t).run(2.2, 'listening-text-9'), /listening-text-6 前面也多出一遍/u)
  // A cut that already holds both readings has nothing to name, whatever one engine misheard.
  assert.throws(() => paper(t, { playback: { startSeconds: 2.2, endSeconds: 21.5 } }).run(2.2, 'listening-text-9'), /听力分段里没有/u)
  assert.throws(() => paper(t, { method: 'audio_source_comparison' }).run(2.2), /审查方式/u)
  assert.throws(() => paper(t).run(2.2, segmentId, 2), /两条改法/u)
})

test('a start before the announcement, or a segment with nothing lost, is refused', t => {
  assert.throws(() => paper(t, { announced: true }).run(2.1), /先念的是题号/u)
  assert.throws(() => paper(t, { firstHead: 'Bright' }).run(2.2), /看不出前面还有一遍/u)
})

test('a paper whose script changed after the cut takes the cut its rule gives for today\'s script (BUB-682)', t => {
  const { directory, subject, recut } = paper(t, { firstHead: 'Bright' })
  const result = recut()
  const [{ playback }] = result.review.groups
  assert.ok(playback.startSeconds < 4 && playback.endSeconds >= 21, JSON.stringify(playback))
  writeRestored(directory, result)
  validateListeningReview(directory, JSON.parse(readFileSync(path.join(directory, 'listening-review-v1.json'), 'utf8')), subject, transcript)
  assert.throws(() => paper(t).recut(), /前面也多出一遍|切不出来/u)
})

test('a re-cut happens in a copy: what cannot be cut is skipped with its reason and leaves the paper as it was (BUB-682)', async t => {
  const { recutEditedScript } = await import('./repair-from-walk.mjs')
  const stored = ({ directory }) => readFileSync(path.join(directory, 'listening-review-v1.json'), 'utf8')
  const start = { key: 'k', ruleId: 'L1.first-word-cut-off', detail: { segmentId } }
  const run = (made, findings, unmatched = []) => {
    const timed = []
    const before = stored(made)
    const result = recutEditedScript(made.directory, findings, { materials: {} }, { source: () => made,
      time: (copy, lecture, ids) => { timed.push(...ids); lecture.timed = true; return unmatched } })
    assert.equal(stored(made), before)
    return { ...result, timed }
  }
  const good = paper(t, { firstHead: 'Bright' })
  const done = run(good, [start])
  assert.deepEqual([done.fixed, done.skipped, done.timed, done.lecture.timed], [['k'], [], [segmentId], true])
  assert.deepEqual(done.moved, [{ segmentId, from: secondReading, to: done.restored.review.groups[0].playback }])
  writeRestored(good.directory, done.restored)
  validateListeningReview(good.directory, JSON.parse(stored(good)), good.subject, transcript)

  // A misreport on a clip that already begins right, a finding with no segment, a reading that is lost, sentences that no longer match.
  const refused = [run(good, [start]), run(good, [{ ...start, detail: {} }]), run(paper(t), [start]),
    run(paper(t, { firstHead: 'Bright' }), [start], ['分句对不上'])]
  for (const { restored, fixed, moved, skipped } of refused) {
    assert.deepEqual([restored, fixed, moved, skipped.map(({ key }) => key)], [null, [], [], ['k']])
    assert.ok(skipped[0].reason)
  }
  assert.match(refused[3].skipped[0].reason, /分句对不上/u)
})

test('the last sentence ends with the word the clip\'s end was judged on, and a shorter sealed end still passes (BUB-682)', t => {
  const { directory, recut, loaded: { materialization } } = paper(t, { firstHead: 'Bright' })
  const { review } = recut()
  writeRestored(directory, recut())
  const last = (text, endSeconds) => {
    const changed = structuredClone(review)
    changed.groups[0].boundaryJudgment = { end: { words: [{ text, startSeconds: 20.4, endSeconds }] } }
    const [{ sentences, passes: clips }] = alignReviewedListeningSentences(materialization, changed, file => JSON.parse(readFileSync(path.join(directory, file), 'utf8')))
    return { clips, sentences: sentences.map(({ passes, ...sentence }) => ({ ...sentence, passes: passes.map(({ start, end }) => ({ start, end })) })) }
  }
  const heard = last('there.', 21.2), short = last('there.', 20.7)
  const endOf = ({ sentences }) => sentences.at(-1).passes.at(-1).end
  assert.deepEqual([endOf(heard), endOf(short), heard.clips.at(-1).shortEndSeconds, short.clips.at(-1).shortEndSeconds], [21.2, 20.7, 20.7, undefined])
  assert.deepEqual(last('where.', 21.2), short)
  const { text } = transcript[0]
  const follows = (stored, { sentences, clips }, script = text) => sentencesFollowAlignment({ segmentId, transcript: script, sentences: stored }, sentences, clips)
  assert.deepEqual([follows(heard.sentences, heard), follows(short.sentences, heard), follows(heard.sentences, short)], [true, true, false])
  const other = structuredClone(short.sentences)
  other.at(-1).passes.at(-1).end = 20.8
  assert.equal(follows(other, heard), false)

  // A paper sealed with a printed line wrap still splitting a sentence, the last one or one before it.
  for (const words of ['beside our', 'the peaceful']) {
    const at = text.indexOf(words) + words.indexOf(' ')
    const wrapped = `${text.slice(0, at)}\n${text.slice(at + 1)}`
    const split = end => short.sentences.flatMap(sentence => sentence.utf16Start > at || sentence.utf16End < at ? [sentence] : [
      { ...sentence, en: wrapped.slice(sentence.utf16Start, at), utf16End: at, passes: sentence.passes.map(({ start }) => ({ start, end: start + 0.5 })) },
      { ...sentence, en: wrapped.slice(at + 1, sentence.utf16End), utf16Start: at + 1, passes: sentence.passes.map(pass => ({ start: pass.start + 0.5, end: pass.end })) }])
      .map((sentence, index, all) => ({ ...sentence, id: `${segmentId}:${index + 1}`,
        passes: index === all.length - 1 ? sentence.passes.with(-1, { ...sentence.passes.at(-1), end }) : sentence.passes }))
    const now = { ...heard, sentences: heard.sentences.map(sentence => ({ ...sentence, en: wrapped.slice(sentence.utf16Start, sentence.utf16End) })) }
    assert.deepEqual([20.7, 21.2, 20.2].map(end => follows(split(end), now, wrapped)), [true, true, false], words)
  }
})
