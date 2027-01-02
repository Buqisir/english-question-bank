export const READING_CARDS_SCHEMA: string
export const READING_CARD_CONCEPTS_SCHEMA: string
export const READING_CARD_KINDS: readonly string[]
export const READING_CARD_LEAF_KINDS: readonly string[]
/** 接口给页面的一张卡。picture 是配图的编号，有解释时才可能有。testsThis 而且答案不能看时没有 concept、here、picture；答案不能看时没有 questionLine。 */
export type ReadingCard = {
  id: string; category: string; title: string; concept?: string; here?: string; picture?: string
  questionNo: number | null; questionLine?: string; testsThis: boolean
  groupId: string; leafKind: string; textHash: string; sentenceHash?: string; anchor: string; nth: number
  /** 钉在听力录音稿上的卡（leafKind 'transcript'）：第几句。 */
  sentenceId?: string
}
export type PlacedReadingCard<C = ReadingCard> = {
  card: C; streamId: string; groupId: string; kind: string; leafId: string; leafStart: number; start: number; end: number; bySentence?: true; byAnchor?: true
}
type Source = { streams: readonly { streamId: string; text: string; groupId: string | null
  leaves: Array<{ kind: string; id: string; start: number; end: number; sourceParts?: Array<{ id: string; start: number; end: number }> }> }[] }
export function findAnchor(text: string, anchor: string, nth?: number): [number, number] | null
export function sentenceRange(text: string, start: number, end: number): { start: number; end: number }
export function readingCardSentenceHash(text: string, start: number, end: number): string | null
export function sentenceHashAt(source: Source, placed: PlacedReadingCard): string | null
export function locateReadingCards(source: Source, cards: readonly ReadingCard[], options?: { reattach?: boolean }): { placed: PlacedReadingCard[]; missing: ReadingCard[] }
export function tellsMisprint(card: Pick<ReadingCard, 'concept' | 'here' | 'questionLine'>): boolean
export function titleFontChars(titles: readonly string[]): string[]
