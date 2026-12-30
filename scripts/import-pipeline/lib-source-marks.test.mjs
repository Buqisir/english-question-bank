import { deepStrictEqual, equal, match } from 'node:assert/strict'
import test from 'node:test'
import { classifyFindings } from './repair-from-walk.mjs'
import { dataQaIssues } from './lib-paper-qa.mjs'
import { ADDED_BOLD_RULE, MISSING_BOLD_RULE, MISSING_UNDERLINE_RULE, missingUnderlines, planSourceMark } from './lib-source-marks.mjs'

const reason = '原页这一行是粗体'
const LINE = 'The store manager called, furious, accusing us of trading them junk.'
const STEM = 'What does the underlined word “furious” in paragraph 2 mean?'
const emphasis = (text, words, ...marks) => ({ start: text.indexOf(words), end: text.indexOf(words) + words.length, marks })
const sources = (text, { marks, role = 'body', family = 'reading', block = text, documentId = 'question-source-1', stem = STEM, number = 28, stemMarks } = {}) => ({
  confirmation: { documents: [{ documentId, pages: [{ page: 3, orderedItems: [{ itemId: 'i1', text, ...(marks && { sourceEmphasis: marks }) }, { itemId: 'i2', text: `${number}. ${stem}`, ...(stemMarks && { sourceEmphasis: stemMarks }) }] }] }] },
  materialization: { groups: [{ family, slotId: 'reading.c', blocks: [{ kind: 'paragraph', role, content: [{ kind: 'text', text: block }], source: { documentId: 'question-source-1', page: 3 } }], questions: [{ questionId: 'q28', canonicalNumber: 28, stem }] }] },
})
const plan = (given, ruleId, detail) => planSourceMark(given, { ruleId, detail: { itemId: 'i1', reason, ...detail } })
const marksOf = ({ confirmation }, at = 0) => confirmation.documents[0].pages[0].orderedItems[at].sourceEmphasis
const found = (text, options) => { const { materialization, confirmation } = sources(text, options); return missingUnderlines(materialization, confirmation).map(({ number, text: words, itemId }) => [number, words, itemId]) }

test('a bold line gets its bold, in order beside the marks already there; the text and the input stay', () => {
  const given = sources('Admission Free')
  const next = plan(given, MISSING_BOLD_RULE, { text: 'Admission Free' })
  deepStrictEqual(marksOf(next), [{ start: 0, end: 14, marks: ['bold'] }])
  equal(next.confirmation.documents[0].pages[0].orderedItems[0].text, 'Admission Free')
  equal(marksOf(given), undefined)
  const later = [{ start: 14, end: 20, marks: ['bold'] }]
  deepStrictEqual(marksOf(plan(sources('Tel: 01405    Open: 10:00', { marks: later }), MISSING_BOLD_RULE, { text: 'Tel:' })), [{ start: 0, end: 4, marks: ['bold'] }, ...later])
})

test('a bold that cannot be told, or needs nothing, is refused', () => {
  const refused = (text, detail, options) => plan(sources(text, options), MISSING_BOLD_RULE, detail).reason
  match(refused('Admission Free', { text: 'Admission Free', reason: 'bold' }), /中文 reason/u)
  match(refused('Admission Free', { text: 'Admission Free', itemId: 'i9' }), /没有这一行/u)
  match(refused('Admission Free', { text: 'Admission Free' }, { documentId: 'answer-source-1' }), /没有这一行/u)
  match(refused('Admission Free', { text: 'Free entry' }), /没有这几个字/u)
  match(refused('Free or not Free', { text: 'Free' }), /有 2 处/u)
  match(refused('Free or not Free', { text: 'Free', occurrence: 3 }), /超出/u)
  match(refused('Free or not Free', { text: 'Free', occurrence: 0 }), /整数/u)
  match(refused('Admission Free', { text: 'Admission Fr' }), /整词/u)
  match(refused('Admission Free', { text: 'Admission Free' }, { block: 'Admission Free on Sundays' }), /单独的一段/u)
  match(refused('Admission Free', { text: 'Admission Free' }, { family: 'writing' }), /单独的一段/u)
  match(refused('Admission Free', { text: 'Admission Free' }, { role: 'subtitle' }), /标题/u)
  match(refused('Admission Free', { text: 'Free' }, { marks: [{ start: 0, end: 14, marks: ['bold'] }] }), /已经有标记/u)
  match(refused(LINE, { text: 'furious' }), /只画线、不加粗/u)
})

