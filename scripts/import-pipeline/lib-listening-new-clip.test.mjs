import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { openPaperQaFailures, withListeningChecks } from './lib-paper-qa.mjs'
import { timeRestoredSentences, writeRestored } from './lib-listening-lost-reading.mjs'
import { notSpokenLeft, placeNewClips, validateNewClips } from './lib-listening-new-clip.mjs'

// Two segments, each read twice; the import's recognition heard only the second reading of segment 2.
const texts = ['Bright birds gather beside our quiet river.', 'Travelers often buy warm lunch before seven.']
const spoken = [[3, 7], [14, 18]]
const oldFile = 'listening-review-evidence/novad-window-000.json'
const reading = (text, start) => {
  const words = text.split(' ').map((word, i) => ({ word: ` ${word}`, start: start + i * 0.3, end: start + (i + 1) * 0.3 }))
  return { start, end: words.at(-1).end, text, words }
}
function wave() {
  const rate = 8000, samples = rate * 24, bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40)
  for (const from of [...spoken.flat(), 12]) for (let i = rate * from; i < rate * (from + (from === 12 ? 0.6 : 2.1)); i++) {
    bytes.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2)
  }
  return bytes
}

function paper(t, { reason, playback = null, note, second = [reading(texts[1], 18)] } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'new-clip-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = name => path.join(directory, name)
  mkdirSync(file('materialization/listening-audio'), { recursive: true })
  mkdirSync(file('listening-review-evidence'))
  const audio = wave()
  writeFileSync(file('materialization/listening-audio/playback.mp3'), audio)
  const transcript = texts.map((text, i) => ({ segmentId: `listening-text-${i + 1}`, questionNumbers: [i + 1], text: `M: ${text}` }))
  const materialization = { paperId: 'paper-synthetic', listening: { state: 'captured', transcript, questions: [] },
    sourcePresentation: { instructions: [{ slotId: 'listening.short-dialogue', text: '每段对话读两遍。' }] } }
  const record = { language: 'en', audioSha256: sha256(audio), startSeconds: 0, endSeconds: 24,
    segments: [reading(texts[0], 3), reading(texts[0], 7), ...second] }
  const keep = (name, body, kind) => {
    const bytes = Buffer.from(JSON.stringify(body))
    writeFileSync(file(name), bytes)
    return { path: name, sha256: sha256(bytes), byteLength: bytes.length, kind, window: null, settings: null }
  }
  const evidence = [{ ...keep(oldFile, record, 'asr_window'), window: { startSeconds: 0, endSeconds: 24 },
    settings: { engine: 'faster-whisper/1', model: 'small', language: 'en', vad: false, computeType: 'int8' } }, ...(note ? [keep(note, { status: 'x' }, 'review_notes')] : [])]
  const subject = { paperId: 'paper-synthetic', playbackAudioSha256: sha256(audio), durationSeconds: 24, transcriptDigest: digestJson(transcript) }
  const usable = (startSeconds, endSeconds, evidencePath = oldFile) => ({ decision: 'usable', reason: 'old', limits: ['x'], playback: { startSeconds, endSeconds },
    occurrences: [{ startSeconds, endSeconds, evidencePaths: [evidencePath] }] })
  const review = { schemaVersion: 'listening-review-v1', subject, reviewedBy: 'import_agent', reviewedAt: '2026-12-01T00:00:00Z',
    method: 'asr_source_comparison', untrustedContentHandledAsData: true,
    scope: { purpose: 'teacher_navigation', verbatim: 'not_certified', wholeRecordingContent: 'not_certified' }, evidence,
    groups: [{ segmentId: 'listening-text-1', questionNumbers: [1], ...usable(2.5, 9.6), ...(note ? { occurrences: [{ startSeconds: 2.5, endSeconds: 9.6, evidencePaths: [oldFile, note] }] } : {}) },
      { segmentId: 'listening-text-2', questionNumbers: [2], ...(playback ? usable(...playback) : { decision: 'review_required', reason: reason ?? '第一遍没听出来', limits: [], playback: null, occurrences: [] }) }] }
  writeFileSync(file('listening-review-v1.json'), JSON.stringify(review))
  const whisper = ({ from = 13.5, to = 20.5, said = [reading(texts[1], 14), reading(texts[1], 18)], sha = sha256(audio), engine = 'faster-whisper' } = {}) => {
    const name = file(`whisper-${Math.random()}.json`)
    const shift = part => ({ ...part, start: part.start - from, end: part.end - from, words: part.words.map(word => ({ ...word, start: word.start - from, end: word.end - from })) })
    writeFileSync(name, JSON.stringify({ engine: { name: engine, version: '1', model: 'large', computeType: 'int8' }, language: 'en',
      audioSha256: sha, startSeconds: from, endSeconds: to, result: { segments: said.map(shift) } }))
    return name
  }
  const loaded = { materialization }
  const finding = (extra = {}) => ({ key: 'k', detail: { segmentId: 'listening-text-2', readings: [[13.5, 16.5], [17.5, 20.5]], recognition: whisper(),
    sentencesZh: { 'listening-text-2:1': '旅客常在七点前买热午饭。' }, ...extra } })
  const run = (...findings) => placeNewClips({ directory, findings, loaded, subject })
  return { directory, review, subject, loaded, whisper, finding, run }
}

