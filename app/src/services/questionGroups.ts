import type {
  CreatePaperSetInput,
  CreateQuestionGroupInput,
  PaperSetDetail,
  PaperSetSummary,
  PrintExportInput,
  PrintExportResult,
  QuestionGroupCard,
  QuestionGroupDetail,
  UpdateQuestionGroupInput,
} from '../domain/questionBank'

import { apiErrorFromResponse, apiFetch, apiPath, decodeHeaderValue, errorMessageFromResponse as readErrorMessage } from './httpClient.ts'
import { FROZEN_PAPER_PDF_PRODUCTS, type FrozenPaperPdfEdition } from '../../../shared/paperPdfProducts.mjs'

type QuestionGroupsResponse = {
  questionGroups: QuestionGroupCard[]
}

export async function fetchQuestionGroups() {
  const response = await apiFetch(apiPath('/api/question-groups'))

  if (!response.ok) {
    // 首页「题库没连上」后面那句由 errorCopy 按状态换成中文（走查第四节第 7 条）。
    throw await apiErrorFromResponse(response)
  }

  const data = (await response.json()) as QuestionGroupsResponse
  return data.questionGroups
}

type QuestionGroupDetailResponse = {
  questionGroup: QuestionGroupDetail
}

export async function fetchQuestionGroupDetail(id: string) {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(id)}`))

  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }

  const data = (await response.json()) as QuestionGroupDetailResponse
  return data.questionGroup
}

type PaperSetDetailResponse = {
  paperSet: PaperSetDetail
}

export async function fetchPaperSetDetail(id: string) {
  const response = await apiFetch(apiPath(`/api/paper-sets/${encodeURIComponent(id)}`))

  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }

  const data = (await response.json()) as PaperSetDetailResponse
  return data.paperSet
}

type CreateQuestionGroupResponse = {
  questionGroup: QuestionGroupCard
}

export async function createQuestionGroup(input: CreateQuestionGroupInput) {
  const response = await apiFetch(apiPath('/api/question-groups'), {
    body: JSON.stringify(input),
    headers: {
      'content-type': 'application/json',
    },
    method: 'POST',
  })

  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }

  const data = (await response.json()) as CreateQuestionGroupResponse
  return data.questionGroup
}

export async function updateQuestionGroup(id: string, input: UpdateQuestionGroupInput) {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(id)}`), {
    body: JSON.stringify(input),
    headers: {
      'content-type': 'application/json',
    },
    method: 'PUT',
  })

  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }

  const data = (await response.json()) as CreateQuestionGroupResponse
  return data.questionGroup
}

