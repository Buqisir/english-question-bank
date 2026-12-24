import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import Ajv from 'ajv/dist/2020.js'

import {
  buildPaperImportAiPackageFiles,
  resolveFormatProfile,
} from '../paper-import-ai/packageBuilder.mjs'
import { validateReadingAnalysisShape } from '../paper-import-ai/analyzeReading.mjs'
import { validateSevenChoicesShape } from '../paper-import-ai/analyzeSevenChoices.mjs'
import { validateClozeShape } from '../paper-import-ai/analyzeCloze.mjs'
import {
  stampGrammarFillDerivedFields,
  validateGrammarFillShape,
} from '../paper-import-ai/analyzeGrammarFill.mjs'
import {
  validateNarrativeContinuationAnalysis,
} from '../paper-import-ai/analyzeNarrativeContinuation.mjs'
import { validateWritingAnalysisCandidate } from '../writing-analysis/writingAnalysisBackfillService.mjs'
import { validateApplicationAnalysisV4, validateApplicationModelAnswer } from '../paper-import-ai/applicationWritingWorkflow.mjs'
import { isApplicationReviewCardV2 } from '../../shared/writing/applicationReviewCard.mjs'
import { applicationAnalysisV4ShapeProblems } from '../../shared/writing/applicationAnalysisV4.mjs'
import {
  CONTINUATION_ANALYSIS_V3,
  continuationAnalysisV3ShapeProblems,
} from '../../shared/writing/continuationAnalysisV3.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { figureBlockParts } from '../../shared/paper-canonical/figureBlock.mjs'
import { effectiveParagraphJoins } from '../paper-import/paragraphJoinReview.mjs'
import {
  LEGACY_NCK1_ANALYSIS_PROFILE,
  LISTENING_ANALYSIS_FILE_NAME,
  LISTENING_ANALYSIS_PROFILE,
  LISTENING_STAGED_ANALYSIS_FILE_NAME,
  validateListeningAnalysis,
  validateListeningAnalysisInput,
} from '../paper-import-ai/analyzeListening.mjs'

const readingSchema = JSON.parse(readFileSync(path.join(
  import.meta.dirname,
  '../../schemas/paper-import/reading-choice-analysis-v1.schema.json',
), 'utf8'))
const writingSchema = JSON.parse(readFileSync(path.join(
  import.meta.dirname,
  '../../schemas/paper-import/writing-analysis-v1.schema.json',
), 'utf8'))
const ajv = new Ajv({ allErrors: true, strict: false })
const validateReadingSchema = ajv.compile(readingSchema)
const validateWritingSchema = ajv.compile(writingSchema)

export const NCK1_STAGED_ANALYSIS_FILES = Object.freeze([
  { key: 'reading-a', path: 'analysis-reading-a.json', role: 'analysis_reading_a' },
  { key: 'reading-b', path: 'analysis-reading-b.json', role: 'analysis_reading_b' },
  { key: 'reading-c', path: 'analysis-reading-c.json', role: 'analysis_reading_c' },
  { key: 'reading-d', path: 'analysis-reading-d.json', role: 'analysis_reading_d' },
  { key: 'seven', path: 'analysis-seven.json', role: 'analysis_seven_choices' },
  { key: 'cloze', path: 'analysis-cloze.json', role: 'analysis_cloze' },
  { key: 'grammar', path: 'analysis-grammar.json', role: 'analysis_grammar_fill' },
  { key: 'application', path: 'analysis-application.json', role: 'analysis_application' },
  { key: 'continuation', path: 'analysis-continuation.json', role: 'analysis_continuation' },
])

export const NCK1_ANALYSIS_SIDECAR_FILES = Object.freeze([
  'reading-choice-analysis-v1.json',
  'seven-choices-analysis-v1.json',
  'cloze-analysis-v1.json',
  'grammar-fill-analysis-v1.json',
  'writing-analysis-v1.json',
  LISTENING_ANALYSIS_FILE_NAME,
])

export const NCK1_LISTENING_STAGED_ANALYSIS = Object.freeze({
  key: 'listening-unit',
  path: LISTENING_STAGED_ANALYSIS_FILE_NAME,
  role: 'analysis_listening',
})

function fail(message, code = 'NCK1_ANALYSIS_INVALID') {
  const error = new Error(message)
  error.code = code
  throw error
}

function formatSchemaErrors(errors = []) {
  return errors.map((error) => {
    const property = error.params?.additionalProperty
      ? ` (${error.params.additionalProperty})`
      : ''
    return `${error.instancePath || '/'}: ${error.message || 'invalid'}${property}`
  }).join('; ')
}

