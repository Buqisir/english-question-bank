#!/usr/bin/env node

import { groupSummary } from '../server/paper-import/publisher.mjs'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import Ajv from '../server/node_modules/ajv/dist/2020.js'

import { makeFixture } from './verify-nck1-source-materialization.mjs'
import {
  buildPublicSearchMetadataMessages,
  countPublicSourceWords,
  finalizePublicSearchMetadata,
  preparePublicSearchMetadataRequest,
  validatePublicSearchMetadata,
  validateAuthoredPublicSearchMetadata,
} from '../server/paper-import-ai/publicSearchMetadata.mjs'
import { searchMetadataIssue } from '../server/import-review/revisionProjection.mjs'
import { replayedSearchMetadata } from './import-pipeline/lib-search-metadata-replay.mjs'
import { ensureSearchMetadata } from './import-pipeline/search-metadata-check.mjs'
import { buildNck1CompatibilityPackage } from '../server/import-review/revisionProjection.mjs'
import { stableStringify } from '../shared/paper-canonical/stable.mjs'
import { createTeachingFacetIndex, queryGroupsByTeaching, readPublicFacetEntries } from '../server/search/teachingFacets.mjs'
import { createSimilarQuestionsStore } from '../server/search/similarQuestions.mjs'

const materialization = makeFixture()
// The authoring gate compares grammar labels with the answers, so the placeholders need real ones.
for (const { questionId, prompt } of materialization.groups.find((group) => group.family === 'grammar-fill').questions) {
  materialization.answers.find((answer) => answer.questionId === questionId).value = prompt ? 'is' : 'the'
}
const reading = materialization.groups.find((group) => group.slotId === 'reading.a')
reading.blocks = [{
  kind: 'framed_columns', blockId: 'frame:reading-a', source: reading.blocks[0].source,
  columns: [{ headingBlockId: 'heading:reading-a', blocks: [
    { kind: 'paragraph', blockId: 'heading:reading-a', role: 'body', content: [{ kind: 'text', text: 'Not prose' }], source: reading.blocks[0].source },
    ...reading.blocks,
  ] }],
}]
const sourceDigest = `sha256:${'a'.repeat(64)}`
const candidateDigest = `sha256:${'b'.repeat(64)}`
const binding = { materialization, sourceDigest, candidateDigest }
const prepared = preparePublicSearchMetadataRequest(binding)

const separatedRunBlock = [{ kind: 'paragraph', content: [
  { kind: 'text', text: 'was' }, { kind: 'blank_ref', blankId: 'blank:test' }, { kind: 'text', text: 'today' },
] }]
const independentlyCountedRuns = separatedRunBlock[0].content
  .filter(({ kind }) => kind === 'text')
  .reduce((count, { text }) => count + (text.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || []).length, 0)
assert.equal(independentlyCountedRuns, 2)
assert.equal(countPublicSourceWords(separatedRunBlock), independentlyCountedRuns,
  'a non-text inline boundary cannot merge adjacent source words')
assert.equal(countPublicSourceWords([{ kind: 'paragraph', content: [
  { kind: 'text', text: 'eco' }, { kind: 'text', text: 'friendly don' },
  { kind: 'text', text: "'t well-" }, { kind: 'text', text: 'being' },
] }]), 3, 'formatting boundaries preserve one word, a contraction and a hyphenated word')

const preparedReading = prepared.sourceGroups.find((group) => group.groupId === reading.groupId)
assert.equal(preparedReading.blocks[0].kind, 'framed_columns')
assert.deepEqual(prepared.deterministic.find((group) => group.groupId === reading.groupId).paragraphIds,
  ['block:reading-a', 'block:reading-a:second-paragraph'], 'nested prose is included and framed heading excluded')
const seven = prepared.sourceGroups.find((group) => group.family === 'seven-choices')
assert.equal(seven.optionBank.length, 7)
assert.equal(seven.questions[0].sourceNumber, 36)
assert.ok(seven.blocks[1].content.some((item) => item.kind === 'blank_ref'), 'inline blank identity is preserved')
const application = prepared.sourceGroups.find((group) => group.family === 'application-writing')
assert.deepEqual(application.writingTask.givenSkeleton, [{ text: 'Dear Chris,', role: 'salutation' }])
for (const group of prepared.sourceGroups.filter((group) => group.writingTask)) {
  assert.equal(group.writingTaskId, `writing-task:${group.groupId}`,
    'the request supplies each writing identity required by its output contract')
}
assert.equal(prepared.outputContract.properties.groups.items.allOf[1].oneOf.length, 6)
const authoredContractValidate = new Ajv({ strict: true }).compile(prepared.outputContract)
assert.equal(Object.hasOwn(prepared.binding, 'paperDigest'), false)
assert.equal(buildPublicSearchMetadataMessages(binding).length, 2)

const labelA = '人与社会-社会服务与人际沟通-志愿服务'
const labelB = '人与社会-社会服务与人际沟通-合作'
const authored = { groups: prepared.sourceGroups.map((group) => {
  let metadata
  if (group.family === 'reading') metadata = { slot: group.slotId.split('.')[1].toUpperCase(), questions: group.questions.map(({ questionId }) => ({ questionId, similarityProfile: { family: 'detail', subtype: 'general-detail', detailScope: 'single', technique: null } })) }
  if (group.family === 'seven-choices') metadata = { questions: group.questions.map(({ questionId }) => ({ questionId, positionFacet: 'seven-choices.position.paragraph-middle', roleFacet: 'seven-choices.role.cohesion', primaryMechanismFacet: 'seven-choices.cohesion.grammatical.logical-connector' })) }
  if (group.family === 'cloze') metadata = { questions: group.questions.map(({ questionId }) => ({ questionId, pos: 'verb', signatureFacet: 'cloze.signature.verb.action-sequence' })) }
  if (group.family === 'grammar-fill') metadata = { questions: group.questions.map(({ questionId, prompt }) => ({
    questionId,
    facetKey: prompt ? 'grammar-fill.given.verb.finite' : 'grammar-fill.no-hint.article', role: null,
    similarityProfile: { route: prompt ? 'present-stable-description' : 'the-anaphoric', features: [] },
    contextParagraphIds: prepared.deterministic.find((item) => item.groupId === group.groupId).paragraphIds,
  })) }
  if (group.family === 'application-writing') metadata = { writingTaskId: group.writingTaskId, form: 'thank-you email', function: 'apology and thanks' }
  if (group.family === 'continuation-writing') metadata = { writingTaskId: group.writingTaskId, situation: 'A situation develops.', conflict: 'A problem must be resolved.', relationships: [] }
  return { groupId: group.groupId, family: group.family, topicLabels: [labelA, labelB], genre: '记叙', metadata }
}) }
assert.equal(authoredContractValidate(authored), true, JSON.stringify(authoredContractValidate.errors))

