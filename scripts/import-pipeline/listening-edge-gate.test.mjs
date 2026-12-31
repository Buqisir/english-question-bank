import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { intrusionOf, judgeSegmentEdges, listeningCheckedBefore, listeningEdgeSubject, readListeningEdgeResult, runListeningEdgeCheck, trailingOfCut } from './lib-listening-edge-gate.mjs'
import { openPaperQaFailures, withListeningQa } from './lib-paper-qa.mjs'

const word = (text, start, end) => ({ text, start, end })

function workspace(t) {
  const scratch = path.resolve(process.env.TMPDIR || '.scratch')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(path.join(scratch, 'listening-edge-gate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'materialization/listening-audio'), { recursive: true })
  // 30 s of near-silence: no cue-tone spill anywhere.
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '30',
    path.join(dir, 'materialization/listening-audio/playback.mp3')])
  writeFileSync(path.join(dir, 'listening-review-v1.json'), JSON.stringify({ groups: [
    { segmentId: 'listening-text-1', questionNumbers: [1], decision: 'usable', playback: { startSeconds: 2, endSeconds: 12 } },
    { segmentId: 'listening-text-2', questionNumbers: [2, 3], decision: 'usable', playback: { startSeconds: 14, endSeconds: 26 } },
  ] }))
  const materialization = { listening: { transcript: [
    { segmentId: 'listening-text-1', questionNumbers: [1], text: 'M: Could you bring the blue folder?\nW: Yes I will meet you there.' },
    { segmentId: 'listening-text-2', questionNumbers: [2, 3], text: 'W: The train leaves at seven tonight.\nM: Then we should go now.' },
  ] } }
  return { dir, materialization }
}

// Segment 1 is clean; segment 2 has a Chinese prompt heard by Whisper and its last word clipped by both engines.
function fakeTranscribe(_python, engine) {
  const whisper = engine === 'whisper-turbo'
  return {
    'listening-text-1__head': [word('Could', 1.2, 1.4), word('you', 1.4, 1.5), word('bring', 1.5, 1.8), word('the', 1.8, 1.9)],
    'listening-text-1__tail': [word('meet', 2.5, 2.8), word('you', 2.8, 3), word('there.', 3, 3.5)],
    'listening-text-2__head': [...(whisper ? [word('回答第二小题', 1.05, 1.9)] : []),
      word('The', 2, 2.2), word('train', 2.2, 2.5), word('leaves', 2.5, 2.9), word('at', 2.9, 3)],
    'listening-text-2__tail': [word('should', 3, 3.3), word('go', 3.3, 3.6), word('now.', 3.6, 4.3)],
  }
}

test('the import gate judges every final cut with both engines and blocks on edge failures', (t) => {
  const { dir, materialization } = workspace(t)
  const subject = listeningEdgeSubject(dir, materialization)
  assert.deepEqual(subject.segments.map((segment) => segment.sentences[0]), ['Could you bring the blue folder?', 'The train leaves at seven tonight.'])
  const outDir = path.join(dir, 'fast/listening-edges')
  let calls = 0
  const transcribe = (...args) => { calls += 1; return fakeTranscribe(...args) }
  const result = runListeningEdgeCheck(subject, { outDir, python: 'python', transcribe })
  assert.equal(calls, 2)
  assert.deepEqual(result.findings.map((finding) => [finding.segmentId, finding.ruleId, finding.level]), [
    ['listening-text-2', 'L1.cjk-prompt-before-first-word', 'fail'],
    ['listening-text-2', 'L3.tail-clipped', 'fail'],
  ])
  // Cached by key: a second finish with nothing changed transcribes nothing.
  runListeningEdgeCheck(subject, { outDir, python: 'python', transcribe })
  assert.equal(calls, 2)

  const report = withListeningQa({ rules: [], issues: [] }, subject, readListeningEdgeResult(outDir))
  const open = openPaperQaFailures(report, new Map(), [])
  assert.deepEqual(open.map((issue) => issue.ruleId), ['L1.cjk-prompt-before-first-word', 'L3.tail-clipped'])
  assert.match(open[0].excerpt, /第 2、3 题录音/u)
})

