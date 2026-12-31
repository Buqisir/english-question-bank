export type IndexBlank = { start: number; end: number; no: number | string; hint?: string; hintGap?: string }
export type IndexPiece = { id: string; start: number; end: number; text: string; blanks: IndexBlank[] }
type LeafSource = { id: string; start: number; end: number; sourceParts?: Array<{ id: string; start: number; end: number }>; blanks?: IndexBlank[] }
type RangeMap = (from: number, to: number) => [number, number] | null
export function wholeLeaf(streamText: string, leaf: LeafSource): IndexPiece
export function leafPieces(streamText: string, leaf: LeafSource): IndexPiece[]
export function alignIndexText(piece: { text: string; blanks?: IndexBlank[] }, indexText: string): { toIndex: RangeMap; toPage: RangeMap } | null
export function findQuoteRange(text: string, quote: string): [number, number] | null
export function findQuoteRanges(text: string, quote: string): [number, number][]
export function indexWordings(piece: { text: string; blanks?: IndexBlank[] }): string[]
export function indexRangeOf(piece: { text: string; blanks?: IndexBlank[] }, indexText: string, from: number, to: number): [number, number] | null
export type FocusWordTarget = { paragraphId: string; sentence: number; start: number; end: number; word?: string | null }
export function wordOrdinal(text: string, word: string, at: number): number | null
type BlockWordSource = { streams: readonly { streamId: string; text: string; leaves: Array<LeafSource & { kind: string }> }[] }
type BlockWordTarget = { paragraphId: string; word: string; nth: number | null }
export function blockWordLocator(source: BlockWordSource): (target: BlockWordTarget) => { streamId: string; start: number; end: number } | null
export function locateBlockWord(source: BlockWordSource, target: BlockWordTarget): { streamId: string; start: number; end: number } | null
/** groupId 一样、题号一样、选项字母一样就是同一块。 */
export function questionWordLocator(source: { streams: readonly { streamId: string; groupId?: string | null; text: string; leaves: Array<LeafSource & { kind: string }> }[] }):
  (target: { groupId: string; question: number | null; option?: string; word: string; nth: number | null }) => { streamId: string; start: number; end: number } | null
export function nthWordRange(text: string, word: string, nth: number): [number, number] | null
export function locateFocusWord(
  source: { streams: readonly { streamId: string; text: string; leaves: Array<LeafSource & { kind: string }> }[] },
  target: FocusWordTarget,
  coordinates?: 'index' | 'page',
): { streamId: string; start: number; end: number } | null