assert.deepEqual(validateAuthoredPublicSearchMetadata({ authored, ...binding }), [])
const badTopic = structuredClone(authored)
badTopic.groups[0].topicLabels = ['人与自我-生活与学习-积极的人生态度']
const topicIssues = validateAuthoredPublicSearchMetadata({ authored: badTopic, ...binding })
assert.equal(topicIssues[0].path, '/groups/0/topicLabels/0')
assert.equal(topicIssues[0].code, 'PUBLIC_METADATA_AUTHORED_SHAPE_INVALID')
assert(topicIssues[0].allowedValues.includes(labelA))
const badTopics = structuredClone(badTopic)
badTopics.groups[1].topicLabels = ['invented-topic']
assert.equal(validateAuthoredPublicSearchMetadata({ authored: badTopics, ...binding }).length, 2,
  'one rewrite receives all schema errors, without irrelevant oneOf family failures')
const badRoute = structuredClone(authored)
badRoute.groups.find(group => group.family === 'grammar-fill').metadata.questions[0].similarityProfile.route = 'invented-route'
const routeIssues = validateAuthoredPublicSearchMetadata({ authored: badRoute, ...binding })
assert.equal(routeIssues[0].code, 'PUBLIC_METADATA_GRAMMAR_SIMILARITY_INVALID')
assert(routeIssues[0].allowedValues.route.includes('present-stable-description'))
// Labels that contradict the answer are sent back while authoring; sealed sidecars with the same labels stay valid.
for (const [index, profile, message] of [
  [0, { route: 'past-explicit-time', features: [] }, /答案时态是 present/],
  [0, { route: 'modal-passive', features: [] }, /答案时态是 present/],
  [1, { route: 'indefinite-first-mention', features: ['a-consonant-sound'] }, /答案是 the/],
]) {
  const conflicting = structuredClone(authored)
  conflicting.groups.reverse()
  const grammarIndex = conflicting.groups.findIndex(group => group.family === 'grammar-fill')
  conflicting.groups[grammarIndex].metadata.questions[index].similarityProfile = profile
  const conflicts = validateAuthoredPublicSearchMetadata({ authored: conflicting, ...binding })
  assert.deepEqual(conflicts.map(({ code, path: at }) => [code, at]),
    [['PUBLIC_METADATA_GRAMMAR_LABEL_CONFLICT', `$.groups[${grammarIndex}].metadata.questions[${index}]`]])
  assert.match(conflicts[0].message, message)
  assert(conflicts[0].allowedValues.route.length > 0)
  assert.deepEqual(validatePublicSearchMetadata({ sidecar: finalizePublicSearchMetadata({ authored: conflicting, ...binding }), ...binding }), [])
}
// is ____ now questioning: the doing is printed after the blank, here in a separate text run (BUB-663).
for (const [printed, expected] of [['now questioning that idea ', []], ['nothing but a dream ', ['PUBLIC_METADATA_GRAMMAR_LABEL_CONFLICT']]]) {
  const across = structuredClone(binding)
  const group = across.materialization.groups.find(group => group.family === 'grammar-fill')
  const { blankId } = group.questions[0]
  const { content } = group.blocks.find(block => block.content?.some(part => part.blankId === blankId))
  content.splice(content.findIndex(part => part.blankId === blankId) + 1, 0, { kind: 'text', text: ' (be) ' }, { kind: 'text', text: printed })
  const progressive = structuredClone(authored)
  progressive.groups.find(group => group.family === 'grammar-fill').metadata.questions[0].similarityProfile.route = 'present-progressive-current-action'
  assert.deepEqual(validateAuthoredPublicSearchMetadata({ authored: progressive, ...across }).map(({ code }) => code), expected, printed)
}
const reorderedRoute = structuredClone(badRoute)
reorderedRoute.groups.reverse()
const reorderedIndex = reorderedRoute.groups.findIndex(group => group.family === 'grammar-fill')
assert.equal(validateAuthoredPublicSearchMetadata({ authored: reorderedRoute, ...binding })[0].path,
  `$.groups[${reorderedIndex}].metadata.questions[0].similarityProfile`)
const repairedTopic = structuredClone(badTopic)
let authoredRewrites = 0
await ensureSearchMetadata({
  check: () => validateAuthoredPublicSearchMetadata({ authored: repairedTopic, ...binding }),
  rewrite: async issues => {
    assert.deepEqual(issues, topicIssues)
    repairedTopic.groups[0].topicLabels = [...authored.groups[0].topicLabels]
    authoredRewrites += 1
  },
})
assert.equal(authoredRewrites, 1, 'a writer stub fixes the reported field and the real validator accepts it')
for (const successAt of [0, 1, 2]) {
  let rewrites = 0
  await ensureSearchMetadata({
    check: () => rewrites >= successAt ? [] : topicIssues,
    rewrite: async (issues, attempt) => {
      assert.deepEqual(issues, topicIssues)
      assert.equal(attempt, rewrites + 1)
      rewrites += 1
    },
  })
  assert.equal(rewrites, successAt, 'valid output continues immediately after the successful rewrite')
}
let exhausted = 0
await assert.rejects(ensureSearchMetadata({
  check: () => routeIssues,
  rewrite: async () => { exhausted += 1 },
}), error => error.kind === 'search_metadata_check_failed'
  && error.message.includes('PUBLIC_METADATA_GRAMMAR_SIMILARITY_INVALID') && exhausted === 2)

const rejectsAuthored = (mutate, code) => {
  const value = structuredClone(authored)
  mutate(value)
  assert.throws(() => finalizePublicSearchMetadata({ authored: value, ...binding }), new RegExp(code))
}
rejectsAuthored((value) => { value.groups[1] = structuredClone(value.groups[0]) }, 'PUBLIC_METADATA_AUTHORED_GROUP_COVERAGE_INVALID')
rejectsAuthored((value) => { value.groups[0].groupId = 'foreign-group' }, 'PUBLIC_METADATA_AUTHORED_SHAPE_INVALID')
rejectsAuthored((value) => { value.groups[0].family = 'cloze' }, 'PUBLIC_METADATA_AUTHORED_SHAPE_INVALID')
rejectsAuthored((value) => { value.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0].reason = 'because' }, 'PUBLIC_METADATA_AUTHORED_SHAPE_INVALID')
rejectsAuthored((value) => { value.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0].derived = {} }, 'PUBLIC_METADATA_AUTHORED_SHAPE_INVALID')
rejectsAuthored((value) => { value.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0].blankId = 'blank:56' }, 'PUBLIC_METADATA_AUTHORED_SHAPE_INVALID')
rejectsAuthored((value) => { value.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0].authoritativeAnswer = 'is' }, 'PUBLIC_METADATA_AUTHORED_SHAPE_INVALID')

const final = finalizePublicSearchMetadata({ authored, ...binding })
const grammar = final.groups.find((group) => group.family === 'grammar-fill')
assert.equal(grammar.metadata.questions[0].blankId, 'blank:56')
assert.equal(grammar.metadata.questions[0].blankType, 'given')
assert.ok(Object.hasOwn(grammar.metadata.questions[0], 'derived'), 'grammar derived fields are program-filled')
assert.equal(Object.hasOwn(authored.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0], 'derived'), false)
assert.deepEqual(validatePublicSearchMetadata({ sidecar: final, ...binding }), [])
const persisted = JSON.parse(stableStringify(final))
assert.deepEqual(validatePublicSearchMetadata({ sidecar: persisted, ...binding }), [],
  'CLI canonical JSON persistence must not invalidate derived object fields')