function readAnalysis(rootDir, descriptor) {
  const filePath = path.join(rootDir, descriptor.path)
  if (!existsSync(filePath)) {
    fail(`Missing required staged analysis: ${descriptor.path}`, 'NCK1_ANALYSIS_INCOMPLETE')
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    fail(`Staged analysis is not valid JSON: ${descriptor.path}`)
  }
}

function optionsObject(options = []) {
  return Object.fromEntries(options.map(({ label, text, figure }) => [label, figure ? (text ?? '') : text]))
}

export function nck1AnalysisParagraphText(inlines, questionNoByBlankId, family) {
  let text = ''
  for (const [index, inline] of inlines.entries()) {
    if (inline.kind === 'text') {
      text += inline.text
      continue
    }
    const marker = `__${questionNoByBlankId.get(inline.blankId)}__`
    if (family !== 'grammar-fill') {
      text += marker
      continue
    }
    const next = inlines[index + 1]
    const prefix = /[\p{L}\p{N}_]$/u.test(text) ? ' ' : ''
    const suffix = next?.kind === 'text' && /^(?:[\p{L}\p{N}_]|\()/u.test(next.text) ? ' ' : ''
    text += `${prefix}${marker}${suffix}`
  }
  return text
}

// One join list for Canonical and analysis (ADR-0031): the materialization's own
// joins plus the reviewed overlay, as loadNck1ReviewSource resolves them.
function joinedAnalysisGroup(group, source, paragraphJoins, candidate) {
  const joins = paragraphJoins?.filter(join => join.groupId === group.groupId)
  if (!joins?.length) return group
  const canonical = candidate.interpretation.groups.find(item => item.groupId === group.groupId)
  if (!canonical) fail(`Canonical analysis source is missing group ${group.groupId}`)
  const blocks = new Map(canonical.content.blocks.map(block => [block.nodeId, block]))
  const numbers = new Map(source.questions.map(question => [question.blankId, question.canonicalNumber]))
  const paragraphs = new Map(group.paragraphs.map(paragraph => [paragraph.id, paragraph]))
  for (const { fragments, origin } of joins) {
    const [left, ...rest] = fragments
    const paragraph = paragraphs.get(left.blockId)
    const joined = blocks.get(left.blockId)
    const refs = canonical.sourceSpanRefsByTarget[`content_node:${left.blockId}`]
    // Material joins carry one observation per half; reviewed joins keep
    // whatever source refs the halves had and need none.
    if (!paragraph || rest.some(({ blockId }) => !paragraphs.has(blockId) || blocks.has(blockId))
      || joined?.kind !== 'paragraph' || (origin !== 'review' && refs?.length !== fragments.length)) {
      fail(`Analysis paragraphs cannot resolve the Canonical join for ${left.blockId}`)
    }
    paragraphs.set(left.blockId, {
      ...paragraph,
      text: nck1AnalysisParagraphText(joined.inlines, numbers, source.family),
      sourceFragments: fragments.map(({ blockId, source }, index) => ({
        blockId, source, ...(origin === 'review' ? {} : { sourceSpanRef: refs[index] }),
      })),
    })
    for (const { blockId } of rest) paragraphs.delete(blockId)
  }
  return { ...group, paragraphs: [...paragraphs.values()] }
}

/** Every picture a materialization group shows, in its blocks and in its options. */
export function groupPictureIds(source) {
  const ids = new Set()
  JSON.stringify(source, (key, value) => { if (key === 'mediaId' && typeof value === 'string') ids.add(value); return value })
  return [...ids]
}

export function buildNck1AnalysisGroup(paperAsset, materializationGroup, order, media = [], canonical = null) {
  // canonical: { candidate, paragraphJoins } (or a legacy { materialization } whose own joins are the list).
  const group = paperAsset.content.groups[materializationGroup.groupId]
  if (!group) fail(`Paper projection is missing group ${materializationGroup.groupId}`)
  const sourceOptions = new Map(materializationGroup.questions.map(({ questionId, options }) => [questionId, options]))
  const analysisGroup = {
    groupId: materializationGroup.groupId,
    title: materializationGroup.slotId,
    order,
    ...(materializationGroup.blocks.some(block => block.kind === 'figure'
      && media.some(item => item.mediaId === block.mediaId && (item.textRegions || item.figureBlock))) ? {
      figures: materializationGroup.blocks.filter(block => block.kind === 'figure')
        .flatMap(block => {
          const item = media.find(item => item.mediaId === block.mediaId && (item.textRegions || item.figureBlock))
          return item ? [{ figureId: block.blockId, mediaId: item.mediaId, ...(item.figureBlock
            ? { figureParts: figureBlockParts(item.figureBlock) } : { textRegions: structuredClone(item.textRegions) }) }] : []
        }),
    } : {}),
    paragraphs: (group.passage?.paragraphs || []).map((paragraph) => ({
      id: paragraph.paragraphId,
      ...(materializationGroup.family === 'seven-choices' && paragraph.role ? { role: paragraph.role } : {}),
      text: paragraph.text,
    })),
    questions: (group.questionIds || []).map((questionId) => {
      const question = paperAsset.content.questions[questionId]
      const answer = paperAsset.answerKey.answers[questionId]
      if (!question || !answer?.answer) {
        fail(`Objective Question does not close against an authoritative answer: ${questionId}`)
      }
      // The compatibility asset keeps option text only. Read figure refs from materialization.
      const options = sourceOptions.get(questionId) ?? question.options
      const optionFigures = Object.fromEntries((options || []).filter(({ figure }) => figure)
        .map(({ label, figure }) => [label, figure.mediaId]))
      return {
        id: questionId,
        stem: ['reading'].includes(materializationGroup.family)
          ? question.stem
          : String(question.questionNo),
        options: optionsObject(options),
        ...(Object.keys(optionFigures).length ? { optionFigures } : {}),
        answerKey: answer.answer,
        blankId: question.blankId,
        prompt: question.blankId
          ? paperAsset.content.blanks?.[question.blankId]?.prompt || null
          : null,
      }
    }),
    blankIds: group.blankIds || [],
    optionBank: group.optionBank || [],
    continuationStarters: materializationGroup.writingTask?.starters || [],
    applicationGiven: materializationGroup.writingTask?.givenSkeleton || null,
  }
  return canonical
    ? joinedAnalysisGroup(analysisGroup, materializationGroup,
      canonical.paragraphJoins ?? effectiveParagraphJoins(canonical.materialization), canonical.candidate)
    : analysisGroup
}

function exactKeys(value, expected, label) {
  const actual = Object.keys(value || {}).sort()
  const sortedExpected = [...expected].sort()
  if (JSON.stringify(actual) !== JSON.stringify(sortedExpected)) {
    fail(`${label} closure mismatch: expected ${sortedExpected.join(', ')}, got ${actual.join(', ')}`)
  }
}

function assertBlankIdClosure(analysis, group, collectionName) {
  exactKeys(analysis[collectionName], group.questions.map(({ id }) => id), `${group.groupId} ${collectionName}`)
  for (const question of group.questions) {
    const item = analysis[collectionName][question.id]
    if (item.blankId !== question.blankId) {
      fail(`${question.id} analysis blankId does not match the paper`)
    }
  }
}

function assertAnswerClosure(analysis, group, collectionName, answerAt) {
  for (const question of group.questions) {
    if (!String(answerAt(analysis[collectionName][question.id]) || '').trim()) {
      fail(`${question.id} analysis answer does not close against the authoritative answer`)
    }
  }
}

function assertSourceVersion(analysis, expected, label) {
  if (Number(analysis.sourceAssetVersion) !== Number(expected)) {
    fail(`${label} sourceAssetVersion does not match the Review Candidate`)
  }
}

function assertReadingOptionClosure(analysis, group) {
  for (const question of group.questions) {
    const expectedLabels = Object.keys(question.options).sort()
    const items = analysis.questions[question.id]?.optionAnalysis || []
    const actualLabels = items.map(({ label }) => label).sort()
    if (
      items.length !== expectedLabels.length
      || new Set(actualLabels).size !== actualLabels.length
      || JSON.stringify(actualLabels) !== JSON.stringify(expectedLabels)
    ) {
      fail(`${question.id} reading analysis options do not close against the paper`)
    }
    const correct = items.filter(({ status }) => status === 'correct')
    if (correct.length !== 1 || correct[0].label !== question.answerKey) {
      fail(`${question.id} reading analysis conflicts with the authoritative answer`)
    }
  }
}

function assertAnswerAgreement(analysis, group, collectionName, answerAt) {
  for (const question of group.questions) {
    const supplied = String(answerAt(analysis[collectionName][question.id]) || '').trim()
    if (supplied !== question.answerKey) {
      fail(`${question.id} analysis answer conflicts with the authoritative answer`)
    }
  }
}

export function projectNck1StagedWritingAnalysis(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('Staged writing analysis is missing or not an object')
  }
  if (raw.taskType === 'application') {
    if (raw.highlightExpressions !== undefined) {
      fail('New-paper application analysis must not include retired highlightExpressions')
    }
    if (raw.applicationAnalysis !== undefined) {
      exactKeys(raw, [
        'taskType', 'modelAnswer', 'applicationAnalysis',
        ...(raw.officialModelAnswer === undefined ? [] : ['officialModelAnswer']),
      ], 'application staged analysis')
      const problems = applicationAnalysisV4ShapeProblems(raw.applicationAnalysis)
      if (problems.length > 0) fail(`New-paper application analysis V4 is malformed: ${problems.join('; ')}`)
      if (raw.modelAnswer !== raw.applicationAnalysis.standard.essay) {
        fail('New-paper application analysis V4 modelAnswer must equal the standard essay')
      }
      return {
        taskType: 'application',
        modelAnswer: raw.modelAnswer,
        applicationAnalysis: structuredClone(raw.applicationAnalysis),
        ...(typeof raw.officialModelAnswer === 'string' && raw.officialModelAnswer.trim()
          ? { officialModelAnswer: raw.officialModelAnswer }
          : {}),
      }
    }
    exactKeys(raw, [
      'taskType', 'reviewCard',
      ...(raw.modelAnswer === undefined ? [] : ['modelAnswer']),
      ...(raw.officialModelAnswer === undefined ? [] : ['officialModelAnswer']),
    ], 'application staged analysis')
    if (!isApplicationReviewCardV2(raw.reviewCard)) {
      fail('New-paper application analysis requires application-review-card-v2 or application-analysis-v4')
    }
    return {
      taskType: 'application',
      ...(raw.modelAnswer === undefined ? {} : { modelAnswer: raw.modelAnswer }),
      reviewCard: structuredClone(raw.reviewCard),
      ...(typeof raw.officialModelAnswer === 'string' && raw.officialModelAnswer.trim()
        ? { officialModelAnswer: raw.officialModelAnswer }
        : {}),
    }
  }
  if (raw.taskType === 'continuation') {
    exactKeys(raw, [
      'taskType', 'continuationAnalysis',
      ...(raw.modelAnswer === undefined ? [] : ['modelAnswer']),
      ...(raw.officialModelAnswer === undefined ? [] : ['officialModelAnswer']),
    ], 'continuation staged analysis')
    if (!raw.continuationAnalysis || typeof raw.continuationAnalysis !== 'object') {
      fail('New-paper continuation analysis must use continuationAnalysis')
    }
    // New generation emits only V3 (continuation-writing-v3 spec D2, D4). V2
    // stays accepted so packages already produced with it can be re-projected
    // in the revision flow (spec D7).
    if (raw.continuationAnalysis.schemaVersion === CONTINUATION_ANALYSIS_V3) {
      const problems = continuationAnalysisV3ShapeProblems(raw.continuationAnalysis)
      if (problems.length > 0) fail(`New-paper continuation analysis V3 is malformed: ${problems.join('; ')}`)
      if (raw.modelAnswer !== raw.continuationAnalysis.standard.essay) {
        fail('New-paper continuation analysis V3 modelAnswer must equal the standard essay')
      }
    } else if (raw.continuationAnalysis.schemaVersion !== 'continuation-analysis-v2') {
      fail('New-paper continuation analysis must use continuation-analysis-v2 or continuation-analysis-v3')
    }
    if (raw.continuationDesign !== undefined || raw.highlightExpressions !== undefined) {
      fail('New-paper continuation analysis must not mix historical fields')
    }
    return {
      taskType: 'continuation',
      ...(raw.modelAnswer === undefined ? {} : { modelAnswer: raw.modelAnswer }),
      ...(typeof raw.officialModelAnswer === 'string' && raw.officialModelAnswer.trim()
        ? { officialModelAnswer: raw.officialModelAnswer }
        : {}),
      continuationAnalysis: structuredClone(raw.continuationAnalysis),
    }
  }
  fail(`Unsupported staged writing taskType: ${raw.taskType}`)
}