export async function deleteQuestionGroup(id: string) {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(id)}`), {
    method: 'DELETE',
  })

  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
}

type CreatePaperSetResponse = {
  paperSet: PaperSetSummary
}

export async function savePaperSet(input: CreatePaperSetInput) {
  const response = await apiFetch(apiPath('/api/paper-sets'), {
    body: JSON.stringify(input),
    headers: {
      'content-type': 'application/json',
    },
    method: 'POST',
  })

  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }

  const data = (await response.json()) as CreatePaperSetResponse
  return data.paperSet
}

export async function updatePaperSet(id: string, input: CreatePaperSetInput) {
  const response = await apiFetch(apiPath(`/api/paper-sets/${encodeURIComponent(id)}`), {
    body: JSON.stringify(input),
    headers: {
      'content-type': 'application/json',
    },
    method: 'PUT',
  })

  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }

  const data = (await response.json()) as CreatePaperSetResponse
  return data.paperSet
}

export async function parseGrammarGroup(questionGroupId: string, apiKey: string, model: string, thinkingMode = false): Promise<import('../domain/questionBank').GrammarParseQuestionGroupResult> {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(questionGroupId)}/grammar-parse`), {
    body: JSON.stringify({ apiKey, model, thinkingMode, requestId: crypto.randomUUID?.() || '' }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as import('../domain/questionBank').GrammarParseQuestionGroupResult
}

export async function parseClozeGroup(questionGroupId: string, apiKey: string, model: string, thinkingMode = false): Promise<import('../domain/questionBank').ClozeParseQuestionGroupResult> {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(questionGroupId)}/cloze-parse`), {
    body: JSON.stringify({ apiKey, model, thinkingMode, requestId: crypto.randomUUID?.() || '' }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as import('../domain/questionBank').ClozeParseQuestionGroupResult
}

export async function parseSevenChoicesGroup(questionGroupId: string, apiKey: string, model: string, thinkingMode = false): Promise<import('../domain/questionBank').SevenChoicesParseQuestionGroupResult> {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(questionGroupId)}/seven-choices-parse`), {
    body: JSON.stringify({ apiKey, model, thinkingMode, requestId: crypto.randomUUID?.() || '' }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as import('../domain/questionBank').SevenChoicesParseQuestionGroupResult
}

export async function saveClozeParseResultRequest(questionGroupId: string, clozeParseResult: import('../domain/questionBank').ClozeParseQuestionGroupResult): Promise<{ clozeParseResult: import('../domain/questionBank').ClozeParseQuestionGroupResult }> {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(questionGroupId)}/cloze-parse`), {
    body: JSON.stringify({ clozeParseResult }),
    headers: { 'content-type': 'application/json' },
    method: 'PUT',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as { clozeParseResult: import('../domain/questionBank').ClozeParseQuestionGroupResult }
}

export async function saveSevenChoicesParseResultRequest(questionGroupId: string, sevenChoicesParseResult: import('../domain/questionBank').SevenChoicesParseQuestionGroupResult): Promise<{ sevenChoicesParseResult: import('../domain/questionBank').SevenChoicesParseQuestionGroupResult }> {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(questionGroupId)}/seven-choices-parse`), {
    body: JSON.stringify({ sevenChoicesParseResult }),
    headers: { 'content-type': 'application/json' },
    method: 'PUT',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as { sevenChoicesParseResult: import('../domain/questionBank').SevenChoicesParseQuestionGroupResult }
}

export async function saveGrammarParseResultRequest(questionGroupId: string, grammarParseResult: import('../domain/questionBank').GrammarParseQuestionGroupResult): Promise<{ grammarParseResult: import('../domain/questionBank').GrammarParseQuestionGroupResult }> {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(questionGroupId)}/grammar-parse`), {
    body: JSON.stringify({ grammarParseResult }),
    headers: { 'content-type': 'application/json' },
    method: 'PUT',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as { grammarParseResult: import('../domain/questionBank').GrammarParseQuestionGroupResult }
}

export async function saveReadingParseResult(
  questionGroupId: string,
  readingParseResult: import('../domain/questionBank').ReadingParseQuestionGroupResult,
  verifyResult: import('../domain/questionBank').VerifyQuestionGroupResult | null,
): Promise<{
  readingParseResult: import('../domain/questionBank').ReadingParseQuestionGroupResult
  verifyResult: import('../domain/questionBank').VerifyQuestionGroupResult | null
  questionGroup?: import('../domain/questionBank').QuestionGroupCard | null
  difficultySyncWarnings?: string[]
}> {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(questionGroupId)}/reading-parse`), {
    body: JSON.stringify({ readingParseResult, verifyResult }),
    headers: { 'content-type': 'application/json' },
    method: 'PUT',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as {
    readingParseResult: import('../domain/questionBank').ReadingParseQuestionGroupResult
    verifyResult: import('../domain/questionBank').VerifyQuestionGroupResult | null
    questionGroup?: import('../domain/questionBank').QuestionGroupCard | null
    difficultySyncWarnings?: string[]
  }
}

