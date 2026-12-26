// 模型配置、每日次数上限和四种题型的解析。
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { publicationNotFound, withBankPublicationSnapshot } from '../paper-canonical/visibility.mjs'
import { safeTruncate } from '../ai-providers/jsonExtraction.mjs'
import { createCompletionRunner } from '../ai-providers/completionRunner.mjs'
import { createDailyLimitCounter, resolveDailyLimit } from '../ai-providers/dailyLimitCounter.mjs'
import {
  createReadingDifficultyNormalizer, isEntityPurposeMentionStem,
} from '../reading-analysis/readingDifficultyNormalizer.mjs'
import {
  createSynonymDifficultyImplementation, loadSynonymDifficultyKnowledge, normalizeSynonymCardId,
  normalizeSynonymConfidence, normalizeSynonymBoolean, uniqueSynonymFlags,
  formatSynonymDifficultyKnowledgeForReadingPrompt,
} from './synonymDifficultyService.mjs'
import { createQuestionGroupParseImplementation } from './questionGroupParseService.mjs'
import { rootDir } from '../config.mjs'
import { openDatabase } from '../user-data/bankDatabase.mjs'
import {
  optionalString, normalizeAiDifficultyScore, cleanDraftText, normalizeAnswerValue, clamp01,
} from '../question-bank/payload.mjs'
import {
  getSavedReadingParseResult, getSavedReadingVerifyResult, normalizeSevenChoicesParseQuestion,
  normalizeClozeParseQuestion,
} from '../question-bank/savedAnalysis.mjs'
import { selectQuestionGroupCards } from '../question-bank/questionGroupCards.mjs'
import { getQuestionGroupDetail } from '../question-bank/questionGroupDetail.mjs'
import {
  DEEPSEEK_READING_PARSE_PROMPT, DEEPSEEK_GRAMMAR_PARSE_PROMPT, DEEPSEEK_CLOZE_PARSE_PROMPT,
  DEEPSEEK_SEVEN_CHOICES_PARSE_PROMPT,
} from './parsePrompts.mjs'

// Health check S9 (Owner 2026-12-09): the server never holds a model key. AI question
// search, AI verify and the server-key fallback are gone; the owner-only curation tools
// run only with a key the owner pastes in for that request. Never read DEEPSEEK_API_KEY.
export const DEEPSEEK_API_KEY = ''
// cut m0-5-ai-daily-limit: override hook so verify scripts can spawn the real server
// and point its DeepSeek out-station at a local mock HTTP server instead of the real
// DeepSeek endpoint (mirrors the existing LOCAL_QWEN_CHAT_API_URL env-override
// convention below). Production always uses the real URL — no env var is set outside tests.
const DEEPSEEK_API_URL = process.env.DEEPSEEK_API_URL || 'https://api.deepseek.com/chat/completions'
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4-flash'
const DEEPSEEK_HTTP_RETRY_COUNT = Number(process.env.DEEPSEEK_HTTP_RETRY_COUNT || 1)
const DEEPSEEK_HTTP_RETRY_DELAY_MS = Number(process.env.DEEPSEEK_HTTP_RETRY_DELAY_MS || 800)
const LOCAL_QWEN_CHAT_API_URL = process.env.LOCAL_QWEN_CHAT_API_URL || 'http://127.0.0.1:8791/v1/chat/completions'
const LOCAL_QWEN_CHAT_MODEL = process.env.LOCAL_QWEN_CHAT_MODEL || 'qwen3-8b-local'
const LOCAL_QWEN_CHAT_TIMEOUT_MS = Number(process.env.LOCAL_QWEN_CHAT_TIMEOUT_MS || 90000)
export const LOCAL_QWEN_PROVIDER = 'qwen-local'
const QUESTION_BANK_ENABLE_LOCAL_QWEN = process.env.QUESTION_BANK_ENABLE_LOCAL_QWEN === '1'
const SYNONYM_DIFFICULTY_KNOWLEDGE_PATH = path.join(
  rootDir,
  'knowledge',
  'synonym-difficulty',
  'synonym_difficulty_cards.v1.json',
)
const DEEPSEEK_MODEL_ALIASES = {
  'deepseek-v4-pro': 'deepseek-v4-pro',
  'deepseek-v4-flash': 'deepseek-v4-flash',
}

// cut m0-5-ai-daily-limit (C9): snapshot path is env-overridable so verify scripts can
// point it at a throwaway temp file (same hermeticity convention as QUESTION_BANK_DB /
// USER_DATA_DB above). Production always uses server/logs/ai-daily-usage.json.
const aiDailyUsageSnapshotPath =
  process.env.AI_DAILY_USAGE_SNAPSHOT_PATH || path.join(rootDir, 'server', 'logs', 'ai-daily-usage.json')
