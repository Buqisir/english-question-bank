import assert from 'node:assert/strict'
import test from 'node:test'
import { followParagraphs, mergeDeclarations, planRecapture, RECAPTURE_ESSAYS_RULE, restoreOfficialEssay, tailCorrections } from './lib-recapture-essays.mjs'
import { followPrintedEssays } from './repair-from-walk.mjs'

const POINTER = '/groups/0/writingTask/officialModelAnswer'
const LABEL = '【答案】When it comes to ocean,'
const paragraph = text => ({ paragraphId: 'p1', role: 'body', text, source: { locator: { page: 1 } } })
const essay = (sourceLabel, ...texts) => ({ referenceId: 'app-1', sourceLabel, paragraphs: texts.map(paragraph) })
const group = (...entries) => ({ groupId: 'app', taskType: 'application', essays: { state: entries.length ? 'captured' : 'not_supplied', entries }, scoring: { state: 'not_supplied', entries: [] } })
const declaration = { itemId: 'a-1', role: 'sample-heading', taskType: 'application', reason: '原页第 1 页', labelText: '【答案】' }
const fixture = () => ({
  materialization: { paperName: '试卷', documents: [{ documentId: 'answers', role: 'official_answers' }],
    groups: [{ groupId: 'app', family: 'application-writing', writingTask: { taskType: 'application', officialModelAnswer: 'its pollution is serious.' } }], answers: [] },
  confirmation: { documents: [{ documentId: 'answers', pages: [{ page: 1, orderedItems: [{ itemId: 'a-1', text: LABEL }, { itemId: 'a-2', text: 'its pollution is serious.' }] }] }] },
  review: { targets: [{ jsonPointer: POINTER, before: 'its pollution is serious.', decision: 'correct', note: '', sourceLocator: null, corrections: [{ start: 4, before: 'pollution', after: 'state' }] }] },
  report: { entries: [] }, evidence: {}, manifest: {}, sourceInput: { documents: [] },
  sourceReferences: { schemaVersion: 'source-references-v1', groups: [group(essay(LABEL, 'its pollution is serious.'))] },
})
// The capture itself has its own tests; here it reads the label as the declaration says.
const capture = (_m, _e, _c, { writingRoleDeclarations }) => ({ review: [], producerVersion: 'v27', writingRoleDeclarations,
  groups: writingRoleDeclarations?.length ? [group(essay('【答案】', 'When it comes to ocean, its pollution is serious.'))] : [group(essay(LABEL, 'its pollution is serious.'))] })
const finding = detail => ({ ruleId: RECAPTURE_ESSAYS_RULE, detail: { declarations: [declaration], reason: '首行进了标签', coordinatorRef: 'c-1', ...detail } })
const plan = (change = () => {}, detail = {}, using = capture) => { const input = fixture(); change(input); return planRecapture(input, finding(detail), { capture: using }) }

test('the first line comes back into the essay, the stored essay and its review; a correction keeps its word', () => {
  const planned = plan()
  assert.equal(planned.reason, undefined)
  assert.equal(planned.sourceReferences.groups[0].essays.entries[0].sourceLabel, '【答案】')
  const { officialModelAnswer } = planned.materialization.groups[0].writingTask
  assert.equal(officialModelAnswer, 'When it comes to ocean,\nits pollution is serious.')
  const [target] = planned.review.targets
  assert.equal(target.before, officialModelAnswer)
  const [correction] = target.corrections
  assert.equal(officialModelAnswer.slice(correction.start, correction.start + correction.before.length), 'pollution')
})

test('an essay that was given up is added with its own review target', () => {
  const planned = plan(input => {
    input.materialization.groups[0].writingTask.officialModelAnswer = null
    input.review.targets = []
    input.sourceReferences.groups = [group()]
  }, {}, (...args) => args[3].writingRoleDeclarations?.length ? capture(...args) : { ...capture(...args), groups: [group()] })
  assert.equal(planned.materialization.groups[0].writingTask.officialModelAnswer, 'When it comes to ocean, its pollution is serious.')
  assert.deepEqual(planned.review.targets.map(target => [target.jsonPointer, target.corrections]), [[POINTER, []]])
})

test('several printed essays are never run together in the source field, which holds one', () => {
  const two = (...args) => args[3].writingRoleDeclarations?.length
    ? { ...capture(...args), groups: [group(essay('范文一', 'When it comes to ocean, its pollution is serious.'), essay('范文二', 'Another essay about the sea.'))] } : capture(...args)
  const empty = plan(input => {
    input.materialization.groups[0].writingTask.officialModelAnswer = null
    input.review.targets = []
    input.sourceReferences.groups = [group()]
  }, {}, (...args) => args[3].writingRoleDeclarations?.length ? two(...args) : { ...capture(...args), groups: [group()] })
  assert.equal(empty.materialization.groups[0].writingTask.officialModelAnswer, null)
  assert.equal(empty.sourceReferences.groups[0].essays.entries.length, 2)
  assert.equal(plan(() => {}, {}, two).materialization.groups[0].writingTask.officialModelAnswer, 'When it comes to ocean,\nits pollution is serious.')
  const other = plan(input => {
    input.materialization.groups[0].writingTask.officialModelAnswer = 'Words of neither.'
    input.review.targets[0] = { ...input.review.targets[0], before: 'Words of neither.', corrections: [] }
  }, {}, two)
  assert.match(other.reason ?? '没有拒收', /哪一篇都对不上/u)
})

