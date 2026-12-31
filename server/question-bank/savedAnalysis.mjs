// 读写已经存下的解析结果和话题标签。
import { randomUUID } from 'node:crypto'
import { clampConfidence, normalizeTopicLabelPayload } from '../../shared/topics/topicTaxonomy.mjs'
import { openDatabase } from '../user-data/bankDatabase.mjs'
import { optionalString, normalizeAnswerValue } from './payload.mjs'

function parseSavedJson(rawText) {
  try {
    return JSON.parse(String(rawText || '{}'))
  } catch {
    return null
  }
}

export function getSavedReadingParseResult(db, questionGroupId) {
  const row = db
    .prepare(
      `
      SELECT
        id,
        question_group_id,
        payload_json,
        provider,
        model,
        thinking_mode,
        request_id,
        created_at,
        updated_at
      FROM reading_parse_results
      WHERE question_group_id = ?
      `,
    )
    .get(questionGroupId)

  if (!row) return null

  const payload = parseSavedJson(row.payload_json)
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.questions) || payload.questions.length === 0) return null
  // S9: saved results never echo a key fragment back, even ones stored before the fix.
  const { keyFingerprint: _keyFingerprint, keyMask: _keyMask, ...normalizedPayload } = payload

  return {
    ...normalizedPayload,
    questionGroupId: row.question_group_id,
    provider: row.provider || payload.provider || 'deepseek',
    model: row.model || payload.model || '',
    requestId: row.request_id || payload.requestId || '',
    thinkingMode: Boolean(row.thinking_mode),
    savedAt: row.updated_at,
    savedResultId: row.id,
  }
}

export function getSavedReadingVerifyResult(db, questionGroupId) {
  const row = db
    .prepare(
      `
      SELECT
        question_group_id,
        verify_payload_json,
        updated_at
      FROM reading_parse_results
      WHERE question_group_id = ?
      `,
    )
    .get(questionGroupId)

  if (!row) return null

  const payload = parseSavedJson(row.verify_payload_json)
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.results)) return null
  // S9: saved results never echo a key fragment back, even ones stored before the fix.
  const { keyFingerprint: _keyFingerprint, keyMask: _keyMask, ...normalizedPayload } = payload

  return {
    ...normalizedPayload,
    questionGroupId: row.question_group_id,
    savedAt: row.updated_at,
  }
}

export function getSavedGrammarParseResult(db, questionGroupId) {
  const row = db
    .prepare('SELECT grammar_payload_json, updated_at FROM reading_parse_results WHERE question_group_id = ?')
    .get(questionGroupId)
  if (!row) return null
  const payload = parseSavedJson(row.grammar_payload_json)
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.questions) || payload.questions.length === 0) return null
  const { keyFingerprint: _keyFingerprint, keyMask: _keyMask, ...rest } = payload
  return {
    ...rest,
    savedAt: row.updated_at,
  }
}

export function getSavedClozeParseResult(db, questionGroupId) {
  const row = db
    .prepare('SELECT cloze_payload_json, updated_at FROM reading_parse_results WHERE question_group_id = ?')
    .get(questionGroupId)
  if (!row) return null
  const payload = parseSavedJson(row.cloze_payload_json)
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.questions) || payload.questions.length === 0) return null
  const { keyFingerprint: _keyFingerprint, keyMask: _keyMask, ...rest } = payload
  return {
    ...rest,
    savedAt: row.updated_at,
  }
}

export function getSavedSevenChoicesParseResult(db, questionGroupId) {
  const row = db
    .prepare('SELECT seven_choices_payload_json, updated_at FROM reading_parse_results WHERE question_group_id = ?')
    .get(questionGroupId)
  if (!row) return null
  const payload = parseSavedJson(row.seven_choices_payload_json)
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.questions) || payload.questions.length === 0) return null
  const { keyFingerprint: _keyFingerprint, keyMask: _keyMask, ...rest } = payload
  return {
    ...rest,
    savedAt: row.updated_at,
  }
}

