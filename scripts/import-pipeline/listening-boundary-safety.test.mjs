import test from 'node:test'
import assert from 'node:assert/strict'
import { LISTENING_SEGMENT_RULE, evaluateListeningEngine, reconcileListeningEngines } from './lib-listening-segment-rule.mjs'

const firstText = 'Bright birds gather beside our quiet river near the peaceful village'
const nextText = 'Fresh apples grow around these green hills beyond a distant harbor'
const group = (number, text) => ({segmentId: `listening-text-${number}`, questionNumbers: [number], text})
function segment(text, at, duration = text.split(' ').length * 0.2) {
  const words = text.split(' ')
  return {text, start: at, end: at + duration, words: words.map((word, i) => ({
    word, start: at + i * duration / words.length, end: at + (i + 1) * duration / words.length,
  }))}
}
const window = segments => ({startSeconds: 0, endSeconds: 30, result: {segments}})
const pause = (startSeconds, endSeconds) => ({startSeconds, endSeconds})
function run(segments, pauses, options = {}) {
  return evaluateListeningEngine({groups: [group(1, firstText), group(2, nextText)],
    instructions: [{slotId: 'listening.short-dialogue', text: '读一遍'}],
    windows: [window(segments)], pauses, durationSeconds: 30, ...options})
}
const endPauses = [pause(1, 1.9), pause(4.12, 4.203), pause(4.62, 7.2),
  pause(7.4, 8), pause(10.5, 12)]