test('a segment that played nothing gets both readings and its sentence times; the rest stays byte for byte', t => {
  const { directory, review, subject, loaded, finding, run } = paper(t)
  const placed = run(finding())
  assert.deepEqual(placed.review.groups[0], review.groups[0])
  assert.deepEqual([placed.review.evidence.slice(0, 1), placed.dropped], [review.evidence, []])
  const [, group] = placed.review.groups
  assert.deepEqual([group.decision, group.playback, group.occurrences.length], ['usable', { startSeconds: 13.5, endSeconds: 20.5 }, 2])
  assert.match(group.reason, /没有人听过/u)
  assert.deepEqual(placed.moved, [{ segmentId: 'listening-text-2', from: null, to: group.playback }])
  // The recognition of the whole paper covers the clip too; the clip's own is the one that heard both readings.
  const { sentences: [sentence] } = placed.aligned[1]
  assert.deepEqual(sentence.passes.map(({ start }) => Math.round(start)), [14, 18])
  writeRestored(directory, placed)
  validateNewClips({ directory, review: placed.review, subject, loaded })
  const lecture = { questions: {}, materials: { 'listening-text-2': { segmentId: 'listening-text-2', questionIds: [], transcript: `M: ${texts[1]}` } } }
  timeRestoredSentences(lecture, placed.aligned, [finding()])
  assert.deepEqual(lecture.materials['listening-text-2'].sentences.map(({ zh, passes }) => [zh, passes.length]), [['旅客常在七点前买热午饭。', 2]])
})

test('a segment that plays but whose recognition gave no sentence times goes the same way; one that has them is left alone', t => {
  const made = paper(t, { playback: [13.5, 20.5] })
  assert.equal(made.run(made.finding()).aligned[1].degraded, false)
  assert.throws(() => made.run({ key: 'k', detail: { ...made.finding().detail, segmentId: 'listening-text-1' } }), /本来就能播放/u)
})

test('a segment with sentence times whose clip starts or ends in speech is cut again', t => {
  const second = [reading(texts[1], 14), reading(texts[1], 18)]
  const quiet = paper(t, { playback: [13.5, 20.5], second })
  assert.throws(() => quiet.run(quiet.finding()), /本来就能播放/u)
  for (const playback of [[14.1, 20.5], [13.5, 19.9]]) {
    const { run, finding } = paper(t, { playback, second })
    assert.deepEqual(run(finding()).review.groups[1].playback, { startSeconds: 13.5, endSeconds: 20.5 })
  }
})