const written = { referenceId: 'unofficial:1', provenance: 'unofficial', paragraphs: [{ paragraphId: 'u1', role: 'body', text: 'Our own sample.' }] }
const ownEssay = (input, index) => {
  Object.assign(input.sourceReferences, { schemaVersion: 'source-references-v7', sourceSchemaVersion: 'source-references-v1' })
  input.sourceReferences.groups[index] = { ...input.sourceReferences.groups[index], essays: { ...input.sourceReferences.groups[index].essays, entries: [...input.sourceReferences.groups[index].essays.entries, written] } }
}

test('our own sample of the other task stays as it was', () => {
  const other = { ...group(), groupId: 'other', taskType: 'continuation' }
  const planned = plan(input => { input.sourceReferences.groups.push(structuredClone(other)); ownEssay(input, 1) }, {},
    (...args) => { const taken = capture(...args); return { ...taken, groups: [...taken.groups, structuredClone(other)] } })
  assert.equal(planned.reason, undefined)
  assert.deepEqual([planned.sourceReferences.schemaVersion, planned.sourceReferences.sourceSchemaVersion], ['source-references-v7', 'source-references-v1'])
  assert.deepEqual(planned.sourceReferences.groups[1].essays.entries, [written])
  assert.equal(planned.sourceReferences.groups[0].essays.entries[0].sourceLabel, '【答案】')
})

test('the capture compares with the answers as corrected', () => {
  const answers = []
  plan(() => {}, {}, (...args) => { answers.push(args[0].groups[0].writingTask.officialModelAnswer); return capture(...args) })
  const input = fixture(), [{ start, before, after }] = input.review.targets[0].corrections, stored = input.materialization.groups[0].writingTask.officialModelAnswer
  assert.equal(answers[0], `${stored.slice(0, start)}${after}${stored.slice(start + before.length)}`)
})

test('what cannot be proved is refused', () => {
  const cases = [
    [{ detail: { declarations: [] } }, /没给出/u],
    [{ detail: { coordinatorRef: undefined } }, /谁批准/u],
    [{ detail: { reason: 'lost line' } }, /中文理由/u],
    [{ detail: { declarations: [{ ...declaration, itemId: 'a-9' }] } }, /找不到这一行/u],
    [{ detail: { declarations: [{ ...declaration, labelText: undefined }] } }, /补一项/u],
    [{ change: input => { input.sourceReferences.groups[0].essays.entries[0].paragraphs[0].text = 'edited' } }, /不加声明重收/u],
    [{ change: input => { input.sourceReferences.schemaVersion = 'source-references-v6' } }, /人工复核/u],
    [{ change: input => ownEssay(input, 0) }, /自写范文/u],
    [{ change: input => { input.report.entries = [{ materializationTarget: { jsonPointer: POINTER } }] } }, /更正记录/u],
    [{ using: (...args) => ({ ...capture(...args), groups: [group(essay(LABEL, 'its pollution is serious.'))] }) }, /和原来一样/u],
    [{ using: (...args) => args[3].writingRoleDeclarations?.length ? { ...capture(...args), groups: [group(essay('【答案】', 'When'))] } : capture(...args) }, /比原来少/u],
  ]
  for (const [{ change, detail, using }, reason] of cases) assert.match(plan(change, detail, using).reason ?? '没有拒收', reason)
})

