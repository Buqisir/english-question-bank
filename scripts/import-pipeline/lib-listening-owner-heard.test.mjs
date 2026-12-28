import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { ownerHeardSegments } from './lib-listening-owner-heard.mjs'
import { repairListeningCuts } from './lib-listening-repair.mjs'
import { restoreLostReadings } from './lib-listening-lost-reading.mjs'
import { recutEditedScript } from './repair-from-walk.mjs'

// Three segments of ten seconds, each announced ("Text 1.") and read once; the Owner listened to the first.
const texts = ['Bright birds gather beside our quiet river.', 'Travelers often buy warm lunch before seven.', 'Everyone enjoys that peaceful village over there.']
const heardNote = 'listening-review-evidence/owner-listening-x.json', asr = 'listening-review-evidence/old-apple.json'
const at = n => n * 10
const reading = (text, start) => {
  const words = text.split(' ').map((word, i) => ({ word: ` ${word}`, start: start + i * 0.3, end: start + (i + 1) * 0.3 }))
  return { start, end: words.at(-1).end, text, words }
}
function wave() {
  const rate = 8000, samples = rate * 30, bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40)
  for (const n of [0, 1, 2]) for (const [from, to] of [[1, 1.6], [3, 5.1]]) for (let i = rate * (at(n) + from); i < rate * (at(n) + to); i++) {
    bytes.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + Math.floor(i) * 2)
  }
  return bytes
}

function paper(t, { method = 'retained_navigation', note = { path: heardNote, body: { schemaVersion: 'owner-listening-review-notes-v1' } }, misheard } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'owner-heard-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = name => path.join(directory, name)
  mkdirSync(file('materialization/listening-audio'), { recursive: true })
  mkdirSync(file('listening-review-evidence'))
  const audio = wave()
  writeFileSync(file('materialization/listening-audio/playback.mp3'), audio)
  const transcript = texts.map((text, i) => ({ segmentId: `listening-text-${i + 1}`, questionNumbers: [i + 1], text: `M: ${text}` }))
  const materialization = { paperId: 'paper-synthetic', listening: { state: 'captured', transcript, questions: [] },
    sourcePresentation: { instructions: [{ slotId: 'listening.short-dialogue', text: '每段对话仅读一遍。' }] } }
  writeFileSync(file('source.json'), JSON.stringify(materialization))
  writeFileSync(file('universal-source-manifest.json'), JSON.stringify({ materializationPath: 'source.json' }))
  const evidence = (name, body, kind) => {
    const bytes = Buffer.from(JSON.stringify(body))
    writeFileSync(file(name), bytes)
    return { path: name, sha256: sha256(bytes), byteLength: bytes.length, kind, window: null, settings: null }
  }
  const recognition = evidence(asr, { engine: { name: 'Apple SpeechAnalyzer' }, audioSha256: sha256(audio), startSeconds: 0, endSeconds: 30,
    result: { segments: texts.flatMap((text, i) => [reading(`Text ${i + 1}.`, at(i) + 1), reading(i === 1 && misheard ? misheard : text, at(i) + 3)]) } }, 'asr_window')
  Object.assign(recognition, { window: { startSeconds: 0, endSeconds: 30 }, settings: { engine: 'Apple SpeechAnalyzer/1', model: 'm', language: 'en', vad: false, computeType: 'x' } })
  const subject = { paperId: 'paper-synthetic', playbackAudioSha256: sha256(audio), durationSeconds: 30, transcriptDigest: digestJson(transcript) }
  const review = { schemaVersion: 'listening-review-v1', subject, reviewedBy: 'import_agent', reviewedAt: '2026-12-01T00:00:00Z',
    method, untrustedContentHandledAsData: true,
    scope: { purpose: 'teacher_navigation', verbatim: 'not_certified', wholeRecordingContent: 'not_certified' },
    evidence: [recognition, evidence(note.path, note.body, 'review_notes')],
    groups: transcript.map(({ segmentId, questionNumbers }, i) => {
      // The first word of the clip is the announcement's number.
      const playback = { startSeconds: at(i) + 1.3, endSeconds: at(i) + 8 }
      return { segmentId, questionNumbers, decision: 'usable', reason: i ? 'rule' : 'Owner 逐遍听过', limits: ['x'], playback,
        occurrences: [{ ...playback, evidencePaths: [i ? asr : note.path] }] }
    }) }
  const stored = () => JSON.parse(readFileSync(file('listening-review-v1.json'), 'utf8'))
  writeFileSync(file('listening-review-v1.json'), JSON.stringify(review))
  /** A Whisper record of the clip from `startSeconds`, as another recognition of the same recording would give it. */
  const whisper = (startSeconds, { text = texts[1], first = 13, sha = sha256(audio), endSeconds = 18 } = {}) => {
    const name = file(`whisper-${Math.random()}.json`)
    writeFileSync(name, JSON.stringify({ engine: { name: 'faster-whisper', version: '1', model: 'm', computeType: 'int8' }, language: 'en',
      audioSha256: sha, startSeconds, endSeconds, result: { segments: [reading(text, first - startSeconds)] } }))
    return name
  }
  const finding = (startSeconds, segment = 2, recognition = whisper(startSeconds)) => ({ key: `k${segment}`, ruleId: 'L1.words-before-first-word',
    detail: { segmentId: `listening-text-${segment}`, startSeconds, recognition } })
  const run = (findings, time = () => []) => recutEditedScript(directory, findings, { materials: {} },
    { source: () => ({ loaded: { materialization }, subject }), time })
  return { directory, review, stored, whisper, finding, run, materialization, subject }
}