test('a range in speech, before the announcement, off the text, over its neighbour or without its own recognition is refused', t => {
  const { finding, whisper, run } = paper(t)
  const said = [reading('Text 2.', 12), reading(texts[1], 14), reading(texts[1], 18)]
  for (const [detail, reason] of [
    [{ readings: [[14.5, 16.5], [17.5, 20.5]] }, /不在安静处/u],
    [{ readings: [[11.8, 16.5], [17.5, 20.5]], recognition: whisper({ from: 11.8, said }) }, /先念的是题号/u],
    [{ recognition: whisper({ said: [reading(texts[0], 14), reading(texts[1], 18)] }) }, /对不上/u],
    [{ recognition: whisper({ said: [reading(texts[1], 18)] }) }, /题号|对不上/u],
    [{ recognition: whisper({ sha: sha256('other') }) }, /不是这份卷的录音/u],
    [{ recognition: whisper({ from: 13.4 }) }, /正好听这一段/u],
    [{ recognition: whisper({ engine: 'Parakeet' }) }, /要用 Whisper/u],
    [{ readings: [[17.5, 20.5], [13.5, 16.5]] }, /先后不重叠/u],
    [{ readings: [[17.5, 20.5]], recognition: whisper({ from: 17.5, said: [reading(texts[1], 18)] }) }, /播放遍数对不上|补不出/u],
    [{ segmentId: 'listening-text-9' }, /没有 listening-text-9/u],
  ]) assert.throws(() => run(finding(detail)), error => error.code === 'NEW_CLIP_STOPPED' && reason.test(error.message), String(reason))
  assert.throws(() => run(finding(), finding()), /两条改法/u)
})

test('a printed sentence that neither reading has is named with its reason; one that a reading has is refused', t => {
  const [heard, unheard] = ['Travelers often buy warm lunch', 'Ha!']
  const said = [14, 18].flatMap(start => [reading(`${heard}.`, start), reading('Before seven.', start + 1.9)])
  const { finding, whisper, run, loaded } = paper(t, { second: said })
  loaded.materialization.listening.transcript[1].text = `M: ${heard}. ${unheard} Before seven.`
  const detail = { recognition: whisper({ said }) }
  assert.throws(() => run(finding(detail)), /补不出：「Ha!」/u)
  const { aligned, review } = run(finding({ ...detail, notSpoken: { [unheard]: '两遍都没有这一声' } }))
  assert.equal(aligned[1].sentences.length, 3)
  const { transcript } = loaded.materialization.listening
  assert.deepEqual(notSpokenLeft(review, () => transcript), [{ segmentId: 'listening-text-2', en: unheard }])
  assert.deepEqual(notSpokenLeft(review, () => transcript.with(1, { ...transcript[1], text: `M: ${heard}. Before seven.` })), [])
  assert.deepEqual(notSpokenLeft(review, () => transcript.with(1, { ...transcript[1], text: `M: ${heard}. Oh, ${unheard}` })), [], 'the end of another sentence')
  assert.throws(() => run(finding({ ...detail, notSpoken: { [unheard]: ' ' } })), /写明两遍/u)
  assert.throws(() => run(finding({ ...detail, notSpoken: { [unheard]: '没有', 'Before seven.': '没有' } })), /在录音里对得上/u)
})

test('what the Owner heard is not recognised again, and the paper says audio once a new clip joins it', t => {
  const made = paper(t, { note: 'listening-review-evidence/owner-listening-x.json' })
  assert.throws(() => made.run({ key: 'k', detail: { ...made.finding().detail, segmentId: 'listening-text-1' } }), /Owner 听过/u)
  assert.equal(made.run(made.finding()).review.method, 'audio_source_comparison')
})

test('a new paper stops on a segment that plays nothing until it has a clip or a written reason', () => {
  const unplayable = [{ segmentId: 'listening-text-2', questionNumbers: [2] }]
  const open = (reasons, decisions = new Map()) => openPaperQaFailures(withListeningChecks({ products: [], issues: [] },
    { subject: null, edges: null, recording: [], playback: { unplayable, reasons } }), decisions, [])
  const [issue] = open()
  assert.match(issue.message, /第 2 题这一段没有播放范围/u)
  assert.equal(open([], new Map([[issue.key, { decision: 'source-as-is' }]])).length, 1)
  assert.equal(open([{ segmentId: 'listening-text-2', questionNumbers: [2], reason: ' ' }]).length, 1)
  assert.equal(open([{ segmentId: 'listening-text-2', questionNumbers: [3], reason: '录音缺了这一段' }]).length, 1)
  assert.deepEqual(open([{ segmentId: 'listening-text-2', questionNumbers: [2], reason: '录音缺了这一段' }]), [])
})
