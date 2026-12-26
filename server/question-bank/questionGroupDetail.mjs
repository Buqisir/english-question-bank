// 题组详情：题组、小题和已存解析拼成一份。
import {
  boundPublicationPaths, createPublicationReader, requestPublicationReader, publicationNotFound,
  hasPublicationRequest,
} from '../paper-canonical/visibility.mjs'
import { readPublishedAnswerCorrections } from '../paper-import/sourceReferencePublication.mjs'
import { answerCorrectionsByQuestion, effectiveAnswer } from '../paper-import/answerCorrections.mjs'
import { canonicalConsumptionPrintPayload } from '../../scripts/import-pipeline/canonical-consumption-print-payload.mjs'
import { immutablePublicationSourceForConsumption } from '../paper-canonical/publication.mjs'
import { placeholders, sqliteBatches } from '../paper-canonical/sqliteBatches.mjs'
import { loadPublicationBoundSourceAssetRepresentation } from '../paper-canonical/sourceAssetRepresentation.mjs'
import { bankQuestionId } from '../paper-import/publisher.mjs'
import { paperAssetsDir } from '../config.mjs'
import {
  paperSurfaceAnalysisAvailability, getPaperSurfaceAnalysisAvailabilityByGroupId,
} from '../search/libraryStores.mjs'
import {
  OBJECTIVE_PRINT_GROUP_TYPES, normalizePaperAssetGroupType, paperAssetParagraphText, withQuestionGroupWorkset,
} from './printReady.mjs'
import {
  getSavedReadingParseResult, getSavedReadingVerifyResult, getSavedGrammarParseResult, getSavedClozeParseResult,
  getSavedSevenChoicesParseResult,
} from './savedAnalysis.mjs'
import {
  EMPTY_DRAFT_CONTEXT, buildPaperAssetQuestionGroupCard, projectQuestionGroupCards,
  attachCanonicalPaperAvailability,
} from './questionGroupCards.mjs'

export function buildQuestionDetailsFromPaperAsset(asset, group, dbQuestions) {
  const dbQuestionById = new Map(dbQuestions.map((question) => [question.id, question]))
  const answerById = asset?.answerKey?.answers && typeof asset.answerKey.answers === 'object'
    ? asset.answerKey.answers
    : {}
  const assetQuestions = asset?.content?.questions && typeof asset.content.questions === 'object'
    ? asset.content.questions
    : {}
  const sharedOptionBank = Array.isArray(group?.optionBank) ? group.optionBank : []
  const questionIds = Array.isArray(group?.questionIds) ? group.questionIds.map(String) : []
  const paperId = String(asset?.paper?.paperId || '')

  return questionIds.map((questionId, index) => {
    const assetQuestion = assetQuestions[questionId] || {}
    // ids stay canonical for Print identity checks; rows may be paper-scoped
    // (bankQuestionId) or legacy unscoped, and dbQuestions is this group only.
    const dbQuestion = dbQuestionById.get(bankQuestionId(paperId, questionId)) || dbQuestionById.get(questionId) || {}
    const answer = answerById[questionId] || {}
    const options = Array.isArray(assetQuestion.options) && assetQuestion.options.length > 0
      ? assetQuestion.options
      : sharedOptionBank

    return {
      id: questionId,
      questionNo: String(assetQuestion.questionNo ?? answer.questionNo ?? dbQuestion.question_no ?? index + 1),
      questionType: dbQuestion.question_type || '',
      stem: String(assetQuestion.stem ?? assetQuestion.blankId ?? dbQuestion.stem ?? '').trim(),
      answer: String(answer.answer ?? dbQuestion.answer ?? '').trim(),
      explanation: dbQuestion.explanation || '',
      difficulty: dbQuestion.difficulty || '',
      aiDifficultyScore: dbQuestion.ai_difficulty_score ?? null,
      teacherDifficulty: dbQuestion.teacher_difficulty ?? null,
      difficultyOverrideReason: dbQuestion.difficulty_override_reason || '',
      difficultyOverrideNote: dbQuestion.difficulty_override_note || '',
      difficultyTaggedAt: dbQuestion.difficulty_tagged_at || '',
      score: Number(answer.score ?? dbQuestion.score ?? 0),
      displayOrder: index + 1,
      note: dbQuestion.note || '',
      options: options.map((option, optionIndex) => ({
        id: `${questionId}-${String(option?.label || optionIndex + 1).toLowerCase()}`,
        label: String(option?.label || '').trim(),
        content: String(option?.text || option?.content || '').trim(),
        displayOrder: optionIndex + 1,
      })).filter((option) => option.label && option.content),
    }
  })
}