const alternativeMaterialization = structuredClone(materialization)
const alternativeQuestion = alternativeMaterialization.groups.find(group => group.family === 'grammar-fill').questions[0]
alternativeQuestion.prompt = 'be'
const alternativeAnswer = alternativeMaterialization.answers.find(answer => answer.questionId === alternativeQuestion.questionId)
const alternativeBinding = { ...binding, materialization: alternativeMaterialization }
for (const answer of ['were(are)', 'were/are']) {
  alternativeAnswer.value = answer
  const sealed = finalizePublicSearchMetadata({ authored, ...alternativeBinding })
  const question = sealed.groups.find(group => group.family === 'grammar-fill').metadata.questions[0]
  question.derived = { tense: 'present', voice: 'active', agreementSensitive: true }
  assert.deepEqual(validatePublicSearchMetadata({ sidecar: sealed, ...alternativeBinding }), [], answer)
  question.derived.tense = 'future'
  assert.ok(validatePublicSearchMetadata({ sidecar: sealed, ...alternativeBinding })
    .some(issue => issue.code === 'PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID'), `${answer}: fabricated axes rejected`)
}

const progressiveMaterialization = structuredClone(materialization)
const progressiveQuestion = progressiveMaterialization.groups.find((group) => group.family === 'grammar-fill').questions[0]
progressiveQuestion.prompt = 'recover'
progressiveMaterialization.answers.find((answer) => answer.questionId === progressiveQuestion.questionId).value = 'are recovering'
const progressiveAuthored = structuredClone(authored)
progressiveAuthored.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0].similarityProfile.route = 'present-progressive-current-action'
const progressiveBinding = { ...binding, materialization: progressiveMaterialization }
const progressiveRequest = preparePublicSearchMetadataRequest(progressiveBinding)
assert.ok(progressiveRequest.controlledValues.grammarSimilarity.find((facet) => facet.facet_key === 'grammar-fill.given.verb.finite').routes.includes('present-progressive-current-action'))
const progressive = finalizePublicSearchMetadata({ authored: progressiveAuthored, ...progressiveBinding })
const progressiveResult = progressive.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0]
assert.equal(progressiveResult.similarityProfile.route, 'present-progressive-current-action')
assert.equal(progressiveResult.derived.tense, 'progressive')
assert.deepEqual(validatePublicSearchMetadata({ sidecar: progressive, ...progressiveBinding }), [])

const negativeMaterialization = structuredClone(materialization)
const negativeQuestion = negativeMaterialization.groups.find((group) => group.family === 'grammar-fill').questions[0]
negativeQuestion.prompt = 'complete'
negativeMaterialization.answers.find((answer) => answer.questionId === negativeQuestion.questionId).value = 'incomplete'
const negativeAuthored = structuredClone(authored)
const negativeMetadata = negativeAuthored.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0]
negativeMetadata.facetKey = 'grammar-fill.given.conversion.adjective-to-adjective'
negativeMetadata.similarityProfile = { route: 'negative-prefix', features: [] }
const negativeBinding = { ...binding, materialization: negativeMaterialization }
const negativeRequest = preparePublicSearchMetadataRequest(negativeBinding)
assert.deepEqual(negativeRequest.controlledValues.grammarSimilarity.find((facet) => facet.facet_key === negativeMetadata.facetKey)?.routes,
  ['negative-prefix', 'suffix-derivation'], 'same-POS adjective derivation supports distinct prefix and suffix routes')
assert.equal(new Ajv({ strict: true }).compile(negativeRequest.outputContract)(negativeAuthored), true)
const negative = finalizePublicSearchMetadata({ authored: negativeAuthored, ...negativeBinding })
const negativeResult = negative.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0]
assert.equal(negativeResult.facetKey, 'grammar-fill.given.conversion.adjective-to-adjective')
assert.deepEqual(negativeResult.similarityProfile, { route: 'negative-prefix', features: [] })
assert.equal(negativeResult.role, null)
assert.deepEqual(validatePublicSearchMetadata({ sidecar: negative, ...negativeBinding }), [])

// Original synthetic contexts exercise same-POS suffix derivation without
// classifying the supplied adjective as a verb or rewriting its answer.
for (const [hint, answer, before, after] of [
  ['distinct', 'distinctive', 'The exhibit features ', ' treasures.'],
  ['economic', 'economical', 'This is an ', ' way to heat the room.'],
  ['historic', 'historical', 'The archive holds ', ' records.'],
]) {
  const groupId = `group:suffix-${hint}`
  const questionId = `question:suffix-${hint}`
  const blankId = `blank:suffix-${hint}`
  const paragraphId = `paragraph:suffix-${hint}`
  const suffixBinding = { sourceDigest, candidateDigest, materialization: {
    paperId: `paper:suffix-${hint}`,
    groups: [{ groupId, family: 'grammar-fill', slotId: 'grammar-fill',
      blocks: [{ kind: 'paragraph', blockId: paragraphId, role: 'body', content: [
        { kind: 'text', text: before }, { kind: 'blank_ref', blankId }, { kind: 'text', text: after },
      ] }],
      questions: [{ questionId, blankId, sourceNumber: 59, canonicalNumber: 59, stem: '59', prompt: hint }],
    }],
    answers: [{ questionId, value: answer }],
  } }
  const suffixAuthored = { groups: [{ groupId, family: 'grammar-fill', topicLabels: [labelA], genre: '说明',
    metadata: { questions: [{ questionId, facetKey: negativeMetadata.facetKey, role: null,
      similarityProfile: { route: 'suffix-derivation', features: [] }, contextParagraphIds: [paragraphId] }] },
  }] }
  const authorityBefore = stableStringify(suffixBinding.materialization)
  const request = preparePublicSearchMetadataRequest(suffixBinding)
  assert.equal(new Ajv({ strict: true }).compile(request.outputContract)(suffixAuthored), true)
  const suffixFinal = finalizePublicSearchMetadata({ authored: suffixAuthored, ...suffixBinding })
  const roundtrip = JSON.parse(stableStringify(suffixFinal))
  const result = roundtrip.groups[0].metadata.questions[0]
  assert.equal(result.facetKey, negativeResult.facetKey)
  assert.deepEqual(result.similarityProfile, { route: 'suffix-derivation', features: [] })
  assert.notEqual(result.similarityProfile.route, negativeResult.similarityProfile.route,
    'suffix derivation must remain distinct from negative-prefix derivation')
  assert.equal(result.hint, hint)
  assert.equal(result.role, null)
  assert.deepEqual(result.derived, {})
  assert.deepEqual(validatePublicSearchMetadata({ sidecar: roundtrip, ...suffixBinding }), [])
  assert.equal(stableStringify(suffixBinding.materialization), authorityBefore)

  for (const patch of [
    { facetKey: 'grammar-fill.given.conversion.verb-to-adjective' },
    { facetKey: 'grammar-fill.given.adjective.comparison' },
    { similarityProfile: { route: 'suffix-derivation', features: ['negative-prefix'] } },
    { similarityProfile: { route: 'derived-adjective', features: [] } },
  ]) {
    const invalid = structuredClone(suffixAuthored)
    Object.assign(invalid.groups[0].metadata.questions[0], patch)
    assert.throws(() => finalizePublicSearchMetadata({ authored: invalid, ...suffixBinding }),
      /PUBLIC_METADATA_GRAMMAR_SIMILARITY_INVALID/)
    const invalidSidecar = structuredClone(roundtrip)
    Object.assign(invalidSidecar.groups[0].metadata.questions[0], patch)
    assert.ok(validatePublicSearchMetadata({ sidecar: invalidSidecar, ...suffixBinding })
      .some(({ code }) => code === 'PUBLIC_METADATA_GRAMMAR_SIMILARITY_INVALID'))
  }
}

