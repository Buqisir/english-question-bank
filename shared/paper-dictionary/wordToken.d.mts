/** abbreviation: the selection is an abbreviation (a.m., U. S., the am of 10 am, LED); no entryId means only a gloss card. */
export type WordToken = {
  surface: string
  start: number
  end: number
  /** A number with a unit, an ordinal or a decade (2.5 m, 20th, 1980s): a gloss only, not a word to save. */
  number?: true
  abbreviation?: { entryId?: string; senseId?: string }
}

export function classifyCompleteEnglishWord(
  text: string,
  start: number,
  end: number,
): WordToken | null

/** Like classifyCompleteEnglishWord, but a selection of whole pieces of a hyphenated word or an abbreviation gives the whole word. */
export function wordAtSelection(
  text: string,
  start: number,
  end: number,
): WordToken | null

/** The word is capitalised inside a sentence (not at its start, not all caps), so it is probably a name. */
export function capitalisedMidSentence(text: string, start: number, end: number): boolean