export function getTopicLabelsForQuestionGroups(db, questionGroupIds) {
  const ids = Array.from(new Set((questionGroupIds || []).map((id) => optionalString(id)).filter(Boolean)))
  const labelsByGroupId = new Map(ids.map((id) => [id, []]))
  if (ids.length === 0) return labelsByGroupId

  const placeholders = ids.map(() => '?').join(', ')
  const rows = db
    .prepare(
      `
      SELECT
        id,
        question_group_id,
        label,
        theme,
        theme_group,
        subtopic,
        source,
        reason,
        confidence,
        created_at,
        updated_at
      FROM question_group_topic_labels
      WHERE question_group_id IN (${placeholders})
      ORDER BY theme, theme_group, subtopic, label
      `,
    )
    .all(...ids)

  const seenLabelsByGroupId = new Map(ids.map((id) => [id, new Set()]))
  rows.forEach((row) => {
    const labels = labelsByGroupId.get(row.question_group_id) || []
    const seenLabels = seenLabelsByGroupId.get(row.question_group_id) || new Set()
    const normalizedLabels = normalizeTopicLabelPayload([{
      label: row.label,
      theme: row.theme,
      themeGroup: row.theme_group,
      subtopic: row.subtopic,
      source: row.source,
      reason: row.reason,
      confidence: row.confidence,
    }])
    normalizedLabels.forEach((label, index) => {
      if (seenLabels.has(label.label)) return
      seenLabels.add(label.label)
      labels.push({
        ...label,
        id: index === 0 ? row.id : `${row.id}-${index + 1}`,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })
    })
    labelsByGroupId.set(row.question_group_id, labels)
    seenLabelsByGroupId.set(row.question_group_id, seenLabels)
  })

  return labelsByGroupId
}

export function getTopicLabelsForQuestionGroup(db, questionGroupId) {
  return getTopicLabelsForQuestionGroups(db, [questionGroupId]).get(questionGroupId) || []
}

