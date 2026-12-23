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

/** The word is capitalised inside a sentence (not at its start, not all caps), so it is probably a name. */
export function capitalisedMidSentence(text: string, start: number, end: number): boolean