test('something heard after the cut, a pause, then the voice blocks; noise and a called name do not (BUB-770)', () => {
  // The 9 s clip starts at 9 s, the cut is at 10 s; tones stand for sound.
  const clip = (parts) => Float32Array.from({ length: 9 * 16000 }, (_, i) => parts.some(([from, to]) => i / 16000 >= from - 9 && i / 16000 < to - 9) ? 0.3 * Math.sin(i / 6) : 0)
  const found = (parts, first, text = 'We need to talk about it.') => intrusionOf({ samples: clip(parts), start: 10, starts: [first - 10, first - 9.9], sentences: [text] })
  assert.deepEqual(found([[9, 10.6], [12, 17]], 12), { seconds: 0.6, start: 11.8 })
  assert.equal(found([[10, 10.06], [12, 17]], 12), null, 'a click')
  assert.equal(found([[12, 17]], 12), null)
  assert.equal(found([[10.2, 17]], 10.4), null, 'recognition a little late')
  assert.equal(found([[11.2, 11.7], [12.2, 17]], 12.2, 'Linda, I need you to help me.'), null)
  assert.equal(intrusionOf({ samples: clip([[9, 10.6]]), start: 10, starts: [], sentences: ['Hi.'] }), null, 'no engine found the first word: L2 reports that')
})

test('a sound after the last word and a pause is found before the cut end only (BUB-770)', () => {
  // The clip runs from 16 s to 21 s, the cut ends at 20 s, the last word at 17.5 s.
  const clip = (parts) => Float32Array.from({ length: 5 * 16000 }, (_, i) => { const at = 16 + i / 16000, part = parts.find(([from, to]) => at >= from && at < to); return part ? 0.3 * Math.sin(2 * Math.PI * (part[2] ?? 300) * i / 16000) : 0 })
  const found = (parts) => trailingOfCut({ samples: clip(parts), end: 20, ends: [-2.5, -2.55] })
  assert.deepEqual(found([[16, 17.5], [19, 19.8]]), { seconds: 1.5, tone: false })
  assert.deepEqual(found([[16, 17.5], [19, 19.8, 2040]]), { seconds: 1.5, tone: true })
  assert.equal(found([[16, 17.7], [20.1, 21]]), null, 'the word runs on a little; the rest is past the cut')
  assert.equal(found([[16, 17.6], [17.7, 18.4]]), null, 'no pause: the recognition ended the word early')
  assert.equal(found([[16, 17.5], [19, 19.05]]), null, 'a click')
  assert.equal(trailingOfCut({ samples: clip([[16, 21]]), end: 20, ends: [0.2] }), null, 'L3.tail-clipped reports that')
})

test('a cut the recognised first word holds in place is a reminder: playback skips the sound by itself (BUB-770)', (t) => {
  // 「小题」 until 11.0, the voice from 12.0. The clip starts at 8.6, one second before the cut at 9.6.
  const samples = Float32Array.from({ length: 9 * 16000 }, (_, i) => (i / 16000 >= 1.6 && i / 16000 < 2.4) || i / 16000 >= 3.4 ? 0.3 * Math.sin(i / 6) : 0)
  const said = [word('We', 3.4, 3.6), word('need', 3.6, 3.8), word('to', 3.8, 3.9), word('talk', 3.9, 4.2)]
  const heard = { parakeet: { s__head: [word('Shout', 1.7, 2.3), ...said], s__tail: [word('now.', 3, 3.5)] }, whisper: { s__head: [word('小题', 1.7, 2.3), ...said], s__tail: [word('now.', 3, 3.5)] } }
  const judged = (firstWordSeconds) => judgeSegmentEdges({ segmentId: 's', sentences: ['We need to talk now.'], startSeconds: 9.6, firstWordSeconds }, heard, samples).findings
  const levels = (findings) => findings.map(({ ruleId, level, playedFrom }) => [ruleId, level, playedFrom])
  assert.deepEqual(levels(judged(10.6)), ['L1.sound-before-first-word', 'L1.cjk-prompt-before-first-word'].map((ruleId) => [ruleId, 'candidate', 11.8]))
  // The word starts after the sound, or nobody knows where it starts: the cut can move, so it still blocks.
  for (const free of [11.3, 12, undefined, 9]) assert.ok(judged(free).every(({ level, playedFrom }) => level === 'fail' && !playedFrom), String(free))

  const subject = { key: 'k' }
  const finding = { segmentId: 's', questionNumbers: [1], startSeconds: 9.6, endSeconds: 20 }
  const report = withListeningQa({ rules: [], issues: [] }, subject, { key: 'k', findings: judged(10.6).map((found) => ({ ...finding, ...found })) })
  assert.match(report.issues[0].message, /播放时会自动从 11\.8 秒起/u)
  assert.deepEqual(openPaperQaFailures(report, new Map(), []), [])

  // The first word comes from the rule evidence the review carries.
  const { dir, materialization } = workspace(t)
  const file = path.join(dir, 'listening-review-v1.json')
  writeFileSync(path.join(dir, 'rule.json'), JSON.stringify({ schemaVersion: 'listening-rule-evidence-v2', groups: [{ segmentId: 'listening-text-1', occurrences: [{ startSeconds: 3 }, { startSeconds: 8 }] }, { segmentId: 'listening-text-2', occurrences: [] }] }))
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), evidence: [{ kind: 'review_notes', path: 'rule.json' }, { kind: 'asr_window', path: 'gone.json' }] }))
  assert.deepEqual(listeningEdgeSubject(dir, materialization).segments.map((segment) => segment.firstWordSeconds), [3, undefined])
})

