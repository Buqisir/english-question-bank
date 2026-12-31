import assert from 'node:assert/strict'
import test from 'node:test'
import { dropAnnouncements, evidenceWords, recutListeningSegment } from './listening-recut.mjs'

const w = (text, startSeconds, endSeconds) => ({ text, startSeconds, endSeconds })
const review = { groups: [
  { segmentId: 'listening-text-7', playback: { startSeconds: 446, endSeconds: 510 } },
  { segmentId: 'listening-text-8', playback: { startSeconds: 624.674, endSeconds: 738.784 } },
  { segmentId: 'listening-text-9', playback: { startSeconds: 784, endSeconds: 848 } },
] }

test('evidence words use the window offset; announcements and Chinese are not edge words', () => {
  const words = evidenceWords({ startSeconds: 100, result: { segments: [{ runs: [
    { text: 'Tech', start: 1, end: 1.4 }, { text: '6.', start: 1.5, end: 1.8 }, { text: '回答', start: 2, end: 2.5 },
    { text: 'Hi,', start: 3, end: 3.3 }] }] } })
  assert.deepEqual(words.map(word => word.startSeconds), [101, 101.5, 102, 103])
  assert.deepEqual(dropAnnouncements(words).map(word => word.text), ['Hi,'])
})

test('segment 8 start moves out of the cue tone; neighbours are respected', () => {
  const words = [w('Text', 620.24, 620.79), w('eight', 620.88, 621.36), w('Hello,', 625.674, 626.154),
    w('Ellen', 626.39, 626.88), w('sorry.', 737.304, 737.784), w('Text', 780, 780.5)]
  const result = recutListeningSegment({ review, segmentId: 'listening-text-8', words, pauses: [],
    edgePauses: [{ startSeconds: 623.33, endSeconds: 624.14 }, { startSeconds: 625.125, endSeconds: 625.693 },
      { startSeconds: 737.539, endSeconds: 752.63 }] })
  assert.equal(result.firstWord.text, 'Hello,')
  assert.equal(Math.round(result.startSeconds * 1000), 625393)
  assert.equal(result.changed, true)
  assert.deepEqual(result.issues, [])
})

test('a snapped edge that would cross a neighbour is reported and not offered', () => {
  const words = [w('Hello,', 625.674, 626.154), w('sorry.', 737.304, 737.784)]
  const result = recutListeningSegment({ review: { groups: [review.groups[1],
    { segmentId: 'listening-text-9', playback: { startSeconds: 738.5, endSeconds: 800 } }] },
  segmentId: 'listening-text-8', words, pauses: [],
  edgePauses: [{ startSeconds: 737.539, endSeconds: 752.63 }] })
  assert.ok(result.issues.includes('CROSSES_NEXT_SEGMENT'))
  assert.equal(result.changed, false)
})