// Original synthetic source: the gap supplies the cleft connector, not the pronoun.
const cleftFacet = 'grammar-fill.no-hint.conjunction.cleft'
const cleftMaterialization = structuredClone(materialization)
const cleftGroup = cleftMaterialization.groups.find((group) => group.family === 'grammar-fill')
const cleftQuestion = cleftGroup.questions.find((question) => question.prompt === null)
cleftGroup.blocks.push({
  kind: 'paragraph', blockId: 'block:cleft-that', role: 'body', source: cleftGroup.blocks[0].source,
  content: [
    { kind: 'text', text: 'It was in the park ' },
    { kind: 'blank_ref', blankId: cleftQuestion.blankId },
    { kind: 'text', text: ' we met our friends.' },
  ],
})
// Move the existing blank ref into its complete sentence; do not duplicate its identity.
for (const block of cleftGroup.blocks.slice(0, -1)) {
  block.content = block.content.filter((item) => item.kind !== 'blank_ref' || item.blankId !== cleftQuestion.blankId)
}
cleftMaterialization.answers.find((answer) => answer.questionId === cleftQuestion.questionId).value = 'that'
const cleftBinding = { ...binding, materialization: cleftMaterialization }
const cleftAuthorityBefore = stableStringify(cleftMaterialization)
const cleftRequest = preparePublicSearchMetadataRequest(cleftBinding)
assert.deepEqual(cleftRequest.binding, prepared.binding, 'preparation preserves paper identity and digest bindings')
assert.deepEqual(cleftRequest.controlledValues.grammarFacets.find((facet) => facet.facet_key === cleftFacet),
  { facet_key: cleftFacet, blank_type: 'no-hint' })
assert.deepEqual(cleftRequest.controlledValues.grammarSimilarity.find((facet) => facet.facet_key === cleftFacet),
  { facet_key: cleftFacet, routes: ['cleft-that'], features: [] })
const cleftSource = cleftRequest.sourceGroups.find((group) => group.groupId === cleftGroup.groupId)
assert.equal(cleftSource.questions.find((question) => question.questionId === cleftQuestion.questionId).authoritativeAnswer, 'that')
assert.deepEqual(cleftSource.blocks.at(-1).content, cleftGroup.blocks.at(-1).content)
const cleftAuthored = structuredClone(authored)
const cleftItem = cleftAuthored.groups.find((group) => group.family === 'grammar-fill').metadata.questions
  .find((question) => question.questionId === cleftQuestion.questionId)
Object.assign(cleftItem, {
  facetKey: cleftFacet, role: null,
  similarityProfile: { route: 'cleft-that', features: [] },
  contextParagraphIds: cleftRequest.deterministic.find((group) => group.groupId === cleftGroup.groupId).paragraphIds,
})
assert.equal(new Ajv({ strict: true }).compile(cleftRequest.outputContract)(cleftAuthored), true)
assert.deepEqual(validateAuthoredPublicSearchMetadata({ authored: cleftAuthored, ...cleftBinding }), [])
const cleftFinal = finalizePublicSearchMetadata({ authored: cleftAuthored, ...cleftBinding })
const cleftResultGroup = cleftFinal.groups.find((group) => group.groupId === cleftGroup.groupId)
const cleftResult = cleftResultGroup.metadata.questions.find((question) => question.questionId === cleftQuestion.questionId)
assert.deepEqual(cleftResult, {
  questionId: cleftQuestion.questionId, blankId: cleftQuestion.blankId, blankType: 'no-hint', hint: null,
  facetKey: cleftFacet, role: null, similarityProfile: { route: 'cleft-that', features: [] },
  contextParagraphIds: cleftItem.contextParagraphIds, derived: {},
})
assert.deepEqual(validatePublicSearchMetadata({ sidecar: cleftFinal, ...cleftBinding }), [])
const cleftPersisted = JSON.parse(stableStringify(cleftFinal))
assert.deepEqual(validatePublicSearchMetadata({ sidecar: cleftPersisted, ...cleftBinding }), [])
assert.deepEqual(cleftPersisted, cleftFinal)
for (const key of ['paperId', 'sourceDigest', 'candidateDigest']) {
  assert.equal(cleftPersisted[key], cleftRequest.binding[key], `${key} survives finalization and persistence`)
}
const metadataDigest = (value) => createHash('sha256').update(stableStringify(value)).digest('hex')
assert.equal(metadataDigest(cleftPersisted), metadataDigest(cleftFinal), 'canonical metadata digest survives JSON roundtrip')
assert.equal(stableStringify(cleftMaterialization), cleftAuthorityBefore, 'source identities and authoritative answers are never mutated')
assert.equal(preparePublicSearchMetadataRequest(cleftBinding).sourceGroups
  .find((group) => group.groupId === cleftGroup.groupId).questions
  .find((question) => question.questionId === cleftQuestion.questionId).authoritativeAnswer, 'that')

for (const answer of ['that', '  THAT  ', 'that / THAT']) {
  const normalizedBinding = structuredClone(cleftBinding)
  normalizedBinding.materialization.answers.find((item) => item.questionId === cleftQuestion.questionId).value = answer
  assert.deepEqual(validateAuthoredPublicSearchMetadata({ authored: cleftAuthored, ...normalizedBinding }), [])
  const completed = finalizePublicSearchMetadata({ authored: cleftAuthored, ...normalizedBinding })
  assert.deepEqual(validatePublicSearchMetadata({
    sidecar: JSON.parse(stableStringify(completed)), ...normalizedBinding,
  }), [], `cleft accepts normalized authoritative ${answer}`)
}
const cleftAuthorityDir = mkdtempSync(path.join(tmpdir(), 'public-metadata-cleft-authority-'))
try {
  const sidecarPath = path.join(cleftAuthorityDir, 'public-search-metadata-v1.json')
  writeFileSync(sidecarPath, stableStringify(cleftFinal))
  for (const answer of ['who', 'it', 'because', 'that/who', 'who/that', 'that/', '/that', 'that//that', '', '   ', 'That.', "that's"]) {
    const invalidBinding = structuredClone(cleftBinding)
    invalidBinding.materialization.answers.find((item) => item.questionId === cleftQuestion.questionId).value = answer
    assert.ok(validateAuthoredPublicSearchMetadata({ authored: cleftAuthored, ...invalidBinding })
      .some(({ code }) => code === 'PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID'), answer)
    assert.throws(() => finalizePublicSearchMetadata({ authored: cleftAuthored, ...invalidBinding }),
      /PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID/, `cleft finalization rejects authoritative ${answer}`)
    assert.ok(validatePublicSearchMetadata({ sidecar: cleftFinal, ...invalidBinding })
      .some(({ code }) => code === 'PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID'), answer)
    const reread = JSON.parse(readFileSync(sidecarPath, 'utf8'))
    assert.ok(validatePublicSearchMetadata({ sidecar: reread, ...invalidBinding })
      .some(({ code }) => code === 'PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID'),
    `persisted cleft sidecar cannot authorize ${answer}`)
  }
} finally {
  rmSync(cleftAuthorityDir, { recursive: true, force: true })
}