export const aiDailyLimitCounter = createDailyLimitCounter({
  limit: resolveDailyLimit(process.env.AI_DAILY_REQUEST_LIMIT),
  snapshotPath: aiDailyUsageSnapshotPath,
})

const completionRunner = createCompletionRunner({
  elapsedMs,
  DEEPSEEK_API_URL,
  DEFAULT_DEEPSEEK_MODEL,
  DEEPSEEK_HTTP_RETRY_COUNT,
  DEEPSEEK_HTTP_RETRY_DELAY_MS,
  DEEPSEEK_MODEL_ALIASES,
  LOCAL_QWEN_CHAT_API_URL,
  LOCAL_QWEN_CHAT_MODEL,
  LOCAL_QWEN_CHAT_TIMEOUT_MS,
  LOCAL_QWEN_PROVIDER,
  DEEPSEEK_API_KEY,
  dailyLimitCounter: aiDailyLimitCounter,
})
export const {
  normalizeDeepSeekModel,
  describeKeySource,
  callLocalQwenCompletion,
  callDeepSeekWithFallback,
} = completionRunner
const synonymDifficultyImplementation = createSynonymDifficultyImplementation({
  optionalString,
  clamp01,
  normalizeAnswerValue,
  isEntityPurposeMentionStem,
  callLocalQwenCompletion,
  getQuestionGroupDetail,
  elapsedMs,
  knowledgePath: SYNONYM_DIFFICULTY_KNOWLEDGE_PATH,
  LOCAL_QWEN_CHAT_MODEL,
  LOCAL_QWEN_PROVIDER,
  QUESTION_BANK_ENABLE_LOCAL_QWEN,
})
const { generateSynonymDifficultyByQuestionGroup: generateSynonymDifficultyByQuestionGroupImpl } =
  synonymDifficultyImplementation
// Hoisted forwarding wrapper: serverContext (defined at module top, before this factory call)
// references generateSynonymDifficultyByQuestionGroup via property shorthand, and the sibling
// question-group handlers it lists are all hoisted `async function` declarations. Keeping this a
// hoisted wrapper (delegating to the H5-K factory impl) preserves that shape and avoids a TDZ on
// the serverContext literal, while the heavy classifier logic now lives in the extracted module.
export async function generateSynonymDifficultyByQuestionGroup(questionGroupId, input = {}) {
  return generateSynonymDifficultyByQuestionGroupImpl(questionGroupId, input)
}

function normalizeSynonymMapping(item) {
  if (!item || typeof item !== 'object') return null
  const text = optionalString(item.text)
  const replacement = optionalString(item.replacement)
  if (!text && !replacement) return null
  return { text, replacement }
}

function objectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

// reading-difficulty domain normalizers (surfaceQuestion / synonymDifficulty / difficultyProfile)
// live in server/reading-analysis/readingDifficultyNormalizer.mjs (cut H5-J). The factory injects
// the helpers that still live here; the 3 public normalizers are consumed only by
// normalizeReadingParseQuestion below. All injected deps are hoisted function declarations.
const { normalizeReadingSurfaceQuestion, normalizeReadingSynonymDifficulty, normalizeReadingDifficultyProfile } =
  createReadingDifficultyNormalizer({
    optionalString,
    normalizeAnswerValue,
    cleanDraftText,
    objectValue,
    loadSynonymDifficultyKnowledge,
    normalizeSynonymCardId,
    normalizeSynonymConfidence,
    normalizeSynonymBoolean,
    uniqueSynonymFlags,
  })

