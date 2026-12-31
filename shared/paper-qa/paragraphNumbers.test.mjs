import assert from 'node:assert/strict'
import { test } from 'node:test'
import { namedParagraphs, paragraphNumberFindings } from './paragraphNumbers.mjs'

// 巴蜀 2026-03 月考七 C 篇, question 31 as first written (paper-960d0f8d): the first paragraph has the id -title.
const line = (id, text) => ({ paragraphId: id, text })
const passage = { paragraphs: [
  line('c-title', 'New Zealand is known for its beautiful tracks, and thousands of people walk them every single year.'),
  line('c-p1', 'The huts along the tracks were first built for hunters, who needed somewhere dry to sleep at night.'),
  line('c-p2', 'Sustaining the hut network is hard work, because the wood rots and every nail has to be flown in.'),
  line('c-p3', 'Volunteers now repair most of the huts, and they are proud of what they have saved for the future.'),
] }
const paper = (groupType, stem, field, entry, group) => ({
  groups: { g: { groupType, passage, questionIds: ['q'] } }, questions: { q: { questionNo: 31 } },
  analyses: { [stem]: { [field]: { q: entry }, groups: { g: group ?? {} } } },
})
const reading = explanation => paper('reading', 'reading-choice', 'questions', { optionAnalysis: [{ label: 'C', status: 'wrong', trap: { explanation } }] })
const cloze = (explain, group) => paper('cloze', 'cloze', 'blanks', { explain }, group)
const found = input => paragraphNumberFindings(input).map(({ ruleId, level, no }) => [ruleId, level, no])

test('a reading note that counts by the paragraph id is refused, a mark is not', () => {
  assert.deepEqual(found(reading('第二段说维护很费力（Sustaining the hut network），不是这个意思')),
    [['PN1.typed-paragraph-number', 'fail', 31], ['PN2.paragraph-number-mismatch', 'candidate', 31]])
  assert.deepEqual(found(reading('[[c-p2]]说维护很费力（Sustaining the hut network），不是这个意思')), [])
})

test('where there is no mark, the English of the same clause settles the number', () => {
  assert.deepEqual(found(cloze('第三段说维护很费力（Sustaining the hut network）')), [])
  assert.deepEqual(found(cloze('第二段说维护很费力（Sustaining the hut network）')), [['PN2.paragraph-number-mismatch', 'candidate', 31]])
  assert.deepEqual(found(cloze('第二段讲来历，后面才说 Sustaining the hut network')), [])
  assert.deepEqual(found(cloze('第六段点题')), [['PN2.paragraph-number-mismatch', 'fail', 31]])
  assert.deepEqual(found(cloze('', { mainLine: '第九段点题' })), [['PN2.paragraph-number-mismatch', 'fail', null]])
})

test('a stretch of life, time or sound is no paragraph; the words or content of one is', () => {
  for (const what of ['旅程', '婚姻', '时间', '经历', '工作']) {
    assert.deepEqual(found(reading(`这是她的第二段${what}，原文没说`)), [], what)
    assert.deepEqual(found(cloze(`这是她的第九段${what}`)), [], what)
  }
  assert.deepEqual(found(reading('第二段话说的是别的事')), [['PN1.typed-paragraph-number', 'fail', 31]])
  assert.deepEqual(found(reading('第二段旅程写在第三段')), [['PN1.typed-paragraph-number', 'fail', 31]])
  assert.deepEqual(found(cloze('第九段内容点题')), [['PN2.paragraph-number-mismatch', 'fail', 31]])
})

test('lists, ranges and edges are read as numbers; other uses of 段 are not', () => {
  const numbers = prose => [...namedParagraphs(prose, 6)].sort((a, b) => a - b)
  assert.deepEqual(numbers('第二至第四段'), [2, 3, 4])
  assert.deepEqual(numbers('第1、3段和末段'), [1, 3, 6])
  assert.deepEqual(numbers('第十二段'), [12])
  assert.deepEqual(numbers('倒数第二段，听第 5 段录音，这一段'), [])
})
