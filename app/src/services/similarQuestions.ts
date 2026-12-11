import type { SimilarPassagesResponse, SimilarQuestionsResponse } from '../domain/questionBank'
import { apiErrorFromResponse, apiFetch, apiPath } from './httpClient.ts'

/**
 * similar-rail (E2) — thin fetch wrapper around
 * `POST /api/similar-questions` (server/search/similarQuestions.mjs, E1,
 * plan-frozen contract). Convention mirrors draftPapers.ts: plain fetch +
 * cookie auth (same login-gated session as every other API route), no
 * client-side caching/dedup — the plan's "请求纪律" requires the request to
 * fire only on the explicit CTA click, never a prefetch.
 */
export async function fetchSimilarQuestions(
  seedQuestionId: string,
  limit?: number,
  signal?: AbortSignal,
): Promise<SimilarQuestionsResponse> {
  const response = await apiFetch(apiPath('/api/similar-questions'), {
    body: JSON.stringify({
      seeds: [{ questionId: seedQuestionId }],
      ...(limit != null ? { limit } : {}),
    }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal,
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as SimilarQuestionsResponse
}

/**
 * similar-passages-entry (E6) — thin fetch wrapper around
 * `POST /api/similar-passages` (server/search/similarQuestions.mjs, E5,
 * plan-frozen contract). Same shape/discipline as fetchSimilarQuestions
 * above: no caching/dedup, fires only on explicit user action (CTA click /
 * panel expand).
 */
export async function fetchSimilarPassages(
  groupId: string,
  limit?: number,
  signal?: AbortSignal,
  /** 「换一批」：已经给老师看过的题组，服务器不再返回（只对向量引擎生效）。 */
  exclude?: string[],
): Promise<SimilarPassagesResponse> {
  const response = await apiFetch(apiPath('/api/similar-passages'), {
    body: JSON.stringify({
      groupId,
      ...(limit != null ? { limit } : {}),
      ...(exclude?.length ? { exclude } : {}),
    }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal,
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as SimilarPassagesResponse
}

export type SimilarPassageFeedback = {
  event: 'added' | 'replaced' | 'undo' | 'refresh' | 'opened'
  seedGroupId: string
  candidateGroupId?: string
  rank?: number
  similarity?: number
  band?: '很像' | '相近'
  engine?: 'rules' | 'vector'
}

/**
 * 相似篇章 v3 反馈日志（Spec 第 7 节）：老师加入、换篇、撤回、换一批、点开详情（opened，BUB-480）时记一笔，
 * 以后用来校准阈值。只发不等，失败不打扰老师。
 */
export function sendSimilarPassageFeedback(feedback: SimilarPassageFeedback): void {
  void apiFetch(apiPath('/api/similar-passages/feedback'), {
    body: JSON.stringify(feedback),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    keepalive: true,
  }).catch(() => {})
}

/** One result's feedback fields (rank counts from 1, as shown). */
export function similarFeedbackFields(response: SimilarPassagesResponse, groupId: string) {
  const index = response.results.findIndex(row => row.groupId === groupId)
  const row = index >= 0 ? response.results[index] : null
  return {
    candidateGroupId: groupId,
    ...(index >= 0 ? { rank: index + 1 } : {}),
    ...(row?.similarity != null ? { similarity: row.similarity } : {}),
    ...(row?.band ? { band: row.band } : {}),
    engine: response.engine ?? 'rules',
  }
}