function normalizeReadingParseQuestion(item, context = {}) {
  if (!item || typeof item !== 'object') return null

  const questionNo = optionalString(item.questionNo)
  if (!questionNo) return null

  const questionType = optionalString(item.questionType) || '阅读理解'
  const answer = normalizeAnswerValue(item.answer)
  const questionTranslation = optionalString(item.questionTranslation)
  const strategy = optionalString(item.strategy)
  const locationSentence = optionalString(item.locationSentence)
  const locationSentenceTranslation = optionalString(item.locationSentenceTranslation)
  const answerSentence = optionalString(item.answerSentence)
  const languageFeatures = optionalString(item.languageFeatures)
  const explanation = optionalString(item.explanation)
  if (!answer && !explanation) return null

  const surfaceQuestion = normalizeReadingSurfaceQuestion(item, context)
  const distractorAnalysis = Array.isArray(item.distractorAnalysis)
    ? item.distractorAnalysis
        .map((entry) =>
          entry && typeof entry === 'object'
            ? {
                option: optionalString(entry.option).toUpperCase(),
                type:
                  optionalString(entry.option).toUpperCase() === answer
                    ? '0'
                    : ['1', '2', '3'].includes(optionalString(entry.type))
                      ? optionalString(entry.type)
                      : '2',
                reason: optionalString(entry.reason),
              }
            : null,
        )
        .filter(Boolean)
    : []

  const synonymMappings = Array.isArray(item.synonymMappings)
    ? item.synonymMappings.map(normalizeSynonymMapping).filter(Boolean)
    : []
  const synonymDifficulty = normalizeReadingSynonymDifficulty(item.synonymDifficulty, {
    surfaceQuestion,
    originalQuestion: context.originalQuestion,
  })
  const difficultyProfile = normalizeReadingDifficultyProfile(item, { synonymDifficulty, surfaceQuestion })

  return {
    questionNo,
    questionType,
    surfaceQuestion,
    questionTranslation,
    strategy,
    locationSentence,
    locationSentenceTranslation,
    answerSentence,
    answer,
    explanation,
    distractorAnalysis,
    synonymMappings,
    synonymDifficulty,
    difficultyProfile,
    languageFeatures,
    confidence: 0.95,
  }
}

function normalizeReadingParseArticle(payload) {
  if (!payload || typeof payload !== 'object') return null
  const framework = optionalString(payload.framework)
  const summary = optionalString(payload.summary)
  const keyChunks = Array.isArray(payload.keyChunks)
    ? payload.keyChunks
        .map((item) => {
          if (!item || typeof item !== 'object') return null
          const chunk = optionalString(item.chunk)
          if (!chunk) return null
          return {
            chunk,
            pos: optionalString(item.pos),
            phonetic: optionalString(item.phonetic),
            reason: optionalString(item.reason),
          }
        })
        .filter(Boolean)
    : []
  if (!framework && !summary && keyChunks.length === 0) return null
  return {
    framework,
    summary,
    keyChunks,
  }
}

function normalizeSavedVerifyResult(questionGroupId, group, payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.results)) return null

  const allowedVerdicts = new Set(['correct', 'answer_wrong', 'explanation_wrong', 'both_wrong', 'uncertain', 'skipped'])
  const results = payload.results
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const questionNo = optionalString(item.questionNo)
      if (!questionNo) return null
      const rawVerdict = optionalString(item.verdict)
      return {
        questionId: optionalString(item.questionId),
        questionNo,
        verdict: allowedVerdicts.has(rawVerdict) ? rawVerdict : 'uncertain',
        reason: optionalString(item.reason),
        correctAnswer: optionalString(item.correctAnswer),
        apiCall: item.apiCall === true,
        apiLatencyMs: Number(item.apiLatencyMs || 0) || undefined,
      }
    })
    .filter(Boolean)

  if (results.length === 0) return null

  return {
    questionGroupId,
    title: optionalString(payload.title) || group.title || '',
    questionCount: Number(group.question_count || payload.questionCount || results.length),
    verifiedCount: results.filter((item) => item.verdict !== 'skipped').length,
    results,
    requestId: optionalString(payload.requestId),
    provider: optionalString(payload.provider) || 'deepseek',
    model: optionalString(payload.model),
    keySource: optionalString(payload.keySource),
    calledCount: Number(payload.calledCount || 0) || results.filter((item) => item.apiCall).length || undefined,
    thinkingMode: payload.thinkingMode === true,
    allApiCalled: payload.allApiCalled === true,
    totalLatencyMs: Number(payload.totalLatencyMs || 0) || undefined,
  }
}

function syncReadingAiDifficultyScores(db, questionGroupId, questions) {
  const rows = db
    .prepare(
      `
      SELECT id, question_no, display_order
      FROM questions
      WHERE group_id = ?
      ORDER BY display_order, question_no
      `,
    )
    .all(questionGroupId)
  if (!rows.length || !Array.isArray(questions) || !questions.length) return []

  const warnings = []
  const rowsByNo = new Map(rows.map((row) => [String(row.question_no || '').trim(), row]))
  const usedQuestionIds = new Set()
  const update = db.prepare(
    `
    UPDATE questions
    SET ai_difficulty_score = ?
    WHERE id = ?
    `,
  )

  questions.forEach((item, index) => {
    const score = normalizeAiDifficultyScore(item?.difficultyProfile?.finalScore)
    if (score === null) return

    const questionNo = String(item?.questionNo || '').trim()
    let row = questionNo ? rowsByNo.get(questionNo) : null
    if (!row && rows[index] && !usedQuestionIds.has(rows[index].id)) {
      row = rows[index]
    }
    if (!row || usedQuestionIds.has(row.id)) {
      warnings.push(`第 ${questionNo || index + 1} 题 AI 难度分无法匹配数据库小题，已跳过。`)
      return
    }

    usedQuestionIds.add(row.id)
    update.run(score, row.id)
  })

  return warnings
}

