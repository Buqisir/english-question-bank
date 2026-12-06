import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { asrRunsFromRecord, checkListeningCuts, checkPaperListeningCuts, formatListeningCutFindings } from './listening-cut-check.mjs'

const run = (text, startSeconds, endSeconds) => ({ text, startSeconds, endSeconds })
const review = (occurrences, decision = 'usable') => ({ groups: [{ segmentId: 'listening-text-2', questionNumbers: [3, 4],
  decision, playback: { startSeconds: occurrences[0].startSeconds, endSeconds: occurrences.at(-1).endSeconds }, occurrences }] })
// "Text two" 10.0–10.9, silence 10.9–11.6, speech 11.6–15.0, silence 15.0–17.0, "Text three" 17.0–17.8
const runs = [run('Text', 10.0, 10.4), run('two.', 10.45, 10.9), run('Would', 11.6, 11.9), run('you', 11.95, 12.1),
  run('mind?', 12.2, 15.0), run('Text', 17.0, 17.4), run('three.', 17.45, 17.8)]
const pauses = [{ startSeconds: 10.9, endSeconds: 11.6 }, { startSeconds: 15.0, endSeconds: 17.0 }]
const codes = result => result.findings.map(item => `${item.side}:${item.code}`)

test('a cut inside silence with a tail buffer and no announcement passes', () => {
  const result = checkListeningCuts({ review: review([{ startSeconds: 11.3, endSeconds: 15.25 }]),
    asr: [{ path: 'apple.json', runs }], pauses })
  assert.equal(result.checkedEdges, 2)
  assert.deepEqual(result.findings, [])
})

test('a start before the announcement includes the cue and lies outside silence', () => {
  const result = checkListeningCuts({ review: review([{ startSeconds: 9.9, endSeconds: 15.25 }]),
    asr: [{ path: 'apple.json', runs }], pauses })
  assert.deepEqual(codes(result), ['start:CUT_OUTSIDE_SILENCE', 'start:CUT_INCLUDES_CUE'])
})

test('an end inside the last word clips it, and an end right after it is a tight tail', () => {
  const clipped = checkListeningCuts({ review: review([{ startSeconds: 11.3, endSeconds: 14.5 }]),
    asr: [{ path: 'apple.json', runs }], pauses })
  assert.deepEqual(codes(clipped), ['end:CUT_CLIPS_WORD', 'end:CUT_OUTSIDE_SILENCE'])
  assert.equal(clipped.findings[0].evidence[0].text, 'mind?')
  const tight = checkListeningCuts({ review: review([{ startSeconds: 11.3, endSeconds: 15.05 }]),
    asr: [{ path: 'apple.json', runs }], pauses })
  assert.deepEqual(codes(tight), ['end:CUT_TIGHT_TAIL'])
})

test('one engine is enough to flag a clip outside silence; the evidence names that engine', () => {
  const whisper = [run('mind', 12.2, 14.8)]
  const result = checkListeningCuts({ review: review([{ startSeconds: 11.3, endSeconds: 14.6 }]),
    asr: [{ path: 'apple.json', runs: runs.filter(r => r.text !== 'mind?') }, { path: 'whisper-2-0.json', runs: whisper }], pauses })
  assert.deepEqual(codes(result), ['end:CUT_CLIPS_WORD', 'end:CUT_OUTSIDE_SILENCE'])
  assert.equal(result.findings[0].evidence[0].evidencePath, 'whisper-2-0.json')
})

test('a word stretched into measured silence is an engine note, not a clip', () => {
  const stretched = runs.map(r => r.text === 'mind?' ? run('mind?', 12.2, 15.6) : r)
  const result = checkListeningCuts({ review: review([{ startSeconds: 11.3, endSeconds: 15.25 }]),
    asr: [{ path: 'apple.json', runs: stretched }], pauses })
  assert.deepEqual(codes(result), ['end:CUT_ENGINE_EDGE_IN_SILENCE'])
  assert.match(formatListeningCutFindings(result), /0 处需按 R6 复核，1 条引擎时标提示/u)
})

test('the recording start and end need no surrounding silence; zero-length words never clip', () => {
  const words = [run('Hi', 0.3, 0.6), run('there', 1.0, 1.0), run('bye', 1.2, 1.9)]
  const result = checkListeningCuts({ review: review([{ startSeconds: 0, endSeconds: 2.0 }]),
    asr: [{ path: 'whisper.json', runs: words }], pauses: [], durationSeconds: 2.0 })
  assert.deepEqual(codes(result), ['end:CUT_TIGHT_TAIL'])
})

