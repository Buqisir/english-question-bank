import assert from 'node:assert/strict'
import test from 'node:test'
import { validateReadingAnalysisShape } from '../../server/paper-import-ai/analyzeReading.mjs'
import { renderReadingGroup } from '../../server/exports/companion-analysis/reading.mjs'
import { lectureItems } from '../paper-qa/lecturePanel.mjs'
import { figureEvidenceTexts, figureOnlyEvidence } from './figureEvidence.mjs'

// BUB-655: a question only a picture answers says 「见图」 instead of quoting an unrelated sentence.
const PICTURE = 'media:chart'
const seeFigure = { role: 'primary', mediaId: PICTURE, figureZh: '海平面上升图', lookZh: '找到 HAMBURG 那级台阶，再看左边的年数' }
const quote = { role: 'primary', paragraphId: 'p1', quote: 'Amsterdam is below sea level.' }
const group = { groupId: 'g', title: 'Reading A', paragraphs: [{ id: 'p1', text: quote.quote }],
  questions: [{ id: 'q1', stem: 'When might Hamburg get flooded?', options: { A: 'In 2126.', B: 'In 2176.' }, answerKey: 'B' }] }

const analysis = (evidence, more = {}) => ({
  schemaVersion: 'reading-choice-analysis-v1', paperId: 'paper-x', sourceAssetVersion: 1, targetGroups: ['g'],
  groups: { g: { overview: '海水上涨。' } },
  questions: { q1: { skill: { primary: 'detail' }, similarityProfile: { family: 'detail', subtype: 'calculation', detailScope: 'single', technique: null },
    questionFocus: '读图换算年份', stemTranslationZh: '汉堡何时被淹？', locateBy: 'options',
    optionAnalysis: [
      { label: 'A', optionTranslationZh: '2126 年。', status: 'wrong', trap: { primaryType: 'unsupportedClaim', explanation: '那时水还没到。' }, ...more.wrong },
      { label: 'B', optionTranslationZh: '2176 年。', status: 'correct', ...(evidence && { evidence }) },
    ],
    locationParaphrases: [{ sourceText: '2176', sourceRole: 'correctOption', relationType: 'calculation', note: '约 150 年后，选 B。' }] } },
})
const check = (evidence, { more, ...options } = {}) => validateReadingAnalysisShape(analysis(evidence, more),
  { paper: { paperId: 'paper-x' }, group, pictureIds: [PICTURE], requireAnswerEvidence: true, ...options })

test('「见图」 stands in for a quote only when the group shows that picture and both lines are written', () => {
  check([seeFigure])
  check([quote])
  check([quote, { ...seeFigure, role: 'supporting' }])
  assert.throws(() => check([seeFigure], { pictureIds: [] }), /不是这组题里的图/u)
  assert.throws(() => check([{ ...seeFigure, mediaId: 'media:other' }]), /不是这组题里的图/u)
  for (const key of ['figureZh', 'lookZh']) {
    assert.throws(() => check([{ ...seeFigure, [key]: ' ' }]), /必须用中文写明/u)
    assert.throws(() => check([{ ...seeFigure, [key]: 'the chart' }]), /必须用中文写明/u)
    assert.throws(() => check([{ ...seeFigure, [key]: '看'.repeat(61) }]), /不超过/u)
  }
  assert.throws(() => check([{ ...seeFigure, ...quote }]), /不带 paragraphId 和 quote/u)
  assert.throws(() => check([quote], { more: { wrong: { trapEvidence: [seeFigure] } } }), /只能写在正确项/u)
  assert.throws(() => check([quote], { more: { wrong: { evidence: [seeFigure] } } }), /只能写在正确项/u)
})

test('every other question of a new lecture still quotes the passage', () => {
  for (const evidence of [undefined, [], [{ role: 'primary', paragraphId: 'p1' }], [{ role: 'primary', quote: quote.quote }]]) {
    assert.throws(() => check(evidence), /必须引一句原文/u)
    check(evidence, { requireAnswerEvidence: false })
  }
  // A native figure block (BUB-619) is quoted through its regions in the teaching annotations.
  const native = questionIds => {
    const value = analysis([])
    value.groups.g.teachingContent = { annotations: [{ kind: 'answer-evidence', questionIds, sourceRanges: [{ figureId: 'f1', regionId: 'r1' }] }] }
    return () => validateReadingAnalysisShape(value, { paper: { paperId: 'paper-x' }, group, requireAnswerEvidence: true })
  }
  native(['q1'])()
  assert.throws(native(['q2']), /必须引一句原文/u)
})

const passage = { paragraphs: [{ paragraphId: 'p1', text: quote.quote }] }
const print = evidence => renderReadingGroup({ group: { groupId: 'g', groupType: 'reading', title: 'reading.a', questionIds: ['q1'], passage },
  answers: [], openingHeadings: '', analysis: analysis(evidence),
  paperAsset: { content: { questions: { q1: { questionId: 'q1', questionNo: 23, groupId: 'g', stem: group.questions[0].stem,
    options: [{ label: 'A', text: 'In 2126.' }, { label: 'B', text: 'In 2176.' }] } } }, answerKey: { answers: { q1: { answer: 'B' } } } } })

test('the analysis PDF prints 「见图」 with no empty quote and no way back to the passage', () => {
  const html = print([seeFigure])
  assert.match(html, /<span class="micro-heading">见图<\/span><p>海平面上升图，找到 HAMBURG 那级台阶，再看左边的年数。<\/p>/u)
  assert.doesNotMatch(html, /原文依据|按选项回原文|undefined/u)
  const both = print([quote, seeFigure])
  assert.match(both, /原文依据[\s\S]*Amsterdam is below sea level[\s\S]*见图/u)
  assert.match(both, /按选项回原文/u)
  assert.doesNotMatch(print([quote]), /见图/u)
})

test('the walk asks for no highlight when there is nothing to highlight', () => {
  const items = evidence => lectureItems({ analyses: { 'reading-choice': analysis(evidence) },
    groups: { g: { groupType: 'reading', questionIds: ['q1'], passage } }, questions: { q1: { questionNo: 23 } } }).items
  assert.deepEqual(items([seeFigure]).map(({ needsMark, absentQuotes }) => ({ needsMark, absentQuotes })), [{ needsMark: false, absentQuotes: [] }])
  assert.equal(items([quote])[0].needsMark, true)
})

test('texts: one sentence for each picture; a half-written item says nothing', () => {
  assert.deepEqual(figureEvidenceTexts([quote, { ...seeFigure, lookZh: '看左边。' }, { ...seeFigure, lookZh: '' }]), ['海平面上升图，看左边。'])
  assert.equal(figureOnlyEvidence([seeFigure]), true)
  assert.equal(figureOnlyEvidence([quote, seeFigure]), false)
  assert.equal(figureOnlyEvidence(undefined), false)
})