test('a named segment moves its start; what the Owner heard, the other segments and every old file stay as they were', t => {
  const made = paper(t), before = made.stored()
  const { restored, fixed, skipped, moved } = made.run([made.finding(12.8)])
  assert.deepEqual([fixed, skipped, moved.map(({ segmentId }) => segmentId)], [['k2'], [], ['listening-text-2']])
  assert.deepEqual([restored.review.groups[0], restored.review.groups[2]], [before.groups[0], before.groups[2]])
  assert.deepEqual([restored.review.evidence.slice(0, 2), restored.dropped], [before.evidence, []])
  const [, group] = restored.review.groups
  assert.deepEqual(group.playback, { startSeconds: 12.8, endSeconds: 18 })
  assert.deepEqual(group.occurrences[0].evidencePaths, [restored.added[0].path])
  assert.match(group.reason, /^重新识别，没有人听过/u)
  assert.equal(restored.review.method, 'audio_source_comparison')
  assert.deepEqual(made.stored(), before)

  // The method now says audio for the whole paper; the re-cut segment still is not one the Owner heard.
  writeFileSync(path.join(made.directory, 'listening-review-v1.json'), JSON.stringify(restored.review))
  for (const { path: file, bytes } of restored.added) writeFileSync(path.join(made.directory, file), bytes)
  const again = made.run([made.finding(12.9), made.finding(2.8, 1)])
  assert.deepEqual([again.fixed, again.skipped.map(({ key }) => key)], [['k2'], ['k1']])
  assert.match(again.skipped[0].reason, /Owner 听过/u)
})

test('a named segment the Owner heard stops, whichever command and method asks', t => {
  const agentNote = { path: 'listening-review-evidence/audit.json', body: { decision: 'Owner confirmed the seconds' } }
  for (const [made, reason] of [[paper(t), /^listening-text-1：Owner 听过/u], [paper(t, { note: agentNote }), /笔记里提到 Owner/u],
    [paper(t, { method: 'audio_source_comparison' }), /Owner 听过/u]]) {
    const { restored, skipped } = made.run([made.finding(2.8, 1)])
    assert.equal(restored, null)
    assert.match(skipped[0].reason, reason)
  }
  const { directory, subject, materialization } = paper(t)
  const lost = { directory, subject, loaded: { materialization } }
  assert.throws(() => restoreLostReadings({ ...lost, findings: [], recut: new Set(['listening-text-1']) }), /Owner 听过/u)
  assert.throws(() => restoreLostReadings({ ...lost, findings: [{ key: 'k', detail: { segmentId: 'listening-text-1', startSeconds: 0.5 } }] }), /Owner 听过/u)
})

