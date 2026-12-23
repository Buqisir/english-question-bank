import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expectedSidecars, judgeLecture, judgeLectureClick, judgeLectureConsole, lectureItems, lectureWithoutText } from './lecturePanel.mjs'

const groups = {
  'group:cloze:1': { groupType: 'cloze', questionIds: ['cloze-q41', 'cloze-q42'] },
  'group:reading:a': { groupType: 'reading', questionIds: ['reading-a-q21'] },
  'group:grammar:1': { groupType: 'grammarFill', questionIds: ['grammar-q56'] },
}
const questions = { 'cloze-q41': { questionNo: 41 }, 'cloze-q42': { questionNo: 42 }, 'reading-a-q21': { questionNo: 21 } }
const analyses = {
  cloze: { blanks: { 'cloze-q41': { blankId: 'b41', evidence: [{ signalSide: 'context-before', signalText: 'However' }, { signalSide: 'option', signalText: 'quickly' }] },
    'cloze-q42': { blankId: 'b42', evidence: [] } } },
  'reading-choice': { questions: { 'reading-a-q21': { optionAnalysis: [{ status: 'correct', evidence: [{ quote: 'The navigation（导航）bar' }] }] } } },
}

test('every question the lecture files cover becomes a click; the rest are named as without a lecture', () => {
  const { items, without } = lectureItems({ analyses, groups, questions })
  assert.deepEqual(items.map(({ no, needsMark }) => [no, needsMark]), [[21, true], [41, true], [42, false]])
  assert.deepEqual(items.find(({ no }) => no === 41).quotes, ['however'], 'an option-side signal is not marked on the paper')
  assert.deepEqual(without, ['group:grammar:1'])
  assert.match(lectureWithoutText(without, groups), /语法填空/u)
  assert.deepEqual(expectedSidecars(groups), ['reading-choice', 'cloze', 'grammar-fill'])
})

test('one click: hidden, no response, no target, no mark, a mark elsewhere, and a good one', () => {
  const item = { family: 'cloze', needsMark: true, quotes: ['however'] }
  assert.equal(judgeLectureClick(item, { target: 'missing' }), 'target')
  assert.equal(judgeLectureClick(item, { panel: 'unpublished' }), 'unpublished')
  assert.equal(judgeLectureClick(item, { panel: 'unrenderable' }), 'unrenderable')
  assert.equal(judgeLectureClick(item, { panel: 'silent' }), 'silent')
  assert.equal(judgeLectureClick(item, { panel: 'shown', marked: false }), 'unmarked')
  assert.equal(judgeLectureClick(item, { panel: 'shown', marked: true, marks: ['therefore'] }), 'elsewhere')
  assert.equal(judgeLectureClick(item, { panel: 'shown', marked: true, marks: ['However,'] }), null)
  assert.equal(judgeLectureClick({ ...item, needsMark: false }, { panel: 'shown', marked: false }), null, 'nothing quoted, nothing to mark')
})

test('a whole group that shows 「解析未发布」 is one finding naming every question (太原 2025 二模, BUB-629)', () => {
  const clicks = [41, 42, 43, 45].map((no) => ({ via: '空格', seen: { panel: 'unpublished' }, item: { family: 'cloze', groupId: 'g', questionId: `q${no}`, no, quotes: [], needsMark: true } }))
  const [finding, ...rest] = judgeLecture(clicks)
  assert.equal(rest.length, 0)
  assert.deepEqual([finding.ruleId, finding.level], ['D1.lecture-not-shown', 'fail'])
  assert.match(finding.excerpt, /完形第 41–43、45 题/u)
  const logged = judgeLectureConsole(['[lecture-unrenderable] group:cloze:1 blank not found', '[lecture-unrenderable] group:cloze:1 blank not found', 'Failed to load resource'])
  assert.deepEqual(logged.map(({ ruleId }) => ruleId), ['D1.lecture-not-shown'])
})
