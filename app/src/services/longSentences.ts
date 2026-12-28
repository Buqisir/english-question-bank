// 预制的长难句分析（BUB-723）：一份卷有分析的句子。没有就是空的；没取到是 null，卷面照常，不报错也不占位。
import type { LongSentence } from '../../../shared/sentence-analysis/premade.mjs'
import { apiFetch, readJsonResponse } from './httpClient'

export async function fetchLongSentences(paperId: string, signal: AbortSignal): Promise<LongSentence[] | null> {
  try {
    const response = await apiFetch(`/api/long-sentences?paperId=${encodeURIComponent(paperId)}`, { signal })
    if (!response.ok) return null
    const body = await readJsonResponse<{ paperId: string; sentences: LongSentence[] }>(response)
    return body.paperId === paperId && Array.isArray(body.sentences) ? body.sentences : null
  } catch {
    return null
  }
}