function writingTask(paperAsset, groupId) {
  const group = paperAsset.content.groups[groupId]
  const task = paperAsset.content.writingTasks?.[group?.writingTaskId]
  if (!group || !task) fail(`Writing Task is missing for ${groupId}`)
  return task
}

function parsedSidecar(files, fileName) {
  const file = files.find((candidate) => candidate?.fileName === fileName)
  if (!file?.buffer) fail(`Deterministic analysis projection did not produce ${fileName}`)
  return JSON.parse(file.buffer.toString('utf8'))
}

// A lecture may carry the essay as the paper prints it (printedOfficialEssays). The caller derives
// that text from the sealed source files; one that carries nothing keeps the Materialization field,
// so revisions sealed before BUB-655 project to the same bytes.
function withOfficialModelAnswer(analysis, materializationGroup, printedEssay) {
  const sourceAnswer = materializationGroup.writingTask?.officialModelAnswer
  const stagedAnswer = analysis.officialModelAnswer
  if (sourceAnswer === null) {
    // An essay put back later stands in the sealed references alone; the lecture may quote exactly that.
    if (stagedAnswer !== undefined && stagedAnswer !== printedEssay) {
      fail(`${materializationGroup.groupId} staged officialModelAnswer has no source authority`)
    }
    return analysis
  }
  if (typeof sourceAnswer !== 'string' || !sourceAnswer.trim()) {
    fail(`${materializationGroup.groupId} source officialModelAnswer is malformed`)
  }
  if (stagedAnswer !== undefined && stagedAnswer !== sourceAnswer && stagedAnswer !== printedEssay) {
    fail(`${materializationGroup.groupId} staged officialModelAnswer does not match the source Materialization or its printed essays`)
  }
  return { ...analysis, officialModelAnswer: stagedAnswer ?? sourceAnswer }
}