test('a paper already kept by ear is re-cut the same way, and what the server would refuse stops first', t => {
  const heard = paper(t, { method: 'audio_source_comparison' })
  assert.deepEqual(heard.run([heard.finding(12.8)]).fixed, ['k2'])
  const store = ({ directory }, review) => writeFileSync(path.join(directory, 'listening-review-v1.json'), JSON.stringify(review))

  const judged = paper(t), withBasis = judged.stored()
  withBasis.groups[2].boundaryJudgment = {}
  store(judged, withBasis)
  assert.match(judged.run([judged.finding(12.8)]).skipped[0].reason, /首末词依据/u)

  const ruled = paper(t, { note: { path: heardNote, body: { schemaVersion: 'listening-rule-evidence-v2' } } })
  store(ruled, { ...ruled.stored(), schemaVersion: 'listening-review-v2' })
  assert.match(ruled.run([ruled.finding(12.8)]).skipped[0].reason, /切分规则记录/u)

  // The server's own check still runs on the result: here an old evidence file was altered after sealing.
  const altered = paper(t)
  writeFileSync(path.join(altered.directory, heardNote), '{"changed":true}')
  assert.match(altered.run([altered.finding(12.8)]).skipped[0].reason, /changed evidence/u)
})

test('a segment citing recognition that the replay cannot carry still stops', t => {
  const { directory, subject, materialization, stored } = paper(t)
  const review = stored()
  // Nobody listened: the note is a machine's.
  review.evidence[1].path = 'listening-review-evidence/slot.json'
  writeFileSync(path.join(directory, review.evidence[1].path), readFileSync(path.join(directory, heardNote), 'utf8'))
  review.groups[0].occurrences[0].evidencePaths = [review.evidence[1].path]
  writeFileSync(path.join(directory, 'listening-review-v1.json'), JSON.stringify(review))
  assert.throws(() => restoreLostReadings({ directory, subject, loaded: { materialization }, findings: [], recut: new Set(['listening-text-2']) }), /没能带进重放/u)
})

test('a start in speech, before the announcement, off the text, or without its own recognition is refused', t => {
  const made = paper(t)
  const refused = [
    [made.finding(13.5), /不在安静处/u],
    [made.finding(10.5, 2, made.whisper(10.5, { text: `Text 2. ${texts[1]}`, first: 11 })), /先念的是题号/u],
    [made.finding(12.8, 2, made.whisper(12.8, { text: texts[2] })), /不是原文的开头/u],
    [made.finding(11.7, 2, made.whisper(11.7, { first: 13.3 })), /太远/u],
    [made.finding(12.8, 2, made.whisper(12.8, { sha: sha256('other') })), /不是这份卷的录音/u],
    [made.finding(12.8, 2, path.join(made.directory, asr)), /要用 Whisper/u],
    [made.finding(12.8, 2, made.whisper(12.7)), /正好从新起点/u],
    [made.finding(7, 2), /压到上一段/u],
    [{ ...made.finding(12.8), detail: { segmentId: 'listening-text-2' } }, /要写明 startSeconds/u],
    [{ ...made.finding(12.8), ruleId: 'L3.last-words-missing' }, /只会改起点/u],
  ]
  for (const [finding, reason] of refused) {
    const { restored, fixed, skipped } = made.run([finding])
    assert.deepEqual([restored, fixed], [null, []])
    assert.match(skipped[0].reason, reason)
  }
  // Neither recognition has the sentence, so its time could only be an even split.
  const misheard = 'Travelers xx yy zz ww qq vv.'
  const lost = paper(t, { misheard })
  assert.match(lost.run([lost.finding(12.8, 2, lost.whisper(12.8, { text: misheard }))]).skipped[0].reason, /逐句时间补不出/u)
})