export function replaceQuestionGroupTopicLabels(db, questionGroupId, labels) {
  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM question_group_topic_labels WHERE question_group_id = ?').run(questionGroupId)
    const insert = db.prepare(
      `
      INSERT INTO question_group_topic_labels (
        id,
        question_group_id,
        label,
        theme,
        theme_group,
        subtopic,
        source,
        reason,
        confidence,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
      `,
    )
    labels.forEach((label) => {
      insert.run(
        `qgtl-${randomUUID()}`,
        questionGroupId,
        label.label,
        label.theme,
        label.themeGroup,
        label.subtopic,
        label.source || 'ai',
        label.reason || '',
        clampConfidence(label.confidence),
      )
    })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function normalizeSevenChoicesParseQuestion(item) {
  if (!item || typeof item !== 'object') return null
  const questionNo = optionalString(item.questionNo)
  if (!questionNo) return null
  const answer = normalizeAnswerValue(item.answer)
  const optionText = optionalString(item.optionText || item.sentence || item.option)
  const optionTranslation = optionalString(item.optionTranslation || item.translation)
  const positionContext = optionalString(item.positionContext || item.context || item.locationContext)
  const analysis = optionalString(item.analysis || item.explanation)
  if (!answer && !optionText && !analysis) return null
  return {
    questionNo,
    answer,
    optionText,
    optionTranslation,
    positionContext,
    analysis,
  }
}

function normalizeClozeDistractor(item) {
  if (!item || typeof item !== 'object') return null
  const option = optionalString(item.option).toUpperCase()
  const text = optionalString(item.text)
  const reason = optionalString(item.reason)
  if (!option && !text && !reason) return null
  return { option, text, reason }
}

export function normalizeClozeParseQuestion(item) {
  if (!item || typeof item !== 'object') return null
  const questionNo = optionalString(item.questionNo)
  if (!questionNo) return null
  const answer = normalizeAnswerValue(item.answer)
  const answerText = optionalString(item.answerText)
  const answerMeaning = optionalString(item.answerMeaning)
  const analysis = optionalString(item.analysis)
  if (!answer && !answerText && !analysis) return null
  const distractorAnalysis = Array.isArray(item.distractorAnalysis)
    ? item.distractorAnalysis.map(normalizeClozeDistractor).filter(Boolean)
    : []
  return {
    questionNo,
    answer,
    answerText,
    answerMeaning,
    analysis,
    distractorAnalysis,
  }
}

export function saveClozeParseResult(questionGroupId, input) {
  const db = openDatabase({ readOnly: false })
  try {
    const payload = input?.clozeParseResult && typeof input.clozeParseResult === 'object'
      ? input.clozeParseResult
      : {}
    const questions = Array.isArray(payload?.questions)
      ? payload.questions.map((item) => normalizeClozeParseQuestion(item)).filter(Boolean)
      : []
    if (questions.length === 0) {
      throw new Error('AI 完形填空解析没有有效小题内容，无法保存。')
    }
    const normalizedPayload = {
      questionGroupId,
      title: optionalString(payload.title),
      questionCount: Number(payload.questionCount || questions.length),
      parsedCount: questions.length,
      answerLine: optionalString(payload.answerLine),
      storyTitle: optionalString(payload.storyTitle),
      storySummary: optionalString(payload.storySummary),
      condensedStory: optionalString(payload.condensedStory),
      questions,
      requestId: optionalString(payload.requestId),
      provider: optionalString(payload.provider) || 'deepseek',
      model: optionalString(payload.model),
      keySource: optionalString(payload.keySource),
      thinkingMode: payload.thinkingMode === true,
      totalLatencyMs: Number(payload.totalLatencyMs || 0) || undefined,
    }
    const json = JSON.stringify(normalizedPayload)
    const existing = db.prepare('SELECT id FROM reading_parse_results WHERE question_group_id = ?').get(questionGroupId)
    if (existing) {
      db.prepare('UPDATE reading_parse_results SET cloze_payload_json = ?, updated_at = datetime(\'now\') WHERE question_group_id = ?')
        .run(json, questionGroupId)
    } else {
      db.prepare('INSERT INTO reading_parse_results (id, question_group_id, cloze_payload_json, provider, model) VALUES (?, ?, ?, \'deepseek\', ?)')
        .run(`rpr-${randomUUID()}`, questionGroupId, json, normalizedPayload.model || '')
    }
    return {
      clozeParseResult: getSavedClozeParseResult(db, questionGroupId),
      questionGroupId,
    }
  } finally {
    db.close()
  }
}

export function saveGrammarParseResult(questionGroupId, input) {
  const db = openDatabase({ readOnly: false })
  try {
    const payload = input?.grammarParseResult && typeof input.grammarParseResult === 'object'
      ? input.grammarParseResult
      : {}
    const json = JSON.stringify(payload)
    const existing = db.prepare('SELECT id FROM reading_parse_results WHERE question_group_id = ?').get(questionGroupId)
    if (existing) {
      db.prepare('UPDATE reading_parse_results SET grammar_payload_json = ?, updated_at = datetime(\'now\') WHERE question_group_id = ?')
        .run(json, questionGroupId)
    } else {
      db.prepare('INSERT INTO reading_parse_results (id, question_group_id, grammar_payload_json, provider, model) VALUES (?, ?, ?, \'deepseek\', ?)')
        .run(`rpr-${randomUUID()}`, questionGroupId, json, payload.model || '')
    }
    return {
      grammarParseResult: getSavedGrammarParseResult(db, questionGroupId),
      questionGroupId,
    }
  } finally {
    db.close()
  }
}

export function saveSevenChoicesParseResult(questionGroupId, input) {
  const db = openDatabase({ readOnly: false })
  try {
    const payload = input?.sevenChoicesParseResult && typeof input.sevenChoicesParseResult === 'object'
      ? input.sevenChoicesParseResult
      : {}
    const questions = Array.isArray(payload?.questions)
      ? payload.questions.map((item) => normalizeSevenChoicesParseQuestion(item)).filter(Boolean)
      : []
    if (questions.length === 0) {
      throw new Error('AI 七选五解析没有有效小题内容，无法保存。')
    }
    const normalizedPayload = {
      questionGroupId,
      title: optionalString(payload.title),
      questionCount: Number(payload.questionCount || questions.length),
      parsedCount: questions.length,
      answerLine: optionalString(payload.answerLine),
      articleSummary: optionalString(payload.articleSummary),
      questions,
      requestId: optionalString(payload.requestId),
      provider: optionalString(payload.provider) || 'deepseek',
      model: optionalString(payload.model),
      keySource: optionalString(payload.keySource),
      thinkingMode: payload.thinkingMode === true,
      totalLatencyMs: Number(payload.totalLatencyMs || 0) || undefined,
    }
    const json = JSON.stringify(normalizedPayload)
    const existing = db.prepare('SELECT id FROM reading_parse_results WHERE question_group_id = ?').get(questionGroupId)
    if (existing) {
      db.prepare('UPDATE reading_parse_results SET seven_choices_payload_json = ?, updated_at = datetime(\'now\') WHERE question_group_id = ?')
        .run(json, questionGroupId)
    } else {
      db.prepare('INSERT INTO reading_parse_results (id, question_group_id, seven_choices_payload_json, provider, model) VALUES (?, ?, ?, \'deepseek\', ?)')
        .run(`rpr-${randomUUID()}`, questionGroupId, json, normalizedPayload.model || '')
    }
    return {
      sevenChoicesParseResult: getSavedSevenChoicesParseResult(db, questionGroupId),
      questionGroupId,
    }
  } finally {
    db.close()
  }
}