// Local, single-shard acceptance using the same validators and closure checks
// as the full projection. Never mutate the worker's raw result or source.
export function validateNck1StagedAnalysis(request, raw) {
  const key = request.group
  if (request.sourceGroup?.groupKey !== key) fail('Request groupKey mismatch')
  const material = request.sourceGroup.material
  const authority = request.authoritativeAnswers
  if (!authority || typeof authority !== 'object' || Array.isArray(authority)) {
    fail('Request authoritativeAnswers must be an object')
  }
  const analysis = structuredClone(raw)
  if (key === 'listening-unit') {
    const questions = material.materials.flatMap((segment) => segment.questions)
    if (!questions.length) fail('Listening unit must contain questions')
    exactKeys(authority, questions.map(({ questionId }) => questionId), 'listening authority')
    for (const question of questions) {
      if (authority[question.questionId] !== question.officialAnswer) fail('Listening source and authority disagree')
    }
    return validateListeningAnalysisInput(analysis, material)
  }
  if (!NCK1_STAGED_ANALYSIS_FILES.some((item) => item.key === key)) fail(`Unsupported staged group: ${key}`)
  const { paper, group } = material
  if (!paper?.paperId || !Number.isInteger(paper.sourceAssetVersion) || paper.sourceAssetVersion < 1 || !group?.groupId) {
    fail('Request requires paper identity, sourceAssetVersion and groupId')
  }
  if (key === 'application' || key === 'continuation') {
    const { writingTask } = material
    if (writingTask?.taskType !== key || writingTask.groupId !== group.groupId || analysis.taskType !== key) {
      fail('Writing task identity mismatch')
    }
    exactKeys(authority, ['officialModelAnswer'], 'writing authority')
    if (authority.officialModelAnswer !== (writingTask.officialModelAnswer ?? null)) {
      fail('Writing source and authority disagree')
    }
    const writing = withOfficialModelAnswer(projectNck1StagedWritingAnalysis(analysis), {
      groupId: group.groupId, writingTask: { officialModelAnswer: authority.officialModelAnswer },
    })
    const envelope = { schemaVersion: 'writing-analysis-v1', paperId: paper.paperId,
      groups: { [group.groupId]: { writing } } }
    if (!validateWritingSchema(envelope)) fail(`Writing analysis schema invalid: ${formatSchemaErrors(validateWritingSchema.errors)}`)
    validateWritingAnalysisCandidate(writing)
    if (key === 'continuation') validateNarrativeContinuationAnalysis(writing.continuationAnalysis, { writingTask })
    else if (writing.applicationAnalysis !== undefined) validateApplicationAnalysisV4({ analysis: writing.applicationAnalysis, writingTask, groupPassage: group })
    else if (writing.modelAnswer !== undefined) validateApplicationModelAnswer({ modelAnswer: writing.modelAnswer, writingTask, groupPassage: group })
    return { ok: true, warnings: [] }
  }
  const answers = Object.values(authority)
  exactKeys(Object.fromEntries(answers.map((answer) => [answer.questionId, true])),
    group.questions.map(({ id }) => id), 'objective authority')
  if (!group.questions.length || answers.length !== group.questions.length) fail('Objective authority must identify each question exactly once')
  for (const question of group.questions) {
    if (answers.find((answer) => answer.questionId === question.id)?.answer !== question.answerKey) {
      fail('Objective source and authority disagree')
    }
  }
  exactKeys(analysis.groups, [group.groupId], 'analysis groups')
  assertSourceVersion(analysis, paper.sourceAssetVersion, group.groupId)
  const options = { paper, group, requireFullTranslation: true,
    requireSelectedLongSentences: true, requireTeachingContent: true }
  if (key.startsWith('reading-')) {
    if (!validateReadingSchema(analysis)) fail(`Reading analysis schema invalid: ${formatSchemaErrors(validateReadingSchema.errors)}`)
    validateReadingAnalysisShape(analysis, { ...options, requireAnswerEvidence: true,
      pictureIds: (request.pictures ?? []).map(({ mediaId }) => mediaId) })
    assertReadingOptionClosure(analysis, group)
  } else {
    if (key === 'grammar') stampGrammarFillDerivedFields(analysis)
    const validator = { seven: validateSevenChoicesShape, cloze: validateClozeShape, grammar: validateGrammarFillShape }[key]
    validator(analysis, key === 'grammar' ? { ...options, requireReasonRoleAgreement: true } : options)
    const collection = key === 'seven' ? 'questions' : 'blanks'
    const answerAt = key === 'seven' ? (item) => item.optionFit?.correctOptionLabel
      : key === 'cloze' ? (item) => item.correctFit?.optionLabel : (item) => item.answer
    assertBlankIdClosure(analysis, group, collection)
    assertAnswerClosure(analysis, group, collection, answerAt)
    // Grammar's validator above owns its frozen alternative/normalization rules.
    // Exact label equality remains required for multiple-choice groups.
    if (key !== 'grammar') assertAnswerAgreement(analysis, group, collection, answerAt)
  }
  return { ok: true, warnings: [] }
}

