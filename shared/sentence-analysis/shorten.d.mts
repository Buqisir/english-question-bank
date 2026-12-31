import type { LayoutItem, SentenceAnalysisV1 } from './types.d.mts'

export function shortenSteps(analysis: SentenceAnalysisV1): string[][]
export function shortenLayout(analysis: SentenceAnalysisV1, step: number): LayoutItem[]
export function shortenText(analysis: SentenceAnalysisV1, step: number): string
export function shortenedAnalysis(analysis: SentenceAnalysisV1, step: number): SentenceAnalysisV1
export function shortenNote(analysis: SentenceAnalysisV1, step: number): string