for (const [patch, code] of [
  [{ similarityProfile: { route: 'cleft-it', features: [] } }, 'PUBLIC_METADATA_GRAMMAR_SIMILARITY_INVALID'],
  [{ similarityProfile: { route: 'that-clause', features: [] } }, 'PUBLIC_METADATA_GRAMMAR_SIMILARITY_INVALID'],
  [{ similarityProfile: { route: 'cleft-that', features: ['object-clause'] } }, 'PUBLIC_METADATA_GRAMMAR_SIMILARITY_INVALID'],
  [{ role: 'subject' }, 'PUBLIC_METADATA_GRAMMAR_ROLE_INVALID'],
]) {
  const invalidAuthored = structuredClone(cleftAuthored)
  Object.assign(invalidAuthored.groups.find((group) => group.family === 'grammar-fill').metadata.questions
    .find((question) => question.questionId === cleftQuestion.questionId), patch)
  assert.ok(validateAuthoredPublicSearchMetadata({ authored: invalidAuthored, ...cleftBinding }).some((issue) => issue.code === code))
  assert.throws(() => finalizePublicSearchMetadata({ authored: invalidAuthored, ...cleftBinding }), new RegExp(code))
  const invalidFinal = structuredClone(cleftPersisted)
  Object.assign(invalidFinal.groups.find((group) => group.family === 'grammar-fill').metadata.questions
    .find((question) => question.questionId === cleftQuestion.questionId), patch)
  assert.ok(validatePublicSearchMetadata({ sidecar: invalidFinal, ...cleftBinding }).some((issue) => issue.code === code))
}

// Exercise real public-sidecar readers, filtering and similarity selection on isolated fixtures.
const cleftAssetsDir = mkdtempSync(path.join(tmpdir(), 'public-metadata-cleft-'))
const cleftDb = new DatabaseSync(':memory:')
try {
  cleftDb.exec(`
    CREATE TABLE sources (id TEXT PRIMARY KEY, source_type TEXT, year INTEGER, region TEXT, paper_name TEXT);
    CREATE TABLE passages (id TEXT PRIMARY KEY, source_id TEXT, discourse_type TEXT, word_count INTEGER);
    CREATE TABLE question_groups (id TEXT PRIMARY KEY, passage_id TEXT, group_type TEXT, title TEXT);
    CREATE TABLE questions (id TEXT PRIMARY KEY, group_id TEXT);
    CREATE TABLE question_group_topic_labels (question_group_id TEXT, label TEXT);
  `)
  const cases = [
    ['cleft-seed', cleftFacet, 'cleft-that', []],
    ['cleft-peer', cleftFacet, 'cleft-that', []],
    ['pronoun-peer', 'grammar-fill.no-hint.pronoun', 'cleft-it', []],
    ['noun-peer', 'grammar-fill.no-hint.conjunction.noun-clause', 'that-clause', ['object-clause']],
  ]
  const warnings = []
  for (const [id, facetKey, route, features] of cases) {
    const groupId = `group:${id}`
    const questionId = `question:${id}`
    const baseDir = path.join(cleftAssetsDir, id)
    mkdirSync(baseDir)
    const item = { ...cleftResult, questionId, facetKey, similarityProfile: { route, features } }
    const group = { ...cleftResultGroup, groupId, questionIds: [questionId], metadata: { questions: [item] } }
    const sidecar = { ...cleftPersisted, paperId: id, groups: [group] }
    const writeJson = (name, value) => writeFileSync(path.join(baseDir, name), stableStringify(value))
    writeJson('paper-asset.json', {
      paper: { paperId: id, title: id },
      content: { groups: { [groupId]: { groupType: 'grammarFill', questionIds: [questionId] } } },
    })
    writeJson('public-search-metadata-v1.json', sidecar)
    writeJson('import-meta.json', { paginationPlanBinding: { sourceDigest, candidateDigest } })
    const projected = readPublicFacetEntries({
      baseDir, paperId: id,
      questionToGroup: new Map([[questionId, { groupId, groupType: 'grammarFill' }]]),
    })
    assert.deepEqual(projected.entries.get(questionId), { groupId, groupType: 'grammarFill', facetKey, blankType: 'no-hint', role: null })
    cleftDb.prepare('INSERT INTO sources VALUES (?, ?, ?, ?, ?)').run(id, '模拟题', 2026, '', id)
    cleftDb.prepare('INSERT INTO passages VALUES (?, ?, ?, ?)').run(id, id, null, null)
    cleftDb.prepare('INSERT INTO question_groups VALUES (?, ?, ?, ?)').run(groupId, id, 'grammar_cloze', id)
    cleftDb.prepare('INSERT INTO questions VALUES (?, ?)').run(questionId, groupId)
  }
  const facetIndex = createTeachingFacetIndex({ paperAssetsDir: cleftAssetsDir, warn: (...args) => warnings.push(args) }).getIndex()
  assert.deepEqual(queryGroupsByTeaching(facetIndex, { groupType: 'grammarFill', blankType: 'no-hint', facetKey: cleftFacet })
    .map(({ groupId }) => groupId).sort(), ['group:cleft-peer', 'group:cleft-seed'])
  for (const [id, facetKey] of cases.slice(2)) {
    assert.deepEqual(queryGroupsByTeaching(facetIndex, { facetKey }).map(({ groupId }) => groupId), [`group:${id}`])
  }
  const store = createSimilarQuestionsStore({ getTeachingFacetIndex: () => facetIndex, paperAssetsDir: cleftAssetsDir })
  const similar = store.findSimilar(cleftDb, { seeds: [{ questionId: 'question:cleft-seed' }] })
  assert.deepEqual(similar.seedProfile.facets, [{ key: 'facetKey', values: [cleftFacet] }])
  assert.deepEqual(similar.results.map(({ groupId, matchedQuestionIds }) => ({ groupId, matchedQuestionIds })),
    [{ groupId: 'group:cleft-peer', matchedQuestionIds: ['question:cleft-peer'] }])
  assert.equal(similar.poolStats.totalInPool, 1, 'pronoun and noun-clause candidates are excluded, not merely ranked lower')
  for (const [id] of cases.slice(2)) {
    assert.equal(store.findSimilar(cleftDb, { seeds: [{ questionId: `question:${id}` }] }).poolStats.totalInPool, 0,
      'the separate pronoun/noun-clause pools cannot select cleft connectors')
  }
  assert.deepEqual(warnings, [], 'public facet indexing must not silently skip a synthetic paper')
} finally {
  cleftDb.close()
  rmSync(cleftAssetsDir, { recursive: true, force: true })
}