test('words a question asks about get a line and never a bold, in the passage and in the stem', () => {
  const lined = [emphasis(LINE, 'furious', 'underline')]
  deepStrictEqual(marksOf(plan(sources(LINE), MISSING_UNDERLINE_RULE, { text: 'furious' })), lined)
  deepStrictEqual(marksOf(plan(sources(LINE, { marks: [emphasis(LINE, 'furious', 'bold')] }), MISSING_UNDERLINE_RULE, { text: 'furious' })), lined)
  const stemLine = `28. ${STEM}`
  deepStrictEqual(marksOf(plan(sources(LINE, { stemMarks: [emphasis(stemLine, 'furious', 'bold')] }), MISSING_UNDERLINE_RULE, { itemId: 'i2', text: 'furious' }), 1), [emphasis(stemLine, 'furious', 'underline')])
  // 「replaced by」 asks for the meaning without the word 「underlined」 (宁波 2025-06, 33).
  deepStrictEqual(marksOf(plan(sources(LINE, { stem: 'The word “furious” can probably be replaced by ____.' }), MISSING_UNDERLINE_RULE, { text: 'furious' })), lined)
  // No words quoted: whoever reads the page names them, and which one when they stand there twice.
  const that = 'I knew that. I wanted some of that back.'
  deepStrictEqual(marksOf(plan(sources(that, { stem: 'What does the underlined part mean?' }), MISSING_UNDERLINE_RULE, { text: 'that', occurrence: 2 })), [{ start: 30, end: 34, marks: ['underline'] }])
  const refused = (detail, options) => plan(sources(LINE, options), MISSING_UNDERLINE_RULE, detail).reason
  match(refused({ text: 'accusing' }), /没有一题正好问/u)
  match(refused({ text: 'manager called, furious' }), /没有一题正好问/u)
  match(refused({ text: 'furious' }, { stem: 'Why does the author mention “furious”?' }), /没有一题正好问/u)
  match(refused({ text: 'furious' }, { marks: lined }), /已经画着线/u)
  match(refused({ text: 'furious' }, { marks: [emphasis(LINE, 'called, furious', 'bold')] }), /重叠/u)
  match(refused({ itemId: 'i2', text: 'paragraph' }), /没有问这几个字/u)
  match(refused({ text: 'manager' }, { stem: 'What does the underlined word mean?', marks: lined }), /已经有画线/u)
})

test('a bold the page does not print comes off; a line, and a bold on words that need a line, stay', () => {
  const asked = `28. ${STEM}`, other = { stem: 'What is the text mainly about?' }
  equal(marksOf(plan(sources(LINE, { stemMarks: [emphasis(asked, 'furious', 'bold')] }), ADDED_BOLD_RULE, { itemId: 'i2', text: 'furious' }), 1), undefined)
  match(plan(sources(LINE, { marks: [emphasis(LINE, 'furious', 'bold')] }), ADDED_BOLD_RULE, { text: 'furious' }).reason, /改用 M3/u)
  equal(marksOf(plan(sources(LINE, { ...other, marks: [emphasis(LINE, 'furious', 'bold')] }), ADDED_BOLD_RULE, { text: 'furious' })), undefined)
  for (const marks of [undefined, [emphasis(LINE, 'furious', 'bold', 'underline')], [emphasis(LINE, 'called, furious', 'bold')]]) {
    match(plan(sources(LINE, { marks }), ADDED_BOLD_RULE, { text: 'furious' }).reason, /不是只标了加粗/u)
  }
})

