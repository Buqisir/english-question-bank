import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expectedSidecars, judgeLecture, judgeLectureClick, judgeLectureConsole, lectureItems, lectureWithoutText, railShows } from './lecturePanel.mjs'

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
  const logged = judgeLectureConsole(['[lecture-unrenderable] group:cloze:1 blank not found', '[lecture-unrenderable] group:cloze:1 blank not found', '[lecture-load-failed] group:cloze:1 bad JSON', 'Failed to load resource'])
  assert.deepEqual(logged.map(({ excerpt }) => excerpt), ['控制台报解析显示不出来：group:cloze:1 blank not found', '控制台报解析显示不出来：group:cloze:1 bad JSON'])
})

test('a question left out of a group that has a lecture is a failure, not skipped', () => {
  const { items, gaps, without } = lectureItems({ analyses: { cloze: { blanks: { 'cloze-q41': { blankId: 'b41' } } } }, groups: { 'group:cloze:1': groups['group:cloze:1'] }, questions })
  assert.deepEqual([items.map(({ no }) => no), gaps.map(({ no }) => no), without], [[41], [42], []])
  const [finding] = judgeLecture(gaps.map((item) => ({ item, via: '解析文件', seen: { gap: true } })))
  assert.deepEqual([finding.ruleId, finding.level], ['D6.lecture-question-missing', 'fail'])
})

test('a rail that did not move is no response, also in the two panels without a question id', () => {
  const listening = (no, text) => railShows({ family: 'listening', no }, { text }, { text: '' })
  assert.equal(listening(12, '听力第二节 第 6 段 · 第 6–7 题 …'), false, 'still on another material')
  assert.equal(listening(12, '听力第二节 第 8 段 · 第 11–13 题 …'), true)
  assert.equal(listening(3, '听力第一节 第 3 段 · 第 3 题 …'), true)
  const text = '审题卡'.repeat(30)
  assert.equal(railShows({ family: 'writing' }, { text, length: 90 }, { text }), false)
  assert.equal(railShows({ family: 'writing' }, { text, length: 90 }, { text: '语法填空' }), true)
})

test('a mark inside another word is not the quote', () => {
  assert.equal(judgeLectureClick({ needsMark: true, quotes: ['however'] }, { panel: 'shown', marked: true, marks: ['we'] }), 'elsewhere')
})

test('a quote found anywhere in the group is the page\'s marking problem; one the paper does not have is this paper\'s', () => {
  const passage = { paragraphs: [{ text: 'They think in patterns. Educator E. D.' }, { text: 'Hirsch（赫希） says the __41__ helps, ‘Ask me!’' }] }
  const evidence = (...quotes) => ({ optionAnalysis: [{ status: 'correct', evidence: quotes.map((quote) => ({ quote })) }] })
  const read = (entry) => lectureItems({ analyses: { 'reading-choice': { questions: { q1: entry } } }, groups: { g: { groupType: 'reading', questionIds: ['q1'], passage } }, questions: { q1: { questionNo: 1, stem: '' } } }).items[0]
  // Over two sentences and two paragraphs, brackets written another way, words skipped, a blank in between.
  const found = read(evidence('patterns. Educator E. D. Hirsch (赫希) says', 'They think … the helps', 'Ask me'))
  assert.deepEqual(found.absentQuotes, [])
  assert.equal(judgeLectureClick(found, { panel: 'shown', marked: false }), 'unmarked')
  const [unmarked] = judgeLecture([{ item: found, via: '题号', seen: { panel: 'shown', marked: false } }])
  assert.deepEqual([unmarked.ruleId, /BUB-/u.test(unmarked.excerpt)], ['D4.evidence-not-highlighted', false], 'a new one is not filed under a closed ticket')
  assert.deepEqual(read(evidence('ink')).absentQuotes, ['ink'], 'part of a word is not the word')
  const wrong = read(evidence('They think in pictures.'))
  assert.deepEqual(wrong.absentQuotes, ['They think in pictures.'])
  assert.equal(judgeLectureClick(wrong, { panel: 'shown', marked: false }), null)
  const [finding] = judgeLecture([{ item: wrong, via: '解析文件', seen: { absent: true } }])
  assert.deepEqual([finding.ruleId, finding.detail.absentQuotes], ['D7.quote-not-on-paper', ['They think in pictures.']])
})

test('the finished phrase a cloze lecture puts together is not taken for a quote', () => {
  const blanks = { 'q41': { evidence: [{ signalSide: 'context-after', signalText: 'shoulder', targetText: 'the cold shoulder' }] } }
  const [item] = lectureItems({ analyses: { cloze: { blanks } }, groups: { g: { groupType: 'cloze', questionIds: ['q41'], passage: { paragraphs: [{ text: 'gave me the teenage __41__ shoulder' }] } } }, questions: {} }).items
  assert.deepEqual(item.absentQuotes, [])
})

test('a listening lecture, whose evidence is one object, has no quotes to look for (南开 2026 二模)', () => {
  const [item] = lectureItems({ analyses: { listening: { questions: { q1: { evidence: { sentenceId: 's1' } } } } }, groups: { g: { groupType: 'listening', questionIds: ['q1'] } } }).items
  assert.deepEqual([item.needsMark, item.absentQuotes], [false, []])
})

test('七选五: a clue the page leaves unmarked on purpose is no missing mark (BUB-633)', () => {
  const group = { groupType: 'sevenChoices', questionIds: ['q36'], optionBank: [{ text: 'Try new habits.' }],
    passage: { paragraphs: [{ paragraphId: 'p1', text: '__36__ Habits grow slowly, and habits stay.' }, { paragraphId: 'p2', text: 'Good sleep helps. Good sleep heals. Walk daily.' }] } }
  const read = (...topicClues) => lectureItems({ analyses: { 'seven-choices': { questions: { q36: { topicClues, contextEvidence: { paragraphId: 'p1' } } } } }, groups: { g: group } }).items[0]
  const needs = (...clues) => read(...clues).needsMark
  assert.equal(needs('Try new'), false, 'words of the option')
  assert.equal(needs('Good sleep'), false, 'twice, both outside the blank\'s paragraph')
  assert.equal(needs('Try new', 'Good sleep'), false)
  assert.deepEqual(read('Try new', 'Good sleep').absentQuotes, [])
  assert.equal(needs('Walk daily'), true, 'once in the passage')
  assert.equal(needs('habits'), true, 'twice, but in the blank\'s own paragraph')
  assert.equal(needs('Try new', 'Walk daily'), true, 'one clue that can be marked is enough')
  assert.equal(judgeLectureClick(read('Try new'), { panel: 'shown', marked: false }), null)
  assert.equal(judgeLectureClick(read('Walk daily'), { panel: 'shown', marked: false }), 'unmarked')
})