// Entirely original synthetic sources; no existing fixture answer is rewritten.
function appositiveCase(id, {
  conversion = false, answer = conversion ? 'beautifying' : 'helping', role = conversion ? null : 'appositive',
  route = conversion ? 'non-finite-result' : 'appositive-gerund',
  features = conversion ? ['appositive-gerund'] : [],
} = {}) {
  const questionId = `question:${id}`
  const groupId = `group:${id}`
  const blankId = `blank:${id}`
  const paragraphId = `paragraph:${id}`
  const source = {
    paperId: id,
    groups: [{
      groupId, family: 'grammar-fill', slotId: 'grammar-fill',
      blocks: [{ kind: 'paragraph', blockId: paragraphId, role: 'body', content: [
        { kind: 'text', text: 'The club shared one principle — ' },
        { kind: 'blank_ref', blankId },
        { kind: 'text', text: conversion ? ' the shared garden.' : ' new members settle in.' },
      ] }],
      questions: [{ questionId, blankId, sourceNumber: 56, canonicalNumber: 56,
        stem: '56', prompt: conversion ? 'beauty' : 'help' }],
    }],
    answers: [{ questionId, value: answer }],
  }
  const input = { materialization: source, sourceDigest, candidateDigest }
  const request = preparePublicSearchMetadataRequest(input)
  const authored = { groups: [{
    groupId, family: 'grammar-fill', topicLabels: [labelA], genre: '说明',
    metadata: { questions: [{ questionId,
      facetKey: conversion ? 'grammar-fill.given.conversion.noun-to-verb' : 'grammar-fill.given.verb.non-finite',
      role, similarityProfile: { route, features }, contextParagraphIds: [paragraphId] }] },
  }] }
  return { input, request, authored, questionId, groupId }
}

for (const conversion of [false, true]) {
  const sample = appositiveCase(`appositive-roundtrip-${conversion}`, { conversion })
  const before = stableStringify(sample.input.materialization)
  assert.equal(sample.request.controlledValues.grammarFacets.length, 24)
  assert.ok(sample.request.controlledValues.grammarSimilarity
    .find(({ facet_key }) => facet_key === 'grammar-fill.given.verb.non-finite').routes.includes('appositive-gerund'))
  assert.ok(sample.request.controlledValues.grammarSimilarity
    .find(({ facet_key }) => facet_key === 'grammar-fill.given.conversion.noun-to-verb').features.includes('appositive-gerund'))
  assert.equal(new Ajv({ strict: true }).compile(sample.request.outputContract)(sample.authored), true)
  assert.deepEqual(validateAuthoredPublicSearchMetadata({ ...sample.input, authored: sample.authored }), [])
  const completed = finalizePublicSearchMetadata({ ...sample.input, authored: sample.authored })
  const roundtrip = JSON.parse(stableStringify(completed))
  assert.deepEqual(validatePublicSearchMetadata({ ...sample.input, sidecar: roundtrip }), [])
  assert.deepEqual(roundtrip, completed)
  assert.deepEqual(roundtrip.groups[0].metadata.questions[0].derived, { form: 'doing', similarityForm: 'doing' })
  assert.equal(roundtrip.groups[0].metadata.questions[0].role, conversion ? null : 'appositive')
  assert.equal(stableStringify(sample.input.materialization), before, 'preparation/finalization preserve synthetic authority')

  // An Owner answer correction moves the derived form with it; the official key stays as sealed.
  const official = { ...JSON.parse(stableStringify(sample.input.materialization)), listening: {} }
  const corrected = replayedSearchMetadata(roundtrip, { ...sample.input, materialization: official, answerCorrections: { corrections: [
    { questionId: roundtrip.groups[0].metadata.questions[0].questionId, correctedAnswer: 'assisting' }] } })
  assert.deepEqual(corrected, completed, 'same form: nothing changes')
  official.answers[0].value = 'help'
  assert.deepEqual(replayedSearchMetadata(roundtrip, { ...sample.input, materialization: official, answerCorrections: { corrections: [
    { questionId: official.answers[0].questionId, correctedAnswer: 'helping' }] } }), completed, 'the corrected answer decides the form')
  assert.throws(() => replayedSearchMetadata(roundtrip, { ...sample.input, materialization: official, answerCorrections: null }))
  if (!conversion) {
    // The server takes the corrected form, still takes a version sealed with the official form, and nothing else.
    official.answers[0].value = 'helped'
    const loaded = { materialization: official, answerCorrections: { corrections: [{ questionId: official.answers[0].questionId, correctedAnswer: 'helping' }] } }
    const withForm = form => {
      const sidecar = structuredClone(roundtrip)
      Object.assign(sidecar.groups[0].metadata.questions[0], { role: 'attributive',
        similarityProfile: { route: 'attributive-participle', features: [] }, derived: { form, similarityForm: form } })
      return searchMetadataIssue({ ...sample.input, sidecar, loaded })
    }
    assert.equal(withForm('doing'), null)
    assert.equal(withForm('done'), null)
    assert.equal(withForm('to-do')?.code, 'PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID')
    loaded.answerCorrections = null
    assert.equal(withForm('doing')?.code, 'PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID')
  }

  for (const answer of ['not helping', 'helping / assisting', 'helping/not helping', '  HELPING / not   helping  ']) {
    const valid = appositiveCase(`appositive-supported-form-${conversion}`, { conversion, answer })
    const authorityBefore = stableStringify(valid.input.materialization)
    assert.deepEqual(validateAuthoredPublicSearchMetadata({ ...valid.input, authored: valid.authored }), [], answer)
    const finalized = finalizePublicSearchMetadata({ ...valid.input, authored: valid.authored })
    const persisted = JSON.parse(stableStringify(finalized))
    assert.deepEqual(validatePublicSearchMetadata({ ...valid.input, sidecar: persisted }), [], answer)
    assert.deepEqual(persisted.groups[0].metadata.questions[0].derived, { form: 'doing', similarityForm: 'doing' }, answer)
    assert.equal(stableStringify(valid.input.materialization), authorityBefore, 'supported answer alternatives preserve authority')
  }

  for (const patch of [
    { role: conversion ? 'appositive' : 'adverbial' },
    { similarityProfile: conversion
      ? { route: 'non-finite-result', features: ['appositive-gerund', 'adverbial-active'] }
      : { route: 'appositive-gerund', features: ['preposed'] } },
    { similarityProfile: conversion
      ? { route: 'finite-result', features: ['appositive-gerund'] }
      : { route: 'adverbial-active', features: [] } },
  ]) {
    const invalid = structuredClone(sample.authored)
    Object.assign(invalid.groups[0].metadata.questions[0], patch)
    assert.ok(validateAuthoredPublicSearchMetadata({ ...sample.input, authored: invalid }).length > 0)
    assert.throws(() => finalizePublicSearchMetadata({ ...sample.input, authored: invalid }), /PUBLIC_METADATA_GRAMMAR_/)
    const persistedInvalid = structuredClone(roundtrip)
    Object.assign(persistedInvalid.groups[0].metadata.questions[0], patch)
    assert.ok(validatePublicSearchMetadata({ ...sample.input, sidecar: persistedInvalid }).length > 0)
  }
  for (const answer of ['to help', 'to be helped', 'being helped', 'having helped', 'having been helped', 'to have helped', 'helped', 'not to sing', 'not to be helping', 'not having been helping',
    'helping / not to sing', 'not to be helping / helping', '/helping', 'helping/', 'helping // assisting']) {
    const invalid = appositiveCase(`appositive-form-${conversion}`, { conversion, answer })
    assert.ok(validateAuthoredPublicSearchMetadata({ ...invalid.input, authored: invalid.authored })
      .some(({ code }) => code === 'PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID'), answer)
    assert.throws(() => finalizePublicSearchMetadata({ ...invalid.input, authored: invalid.authored }), /PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID/)
    const forged = structuredClone(roundtrip)
    // Same identity, changed authoritative answer; caller's fake doing cannot authorize it.
    const wrongAuthority = structuredClone(sample.input)
    wrongAuthority.materialization.answers[0].value = answer
    assert.ok(validatePublicSearchMetadata({ ...wrongAuthority, sidecar: forged })
      .some(({ code }) => code === 'PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID'), answer)
  }
}