// writing-box-starters (owner 拍板 2026-07-16, Locked Decision 1): expose the
// group's own writing task (taskType + continuationStarters) as a read-only,
// additive `detail.writingTask` field — sourced from the asset's existing
// `content.writingTasks` map, no schema/DB change. Only attached when the
// group carries a `writingTaskId` AND that id resolves in the asset; every
// consumer keeps using optional chaining, so groups without a hit (e.g.
// non-writing groups, or an asset missing the task) are unaffected.
function applyPaperAssetToQuestionGroupDetail(baseDetail, asset, group, dbQuestions) {
  const materialText = paperAssetParagraphText(group)
  const groupType = normalizePaperAssetGroupType(group?.groupType) || baseDetail.groupType
  const writingTaskId = group?.writingTaskId
  const writingTask = writingTaskId ? asset?.content?.writingTasks?.[writingTaskId] : null
  return {
    ...baseDetail,
    paperId: String(asset?.paper?.paperId || '').trim() || null,
    groupType,
    passage: {
      ...baseDetail.passage,
      materialText: materialText || baseDetail.passage.materialText,
      title: String(group?.title || baseDetail.passage.title || '').trim(),
    },
    questions: buildQuestionDetailsFromPaperAsset(asset, group, dbQuestions),
    ...(writingTask
      ? { writingTask: { taskType: writingTask.taskType, continuationStarters: writingTask.continuationStarters } }
      : {}),
  }
}

// Paper-asset-only question-group detail: a group whose canonical asset lives in
// app/public/paper-assets/ but has no question_groups DB row. The listing path
// (selectQuestionGroupCards with no WHERE clause) injects such groups as browse
// cards; before this branch existed, GET /api/question-groups/:id returned 404
// for them because the PA-blind `WHERE id = ?` card lookup was empty and
// `findPaperAssetGroup` was only consulted AFTER the DB-backed baseDetail was
// built (unreachable when no DB row exists). This mirrors the listing's PA card
// for the detail's card fields (so draftPaperButtonState/printUnavailableReason
// stay in sync with the listing — "disabled" for un-promoted PA groups) and
// reuses applyPaperAssetToQuestionGroupDetail to source passage/questions/
// groupType/paperId/writingTask from the asset. DB-only fields(instruction/note/
// sourceDetail/parse-results) default to empty because the group has no bank row.
function buildPaperAssetOnlyQuestionGroupDetail(asset, group, {
  groupId = String(group?.groupId || ''), baseDir, analysis = null,
} = {}) {
  const card = buildPaperAssetQuestionGroupCard(
    asset,
    group,
    (analysis ?? getPaperSurfaceAnalysisAvailabilityByGroupId()).get(groupId),
    EMPTY_DRAFT_CONTEXT,
    { promoted: false, groupId, baseDir },
  )
  const baseDetail = {
    ...card,
    canEdit: false,
    instruction: '',
    note: '',
    sourceDetail: {
      id: null,
      publisher: String(asset?.paper?.source || '').trim(),
      originalUrl: '',
      fileRef: '',
      note: '',
    },
    passage: {
      id: null,
      title: card.passageTitle,
      materialText: '',
      summary: card.summary,
      theme: '',
      discourseType: '',
      wordCount: null,
      note: '',
    },
    questions: [],
    readingParseResult: null,
    readingVerifyResult: null,
    clozeParseResult: null,
    grammarParseResult: null,
    sevenChoicesParseResult: null,
  }
  return applyPaperAssetToQuestionGroupDetail(baseDetail, asset, group, [])
}