export async function parseReadingQuestionGroup(
  questionGroupId: string,
  apiKey: string,
  model: string,
  thinkingMode = false,
): Promise<import('../domain/questionBank').ReadingParseQuestionGroupResult> {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(questionGroupId)}/reading-parse`), {
    body: JSON.stringify({ apiKey, model, thinkingMode, requestId: crypto.randomUUID?.() || '' }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as import('../domain/questionBank').ReadingParseQuestionGroupResult
}

export type GenerateQuestionGroupSummaryResult = {
  questionGroupId: string
  title: string
  summary: string
  questionGroup: QuestionGroupCard
  provider?: string
  model?: string
  thinkingMode?: boolean
  keySource?: string
  keyFingerprint?: string
  keyMask?: string
  requestId?: string
  totalLatencyMs?: number
  pipeline?: string
  fallbackUsed?: boolean
}

export async function generateQuestionGroupSummary(
  questionGroupId: string,
  apiKey: string,
  model: string,
  thinkingMode = false,
): Promise<GenerateQuestionGroupSummaryResult> {
  const response = await apiFetch(apiPath(`/api/question-groups/${encodeURIComponent(questionGroupId)}/summary`), {
    body: JSON.stringify({ apiKey, model, thinkingMode, requestId: crypto.randomUUID?.() || '' }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as GenerateQuestionGroupSummaryResult
}

export function paperProductPdfUrl(paperId: string, edition: FrozenPaperPdfEdition, publicationDigest: string) {
  return apiPath(`/api/exports/papers/${encodeURIComponent(paperId)}/pdf?edition=${edition}&publicationDigest=${encodeURIComponent(publicationDigest)}`)
}

export async function exportPaperProductPdf(paperId: string, edition: FrozenPaperPdfEdition, publicationDigest: string): Promise<PrintExportResult> {
  const response = await apiFetch(paperProductPdfUrl(paperId, edition, publicationDigest))
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return {
    blob: await response.blob(),
    fileName: decodeHeaderValue(response.headers.get('x-file-name')) || `英语试题-${FROZEN_PAPER_PDF_PRODUCTS[edition]}.pdf`,
  }
}

/** 练习用答题卡（2026-12-10）：按这份卷的题号、选项数和写作题现排的 A4 答题卡，不含答案。 */
export function paperAnswerSheetUrl(paperId: string, sourceAssetVersion?: number | null, listening: 'with' | 'without' | 'auto' = 'auto', color: 'ink' | 'red' = 'ink') {
  const params = new URLSearchParams({ paperId })
  if (sourceAssetVersion) params.set('version', `v${sourceAssetVersion}`)
  if (listening !== 'auto') params.set('listening', listening)
  if (color !== 'ink') params.set('color', color)
  return apiPath(`/api/paper-browse/answer-sheet?${params}`)
}

export async function exportPaperAnswerSheet(paperId: string, sourceAssetVersion?: number | null, listening: 'with' | 'without' | 'auto' = 'auto', color: 'ink' | 'red' = 'ink'): Promise<PrintExportResult> {
  const response = await apiFetch(paperAnswerSheetUrl(paperId, sourceAssetVersion, listening, color))
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return {
    blob: await response.blob(),
    fileName: decodeHeaderValue(response.headers.get('x-file-name')) || '英语答题卡.pdf',
  }
}

export async function exportPrintHtml(input: PrintExportInput): Promise<PrintExportResult> {
  const response = await apiFetch(apiPath('/api/exports/print-html'), {
    body: JSON.stringify(input),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return {
    blob: await response.blob(),
    fileName: decodeHeaderValue(response.headers.get('x-file-name')) || `${input.title}-精排.html`,
  }
}

/**
 * Map a print-pdf failure (status + message) to a friendly Chinese error string.
 * Pure function for use by exportPrintPdf and verification scripts.
 *
 * Precedence:
 *   1. 503 (renderer unavailable or busy) — most specific.
 *   2. 404 / "not found" — route missing (likely stale backend process).
 *   3. Other 5xx — generic wrapper.
 */
export function mapPrintPdfError(status: number, rawMessage: string): string {
  if (status === 503) {
    return '精排 PDF 渲染器暂时不可用，请稍后再试'
  }
  if (status === 404 || /not\s*found/i.test(rawMessage)) {
    return '后端未加载精排 PDF 路由，请重启题库 API 服务（旧进程可能还在监听）'
  }
  return `精排 PDF 生成失败：${rawMessage}`
}

export async function exportPrintPdf(input: PrintExportInput): Promise<PrintExportResult> {
  // 断网时 apiFetch 抛 status 0 的 ApiError，由 errorCopy 说成「暂时没连上，稍后再试」。
  const response = await apiFetch(apiPath('/api/exports/print-pdf'), {
    body: JSON.stringify(input),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    const rawMessage = await readErrorMessage(response, `导出精排 PDF 失败：${response.status}`)
    throw new Error(mapPrintPdfError(response.status, rawMessage))
  }
  return {
    blob: await response.blob(),
    fileName: decodeHeaderValue(response.headers.get('x-file-name')) || `${input.title}-精排.pdf`,
  }
}
