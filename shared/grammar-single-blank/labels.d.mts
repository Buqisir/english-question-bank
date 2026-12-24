export type GrammarFacetGroupKey = 'given' | 'no-hint'
export declare const GRAMMAR_FACET_GROUPS: ReadonlyArray<{ key: GrammarFacetGroupKey; label: string }>
export declare const GRAMMAR_FACETS: ReadonlyArray<{ facetKey: string; label: string; group: GrammarFacetGroupKey }>
export declare function grammarFacetLabel(facetKey: string | null | undefined): string
export declare function grammarRouteLabel(facetKey: string | null | undefined, route: string | null | undefined): string
export declare function grammarRoutesOf(facetKey: string): string[]
export declare function isAdverbAnswer(facetKey: string | null | undefined, answers: string | null | undefined | ReadonlyArray<string>): boolean
export declare function grammarAnswerFacetLabel(facetKey: string | null | undefined, answers: string | null | undefined | ReadonlyArray<string>): string
export declare function grammarAnswerRouteLabel(facetKey: string | null | undefined, route: string | null | undefined, answers: string | null | undefined | ReadonlyArray<string>): string