test('same final there with overlapping timestamps and a shared later pause is one pronunciation', () => {
  const text = firstText.replace('village', 'there')
  const clean = [segment(text, 2), segment(nextText, 8.2)]
  const primary = run(clean, endPauses, {groups: [group(1, text), group(2, nextText)]})
  const shifted = structuredClone(clean)
  shifted[0].words.at(-1).start = 4.1
  shifted[0].words.at(-1).end = 4.48
  shifted[0].end = 4.48
  const secondary = run(shifted, endPauses, {groups: [group(1, text), group(2, nextText)], engine: 'faster-whisper'})
  const result = reconcileListeningEngines(primary, secondary)
  assert.equal(result[0].decision, 'usable', JSON.stringify(result[0].issues))
  const sharedWindows = run(clean, endPauses, {groups: [group(1, text), group(2, nextText)],
    globalAnchorWindows: [window(shifted)]})
  assert.equal(sharedWindows.groups[0].decision, 'usable', sharedWindows.groups[0].issues.join(','))
  assert.ok(primary.groups[0].occurrences[0].playback)
  const mergedPrompt = structuredClone(shifted)
  mergedPrompt[0].words.at(-1).word = 'there 请准备'
  assert.equal(reconcileListeningEngines(primary, run(mergedPrompt, endPauses,
    {groups: [group(1, text), group(2, nextText)], engine: 'faster-whisper'}))[0].decision, 'review_required')
  const crossesPause = structuredClone(shifted)
  crossesPause[0].words.at(-1).end = 4.7
  crossesPause[0].end = 4.7
  // Two complete engines: the wider cut wins, so a longer final word is kept whole.
  const wider = reconcileListeningEngines(primary, run(crossesPause, endPauses,
    {groups: [group(1, text), group(2, nextText)], engine: 'faster-whisper'}))[0]
  assert.equal(wider.decision, 'usable')
  assert.equal(wider.selectedEngine, 'faster-whisper')
  assert.ok(wider.playback.endSeconds > 4.7 && wider.playback.endSeconds < 8.2)
  for (const prompt of ['Text Two', '请准备']) {
    const extra = run([...shifted, segment(prompt, 4.5, 0.1)], endPauses,
      {groups: [group(1, text), group(2, nextText)], engine: 'faster-whisper'})
    assert.equal(reconcileListeningEngines(primary, extra)[0].decision, 'review_required', prompt)
  }
  for (const word of ['note', 'there']) {
    const extra = run([...shifted, segment(word, 4.5, 0.1)], endPauses,
      {groups: [group(1, text), group(2, nextText)], engine: 'faster-whisper'})
    const result = reconcileListeningEngines(primary, extra)[0]
    assert.equal(result.decision, 'usable', word)
    assert.ok(result.engineNotes.some(n => n.kind === 'isolated_edge_asr'))
  }
})
test('Astra: a farther ending pause cannot include Text Two between 4.200 and 4.620', () => {
  const result = run([segment(firstText, 2), segment('Text Two', 4.25, 0.3), segment(nextText, 8.2)], endPauses)
  assert.equal(result.groups[0].decision, 'review_required')
  assert.ok(result.groups[0].issues.includes('BOUNDARY_EVIDENCE_INSUFFICIENT'))
  assert.equal(result.groups[0].playback, null)
  assert.equal(result.groups[1].decision, 'usable')
})
test('a farther starting pause cannot jump across preceding timed speech', () => {
  const result = run([segment(firstText, 2), segment('Text Two', 8.05, 0.1), segment(nextText, 8.2)],
    [pause(1, 1.9), pause(4.3, 6), pause(7.4, 8), pause(8.197, 8.28), pause(10.5, 12)])
  assert.equal(result.groups[1].decision, 'review_required')
  assert.ok(result.groups[1].issues.includes('BOUNDARY_EVIDENCE_INSUFFICIENT'))
  assert.equal(result.groups[1].playback, null)
})
test('unclassified and Chinese timed prompts in any observed window also obstruct a boundary', () => {
  for (const text of ['note', '请准备', 'Text Two']) {
    const clean = window([segment(firstText, 2), segment(nextText, 8.2)])
    const other = window([segment(text, 4.25, 0.3)])
    for (const options of [{globalAnchorWindows: [other]}, {windows: [clean, other]}]) {
      const result = run(clean.result.segments, endPauses, options)
      assert.ok(result.groups[0].issues.includes('BOUNDARY_EVIDENCE_INSUFFICIENT'), text)
    }
  }
})
test('reconciliation notes isolated other-engine words; missing group evidence cannot grant the exception', () => {
  const clean = [segment(firstText, 2), segment(nextText, 8.2)]
  const primary = run(clean, endPauses)
  assert.equal(primary.groups[0].decision, 'usable')
  const secondary = run([...clean, segment('note', 4.25, 0.3)], endPauses, {engine: 'faster-whisper'})
  for (const fallback of [secondary, {groups: [secondary.groups[1]]}]) {
    const resolved = reconcileListeningEngines(primary, fallback)
    if (fallback === secondary) {
      assert.equal(resolved[0].decision, 'usable')
      assert.ok(resolved[0].engineNotes.some(n => n.kind === 'isolated_edge_asr'))
    } else {
      assert.equal(resolved[0].decision, 'review_required')
      assert.ok(resolved[0].issues.includes('BOUNDARY_EVIDENCE_INSUFFICIENT'))
      assert.equal(resolved[0].playback, null)
    }
    assert.equal(primary.groups[0].decision, 'usable')
    assert.ok(primary.groups[0].occurrences[0].playback)
  }
})
test('both readings are one cut that runs from the first opening to the last ending', () => {
  const result = run([segment(firstText, 2), segment(firstText, 6)], [
    pause(1, 1.9), pause(4.3, 12), pause(5.1, 5.9), pause(8.3, 12),
  ], {groups: [{...group(1, firstText), instruction: '读两遍'}]})
  assert.equal(result.groups[0].decision, 'usable', result.groups[0].issues.join(','))
  assert.equal(result.groups[0].occurrences.length, 1)
  assert.ok(result.groups[0].playback.startSeconds < 2)
  assert.ok(result.groups[0].playback.endSeconds >= 8.22)
  assert.equal(result.groups[0].readingCountEvidence.observedReadings, 2)
})
test('an ending midpoint cannot cross a successful neighboring skeleton playback start', () => {
  const result = run([segment(firstText, 2), segment(nextText, 6.2)], [
    pause(1, 1.9), pause(4.12, 4.203), pause(4.62, 7.2), pause(5.2, 5.6), pause(8.5, 10),
  ])
  assert.equal(result.groups[0].decision, 'usable', result.groups[0].issues.join(','))
  assert.ok(result.groups[0].playback.endSeconds <= result.groups[1].playback.startSeconds)
  assert.ok(result.groups[0].playback.endSeconds >= 4.22)
})
test('a capped buffer stops before a distant pause instead of stretching to a neighbor limit', () => {
  const result = run([segment(firstText, 2), segment(nextText, 6.3)], [
    pause(1, 1.9), pause(3.9, 5.4), pause(4.12, 4.203), pause(5.6, 7.2), pause(8.6, 10),
  ])
  assert.equal(result.groups[0].decision, 'usable')
  const occurrence = result.groups[0].occurrences[0]
  assert.equal(occurrence.playback.endSeconds, occurrence.endSeconds + LISTENING_SEGMENT_RULE.playbackBufferSeconds)
  assert.ok(occurrence.playback.endSeconds < 5.6)
})