test('the rule re-cut also leaves a segment the Owner heard alone', t => {
  const made = paper(t, { method: 'agent_asr_comparison' })
  const { skipped } = repairListeningCuts({ directory: made.directory, transcript: made.materialization.listening.transcript, findings: [made.finding(2.8, 1)] })
  assert.deepEqual([skipped.length, /Owner 听过/u.test(skipped[0].reason)], [1, true])
})

test('a note that says itself nobody listened does not count as heard; anything less does', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'owner-denied-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const no = { claimsOwnerListened: false, claimsOwnerApprovedCuts: false }
  const heard = (...notes) => {
    const evidence = notes.map(([name, text]) => {
      writeFileSync(path.join(directory, name), typeof text === 'string' ? text : JSON.stringify({ provenance: 'not Owner listening', ...text }))
      return { kind: 'review_notes', path: name }
    })
    return ownerHeardSegments(directory, { evidence, groups: [{ segmentId: 's', occurrences: [{ evidencePaths: notes.map(([name]) => name) }] }] }).get('s')
  }
  assert.equal(heard(['a.json', { scope: no }]), undefined)
  for (const body of [{ claimsOwnerListened: false }, { claimsOwnerApprovedCuts: false }, { ...no, claimsOwnerListened: true }, { ...no, claimsOwnerListened: 'false' },
    { ...no, claimsOwnerApprovedCuts: null }, { scope: no, segments: [{ claimsOwnerListened: true }] }, `Owner ${JSON.stringify(no)}`,
    '{"by":"Owner","claimsOwnerListened":true,"claimsOwnerListened":false,"claimsOwnerApprovedCuts":false}']) assert.match(heard(['a.json', body]), /笔记里提到 Owner/u)
  assert.match(heard(['owner-listening-x.json', no]), /Owner 听过/u)
  assert.match(heard(['a.json', no], ['owner-listening-x.json', {}]), /Owner 听过/u)
  assert.match(heard(['a.json', no], ['b.json', {}]), /笔记里提到 Owner/u)
})

test('an Agent note cited beside recognition goes with a segment that keeps its cut; one that names the Owner stops it (BUB-731)', t => {
  for (const [body, stops] of [[{ decision: 'the slot was read by machine' }], [{ claimsOwnerListened: false, claimsOwnerApprovedCuts: false, by: 'not the Owner' }],
    [{ decision: 'Owner confirmed the seconds' }, /笔记里提到 Owner/u]]) {
    const note = 'listening-review-evidence/slot.json'
    const { directory, subject, materialization, stored } = paper(t, { note: { path: note, body } })
    const review = stored()
    // The rule's own cuts, so that only the note is new.
    for (const group of review.groups) group.occurrences[0].evidencePaths = [asr]
    const load = { directory, subject, loaded: { materialization }, findings: [] }
    writeFileSync(path.join(directory, 'listening-review-v1.json'), JSON.stringify(review))
    review.groups = restoreLostReadings({ ...load, recut: new Set(texts.map((_, i) => `listening-text-${i + 1}`)) }).review.groups
      .map(({ boundaryJudgment, ...group }) => group)
    review.groups[0].occurrences[0].evidencePaths = [asr, note]
    writeFileSync(path.join(directory, 'listening-review-v1.json'), JSON.stringify(review))
    const replay = () => restoreLostReadings({ ...load, recut: new Set(['listening-text-2']) })
    if (stops) { assert.throws(replay, stops); continue }
    const restored = replay()
    assert.deepEqual(restored.review.groups[0].occurrences[0].evidencePaths, [asr, note])
    assert.deepEqual(restored.review.evidence.find(item => item.path === note), review.evidence[1])
    assert.deepEqual(restored.added.find(item => item.path === note).bytes, readFileSync(path.join(directory, note)))
    assert.equal(restored.dropped.includes(note), false)
  }
})
