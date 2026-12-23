export type ReadingProseGroup = {
  passage?: { paragraphs?: ReadonlyArray<{ paragraphId: string; text: string; role?: string }> }
}
export declare const PARAGRAPH_TOKEN: RegExp
export declare function isTableCell(paragraphId: unknown): boolean
export declare function passageSentences(paragraphText: string, options?: { quotedSpeech?: boolean }): Array<{ start: number; end: number; text: string }>
export declare function sentenceOfWords(paragraphText: string | undefined, words: string): number
export declare function passagePlace(group: ReadingProseGroup, paragraphId: string): string
export declare function sentencePlace(group: ReadingProseGroup, paragraphId: string, index: number): string
export declare function readingProseParts(value: unknown, group: ReadingProseGroup): Array<{ text: string; label?: true }>
export declare function readingProseText(value: unknown, group: ReadingProseGroup): string