const appositiveAssets = mkdtempSync(path.join(tmpdir(), 'public-metadata-appositive-'))
const appositiveDb = new DatabaseSync(':memory:')
try {
  appositiveDb.exec(`
    CREATE TABLE sources (id TEXT PRIMARY KEY, source_type TEXT, year INTEGER, region TEXT, paper_name TEXT);
    CREATE TABLE passages (id TEXT PRIMARY KEY, source_id TEXT, discourse_type TEXT, word_count INTEGER);
    CREATE TABLE question_groups (id TEXT PRIMARY KEY, passage_id TEXT, group_type TEXT, title TEXT);
    CREATE TABLE questions (id TEXT PRIMARY KEY, group_id TEXT);
    CREATE TABLE question_group_topic_labels (question_group_id TEXT, label TEXT);
  `)
  for (const [id, role] of [
    ['appositive-seed', 'appositive'], ['appositive-peer', 'appositive'],
    ['adverbial-seed', 'adverbial'], ['adverbial-peer', 'adverbial'],
  ]) {
    const sample = appositiveCase(id, { role, route: role === 'appositive' ? 'appositive-gerund' : 'adverbial-active' })
    if (role === 'adverbial') sample.input.materialization.groups[0].blocks[0].content = [
      { kind: 'text', text: 'The guide welcomed the visitors, ' },
      { kind: 'blank_ref', blankId: `blank:${id}` },
      { kind: 'text', text: ' them find their seats.' },
    ]
    const sidecar = JSON.parse(stableStringify(finalizePublicSearchMetadata({ ...sample.input, authored: sample.authored })))
    const baseDir = path.join(appositiveAssets, id)
    mkdirSync(baseDir)
    for (const [name, value] of [
      ['paper-asset.json', { paper: { paperId: id, title: id }, content: { groups: {
        [sample.groupId]: { groupType: 'grammarFill', questionIds: [sample.questionId] },
      } } }],
      ['public-search-metadata-v1.json', sidecar],
      ['import-meta.json', { paginationPlanBinding: { sourceDigest, candidateDigest } }],
    ]) writeFileSync(path.join(baseDir, name), stableStringify(value))
    const projected = readPublicFacetEntries({ baseDir, paperId: id,
      questionToGroup: new Map([[sample.questionId, { groupId: sample.groupId, groupType: 'grammarFill' }]]) })
    assert.deepEqual(projected.entries.get(sample.questionId), {
      groupId: sample.groupId, groupType: 'grammarFill', facetKey: 'grammar-fill.given.verb.non-finite',
      blankType: 'given', role, form: 'doing', similarityForm: 'doing',
    })
    assert.equal(Object.hasOwn(projected.entries.get(sample.questionId), 'similarityProfile'), false)
    appositiveDb.prepare('INSERT INTO sources VALUES (?, ?, ?, ?, ?)').run(id, '模拟题', 2026, '', id)
    appositiveDb.prepare('INSERT INTO passages VALUES (?, ?, ?, ?)').run(id, id, null, null)
    appositiveDb.prepare('INSERT INTO question_groups VALUES (?, ?, ?, ?)').run(sample.groupId, id, 'grammar_cloze', id)
    appositiveDb.prepare('INSERT INTO questions VALUES (?, ?)').run(sample.questionId, sample.groupId)
  }
  const warnings = []
  const index = createTeachingFacetIndex({ paperAssetsDir: appositiveAssets, warn: (...args) => warnings.push(args) }).getIndex()
  const store = createSimilarQuestionsStore({ getTeachingFacetIndex: () => index, paperAssetsDir: appositiveAssets })
  for (const [role, label] of [['appositive', '同位语'], ['adverbial', '状语']]) {
    assert.deepEqual(queryGroupsByTeaching(index, { groupType: 'grammarFill', role }).map(({ groupId }) => groupId).sort(),
      [`group:${role}-peer`, `group:${role}-seed`])
    const result = store.findSimilar(appositiveDb, { seeds: [{ questionId: `question:${role}-seed` }] })
    assert.deepEqual(result.seedProfile.facets, [{ key: 'role', values: [role] }])
    assert.equal(result.poolStats.totalInPool, 1, 'opposite roles are excluded from the pool in both directions')
    assert.deepEqual(result.results.map(({ groupId, matchedQuestionIds }) => ({ groupId, matchedQuestionIds })),
      [{ groupId: `group:${role}-peer`, matchedQuestionIds: [`question:${role}-peer`] }])
    assert.ok(result.results[0].reasons.some(({ label: text }) => text === `同款：非谓语作${label} · doing`))
  }
  assert.deepEqual(warnings, [])
} finally {
  appositiveDb.close()
  rmSync(appositiveAssets, { recursive: true, force: true })
}

const schema = JSON.parse(readFileSync(new URL('../schemas/paper-import/public-search-metadata-v1.schema.json', import.meta.url)))
const schemaValidate = new Ajv({ strict: true }).compile(schema)
assert.equal(schemaValidate(final), true, JSON.stringify(schemaValidate.errors))