test('a moved cut, a changed transcript or a failed engine run blocks until finish re-checks', (t) => {
  const { dir, materialization } = workspace(t)
  const outDir = path.join(dir, 'fast/listening-edges')
  const subject = listeningEdgeSubject(dir, materialization)
  const none = new Map()
  const rules = (report) => openPaperQaFailures(report, none, []).map((issue) => issue.ruleId)
  assert.deepEqual(rules(withListeningQa({ rules: [], issues: [] }, subject, null)), ['L0.listening-edges-stale'])
  runListeningEdgeCheck(subject, { outDir, python: 'python', transcribe: () => fakeTranscribe(null, 'parakeet') })
  materialization.listening.transcript[0].text = 'M: Would you bring the blue folder?\nW: Yes I will meet you there.'
  const changed = listeningEdgeSubject(dir, materialization)
  assert.notEqual(changed.key, subject.key)
  assert.deepEqual(rules(withListeningQa({ rules: [], issues: [] }, changed, readListeningEdgeResult(outDir))), ['L0.listening-edges-stale'])
  const failed = runListeningEdgeCheck(changed, { outDir, python: 'python', transcribe: () => { throw new Error('model missing') } })
  assert.match(failed.error, /model missing/u)
  assert.deepEqual(rules(withListeningQa({ rules: [], issues: [] }, changed, failed)), ['L0.listening-edges-failed'])
  const bypass = new Map([['rule:L0.listening-edges-failed', { decision: 'source-as-is' }]])
  assert.equal(openPaperQaFailures(withListeningQa({ rules: [], issues: [] }, changed, failed), bypass, []).length, 1)
  // No reviewed listening: nothing to check.
  assert.equal(withListeningQa({ rules: [], issues: [] }, null, null).issues.length, 0)
})

test('the online walk takes the result over only for the same recording, cuts and transcript (BUB-627)', (t) => {
  const { dir, materialization } = workspace(t)
  const subject = listeningEdgeSubject(dir, materialization)
  const checked = runListeningEdgeCheck(subject, { outDir: path.join(dir, 'edges'), python: 'unused', transcribe: fakeTranscribe })
  const playback = readFileSync(subject.playback)
  const segments = [{ segmentId: 'listening-text-1', startSeconds: 2, endSeconds: 12 }, { segmentId: 'listening-text-2', startSeconds: 14, endSeconds: 26 }]
  const materials = Object.fromEntries(subject.segments.map(({ segmentId, sentences }) => [segmentId, { sentences: sentences.map((en) => ({ en })) }]))
  const online = { checked, playback, segments, materials }
  assert.deepEqual(listeningCheckedBefore(online), checked.findings)
  assert.ok(checked.findings.length > 0, 'findings are carried over, not dropped')
  assert.equal(listeningCheckedBefore({ ...online, playback: Buffer.concat([playback, Buffer.from('x')]) }), null)
  assert.equal(listeningCheckedBefore({ ...online, segments: [segments[0], { ...segments[1], endSeconds: 26.2 }] }), null)
  assert.equal(listeningCheckedBefore({ ...online, segments: segments.slice(0, 1) }), null)
  assert.equal(listeningCheckedBefore({ ...online, materials: { ...materials, 'listening-text-2': { sentences: [{ en: 'Other words.' }] } } }), null)
  assert.equal(listeningCheckedBefore({ ...online, checked: { key: checked.key, findings: [] } }), null, 'a result from before this was recorded')
})
