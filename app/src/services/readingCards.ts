// 阅读小卡（BUB-647）：一份卷的小卡。没有卡、取不到都当没有，卷面照常，不报错也不占位。
import type { ReadingCard } from '../../../shared/reading-cards/cards.mjs'
import { apiFetch, readJsonResponse } from './httpClient'

/** 配图的地址带内容指纹：换图就换地址，浏览器可以一直留着。 */
export const readingCardPictureUrl = (picture: string) => `/api/reading-cards/pictures/${picture}.svg`

/** 一份卷的小卡，和它们标题的字体的地址（标题全是英文就没有）。 */
export type PaperReadingCards = { cards: ReadingCard[]; titleFontUrl?: string }

export async function fetchReadingCards(paperId: string, signal: AbortSignal): Promise<PaperReadingCards> {
  try {
    const response = await apiFetch(`/api/reading-cards?paperId=${encodeURIComponent(paperId)}`, { signal })
    if (!response.ok) return { cards: [] }
    const body = await readJsonResponse<{ paperId: string; cards: ReadingCard[]; titleFont?: string }>(response)
    if (body.paperId !== paperId || !Array.isArray(body.cards)) return { cards: [] }
    return { cards: body.cards, ...(body.titleFont ? { titleFontUrl: `/api/reading-cards/title-font/${body.titleFont}.otf?paperId=${encodeURIComponent(paperId)}` } : {}) }
  } catch {
    return { cards: [] }
  }
}
