export type GrammarSourceRef = { paperId?: string; title?: string; year?: number | null; real?: boolean; blankNo?: number }
export function primaryGrammarSource<T extends GrammarSourceRef>(sources: readonly T[]): T | null
export function grammarSourcePaperName(source: GrammarSourceRef | null | undefined): string
export function grammarSourceLine(sources: readonly GrammarSourceRef[]): string
