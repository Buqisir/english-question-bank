import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import test from 'node:test'
import { basisWord, installCut } from './lib-listening-repair.mjs'

const streams = [
  { path: 'listening-review-evidence/a.json', words: [{ text: 'Hello,', startSeconds: 625.674, endSeconds: 626.154 }] },
  { path: 'listening-review-evidence/b.json', words: [{ text: 'sorry.', startSeconds: 736.984, endSeconds: 737.784 }, { text: 'Hello,', startSeconds: 625.674, endSeconds: 626.2 }] },
]
const review = {
  method: 'asr_source_comparison',
  groups: [{ segmentId: 'listening-text-8', reason: 'rule', playback: { startSeconds: 624.674, endSeconds: 738.784 },
    occurrences: [{ startSeconds: 624.674, endSeconds: 700, evidencePaths: ['x'] }, { startSeconds: 701, endSeconds: 738.784, evidencePaths: ['x'] }] }],
}
const recut = { segmentId: 'listening-text-8', version: 'listening-cut-snap-v1', from: review.groups[0].playback,
  startSeconds: 625.225, endSeconds: 738.784,
  firstWord: { text: 'Hello,', startSeconds: 625.674, evidencePath: 'listening-review-evidence/b.json' },
  lastWord: { text: 'sorry.', startSeconds: 736.984 } }

test('basisWord takes the run from the named evidence file, else the first file that has it', () => {
  equal(basisWord(streams, recut.firstWord).endSeconds, 626.2)
  equal(basisWord(streams, recut.lastWord).evidencePath, 'listening-review-evidence/b.json')
  equal(basisWord(streams, { text: 'nope', startSeconds: 1 }), null)
})

test('installCut moves only the outer edges and names the boundary words', () => {
  const next = installCut(review, recut, streams)
  equal(next.method, 'agent_asr_comparison')
  const [group] = next.groups
  deepStrictEqual(group.playback, { startSeconds: 625.225, endSeconds: 738.784 })
  deepStrictEqual(group.occurrences.map(entry => [entry.startSeconds, entry.endSeconds]), [[625.225, 700], [701, 738.784]])
  deepStrictEqual(group.boundaryJudgment.start.words[0].evidencePath, 'listening-review-evidence/b.json')
  equal(group.boundaryJudgment.end.sourceText, 'sorry.')
  equal(review.groups[0].playback.startSeconds, 624.674)
  equal(installCut(review, { ...recut, startSeconds: 701 }, streams), null)
  // A gap between the clip edge and the first pass is kept.
  const gapped = structuredClone(review)
  gapped.groups[0].occurrences[0].startSeconds = 625
  ok(Math.abs(installCut(gapped, recut, streams).groups[0].occurrences[0].startSeconds - 625.551) < 1e-9)
  equal(installCut(review, { ...recut, lastWord: { text: 'gone', startSeconds: 1 } }, streams), null)
})
