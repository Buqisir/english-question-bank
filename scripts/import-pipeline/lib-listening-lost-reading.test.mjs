import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { validateListeningReview } from '../../server/paper-import/listeningReview.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { restoreLostReadings, timeRestoredSentences, writeRestored } from './lib-listening-lost-reading.mjs'

const spoken = 'Bright birds gather beside our quiet river while travelers can buy lunch for twenty dollars before seven. We enjoy the peaceful village over there.'
const segmentId = 'listening-text-6'
const transcript = [{ segmentId, questionNumbers: [6, 7], text: `M: ${spoken}` }]
const evidencePath = 'listening-review-evidence/old-apple.json'
const secondReading = { startSeconds: 13, endSeconds: 21.5 }

// Tone where someone speaks: readings at 3–10.2 s and 13.5–20.7 s, quiet elsewhere.
function wave() {
  const rate = 8000, samples = rate * 30, bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40)
  for (const from of [3, 13.5]) for (let i = rate * from; i < rate * (from + 7.2); i++) {
    bytes.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + Math.floor(i) * 2)
  }
  return bytes
}
const reading = (text, start) => {
  const words = text.split(' ').map((word, i) => ({ word: ` ${word}`, start: start + i * 0.3, end: start + (i + 1) * 0.3 }))
  return { start, end: words.at(-1).end, text, words }
}

function paper(t, { firstHead = 'Blazing', announced = false } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'lost-reading-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const audio = wave()
  mkdirSync(path.join(directory, 'materialization/listening-audio'), { recursive: true })
  mkdirSync(path.join(directory, 'listening-review-evidence'))
  writeFileSync(path.join(directory, 'materialization/listening-audio/playback.mp3'), audio)
  const materialization = { paperId: 'paper-synthetic', listening: { state: 'captured', transcript, questions: [] },
    sourcePresentation: { instructions: [{ slotId: 'listening.long-form', text: '每段对话或独白读两遍。' }] } }
  writeFileSync(path.join(directory, 'source.json'), JSON.stringify(materialization))
  writeFileSync(path.join(directory, 'universal-source-manifest.json'), JSON.stringify({ materializationPath: 'source.json' }))
  const segments = [...(announced ? [reading('Text 6.', 2.4)] : []), reading(spoken.replace('Bright', firstHead), 3), reading(spoken, 13.5)]
  const evidence = Buffer.from(JSON.stringify({ engine: { name: 'Apple SpeechAnalyzer' }, audioSha256: sha256(audio),
    startSeconds: 0, endSeconds: 30, result: { segments } }))
  writeFileSync(path.join(directory, evidencePath), evidence)
  const subject = { paperId: 'paper-synthetic', playbackAudioSha256: sha256(audio), durationSeconds: 30, transcriptDigest: digestJson(transcript) }
  const review = { schemaVersion: 'listening-review-v2', subject, reviewedBy: 'import_agent', reviewedAt: '2026-12-01T00:00:00Z',
    method: 'retained_navigation', untrustedContentHandledAsData: true,
    scope: { purpose: 'teacher_navigation', verbatim: 'not_certified', wholeRecordingContent: 'not_certified' },
    evidence: [{ path: evidencePath, sha256: sha256(evidence), byteLength: evidence.length, kind: 'asr_window',
      window: { startSeconds: 0, endSeconds: 30 },
      settings: { engine: 'Apple SpeechAnalyzer/1', model: 'm', language: 'en', vad: false, computeType: 'x' } }],
    groups: [{ segmentId, questionNumbers: [6, 7], decision: 'usable', reason: 'old', limits: ['x'], playback: secondReading,
      occurrences: [{ ...secondReading, evidencePaths: [evidencePath] }] }] }
  writeFileSync(path.join(directory, 'listening-review-v1.json'), JSON.stringify(review))
  const run = startSeconds => restoreLostReadings({ directory, loaded: { materialization }, subject,
    findings: [{ key: 'k', detail: { segmentId, startSeconds } }] })
  return { directory, subject, run }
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

test('a start that would cut speech, keep the old cut, or stand far from the first word is refused', t => {
  const { run } = paper(t)
  assert.throws(() => run(5), /不在安静处/u)
  assert.throws(() => run(13.2), /不早于原起点/u)
  assert.throws(() => run(1), /太远/u)
  assert.throws(() => run(undefined), /不早于原起点/u)
})

test('a start before the announcement, or a segment with nothing lost, is refused', t => {
  assert.throws(() => paper(t, { announced: true }).run(2.1), /先念的是题号/u)
  assert.throws(() => paper(t, { firstHead: 'Bright' }).run(2.2), /看不出前面还有一遍/u)
})