const codes = (mutate) => {
  const value = structuredClone(final); mutate(value)
  return new Set(validatePublicSearchMetadata({ sidecar: value, ...binding }).map((issue) => issue.code))
}
assert.ok(codes((value) => { value.groups[0].metadata.questions = {} }).has('PUBLIC_METADATA_QUESTIONS_INVALID'))
assert.ok(codes((value) => { value.groups[0].metadata.questions = [null] }).has('PUBLIC_METADATA_READING_PROFILE_INVALID'))
assert.ok(codes((value) => { value.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0].role = 'invented-role' }).has('PUBLIC_METADATA_GRAMMAR_ROLE_INVALID'))
assert.ok(codes((value) => { value.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0].role = 'subject' }).has('PUBLIC_METADATA_GRAMMAR_ROLE_INVALID'))
assert.ok(codes((value) => {
  value.groups.find((group) => group.family === 'grammar-fill').metadata.questions[0].derived.voice = 'wrong-voice'
}).has('PUBLIC_METADATA_GRAMMAR_DERIVED_INVALID'), 'changed derived values must still fail')
assert.ok(codes((value) => { value.groups.find((group) => group.family === 'application-writing').metadata.theme = labelA }).has('PUBLIC_METADATA_APPLICATION_INVALID'))
assert.deepEqual(final.groups.find((group) => group.family === 'continuation-writing').metadata.relationships, [])
assert.equal(final.groups.find((group) => group.family === 'application-writing').metadata.form, 'thank-you email')
assert.equal(final.groups[0].topicLabels.length, 2)

// Import-time keywords and application gist (Owner 2026-12-07) are optional group fields.
assert.equal(final.groups.some((group) => Object.hasOwn(group, 'keywords') || Object.hasOwn(group, 'gist')), false,
  'sidecars without keywords stay unchanged')
const keywordWords = ['城市养蜂', '蜜蜂授粉', '屋顶花园', '社区志愿者', '生物多样性', '食品安全']
const withNotes = structuredClone(authored)
for (const group of withNotes.groups) {
  group.keywords = [...keywordWords]
  if (group.family === 'application-writing') group.gist = '给外国朋友写邮件，感谢对方在交流活动中的帮助。'
}
const finalWithNotes = finalizePublicSearchMetadata({ authored: withNotes, ...binding })
assert.deepEqual(finalWithNotes.groups[0].keywords, keywordWords)
assert.equal(finalWithNotes.groups.find((group) => group.family === 'application-writing').gist, '给外国朋友写邮件，感谢对方在交流活动中的帮助。')
assert.equal(finalWithNotes.groups.filter((group) => Object.hasOwn(group, 'gist')).length, 1)
assert.deepEqual(validatePublicSearchMetadata({ sidecar: finalWithNotes, ...binding }), [])
assert.equal(schemaValidate(finalWithNotes), true, JSON.stringify(schemaValidate.errors))
{
  const readingGist = structuredClone(withNotes)
  readingGist.groups.find((group) => group.family === 'reading').gist = '这是一篇关于城市养蜂的说明文。'
  const finalReadingGist = finalizePublicSearchMetadata({ authored: readingGist, ...binding })
  assert.equal(finalReadingGist.groups.find((group) => group.family === 'reading').gist, '这是一篇关于城市养蜂的说明文。')
  assert.deepEqual(validatePublicSearchMetadata({ sidecar: finalReadingGist, ...binding }), [])
}
const keywordCodes = (keywords) => {
  const value = structuredClone(finalWithNotes); value.groups[0].keywords = keywords
  return validatePublicSearchMetadata({ sidecar: value, ...binding }).filter((issue) => issue.code === 'PUBLIC_METADATA_KEYWORDS_INVALID')
}
assert.equal(keywordCodes(keywordWords.slice(0, 5)).length, 1, 'fewer than 6 keywords fail')
assert.equal(keywordCodes([...keywordWords, '蜂蜜', '城市生态', '花粉']).length, 1, 'more than 8 keywords fail')
assert.equal(keywordCodes([...keywordWords.slice(0, 5), 'beekeeping']).length, 1, 'English keywords fail')
assert.equal(keywordCodes([...keywordWords.slice(0, 5), '阅读理解']).length, 1, 'question-type words fail')
assert.equal(keywordCodes([...keywordWords.slice(0, 5), '蜜蜂、花粉']).length, 1, 'packed lists fail')
assert.equal(keywordCodes([...keywordWords.slice(0, 5), keywordWords[0]]).length, 1, 'duplicates fail')
{
  const value = structuredClone(finalWithNotes)
  value.groups[0].gist = 'short'
  assert.ok(validatePublicSearchMetadata({ sidecar: value, ...binding }).some((issue) => issue.code === 'PUBLIC_METADATA_GIST_INVALID'))
  value.groups[0].extra = true
  assert.ok(validatePublicSearchMetadata({ sidecar: value, ...binding }).some((issue) => issue.code === 'PUBLIC_METADATA_GROUP_SHAPE_INVALID'), 'unknown group fields still fail')
}

{
  // 题组大意 fallback in the publisher: lecture overview, then the metadata gist, never a placeholder title.
  const group = { title: '阅读 A' }; const paper = { title: '某卷' }
  const placeholderMeta = { summary: '阅读 A', displayTitleOverride: '阅读 A', tags: ['阅读理解'] }
  assert.equal(groupSummary({ groupMeta: placeholderMeta, overview: '', gist: '介绍城市养蜂的说明文。', group, paper }), '介绍城市养蜂的说明文。')
  assert.equal(groupSummary({ groupMeta: placeholderMeta, overview: '讲评概述', gist: '介绍城市养蜂的说明文。', group, paper }), '讲评概述')
  assert.equal(groupSummary({ groupMeta: {}, overview: '', gist: '介绍城市养蜂的说明文。', group, paper }), '介绍城市养蜂的说明文。')
  assert.equal(groupSummary({ groupMeta: { summary: '作者写的真摘要' }, overview: '', gist: '介绍城市养蜂的说明文。', group, paper }), '作者写的真摘要')
  assert.equal(groupSummary({ groupMeta: placeholderMeta, overview: '', gist: undefined, group, paper }), '阅读 A', 'no gist keeps the old result')
  assert.equal(groupSummary({ groupMeta: {}, overview: '', gist: undefined, group: {}, paper }), '某卷')
}
const metadataBytes = Buffer.from(`${JSON.stringify(final)}\n`)
const sourceDocument = materialization.documents.find((document) =>
  ['question_source', 'question_and_answers'].includes(document.role))
const compatibility = buildNck1CompatibilityPackage({
  config: {
    provenance: {
      paperName: 'Public metadata fixture', source: 'fixture', sourceType: '模拟题',
      year: 2026,
    },
  },
  manifest: {
    documents: [{
      documentId: sourceDocument.documentId,
      path: 'source.docx',
      sha256: sourceDocument.sha256,
    }],
  },
  materialization,
  publicSearchMetadataBytes: metadataBytes,
})
assert.equal(compatibility.publicSearchMetadataBytes, metadataBytes,
  'compatibility package preserves exact public search metadata bytes')

console.log('PASS public-search metadata complete-source preparation, authored/finalized roundtrip, strict schema and malformed-input boundaries')