test('an end that runs into the next announcement includes the cue', () => {
  const result = checkListeningCuts({ review: review([{ startSeconds: 11.3, endSeconds: 18.1 }]),
    asr: [{ path: 'apple.json', runs }], pauses: [...pauses, { startSeconds: 17.8, endSeconds: 18.5 }] })
  assert.deepEqual(codes(result), ['end:CUT_INCLUDES_CUE'])
})

test('"text" without a following number is not an announcement', () => {
  const words = [run('Send', 11.6, 11.9), run('a', 11.95, 12.0), run('text', 12.05, 12.4), run('now.', 12.5, 15.0)]
  const result = checkListeningCuts({ review: review([{ startSeconds: 11.3, endSeconds: 15.25 }]),
    asr: [{ path: 'apple.json', runs: words }], pauses })
  assert.deepEqual(result.findings, [])
})

test('every occurrence edge is checked; groups that are not usable are skipped', () => {
  const twice = review([{ startSeconds: 11.3, endSeconds: 15.25 }, { startSeconds: 11.3, endSeconds: 15.25 }])
  assert.equal(checkListeningCuts({ review: twice, asr: [], pauses }).checkedEdges, 2)
  assert.equal(checkListeningCuts({ review: review([{ startSeconds: 1, endSeconds: 2 }], 'review_required'),
    asr: [], pauses }).checkedEdges, 0)
})

test('ASR run times are placed relative to their window, like the Review reader', () => {
  const record = { result: { segments: [{ runs: [{ word: 'Hello', start: 1, end: 1.5 }, { word: '', start: 2, end: 2.1 }] }] } }
  assert.deepEqual(asrRunsFromRecord(record, { startSeconds: 100, endSeconds: 130 }),
    [{ text: 'Hello', startSeconds: 101, endSeconds: 101.5 }])
  const whisper = { segments: [{ words: [{ word: ' world', startSeconds: 0.2, endSeconds: 0.2 }] }] }
  assert.deepEqual(asrRunsFromRecord(whisper, { startSeconds: 5, endSeconds: 10 }),
    [{ text: 'world', startSeconds: 5.2, endSeconds: 5.2 }])
})

test('a paper directory is read from its installed review and retained evidence', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cut-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'listening-review-evidence'))
  const apple = { result: { segments: [{ runs: runs.map(({ text, startSeconds, endSeconds }) =>
    ({ word: text, start: startSeconds, end: endSeconds })) }] } }
  writeFileSync(path.join(dir, 'listening-review-evidence/a-apple.json'), JSON.stringify(apple))
  writeFileSync(path.join(dir, 'listening-review-evidence/silence.json'), JSON.stringify({ status: 0, pauses }))
  writeFileSync(path.join(dir, 'listening-review-v1.json'), JSON.stringify({ ...review([{ startSeconds: 11.3, endSeconds: 14.5 }]),
    subject: { durationSeconds: 20 }, evidence: [
      { path: 'listening-review-evidence/a-apple.json', kind: 'asr_window', window: { startSeconds: 0, endSeconds: 20 } },
      { path: 'listening-review-evidence/silence.json', kind: 'review_notes', window: null }] }))
  const result = checkPaperListeningCuts(dir, { measure: () => assert.fail('retained silence is reused') })
  assert.deepEqual(codes(result), ['end:CUT_CLIPS_WORD', 'end:CUT_OUTSIDE_SILENCE'])
  assert.match(formatListeningCutFindings(result), /第 3、4 题）第 1 遍 尾点 14\.50 秒：CUT_CLIPS_WORD/u)
  assert.equal(checkPaperListeningCuts(path.join(dir, 'missing')), null)
})

test('finish reports findings to fast/ without blocking, and survives a failed check', async t => {
  const { reportListeningCuts } = await import('./fast-import.mjs')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cut-report-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ctx = { paperId: 'paper-x', paperDir: dir, fast: dir }
  const result = checkListeningCuts({ review: review([{ startSeconds: 11.3, endSeconds: 14.5 }]),
    asr: [{ path: 'apple.json', runs }], pauses })
  const warn = t.mock.method(console, 'warn', () => {})
  assert.equal(reportListeningCuts(ctx, () => result), result)
  assert.match(warn.mock.calls[0].arguments[0], /2 处需按 R6 复核，0 条引擎时标提示/u)
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'listening-cut-check.json'), 'utf8')).findings, result.findings)
  assert.equal(reportListeningCuts(ctx, () => { throw new Error('boom') }), null)
  assert.match(warn.mock.calls[1].arguments[0], /听力切点体检未完成：boom/u)
  assert.equal(reportListeningCuts(ctx, () => null), null)
  assert.throws(() => readFileSync(path.join(dir, 'listening-cut-check.json')), /ENOENT/u)
})