export function writeQuestionGroupResponse(questionGroupId, action) {
  const db = openDatabase({ readOnly: false })
  try {
    db.exec('BEGIN IMMEDIATE')
    const response = withBankPublicationSnapshot(db, snapshot => {
      if (snapshot?.reader.groupHidden(questionGroupId)) throw publicationNotFound()
      return action(db)
    })
    db.exec('COMMIT')
    return response
  } finally {
    try { if (db.isTransaction) db.exec('ROLLBACK') } finally { db.close() }
  }
}

export function saveReadingParseResult(questionGroupId, input) {
  const payload = input?.readingParseResult && typeof input.readingParseResult === 'object'
    ? input.readingParseResult
    : input
  const verifyPayload = input?.verifyResult && typeof input.verifyResult === 'object'
    ? input.verifyResult
    : null

  return writeQuestionGroupResponse(questionGroupId, db => {
    const group = db
      .prepare(
        `
        SELECT
          qg.id,
          qg.passage_id,
          qg.title,
          COUNT(q.id) AS question_count,
          GROUP_CONCAT(q.question_no) AS question_nos
        FROM question_groups qg
        LEFT JOIN questions q ON q.group_id = qg.id
        WHERE qg.id = ?
        GROUP BY qg.id
        `,
      )
      .get(questionGroupId)

    if (!group) {
      throw new Error('题组未找到，无法保存 AI 阅读解析。')
    }

    if (payload?.questionGroupId && String(payload.questionGroupId) !== String(questionGroupId)) {
      throw new Error('AI 阅读解析所属题组不一致，已停止保存。')
    }

    const originalQuestionByNo = new Map(
      db
        .prepare('SELECT question_no, stem FROM questions WHERE group_id = ?')
        .all(questionGroupId)
        .map((question) => [String(question.question_no || '').trim(), { stem: question.stem || '' }]),
    )
    const questions = Array.isArray(payload?.questions)
      ? payload.questions
          .map((item) =>
            normalizeReadingParseQuestion(item, {
              originalQuestion: originalQuestionByNo.get(optionalString(item?.questionNo)),
            }),
          )
          .filter(Boolean)
      : []

    if (questions.length === 0) {
      throw new Error('AI 阅读解析没有有效小题内容，无法保存。')
    }

    const questionNoList = String(group.question_nos || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    const parsedByNo = new Map(questions.map((item) => [String(item.questionNo), item]))
    const normalizedPayload = {
      questionGroupId,
      title: optionalString(payload?.title) || group.title || '',
      questionCount: Number(group.question_count || payload?.questionCount || questions.length),
      parsedCount: questions.length,
      matchedCount: questionNoList.filter((questionNo) => parsedByNo.has(questionNo)).length,
      unmatchedQuestionNos: questionNoList.filter((questionNo) => !parsedByNo.has(questionNo)),
      passageSummary:
        optionalString(payload?.passageSummary || payload?.passage_summary) ||
        optionalString(payload?.articleAnalysis?.summary),
      articleAnalysis: payload?.articleAnalysis ? normalizeReadingParseArticle(payload.articleAnalysis) : null,
      requestId: optionalString(payload?.requestId),
      provider: optionalString(payload?.provider) || 'deepseek',
      model: optionalString(payload?.model),
      keySource: optionalString(payload?.keySource),
      requestMs: Number(payload?.requestMs || 0) || undefined,
      thinkingMode: payload?.thinkingMode === true,
      totalLatencyMs: Number(payload?.totalLatencyMs || 0) || undefined,
      questions,
    }
    const normalizedVerifyPayload = normalizeSavedVerifyResult(questionGroupId, group, verifyPayload)
    const id = optionalString(input?.id) || optionalString(payload?.savedResultId) || randomUUID()

    db.prepare(
      `
      INSERT INTO reading_parse_results (
        id,
        question_group_id,
        payload_json,
        verify_payload_json,
        provider,
        model,
        thinking_mode,
        request_id,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
      ON CONFLICT(question_group_id) DO UPDATE SET
        payload_json = excluded.payload_json,
        verify_payload_json = excluded.verify_payload_json,
        provider = excluded.provider,
        model = excluded.model,
        thinking_mode = excluded.thinking_mode,
        request_id = excluded.request_id,
        updated_at = datetime('now')
      `,
    ).run(
      id,
      questionGroupId,
      JSON.stringify(normalizedPayload),
      JSON.stringify(normalizedVerifyPayload || {}),
      normalizedPayload.provider,
      normalizedPayload.model || '',
      normalizedPayload.thinkingMode ? 1 : 0,
      normalizedPayload.requestId || '',
    )

    if (normalizedPayload.passageSummary) {
      db.prepare('UPDATE passages SET summary = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
        safeTruncate(normalizedPayload.passageSummary, 240),
        group.passage_id,
      )
    }

    const difficultySyncWarnings = syncReadingAiDifficultyScores(db, questionGroupId, normalizedPayload.questions)
    const [questionGroup] = selectQuestionGroupCards(db, 'WHERE id = ?', [questionGroupId])

    return {
      readingParseResult: getSavedReadingParseResult(db, questionGroupId),
      verifyResult: getSavedReadingVerifyResult(db, questionGroupId),
      questionGroup: questionGroup || null,
      difficultySyncWarnings,
    }
  })
}

// S9: report only whether a key was supplied — never any part of it or its length,
// in responses or in logs.
function maskApiKey(apiKey) {
  return String(apiKey || '').trim() ? 'provided' : 'missing'
}

export function elapsedMs(startAt) {
  return Date.now() - startAt
}

// The 4 DeepSeek per-type parse owners (reading / cloze / grammar-fill / seven-choices) now live in
// ./ai-parse/questionGroupParseService.mjs (cut H5-L). The 4 frozen system prompts above
// (DEEPSEEK_*_PROMPT) stay defined HERE and are INJECTED into the factory under the SAME names, so the
// moved owner bodies are byte-identical to before the extraction. The factory must run after those
// const prompts are defined (above) and after the function declarations it injects are in scope.
const questionGroupParseImplementation = createQuestionGroupParseImplementation({
  callDeepSeekWithFallback,
  getQuestionGroupDetail,
  describeKeySource,
  normalizeDeepSeekModel,
  maskApiKey,
  elapsedMs,
  optionalString,
  formatSynonymDifficultyKnowledgeForReadingPrompt,
  normalizeReadingParseQuestion,
  normalizeReadingParseArticle,
  normalizeClozeParseQuestion,
  normalizeSevenChoicesParseQuestion,
  DEEPSEEK_API_KEY,
  DEEPSEEK_READING_PARSE_PROMPT,
  DEEPSEEK_GRAMMAR_PARSE_PROMPT,
  DEEPSEEK_CLOZE_PARSE_PROMPT,
  DEEPSEEK_SEVEN_CHOICES_PARSE_PROMPT,
})
const {
  parseReadingByQuestionGroup: parseReadingByQuestionGroupImpl,
  parseClozeByQuestionGroup: parseClozeByQuestionGroupImpl,
  parseGrammarByQuestionGroup: parseGrammarByQuestionGroupImpl,
  parseSevenChoicesByQuestionGroup: parseSevenChoicesByQuestionGroupImpl,
} = questionGroupParseImplementation
// Hoisted forwarding wrappers: the serverContext object literal (defined at module top, before this
// factory call) references these 4 owners via property shorthand. Keeping each a hoisted `async function`
// declaration (delegating to the H5-L factory impl, with the exact original signature + default)
// preserves the serverContext call site and avoids a TDZ on the serverContext literal.
export async function parseReadingByQuestionGroup(questionGroupId, apiKey, model, parseRequestId, thinkingMode = false) {
  return parseReadingByQuestionGroupImpl(questionGroupId, apiKey, model, parseRequestId, thinkingMode)
}
export async function parseClozeByQuestionGroup(questionGroupId, apiKey, model, parseRequestId, thinkingMode = false) {
  return parseClozeByQuestionGroupImpl(questionGroupId, apiKey, model, parseRequestId, thinkingMode)
}
export async function parseGrammarByQuestionGroup(questionGroupId, apiKey, model, parseRequestId, thinkingMode = false) {
  return parseGrammarByQuestionGroupImpl(questionGroupId, apiKey, model, parseRequestId, thinkingMode)
}
export async function parseSevenChoicesByQuestionGroup(questionGroupId, apiKey, model, parseRequestId, thinkingMode = false) {
  return parseSevenChoicesByQuestionGroupImpl(questionGroupId, apiKey, model, parseRequestId, thinkingMode)
}
