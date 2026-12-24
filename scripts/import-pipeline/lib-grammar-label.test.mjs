import { deepStrictEqual, equal, match, throws } from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { applyGrammarLabel, GRAMMAR_LABEL_RULE, labelNewLecture, MISSING_METADATA_RULE } from './lib-grammar-label.mjs'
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
    [{ metadata: PARTICIPLE, lecture: null }, { from: { metadata: PARTICIPLE, lecture: null }, to: { ...ADJECTIVE, route: 'made-up' } }, /不在考点表里/u],
    [{ metadata: PARTICIPLE, lecture: null }, { from: { metadata: PARTICIPLE, lecture: null }, to: { ...PARTICIPLE, role: 'adverbial' } }, /role 和路线不配/u],
    [{ metadata: PARTICIPLE }, { from: { metadata: PARTICIPLE, lecture: PARTICIPLE }, to: ADJECTIVE, lectureReason: { before: '用现在分词形式的（demanding）。', after: '' } }, /那句话对不上/u],
    [{ metadata: PARTICIPLE, lecture: null }, { from: { metadata: PARTICIPLE, lecture: null }, to: label('given.verb.non-finite', 'subject-complement-linking', 'subject') }, /role 和路线不配/u],
    [{ metadata: ADJECTIVE, lecture: ADJECTIVE }, { from: { metadata: ADJECTIVE, lecture: ADJECTIVE }, to: { ...PARTICIPLE, features: ['active-relation'] } }, /只有分词作定语/u],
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

test('a first lecture takes the label list in the same revision, and a list that does not fit stops the merge', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'grammar-label-'))
  try {
    const [bundle, sealed] = ['bundle', 'sealed'].map(name => path.join(root, name))
    for (const directory of [bundle, sealed]) mkdirSync(directory)
    const state = fixture({ metadata: PARTICIPLE })
    const metadataFile = path.join(bundle, 'public-search-metadata-v1.json')
    writeFileSync(path.join(bundle, 'analysis-grammar.json'), JSON.stringify(state.lecture))
    writeFileSync(metadataFile, JSON.stringify(state.sidecar))
    const detail = { q: 59, reason: '真正的形容词', ownerRef: 'cmsg_x', from: { metadata: PARTICIPLE, lecture: null }, to: ADJECTIVE }
    const go = (change = {}, report = {}) => labelNewLecture({ bundle, sealed, paperId: PAPER,
      report: { paperId: PAPER, findings: [{ ruleId: GRAMMAR_LABEL_RULE, detail: { ...detail, ...change } }], ...report } })
    throws(() => go({}, { paperId: 'paper-other' }), /卷号或规则不符/u)
    throws(() => go({ from: { metadata: PARTICIPLE, lecture: PARTICIPLE } }), /已有讲评/u)
    throws(() => go({ from: { metadata: ADJECTIVE, lecture: null } }), /检索元数据现在的标签/u)
    throws(() => go({ q: 60 }), /没有第 60 题/u)
    equal(readFileSync(metadataFile, 'utf8'), JSON.stringify(state.sidecar), 'nothing is written when the list does not fit')
    writeFileSync(path.join(sealed, 'analysis-grammar.json'), '{}')
    throws(() => go(), /repair-from-walk/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a label whose role contradicts the reason students read is refused until the reason changes too', () => {
  const ADVERBIAL = label('given.verb.non-finite', 'adverbial-active', 'adverbial')
  const state = () => { const value = fixture({ metadata: ADVERBIAL, lecture: ADVERBIAL }); value.lecture.blanks[ID].reason = '分词短语在句中作状语。'; return value }
  const detail = { from: { metadata: ADVERBIAL, lecture: ADVERBIAL }, to: PARTICIPLE }
  const refused = state()
  match(run(refused, detail).reason, /作状语.*矛盾/u)
  deepStrictEqual(refused, state())
  equal(run(state(), { ...detail, lectureReason: { before: '作状语', after: '作表语' } }).lecture, true)
})
