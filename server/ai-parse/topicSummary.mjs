// 话题标签和篇章简介。
import { randomUUID } from 'node:crypto'
import { safeTruncate } from '../ai-providers/jsonExtraction.mjs'
import { TOPIC_LABEL_TAXONOMY, normalizeTopicLabelPayload } from '../../shared/topics/topicTaxonomy.mjs'
import { openDatabase } from '../user-data/bankDatabase.mjs'
import { optionalString } from '../question-bank/payload.mjs'
import { getTopicLabelsForQuestionGroup, replaceQuestionGroupTopicLabels } from '../question-bank/savedAnalysis.mjs'
import { groupTypeLabels, selectQuestionGroupCards } from '../question-bank/questionGroupCards.mjs'
import { getQuestionGroupDetail } from '../question-bank/questionGroupDetail.mjs'
import { DEEPSEEK_TOPIC_LABEL_PROMPT, DEEPSEEK_PASSAGE_SUMMARY_PROMPT } from './parsePrompts.mjs'
import {
  DEEPSEEK_API_KEY, LOCAL_QWEN_PROVIDER, normalizeDeepSeekModel, describeKeySource, callDeepSeekWithFallback,
  writeQuestionGroupResponse, elapsedMs,
} from './questionGroupAi.mjs'

function formatQuestionGroupForTopicLabel(detail) {
  const questionText = (detail.questions || [])
    .slice(0, 8)
    .map((question) =>
      [
        `题号：${question.questionNo}`,
        question.stem ? `题干：${question.stem}` : '',
        question.answer ? `答案：${question.answer}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n')

  return [
    `题组类型：${groupTypeLabels[detail.groupType] || detail.groupType}`,
    `题组标题：${detail.title}`,
    `篇章标题：${detail.passage?.title || detail.passageTitle || ''}`,
    detail.summary ? `摘要：${detail.summary}` : '',
    detail.instruction ? `题组说明：${detail.instruction}` : '',
    `原文：\n${detail.passage?.materialText?.slice(0, 3600) || '（无完整原文）'}`,
    questionText ? `题目信息：\n${questionText}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

function formatQuestionGroupForSummary(detail) {
  const questionText = (detail.questions || [])
    .slice(0, 10)
    .map((question) =>
      [
        `题号：${question.questionNo}`,
        question.stem ? `题干：${question.stem}` : '',
        question.answer ? `答案：${question.answer}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n')

  return [
    `题组类型：${groupTypeLabels[detail.groupType] || detail.groupType}`,
    `题组标题：${detail.title}`,
    `篇章标题：${detail.passage?.title || detail.passageTitle || ''}`,
    detail.instruction ? `题组说明：${detail.instruction}` : '',
    `原文：\n${detail.passage?.materialText?.slice(0, 4200) || detail.summary || '（无完整原文）'}`,
    questionText ? `题目信息：\n${questionText}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

function normalizeSummaryPayload(payload) {
  if (!payload) return ''
  if (typeof payload === 'string') return safeTruncate(payload, 240)
  if (typeof payload !== 'object') return ''

  const candidates = [
    payload.summary,
    payload.articleSummary,
    payload.passageSummary,
    payload.introduction,
    payload.description,
    payload['篇章简介'],
    payload['摘要'],
  ]

  for (const candidate of candidates) {
    const summary = optionalString(candidate)
    if (summary) return safeTruncate(summary, 240)
  }

  return ''
}

async function callDeepSeekPassageSummary(context) {
  const result = await callDeepSeekWithFallback({
    apiKey: context.apiKey,
    model: context.model,
    provider: context.provider,
    messages: [
      {
        role: 'system',
        content: DEEPSEEK_PASSAGE_SUMMARY_PROMPT,
      },
      {
        role: 'user',
        content: `请为以下题组生成篇章简介。\n\n${formatQuestionGroupForSummary(context.detail)}`,
      },
    ],
    temperature: 0.2,
    maxTokens: context.thinkingMode ? 2048 : 1000,
    thinkingMode: context.provider === LOCAL_QWEN_PROVIDER ? false : context.thinkingMode,
  })

  return result.parsed
}

function saveQuestionGroupSummary(questionGroupId, summary) {
  return writeQuestionGroupResponse(questionGroupId, db => {
    const row = db
      .prepare(
        `
        SELECT qg.id, qg.passage_id
        FROM question_groups qg
        WHERE qg.id = ?
        `,
      )
      .get(questionGroupId)

    if (!row) {
      throw new Error('题组未找到。')
    }

    db.prepare('UPDATE passages SET summary = ?, updated_at = datetime(\'now\') WHERE id = ?').run(summary, row.passage_id)
    const [questionGroup] = selectQuestionGroupCards(db, 'WHERE id = ?', [questionGroupId])
    return questionGroup
  })
}

export async function generateQuestionGroupSummary(questionGroupId, apiKey, model, requestId, thinkingMode = false) {
  const resolvedRequestId = requestId || randomUUID()
  const startedAt = Date.now()
  const detail = getQuestionGroupDetail(questionGroupId)
  if (!detail) {
    throw new Error('题组未找到。')
  }

  const selectedModel = normalizeDeepSeekModel(model)
  const keySource = describeKeySource(apiKey)
  const key = String(apiKey || DEEPSEEK_API_KEY).trim()
  console.log(
    `AI summary trace=${resolvedRequestId} group=${questionGroupId} model=${selectedModel} provider=deepseek thinking=off`,
  )

  const parsed = await callDeepSeekPassageSummary({
    apiKey: key,
    model: selectedModel,
    provider: 'deepseek',
    detail,
    thinkingMode: false,
  })
  const summary = normalizeSummaryPayload(parsed)
  if (!summary) {
    throw new Error('DeepSeek 未返回有效篇章简介。')
  }

  const questionGroup = saveQuestionGroupSummary(questionGroupId, summary)
  return {
    questionGroupId,
    title: detail.title,
    summary,
    questionGroup,
    provider: 'deepseek',
    model: selectedModel,
    thinkingMode: false,
    keySource: keySource.source,
    requestId: resolvedRequestId,
    totalLatencyMs: elapsedMs(startedAt),
  }
}

export function buildTopicLabelMessages(detail) {
  const allowedLabels = TOPIC_LABEL_TAXONOMY.map((entry, index) => `${index + 1}. ${entry.label}`).join('\n')
  return [
    {
      role: 'system',
      content: `${DEEPSEEK_TOPIC_LABEL_PROMPT}\n\n可选标签清单：\n${allowedLabels}`,
    },
    {
      role: 'user',
      content: `请为以下题组/篇章推荐话题标签，并严格只从清单中选择。\n\n${formatQuestionGroupForTopicLabel(detail)}`,
    },
  ]
}

export function bindTopicLabelsToQuestionGroup(questionGroupId, input) {
  const db = openDatabase({ readOnly: false })
  try {
    const exists = db.prepare('SELECT id FROM question_groups WHERE id = ?').get(questionGroupId)
    if (!exists) {
      throw new Error('题组未找到。')
    }
    const topicLabels = normalizeTopicLabelPayload(input)
    if (topicLabels.length === 0) {
      throw new Error('没有可绑定的话题标签。')
    }
    replaceQuestionGroupTopicLabels(db, questionGroupId, topicLabels)
    return {
      questionGroupId,
      topicLabels: getTopicLabelsForQuestionGroup(db, questionGroupId),
    }
  } finally {
    db.close()
  }
}
