/** Type declarations for `shared/papersurface/tableWordFit.mjs` (keep .d.mts and .d.ts in sync). */
type Inlines = ReadonlyArray<{ readonly text?: string; readonly marks?: ReadonlyArray<string> }>
export function longestWordEm(inlines: Inlines): number
export function tableWordsOverflow(
  table: {
    readonly columnCount: number
    readonly rows: ReadonlyArray<{ readonly cells: ReadonlyArray<{ readonly columnStart: number; readonly columnSpan: number; readonly inlines: Inlines }> }>
  },
  options?: { readonly framed?: boolean },
): boolean
