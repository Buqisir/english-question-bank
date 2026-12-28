// 预制的长难句分析（BUB-723）：一份卷有分析的句子。没有、取不到都当没有，卷面照常，不报错也不占位。
import type { LongSentence } from '../../../shared/sentence-analysis/premade.mjs'
import { apiFetch, readJsonResponse } from './httpClient'

export async function fetchLongSentences(paperId: string, signal: AbortSignal): Promise<LongSentence[]> {
  try {
    const response = await apiFetch(`/api/long-sentences?paperId=${encodeURIComponent(paperId)}`, { signal })
    if (!response.ok) return []
    const body = await readJsonResponse<{ paperId: string; sentences: LongSentence[] }>(response)
    return body.paperId === paperId && Array.isArray(body.sentences) ? body.sentences : []
  } catch {
    return []
  }
}
