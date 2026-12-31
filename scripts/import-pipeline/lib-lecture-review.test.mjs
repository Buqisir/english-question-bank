import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { advanceLectureReview, decisionsFile, lectureReviewerCount, reviewerFile } from './lib-lecture-review.mjs'
import { lectureReviewSheet } from './lib-lecture-review-sheet.mjs'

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
  write(decisionsFile(directory), { decisions: [{ id: '1-1-1', decision: 'adopt', reason: '词典义项不同', changed: '第 41 题 B 项改成「推迟」' }, { id: '1-2-1', decision: 'reject', reason: '原文第二段就是这句' }] })
  assert.deepEqual(next(), { action: 'done', findings: 2, adopted: 1 })
  assert.equal(next().action, 'done', 'a rerun changes nothing')
})

test('two adopted findings on one group each name what was changed', t => {
  const directory = workspace(t)
  const drafts = { cloze: 'c1' }
  const next = () => advanceLectureReview({ directory, reviewers: 1, drafts })
  next()
  write(reviewerFile(directory, 1, 1), { groups: ['cloze'], findings: [{ group: 'cloze', question: '41', problem: '词义讲错' }, { group: 'cloze', question: '45', problem: '漏讲 C 项' }] })
  const first = { id: '1-1-1', decision: 'adopt', reason: '词典义项不同', changed: '第 41 题 B 项改成「推迟」' }
  const second = { id: '1-1-2', decision: 'adopt', reason: '确实没讲' }
  write(decisionsFile(directory), { decisions: [first, second] })
  drafts.cloze = 'c2'
  const open = next()
  assert.deepEqual([open.action, open.findings.map(({ id }) => id)], ['fix', ['1-1-2']], 'one changed draft does not vouch for both')
  write(decisionsFile(directory), { decisions: [first, { ...second, changed: '第 45 题补了 C 项为什么不对' }] })
  assert.equal(next().action, 'done')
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

test('the sheet a reviewer reads keeps every word of the source and the lecture, and nothing only the writer needs', () => {
  const paperId = 'paper-mock-x-2026-01'
  const request = { group: 'cloze', baseRevisionId: 'rev-1', draftPath: '/d.json', outputContract: '写稿说明',
    sourceGroup: { material: { text: 'He started at 5.', start: 'dawn' } }, authoritativeAnswers: { [`question:${paperId}:41`]: 'A' },
    pictureFiles: [`papers/${paperId}/a.png`] }
  const lecture = { schemaVersion: 'v1', blanks: { [`blank:${paperId}:41`]: { explanation: '上文说他早上出发。', distractors: [],
    evidence: [{ textId: 't', start: 0, end: 2, quote: 'He', paragraphId: `block:${paperId}:p1` }] } } }
  const before = structuredClone({ request, lecture })
  assert.deepEqual(lectureReviewSheet({ request, lecture, paperId }), {
    group: 'cloze', baseRevisionId: 'rev-1',
    // A lone `start` is wording, not a position.
    sourceGroup: { material: { text: 'He started at 5.', start: 'dawn' } }, authoritativeAnswers: { 'question::41': 'A' },
    pictureFiles: [`papers/${paperId}/a.png`],
    lecture: { blanks: { 'blank::41': { explanation: '上文说他早上出发。', distractors: [], evidence: [{ quote: 'He', paragraphId: 'block::p1' }] } } },
  })
  assert.deepEqual({ request, lecture }, before, 'the draft itself is not touched')
})
