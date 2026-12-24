import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MISPLACED_ESSAY_RULE, planMisplacedEssay } from './lib-misplaced-essay.mjs'
import { putEssays } from './repair-from-walk.mjs'

const POINTER = '/groups/1/writingTask/officialModelAnswer'
const [WRONG, FIRST, LAST] = ['A sad sight on campus.', 'I had a lot of cleanup', 'to do. We talked.']
// As paragraphs, not as the lines of the page.
const printed = 'I had a lot of cleanup to do.\nWe talked.'
const fixture = () => ({
  materialization: { documents: [{ documentId: 'answers', role: 'official_answers' }, { documentId: 'paper', role: 'question_source' }],
    groups: [{ groupId: 'app', family: 'application-writing', writingTask: { officialModelAnswer: WRONG } }, { groupId: 'cont', family: 'continuation-writing', writingTask: { officialModelAnswer: WRONG } }] },
  confirmation: { documents: [{ documentId: 'paper', pages: [{ orderedItems: [{ itemId: 'q-1', text: FIRST }] }] },
    { documentId: 'answers', pages: [{ orderedItems: [{ itemId: 'a-1', text: '参考范文' }, { itemId: 'a-2', text: FIRST }] }, { orderedItems: [{ itemId: 'a-3', text: LAST }, { itemId: 'a-4', text: '评分' }] }] }] },
  review: { targets: [{ jsonPointer: '/groups/0/writingTask/officialModelAnswer', before: WRONG, corrections: [] }, { jsonPointer: POINTER, before: WRONG, corrections: [] }] },
  report: { entries: [] },
  sourceReferences: { groups: [{ groupId: 'cont', essays: { entries: [{ paragraphs: [{ text: 'I had a lot of cleanup\nto do.' }, { text: 'We talked.' }] }] } }] },
})
const finding = detail => ({ ruleId: MISPLACED_ESSAY_RULE, detail: { jsonPointer: POINTER, firstItemId: 'a-2', lastItemId: 'a-3', reason: '续写错放了应用文范文', coordinatorRef: 'c-1', ...detail } })

test('the essay printed for the task replaces the copy of the other one, and the old text is handed back', () => {
  const source = fixture()
  const planned = planMisplacedEssay(source, finding())
  assert.deepEqual(planned.materialization.groups.map(group => group.writingTask.officialModelAnswer), [WRONG, printed])
  assert.deepEqual(planned.review.targets.map(target => target.before), [WRONG, printed])
  assert.equal(planned.removed, WRONG)
  assert.deepEqual(source, fixture())
})

test('an essay that is not a copy, or that two records do not both print, stays', () => {
  const cases = [
    [input => { input.materialization.groups[0].writingTask.officialModelAnswer = 'Another essay.' }, {}, /不是放重/u],
    [input => { input.sourceReferences.groups[0].essays.entries[0].paragraphs[1].text = 'We walked.' }, {}, /登记的参考范文不同/u],
    [input => { input.sourceReferences.groups[0].essays.entries[0].provenance = 'unofficial' }, {}, /登记的参考范文不同/u],
    [input => { input.sourceReferences = null }, {}, /登记的参考范文不同/u],
    [input => { input.review.targets[1].corrections = [{ start: 0, before: 'A', after: 'One' }] }, {}, /已有更正/u],
    [input => { input.review.targets[1].before = 'x' }, {}, /已有更正/u],
    [input => { input.report.entries = [{ materializationTarget: { jsonPointer: POINTER } }] }, {}, /更正记录/u],
    [input => { input.documents = { 'analysis-continuation.json': { taskType: 'continuation', modelAnswer: 'x' } } }, {}, /讲评/u],
    [input => { input.documents = { 'other.json': { groupId: 'cont' } } }, {}, /讲评/u],
    [input => { for (const entry of [...input.materialization.groups.map(group => group.writingTask)]) entry.officialModelAnswer = printed }, {}, /就是原卷/u],
    [() => {}, { lastItemId: 'a-4' }, /登记的参考范文不同/u],
    [() => {}, { firstItemId: 'q-1' }, /找不到/u],
    [() => {}, { firstItemId: 'a-3', lastItemId: 'a-2' }, /找不到/u],
    [() => {}, { jsonPointer: '/groups/1/writingTask/prompt' }, /没有参考范文/u],
    [() => {}, { coordinatorRef: undefined }, /谁批准/u],
    [() => {}, { reason: 'wrong' }, /中文理由/u],
  ]
  for (const [change, detail, reason] of cases) {
    const input = fixture()
    change(input)
    assert.match(planMisplacedEssay(input, finding(detail)).reason ?? '没有拒收', reason)
  }
})

test('the command writes the essay, and writes nothing under a lecture or a reviewed writing frame', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'misplaced-essay-'))
  const at = file => path.join(directory, file)
  const source = 'materialization/nck1-source-materialization-v1.json'
  const run = (documents = {}) => {
    const fixed = [], skipped = []
    putEssays({ bundle: directory, plan: { essays: [{ ...finding(), key: 'essay' }] }, documents, fixed, skipped })
    return [fixed, skipped.map(entry => entry.key), JSON.parse(readFileSync(at(source), 'utf8')).groups[1].writingTask.officialModelAnswer]
  }
  try {
    mkdirSync(at('materialization'))
    const { materialization, confirmation, review, report, sourceReferences } = fixture()
    for (const [file, value] of [[source, materialization], ['materialization/nck1-ocr-source-confirmation-v1.json', confirmation], ['spelling-review-v1.json', review],
      ['agent-ocr-correction-report-v2.json', report], ['source-references-v1.json', sourceReferences], ['writing-givens-review-v1.json', {}]]) writeFileSync(at(file), JSON.stringify(value))
    assert.deepEqual(run(), [[], ['essay'], WRONG])
    rmSync(at('writing-givens-review-v1.json'))
    assert.deepEqual(run({ 'analysis-continuation.json': { taskType: 'continuation' } }), [[], ['essay'], WRONG])
    assert.deepEqual(run({ 'analysis-application.json': { taskType: 'application' } }), [['essay'], [], printed])
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
