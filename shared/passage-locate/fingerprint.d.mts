export const PASSAGE_LOCATE_NORMALIZER_VERSION: string
export const SHINGLE_WORDS: number
export const WINNOW_WINDOW: number
export const PASSAGE_LOCATE_MIN_WORDS: number
export const PASSAGE_LOCATE_MAX_CHARS: number
export type PassageLocateToken = { word: string; start: number; end: number }
export function tokenize(text: string): PassageLocateToken[]
export function words(text: string): string[]
export function countEnglishWords(text: string): number
export function isPassageLocateQuery(text: string): boolean
export function shingleHashes(wordList: readonly string[], k?: number): number[]
export function winnow(hashes: readonly number[], w?: number): number[]
