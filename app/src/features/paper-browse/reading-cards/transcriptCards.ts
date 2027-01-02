// 听力录音稿里的小卡（BUB-818）：卡钉在第几句的哪个词组后面。录音稿不在卷面上，按句子编号和词组认。
import type { ReadingCard } from '../../../../../shared/reading-cards/cards.mjs'
import { findAnchor } from '../../../../../shared/reading-cards/cards.mjs'
import type { ListeningSentence } from '../../../domain/listeningAnalysis'

export const TRANSCRIPT_LEAF = 'transcript'

/** 一句里的一张卡，词组在 [start, end)。 */
export type TranscriptCardSpot = { card: ReadingCard; start: number; end: number }

export type TranscriptCards = {
  /** 这一句里有哪几张，按先后排；没有是空的。 */
  find: (sentence: ListeningSentence) => TranscriptCardSpot[]
  /** 「小卡」开关。 */
  marksShown: boolean
  openId: string | null
  onToggle: (input: { card: ReadingCard; sentence: ListeningSentence; host: HTMLElement; keyboard: boolean }) => void
  /** 这张卡的标记从栏里消失了（换段、收起讲评、藏录音稿），开着的卡跟着收。 */
  onGone: (id: string) => void
}

const NONE: TranscriptCardSpot[] = []

/** 一份卷里钉在录音稿上的卡，按句子编号找。词组对不上原句的不出。 */
export function transcriptCardFinder(cards: readonly ReadingCard[]): TranscriptCards['find'] {
  const bySentence = new Map<string, ReadingCard[]>()
  for (const card of cards) {
    if (card.leafKind === TRANSCRIPT_LEAF && card.sentenceId) bySentence.set(card.sentenceId, [...bySentence.get(card.sentenceId) ?? [], card])
  }
  const found = new Map<string, TranscriptCardSpot[]>()
  return ({ id, en }) => {
    const own = bySentence.get(String(id))
    if (!own) return NONE
    const key = `${id} ${en}`
    const kept = found.get(key)
    if (kept) return kept
    const spots = own.flatMap(card => {
      const at = findAnchor(en, card.anchor, card.nth)
      return at ? [{ card, start: at[0], end: at[1] }] : []
    }).sort((a, b) => a.end - b.end)
    found.set(key, spots)
    return spots
  }
}