export function buildNck1AnalysisProjection({
  rootDir,
  materialization,
  paragraphJoins = effectiveParagraphJoins(materialization),
  paperAsset,
  candidate,
  sourceAssetVersion = 1,
  required = true,
  allowPartialAnalyses = false,
  analysisProfile = LEGACY_NCK1_ANALYSIS_PROFILE,
  requireTeachingContent = false,
  sealed = false,
  getSentenceAlignment,
  officialEssays = {},
}) {
  if (![LEGACY_NCK1_ANALYSIS_PROFILE, LISTENING_ANALYSIS_PROFILE].includes(analysisProfile)) {
    fail(`Unknown NCK1 analysis profile: ${analysisProfile}`)
  }
  const readingSources = materialization.groups.filter(({ family }) => family === 'reading')
    .sort((a, b) => a.slotId.localeCompare(b.slotId))
  const stagedFiles = NCK1_STAGED_ANALYSIS_FILES.filter(({ key }) =>
    !key.startsWith('reading-') || readingSources.some(({ slotId }) => slotId === key.replace('-', '.')))
  const eligibleFiles = sealed || !allowPartialAnalyses ? stagedFiles : NCK1_STAGED_ANALYSIS_FILES
  const present = eligibleFiles.filter(({ path: relativePath }) =>
    existsSync(path.join(rootDir, relativePath)))
  const presentKeys = new Set(present.map(({ key }) => key))
  const groupsBySlot = new Map(materialization.groups.map((group) => [group.slotId, group]))
  const hasReading = present.some(({ key }) => key.startsWith('reading-'))
  const writingKeys = ['application', 'continuation']
  const hasWriting = writingKeys.some(key => presentKeys.has(key))
  const listeningPresent = existsSync(path.join(rootDir, NCK1_LISTENING_STAGED_ANALYSIS.path))
  if (!present.length && !required && !listeningPresent
    && analysisProfile !== LISTENING_ANALYSIS_PROFILE) return null
  const requireAll = !allowPartialAnalyses || (required && !present.length && !listeningPresent)
  const missing = stagedFiles.filter(({ key }) => !presentKeys.has(key) && (
    requireAll || (!sealed && (
      (hasReading && key.startsWith('reading-')) ||
      (hasWriting && writingKeys.includes(key) && groupsBySlot.has(`writing.${key}`))
    ))
  )).map(({ path: relativePath }) => relativePath)
  if (missing.length) {
    fail(`Incomplete staged analyses; missing: ${missing.join(', ')}`, 'NCK1_ANALYSIS_INCOMPLETE')
  }

  const raw = Object.fromEntries(present.map((descriptor) => [
    descriptor.key,
    readAnalysis(rootDir, descriptor),
  ]))
  if (analysisProfile === LISTENING_ANALYSIS_PROFILE && !listeningPresent) {
    fail(
      `Analysis profile ${LISTENING_ANALYSIS_PROFILE} requires ${NCK1_LISTENING_STAGED_ANALYSIS.path}`,
      'NCK1_ANALYSIS_INCOMPLETE',
    )
  }
  if (listeningPresent) {
    raw[NCK1_LISTENING_STAGED_ANALYSIS.key] = readAnalysis(
      rootDir,
      NCK1_LISTENING_STAGED_ANALYSIS,
    )
    validateListeningAnalysis(raw[NCK1_LISTENING_STAGED_ANALYSIS.key], {
      materialization,
      sourceAssetVersion,
      sealed,
      getSentenceAlignment,
    })
  }
  const questionIds = materialization.groups.flatMap(({ groupId }) =>
    paperAsset.content.groups[groupId]?.questionIds || [])
  if (!questionIds.length || questionIds.some(id => !String(paperAsset.answerKey?.answers?.[id]?.answer || '').trim())) {
    fail('Analysis projection requires all authoritative objective answers')
  }

  const getGroup = (slotId, order) => {
    const group = groupsBySlot.get(slotId)
    if (!group) fail(`Materialization is missing ${slotId}`)
    return buildNck1AnalysisGroup(paperAsset, group, order, materialization.media)
  }
  const readingGroups = readingSources.map(({ slotId }, index) => getGroup(slotId, index + 1))
  const seven = getGroup('seven-choices', 5)
  const cloze = getGroup('cloze', 6)
  const grammar = getGroup('grammar-fill', 7)
  const application = groupsBySlot.has('writing.application') ? getGroup('writing.application', 8) : null
  const continuation = groupsBySlot.has('writing.continuation') ? getGroup('writing.continuation', 9) : null
  const paper = {
    paperId: materialization.paperId,
    sourceFilename: 'nck1-source-materialization-v1.json',
    sourceHash: '',
    sourceAssetVersion,
  }
  const joinedPassages = new Map()
  const validatePassage = (analysis, legacyGroup, validate) => {
    const hasTeachingContent = analysis.groups[legacyGroup.groupId]?.teachingContent !== undefined
    const options = { paper, requireFullTranslation: true, requireSelectedLongSentences: true,
      requireTeachingContent: requireTeachingContent || hasTeachingContent }
    const source = groupsBySlot.get(legacyGroup.title)
    const group = candidate ? joinedAnalysisGroup(legacyGroup, source, paragraphJoins, candidate) : legacyGroup
    if (group === legacyGroup) return validate(analysis, { ...options, group })

    // Sidecars without an annex predate joined requests. When both paragraph
    // layouts validate, retain the original paragraph boundaries for export.
    const [preferred, fallback] = hasTeachingContent ? [group, legacyGroup] : [legacyGroup, group]
    let validated = preferred
    try {
      validate(analysis, { ...options, group: preferred })
    } catch (error) {
      try {
        validate(analysis, { ...options, group: fallback })
        validated = fallback
      } catch {
        throw error
      }
    }
    if (validated === group) joinedPassages.set(group.groupId, group.paragraphs)
  }

  const readingKey = index => readingSources[index].slotId.replace('.', '-')
  const analyzedReadings = readingGroups.filter((_, index) => Object.hasOwn(raw, readingKey(index)))
  if (present.filter(({ key }) => key.startsWith('reading-')).length !== analyzedReadings.length) {
    fail('Staged reading analysis has no matching Materialization group')
  }
  for (const [index, group] of readingGroups.entries()) {
    const analysis = raw[readingKey(index)]
    if (!Object.hasOwn(raw, readingKey(index))) continue
    if (!validateReadingSchema(analysis)) {
      fail(`Reading analysis schema invalid: ${formatSchemaErrors(validateReadingSchema.errors)}`)
    }
    exactKeys(analysis.groups, [group.groupId], `${group.groupId} analysis groups`)
    const pictureIds = groupPictureIds(readingSources[index])
    validatePassage(analysis, group, (value, options) => validateReadingAnalysisShape(value, { ...options, pictureIds }))
    assertSourceVersion(analysis, sourceAssetVersion, group.groupId)
    assertReadingOptionClosure(analysis, group)
  }
  for (const [key, group, validator, collection, answerAt] of [
    ['seven', seven, validateSevenChoicesShape, 'questions', item => item.optionFit?.correctOptionLabel],
    ['cloze', cloze, validateClozeShape, 'blanks', item => item.correctFit?.optionLabel],
    ['grammar', grammar, validateGrammarFillShape, 'blanks', item => item.answer],
  ]) {
    if (!Object.hasOwn(raw, key)) continue
    const analysis = raw[key]
    exactKeys(analysis?.groups, [group.groupId], `${group.groupId} analysis groups`)
    if (key === 'grammar') stampGrammarFillDerivedFields(analysis)
    validatePassage(analysis, group, validator)
    assertSourceVersion(analysis, sourceAssetVersion, group.groupId)
    assertBlankIdClosure(analysis, group, collection)
    assertAnswerClosure(analysis, group, collection, answerAt)
    // Grammar's validator already checks membership in the official alternatives.
    if (key !== 'grammar') assertAnswerAgreement(analysis, group, collection, answerAt)
  }

  const writingGroups = {}
  for (const [key, group] of [['application', application], ['continuation', continuation]]) {
    if (!Object.hasOwn(raw, key)) continue
    if (!group || raw[key]?.taskType !== key) fail(`Writing task identity mismatch: ${key}`)
    const writing = withOfficialModelAnswer(projectNck1StagedWritingAnalysis(raw[key]),
      groupsBySlot.get(`writing.${key}`), officialEssays[group.groupId])
    validateWritingAnalysisCandidate(writing)
    if (key === 'continuation') validateNarrativeContinuationAnalysis(writing.continuationAnalysis, {
      writingTask: writingTask(paperAsset, group.groupId),
    })
    writingGroups[group.groupId] = { writing }
  }

  const { requireWritingFamilies } = resolveFormatProfile(cloze, readingGroups)
  const files = buildPaperImportAiPackageFiles({
    parseResult: { paper, readingGroups },
    analysesByGroupId: Object.fromEntries(readingGroups.map((group, index) => [
      group.groupId,
      raw[readingSources[index].slotId.replace('.', '-')],
    ])),
    sevenChoicesGroup: seven,
    sevenChoicesAnalysis: structuredClone(raw.seven),
    clozeGroup: cloze,
    clozeAnalysis: structuredClone(raw.cloze),
    grammarFillGroup: grammar,
    grammarFillAnalysis: structuredClone(raw.grammar),
    ...(requireWritingFamilies && { applicationGroup: application, continuationGroup: continuation }),
    sourceDocx: null,
    allowPartialAnalyses: true,
  })
  const sidecars = {
    ...(analyzedReadings.length
      ? { 'reading-choice-analysis-v1.json': parsedSidecar(files, 'reading-choice-analysis-v1.json') } : {}),
    ...(raw.seven ? { 'seven-choices-analysis-v1.json': parsedSidecar(files, 'seven-choices-analysis-v1.json') } : {}),
    ...(raw.cloze ? { 'cloze-analysis-v1.json': parsedSidecar(files, 'cloze-analysis-v1.json') } : {}),
    ...(raw.grammar ? { 'grammar-fill-analysis-v1.json': parsedSidecar(files, 'grammar-fill-analysis-v1.json') } : {}),
    ...(Object.keys(writingGroups).length ? { 'writing-analysis-v1.json': {
      schemaVersion: 'writing-analysis-v1',
      paperId: materialization.paperId,
      groups: writingGroups,
    } } : {}),
    ...(raw[NCK1_LISTENING_STAGED_ANALYSIS.key]
      ? { [LISTENING_ANALYSIS_FILE_NAME]: structuredClone(raw[NCK1_LISTENING_STAGED_ANALYSIS.key]) }
      : {}),
  }
  for (const fileName of NCK1_ANALYSIS_SIDECAR_FILES.slice(0, 4)) {
    if (sidecars[fileName]) sidecars[fileName].sourceAssetVersion = sourceAssetVersion
  }
  if (sidecars['writing-analysis-v1.json'] && !validateWritingSchema(sidecars['writing-analysis-v1.json'])) {
    fail(`Writing analysis schema invalid: ${formatSchemaErrors(validateWritingSchema.errors)}`)
  }

  if (hasReading) {
    const expectedReadingIds = (sealed ? analyzedReadings : readingGroups)
      .flatMap((group) => group.questions.map(({ id }) => id))
    exactKeys(sidecars['reading-choice-analysis-v1.json']?.questions, expectedReadingIds, 'reading questions')
  }

  return {
    inputs: raw,
    sidecars,
    joinedPassages,
    digest: digestJson(sidecars),
  }
}