export function getOfflineQuestionGroupDetail(id) {
  if (hasPublicationRequest()) throw new Error('Offline group resolution cannot run in a request')
  return getQuestionGroupDetail(id)
}

export function getQuestionGroupDetail(id, boundSource = null) {
  return withQuestionGroupWorkset(null, (workset, db) => readQuestionGroupDetail(id, boundSource, workset, db))
}

function readQuestionGroupDetail(id, boundSource, workset, db) {
  if (boundSource) {
    const { paperId } = boundSource
    const { sealed, row } = boundPublicationPaths(paperAssetsDir, boundSource, requestPublicationReader() || createPublicationReader(db))
    workset.assertPublicationCoverage(paperId, row)
    const publicationSource = immutablePublicationSourceForConsumption(boundSource)
    if (!publicationSource) throw publicationNotFound()
    const representation = loadPublicationBoundSourceAssetRepresentation({
      versionDir: sealed.baseDir, publicationSource,
      allowMaterialization: true, sealedDocxOnly: true,
      label: 'Canonical teacher group source', reject(message) { throw new Error(message) },
    })
    let detail
    if (representation.kind === 'docx_source' || representation.kind === 'source_materialization') {
      detail = canonicalConsumptionPrintPayload(boundSource, paperId, new Map(Object.entries(publicationSource.answers))).details.get(id)
    } else {
      const asset = representation.asset
      const group = asset?.content?.groups?.[id]
      if (asset?.paper?.paperId !== paperId || !group) throw publicationNotFound()
      const analysis = hasPublicationRequest()
        ? paperSurfaceAnalysisAvailability.getForRepresentations([{ sourceAsset: asset, baseDir: sealed.baseDir }]) : null
      detail = buildPaperAssetOnlyQuestionGroupDetail(asset, group, { groupId: id, baseDir: sealed.baseDir, analysis })
    }
    if (!detail) throw publicationNotFound()
    const corrections = answerCorrectionsByQuestion(readPublishedAnswerCorrections({ db, consumption: boundSource }))
    for (const question of detail.questions) {
      question.answer = effectiveAnswer(corrections, question.id, Object.hasOwn(publicationSource.answers, question.id) ? publicationSource.answers[question.id] : '')
      if (OBJECTIVE_PRINT_GROUP_TYPES.has(detail.groupType) && !question.answer?.trim()) {
        throw new Error(`绑定版本缺少题目答案：${question.id}`)
      }
    }
    return detail
  }
  const detail = workset.sources([id]).get(id)
  if (workset.hidden(id)) return null
  const paperAssetMatch = workset.resolve([id]).get(id)
  if (paperAssetMatch?.identityConflict) return null
  if (!detail) {
    if (!paperAssetMatch) return null
    const analysis = hasPublicationRequest()
      ? paperSurfaceAnalysisAvailability.getForRepresentations([paperAssetMatch.evidence]) : null
    return attachCanonicalPaperAvailability(db, [
      buildPaperAssetOnlyQuestionGroupDetail(paperAssetMatch.asset, paperAssetMatch.group,
        { groupId: id, baseDir: paperAssetMatch.evidence.baseDir, analysis }),
    ], EMPTY_DRAFT_CONTEXT, false, paperAssetMatch.paperId, paperAssetMatch.evidence)[0]
  }
  const [card] = projectQuestionGroupCards(db, workset, workset.cardRows([id]), EMPTY_DRAFT_CONTEXT, { scoped: true })

  const questions = db
    .prepare(
      `
      SELECT
        id,
        question_no,
        question_type,
        stem,
        answer,
        explanation,
        difficulty,
        ai_difficulty_score,
        teacher_difficulty,
        difficulty_override_reason,
        difficulty_override_note,
        difficulty_tagged_at,
        score,
        display_order,
        note
      FROM questions
      WHERE group_id = ?
      ORDER BY display_order, question_no
      `,
    )
    .all(id)

  const optionsByQuestion = new Map()
  if (!paperAssetMatch) {
    for (const batch of sqliteBatches(questions.map(question => question.id), workset.batchSize)) {
      const options = db.prepare(`
        SELECT id, question_id, label, content, display_order
        FROM options WHERE question_id IN (${placeholders(batch)})
        ORDER BY display_order, label
      `).all(...batch)
      for (const option of options) {
        if (!optionsByQuestion.has(option.question_id)) optionsByQuestion.set(option.question_id, [])
        optionsByQuestion.get(option.question_id).push(option)
      }
    }
  }
  const readingParseResult = getSavedReadingParseResult(db, id)
  const readingVerifyResult = getSavedReadingVerifyResult(db, id)
  const grammarParseResult = getSavedGrammarParseResult(db, id)
  const clozeParseResult = getSavedClozeParseResult(db, id)
  const sevenChoicesParseResult = getSavedSevenChoicesParseResult(db, id)

  const baseDetail = {
    ...card,
    canEdit: true,
    instruction: detail.instruction,
    note: detail.group_note || '',
    sourceDetail: {
      id: detail.source_id,
      publisher: detail.publisher || '',
      originalUrl: detail.original_url || '',
      fileRef: detail.file_ref || '',
      note: detail.source_note || '',
    },
    passage: {
      id: detail.passage_id,
      title: card.passageTitle,
      materialText: detail.material_text || '',
      summary: card.summary,
      theme: detail.theme || '',
      discourseType: detail.discourse_type || '',
      wordCount: detail.word_count || null,
      note: detail.passage_note || '',
    },
    questions: paperAssetMatch ? [] : questions.map(question => rowToQuestionDetail(question, optionsByQuestion.get(question.id))),
    readingParseResult,
    readingVerifyResult,
    clozeParseResult,
    grammarParseResult,
    sevenChoicesParseResult,
  }
  if (paperAssetMatch) {
    return attachCanonicalPaperAvailability(db, [
      applyPaperAssetToQuestionGroupDetail(baseDetail, paperAssetMatch.asset, paperAssetMatch.group, questions),
    ], EMPTY_DRAFT_CONTEXT, false, paperAssetMatch.paperId, paperAssetMatch.evidence)[0]
  }
  return { ...baseDetail, canonicalPaperId: null, canonicalPublishedAt: null, paperUnavailableReason: '完整卷面尚未就绪' }
}

