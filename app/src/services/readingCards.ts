// 阅读小卡（BUB-647）：一份卷的小卡。没有卡、取不到都当没有，卷面照常，不报错也不占位。
import type { ReadingCard } from '../../../shared/reading-cards/cards.mjs'
import { apiFetch, readJsonResponse } from './httpClient'

/** 配图的地址带内容指纹：换图就换地址，浏览器可以一直留着。 */
export const readingCardPictureUrl = (picture: string) => `/api/reading-cards/pictures/${picture}.svg`

export async function fetchReadingCards(paperId: string, signal: AbortSignal): Promise<ReadingCard[]> {
  try {
    const response = await apiFetch(`/api/reading-cards?paperId=${encodeURIComponent(paperId)}`, { signal })
    if (!response.ok) return []
    const body = await readJsonResponse<{ paperId: string; cards: ReadingCard[] }>(response)
    return body.paperId === paperId && Array.isArray(body.cards) ? body.cards : []
  } catch {
    return []
  }
}
