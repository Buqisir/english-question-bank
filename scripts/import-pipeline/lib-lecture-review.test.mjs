import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { advanceLectureReview, decisionsFile, lectureReviewerCount, reviewerFile } from './lib-lecture-review.mjs'

const write = (file, value) => writeFileSync(file, JSON.stringify(value))

function workspace(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'lecture-review-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('a mock paper needs one reviewer, a real exam two', () => {
  assert.equal(lectureReviewerCount('paper-mock-taiyuan-2025-er'), 1)
  assert.equal(lectureReviewerCount('paper-2024-national-a'), 2)
})

test('a real exam waits for both reviewers and for a reasoned decision on every finding', t => {
  const directory = workspace(t)
  const drafts = { cloze: 'c1', 'reading-a': 'a1' }
  const next = () => advanceLectureReview({ directory, reviewers: 2, drafts })
  assert.deepEqual(next(), { action: 'review', round: 1, reviewers: [1, 2], groups: ['cloze', 'reading-a'] })
  write(reviewerFile(directory, 1, 1), { groups: ['cloze', 'reading-a'], findings: [{ group: 'cloze', question: '41', problem: '词义讲错' }] })
  assert.deepEqual(next().reviewers, [2], 'the second reading is still missing')
  write(reviewerFile(directory, 1, 2), { groups: ['cloze', 'reading-a'], findings: [{ group: 'reading-a', question: '21', problem: '引文不是原话' }] })
  assert.deepEqual(next().findings.map(({ id }) => id), ['1-1-1', '1-2-1'])
  write(decisionsFile(directory), { decisions: [{ id: '1-1-1', decision: 'adopt', reason: '' }, { id: '1-2-1', decision: 'reject', reason: '原文第二段就是这句' }] })
  assert.deepEqual(next().findings.map(({ id }) => id), ['1-1-1'], 'a decision without a reason does not count')
  write(decisionsFile(directory), { decisions: [{ id: '1-1-1', decision: 'adopt', reason: '词典义项不同' }, { id: '1-2-1', decision: 'reject', reason: '原文第二段就是这句' }] })
  assert.equal(next().action, 'fix', 'an adopted finding with an unchanged draft is not done')
  drafts.cloze = 'c2'
  assert.deepEqual(next(), { action: 'done', findings: 2, adopted: 1 })
  assert.equal(next().action, 'done', 'a rerun changes nothing')
})

test('a draft changed without an adopted finding goes back to a reviewer, alone', t => {
  const directory = workspace(t)
  const drafts = { cloze: 'c1', grammar: 'g1' }
  const next = () => advanceLectureReview({ directory, reviewers: 1, drafts })
  next()
  write(reviewerFile(directory, 1, 1), { groups: ['cloze', 'grammar'], findings: [] })
  assert.equal(next().action, 'done')
  drafts.grammar = 'g2'
  assert.deepEqual(next(), { action: 'review', round: 2, reviewers: [1], groups: ['grammar'] })
  // Changed again during the reading: the finished round does not vouch for the new bytes.
  write(reviewerFile(directory, 2, 1), { groups: ['grammar'], findings: [] })
  drafts.grammar = 'g3'
  assert.deepEqual(next(), { action: 'review', round: 3, reviewers: [1], groups: ['grammar'] })
})

test('a reviewer file that skips a group is refused', t => {
  const directory = workspace(t)
  const next = () => advanceLectureReview({ directory, reviewers: 1, drafts: { cloze: 'c1', grammar: 'g1' } })
  next()
  write(reviewerFile(directory, 1, 1), { groups: ['cloze'], findings: [] })
  assert.throws(next, /没有覆盖 grammar/u)
})
