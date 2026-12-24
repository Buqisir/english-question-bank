import { deepStrictEqual, equal, match } from 'node:assert/strict'
import test from 'node:test'
import { applyGrammarLabel, GRAMMAR_LABEL_RULE, MISSING_METADATA_RULE } from './lib-grammar-label.mjs'
import { classifyFindings } from './repair-from-walk.mjs'

const PAPER = 'paper-fixture'
const ID = `question:${PAPER}:59`
const label = (facet, route, role = null, features = []) => ({ facetKey: `grammar-fill.${facet}`, role, route, features })
const stored = ({ facetKey, role, route, features }) => ({ facetKey, role, similarityProfile: { route, features } })
const PARTICIPLE = label('given.verb.non-finite', 'predicative-participle-property', 'predicative')
const ADJECTIVE = label('given.conversion.verb-to-adjective', 'true-derived-adjective')
const fixture = ({ metadata = ADJECTIVE, lecture = PARTICIPLE } = {}) => ({
  sidecar: { groups: [{ family: 'reading', metadata: { questions: [] } }, { family: 'grammar-fill', metadata: { questions: [
    { questionId: `question:${PAPER}:58`, ...stored(ADJECTIVE) },
    { questionId: ID, contextParagraphIds: ['p'], ...stored(metadata) }] } }] },
  lecture: lecture && { blanks: { [ID]: { answer: 'demanding', hint: 'demand', reason: '用现在分词形式的（demanding）。', form: 'doing', similarityForm: 'doing', ...stored(lecture) } } },
})
const run = (state, detail) => applyGrammarLabel({ ...state, paperId: PAPER,
  detail: { q: 59, reason: '真正的形容词，不是分词', ownerRef: 'cmsg_x', ...detail } })
const question = state => state.sidecar.groups[1].metadata.questions[1]

test('K1 changes the metadata and the lecture together and drops the old derived form', () => {
  const state = fixture({ metadata: PARTICIPLE })
  const result = run(state, { from: { metadata: PARTICIPLE, lecture: PARTICIPLE }, to: ADJECTIVE, lectureReason: { before: '现在分词形式的', after: '形容词' } })
  deepStrictEqual(result, { questionId: ID, metadata: true, lecture: true })
  deepStrictEqual(question(state), { questionId: ID, contextParagraphIds: ['p'], ...stored(ADJECTIVE) })
  deepStrictEqual(state.lecture.blanks[ID], { answer: 'demanding', hint: 'demand', reason: '用形容词（demanding）。', ...stored(ADJECTIVE) })
})

test('K1 derives the lecture form again when the new label has one', () => {
  const state = fixture({ metadata: ADJECTIVE, lecture: ADJECTIVE })
  run(state, { from: { metadata: ADJECTIVE, lecture: ADJECTIVE }, to: PARTICIPLE })
  equal(state.lecture.blanks[ID].form, 'doing')
})

test('K1 changes only the side that is wrong', () => {
  deepStrictEqual(run(fixture(), { from: { metadata: ADJECTIVE, lecture: PARTICIPLE }, to: ADJECTIVE }), { questionId: ID, metadata: false, lecture: true })
  deepStrictEqual(run(fixture({ metadata: PARTICIPLE, lecture: null }), { from: { metadata: PARTICIPLE, lecture: null }, to: ADJECTIVE }), { questionId: ID, metadata: true, lecture: false })
})

test('K1 leaves both sides alone when either label, the question or the approval does not match', () => {
  const cases = [
    [{}, { from: { metadata: PARTICIPLE, lecture: PARTICIPLE }, to: ADJECTIVE }, /检索元数据现在的标签/u],
    [{ metadata: PARTICIPLE }, { from: { metadata: PARTICIPLE, lecture: ADJECTIVE }, to: ADJECTIVE }, /讲评现在的标签/u],
    // The lecture was written after the list, or is gone.
    [{ metadata: PARTICIPLE }, { from: { metadata: PARTICIPLE, lecture: null }, to: ADJECTIVE }, /讲评现在的标签/u],
    [{ metadata: PARTICIPLE, lecture: null }, { from: { metadata: PARTICIPLE, lecture: PARTICIPLE }, to: ADJECTIVE }, /讲评现在的标签是 没有/u],
    // The same route with other features is another label.
    [{ metadata: PARTICIPLE, lecture: null }, { from: { metadata: { ...PARTICIPLE, features: ['preposed'] }, lecture: null }, to: ADJECTIVE }, /检索元数据现在的标签/u],
    [{ metadata: PARTICIPLE, lecture: null }, { q: 99, from: { metadata: PARTICIPLE, lecture: null }, to: ADJECTIVE }, /没找到第 99 题/u],
    [{ metadata: PARTICIPLE, lecture: null }, { from: { metadata: PARTICIPLE, lecture: null }, to: ADJECTIVE, ownerRef: '' }, /Owner 批准/u],
    [{ metadata: PARTICIPLE, lecture: null }, { from: { metadata: PARTICIPLE }, to: ADJECTIVE }, /没写清/u],
    [{ metadata: PARTICIPLE }, { from: { metadata: PARTICIPLE, lecture: PARTICIPLE }, to: ADJECTIVE, lectureReason: { before: '不在里面', after: '' } }, /那句话对不上/u],
    [{ metadata: ADJECTIVE, lecture: null }, { from: { metadata: ADJECTIVE, lecture: null }, to: ADJECTIVE }, /已经是改后的标签/u],
  ]
  for (const [setup, detail, reason] of cases) {
    const state = fixture(setup)
    const before = structuredClone(state)
    match(run(state, detail).reason, reason)
    deepStrictEqual(state, before)
  }
})

test('the walk routes both label rules to the repair', () => {
  const findings = [GRAMMAR_LABEL_RULE, MISSING_METADATA_RULE].map((ruleId, index) => ({ key: `bub663-${index}`, ruleId, route: 'repair', detail: {} }))
  const plan = classifyFindings({ findings })
  deepStrictEqual(plan.labels, findings)
  deepStrictEqual(plan.skipped, [])
})
