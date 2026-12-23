export function classifyCompleteEnglishWord(
  text: string,
  start: number,
  end: number,
): { surface: string; start: number; end: number } | null

/** Like classifyCompleteEnglishWord, but a selection of whole pieces of a hyphenated word gives the whole word. */
export function wordAtSelection(
  text: string,
  start: number,
  end: number,
): { surface: string; start: number; end: number } | null
