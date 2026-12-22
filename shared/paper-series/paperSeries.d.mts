export type PaperSeriesLeaf = { id: string, label: string }
export type PaperSeries = PaperSeriesLeaf & { children?: PaperSeriesLeaf[] }
export const PAPER_SERIES: readonly PaperSeries[]
export function isPaperSeriesKey(key: string): boolean
export function paperInSeries(paperId: string | null | undefined, key: string): boolean
export function paperSeriesLabel(key: string): string