function rowToQuestionDetail(question, options = []) {
  return {
    id: question.id,
    questionNo: question.question_no,
    questionType: question.question_type,
    stem: question.stem,
    answer: question.answer,
    explanation: question.explanation,
    difficulty: question.difficulty,
    aiDifficultyScore: question.ai_difficulty_score ?? null,
    teacherDifficulty: question.teacher_difficulty ?? null,
    difficultyOverrideReason: question.difficulty_override_reason || '',
    difficultyOverrideNote: question.difficulty_override_note || '',
    difficultyTaggedAt: question.difficulty_tagged_at || '',
    score: question.score,
    displayOrder: question.display_order,
    note: question.note || '',
    options: options.map((option) => ({
      id: option.id,
      label: option.label,
      content: option.content,
      displayOrder: option.display_order,
    })),
  }
}

export function getQuestionDetailById(db, questionId) {
  const question = db
    .prepare(
      `
      SELECT
        id,
        question_no,
        question_type,
        stem,
        answer,
        explanation,
        difficulty,
        ai_difficulty_score,
        teacher_difficulty,
        difficulty_override_reason,
        difficulty_override_note,
        difficulty_tagged_at,
        score,
        display_order,
        note
      FROM questions
      WHERE id = ?
      `,
    )
    .get(questionId)
  if (!question) return null

  const options = db
    .prepare(
      `
      SELECT id, label, content, display_order
      FROM options
      WHERE question_id = ?
      ORDER BY display_order, label
      `,
    )
    .all(questionId)

  return rowToQuestionDetail(question, options)
}
