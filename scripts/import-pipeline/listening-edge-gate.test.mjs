import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { listeningCheckedBefore, listeningEdgeSubject, readListeningEdgeResult, runListeningEdgeCheck } from './lib-listening-edge-gate.mjs'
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