test('an essay the answer book prints twice is kept once, and only when nothing but the repeat goes (BUB-597)', () => {
  const text = 'When it comes to ocean, its pollution is serious.', other = 'Another essay about the sea.'
  const twice = (sealed, again) => plan(input => { input.sourceReferences.groups = [group(...sealed.map(words => essay('范文', words)))] }, { duplicates: true },
    (...args) => ({ ...capture(...args), groups: [group(...(args[3].writingRoleDeclarations?.length ? again : sealed).map(words => essay('范文', words)))] }))
  const planned = twice([text, text], [text])
  assert.equal(planned.reason, undefined)
  assert.equal(planned.sourceReferences.groups[0].essays.entries.length, 1)
  // A sealed file sorts its keys; the same scoring in another key order is no change (2021 新高考Ⅱ).
  const sorted = value => ({ ...value, scoring: Object.fromEntries(Object.entries(value.scoring).reverse()) })
  assert.equal(plan(input => { input.sourceReferences.groups = [sorted(group(essay('范文', text), essay('范文', text)))] }, { duplicates: true },
    (...args) => ({ ...capture(...args), groups: args[3].writingRoleDeclarations?.length ? [group(essay('范文', text))] : [sorted(group(essay('范文', text), essay('范文', text)))] })).reason, undefined)
  const scored = plan(input => { input.sourceReferences.groups = [{ ...group(essay('范文', text), essay('范文', text)), scoring: { state: 'captured', entries: [{ sourceLabel: '评分标准', paragraphs: [paragraph('Five points for each idea.')] }] } }] }, { duplicates: true },
    (...args) => ({ ...capture(...args), groups: args[3].writingRoleDeclarations?.length ? [group(essay('范文', text))] : [{ ...group(essay('范文', text), essay('范文', text)), scoring: { state: 'captured', entries: [{ sourceLabel: '评分标准', paragraphs: [paragraph('Five points for each idea.')] }] } }] }))
  assert.match(scored.reason ?? '没有拒收', /比原来少/u)
  assert.match(twice([text, other], [text]).reason ?? '没有拒收', /比原来少/u)
  assert.match(twice([text, text, other], [text]).reason ?? '没有拒收', /比原来少/u)
})

test('a page mark at the end of an essay is taken off when the stored essay ends without it (BUB-597)', () => {
  const cut = (text, remove, stored = 'It is serious. We felt the cold air.', more = []) => tailCorrections([{ paragraphId: 'p1', remove }],
    { groups: [group({ referenceId: 'app-1', sourceLabel: null, paragraphs: [{ ...paragraph(text) }, ...more] })] }, { groups: [{ groupId: 'app', writingTask: { officialModelAnswer: stored } }] })
  assert.deepEqual(cut('We felt the cold air. LAI English', 'LAI English').corrections.map(({ before, after }) => [before, after]), [['air. LAI English', 'air.']])
  assert.match(cut('We felt the cold air.', 'LAI English').reason, /末尾不是/u)
  assert.match(cut('We felt the cold air. LAI English', 'LAI English', undefined, [{ ...paragraph('The end.'), paragraphId: 'p2' }]).reason, /末尾不是/u)
  // Real words of the essay stay: the stored essay has them, or the rest is no whole sentence.
  assert.match(cut('We felt the cold air. The end', 'The end', 'It is serious. We felt the cold air. The end').reason, /对不上/u)
  assert.match(cut('We felt the cold air', 'air', 'We felt the cold').reason, /对不上/u)
  assert.match(tailCorrections([], { groups: [] }, { groups: [] }).reason, /paragraphId/u)
})

test('a correction follows its paragraph when two halves become one essay', () => {
  const entry = (id, ...texts) => ({ sourceLabel: null, paragraphs: texts.map((text, index) => ({ paragraphId: `${id}-p${index + 1}`, role: 'body', text })) })
  const [before, after] = [[group(entry('c1', 'One.'), entry('c2', 'Two too.'))], [group(entry('c1', 'One.', 'Two too.'))]]
  assert.deepEqual(followParagraphs([{ paragraphId: 'c2-p1', before: 'too' }], before, after), [{ paragraphId: 'c1-p2', before: 'too' }])
  assert.equal(followParagraphs([{ paragraphId: 'c2-p1' }], before, [group(entry('c1', 'One.'))]), null)
})

test('declarations keep page order and replace the earlier one of the same line', () => {
  const { confirmation } = fixture()
  const { declarations } = mergeDeclarations([{ itemId: 'a-2', role: 'commentary' }, { itemId: 'a-1', role: 'commentary' }], [declaration], confirmation)
  assert.deepEqual(declarations.map(entry => [entry.itemId, entry.role]), [['a-1', 'sample-heading'], ['a-2', 'commentary']])
  assert.equal(declarations[0].quote, LABEL)
})

test('a stored essay that already holds the printed text stays; one with corrections that fits nowhere is refused', () => {
  assert.equal(restoreOfficialEssay('Title\nSome text.', [], 'Some text.'), null)
  assert.equal(restoreOfficialEssay('One.\nTwo.', [{ start: 0 }], 'Paragraph 1\nOne.\nPara 2:\nTwo.'), null)
  assert.match(restoreOfficialEssay('Other words.', [{ start: 0 }], 'Some text.').reason, /对不上/u)
})

test('a writing lecture with no printed essay gets the one that came back, and an unrelated one does not', () => {
  const documents = { a: { taskType: 'application' }, b: { taskType: 'continuation' } }
  followPrintedEssays(documents, {}, { app: 'Dear Tom', cont: 'x' }, { app: 'application' })
  assert.deepEqual(documents, { a: { taskType: 'application', officialModelAnswer: 'Dear Tom' }, b: { taskType: 'continuation' } })
})