test('the check names the questions whose words have no line, or a bold in its place', () => {
  deepStrictEqual(found(LINE), [[28, 'furious', null]])
  deepStrictEqual(found(LINE, { marks: [emphasis(LINE, 'furious', 'bold')] }), [[28, 'furious', 'i1']])
  deepStrictEqual(found(LINE, { marks: [emphasis(LINE, 'junk', 'underline')] }), [[28, 'furious', null]])
  // The stem quotes a title: a line that no other question quotes is this one's; one that another question quotes is not.
  const lined = [emphasis(LINE, 'furious', 'underline')], shop = { stem: 'What does the underlined word in “Shop Talk” mean?', marks: lined }
  deepStrictEqual(found(LINE, shop), [])
  const two = sources(LINE, shop)
  two.materialization.groups[0].questions.push({ questionId: 'q29', canonicalNumber: 29, stem: STEM })
  deepStrictEqual(missingUnderlines(two.materialization, two.confirmation).map(({ number }) => number), [28])
  for (const marks of [['underline'], ['bold', 'underline']]) deepStrictEqual(found(LINE, { marks: [emphasis(LINE, 'furious', ...marks)] }), [])
  deepStrictEqual(found(LINE, { marks: [emphasis(LINE, 'furious', 'underline')], block: LINE.replace('called', 'phoned') }), [])
  const stemMarks = [emphasis(`28. ${STEM}`, 'furious', 'bold')]
  deepStrictEqual(found(LINE, { marks: [emphasis(LINE, 'furious', 'underline')], stemMarks }), [[28, 'furious', 'i2']])
  // The page prints another number (2021 浙江 1 月 prints 29 as 9).
  deepStrictEqual(found(LINE, { number: 8, marks: [emphasis(LINE, 'furious', 'underline')], stemMarks: [emphasis(`8. ${STEM}`, 'furious', 'bold')] }), [[28, 'furious', 'i2']])
  deepStrictEqual(found(LINE, { stem: 'What does the underlined sentence suggest?' }), [[28, '', null]])
  // A name quoted for another reason keeps its bold, and a question without 「underlined」 needs no line.
  deepStrictEqual(found(LINE, { stem: 'Why does the author mention “furious”?', marks: [emphasis(LINE, 'furious', 'bold')] }), [])
  deepStrictEqual(found(LINE, { stem: 'What does “furious” mean?' }), [])
  deepStrictEqual(found(LINE, { stem: 'What does “furious” mentioned in paragraph 2 refer to?', marks: [emphasis(LINE, 'furious', 'bold')] }), [[28, 'furious', 'i1']])
  deepStrictEqual(found(LINE, { stem: 'What does the author mean by mentioning “furious”?', marks: [emphasis(LINE, 'furious', 'bold')] }), [])
  deepStrictEqual(found(LINE, { stem: 'Which statement underlines the main idea?' }), [])
  deepStrictEqual(found(LINE, { family: 'writing' }), [])
  const { materialization, confirmation } = sources(LINE)
  const issues = dataQaIssues(materialization, { words: new Set(), unlined: missingUnderlines(materialization, confirmation) }).filter(({ ruleId }) => ruleId === MISSING_UNDERLINE_RULE)
  deepStrictEqual(issues.map(({ level, message }) => [level, /第 28 题.*「furious」/u.test(message)]), [['fail', true]])
})

test('the repair takes each of them as a mark', () => {
  const findings = [MISSING_BOLD_RULE, MISSING_UNDERLINE_RULE, ADDED_BOLD_RULE].map(ruleId => ({ ruleId, key: ruleId, route: 'repair', detail: {} }))
  const { marks, skipped } = classifyFindings({ findings })
  deepStrictEqual([marks, skipped], [findings, []])
})
