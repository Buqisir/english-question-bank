export type PaperSeriesSuggestion = { status: 'listed' | 'sure' | 'ask' | 'none', keys: string[] }
export const PAPER_SERIES_RULE_KEYS: readonly string[]
export function paperSeriesLabel(key: string): string
export function suggestPaperSeries(paper: { paperId: string, paperName?: string | null }): PaperSeriesSuggestion
export function matchPaperSeries(paper: { paperId: string, paperName?: string | null }): PaperSeriesSuggestion
