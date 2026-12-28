import type { SentenceAnalysisV1 } from './types.d.mts'

export const LONG_SENTENCES_SCHEMA: string
export const MIN_KEY: number
export type StoredAnalysis = Pick<SentenceAnalysisV1, 'rootClauseIds' | 'units' | 'relations' | 'restores' | 'translation' | 'crux' | 'gaps'>
/** shown 只有带空的句子才有：卷面上印的样子，空写成「__63__」；text 是填好答案的整句。 */
export type LongSentence = { id: string; text: string; shown?: string; analysis: StoredAnalysis }
export type PlacedLongSentence = {
  sentence: LongSentence; streamId: string; groupId: string; kind: string; leafId: string; leafStart: number; start: number; end: number
}
type Source = { streams: readonly { streamId: string; text: string; groupId: string | null
  leaves: ReadonlyArray<{ kind: string; id: string; start: number; end: number }> }[] }
export function packAnalysis(analysis: SentenceAnalysisV1): StoredAnalysis
export function unpackAnalysis(sentence: LongSentence, source: Omit<SentenceAnalysisV1['source'], 'sentenceText'>): SentenceAnalysisV1
export function sentenceKey(text: string): string
export function shownText(sentence: LongSentence): string
export function locateLongSentences(source: Source, sentences: readonly LongSentence[]): { placed: PlacedLongSentence[]; missing: LongSentence[] }
