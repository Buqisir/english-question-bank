export type DictationCause = 'sound' | 'vocabulary' | 'synonym'
export type DictationWordKind = 'function' | 'number' | 'proper' | 'content'
export type DictationStatus = 'ok' | 'spelling' | 'wrong' | 'missed' | 'given'
export type DictationMode = 'sentence' | 'blanks'

export declare const DICTATION_CAUSES: Readonly<Record<DictationCause, string>>
export declare const DICTATION_CAUSE_HINTS: Readonly<Record<DictationCause, string>>
export declare const DICTATION_MODE_HINTS: Readonly<Record<DictationMode, string>>
export declare const DICTATION_WORD_KIND_HINTS: Readonly<Record<DictationWordKind, string>>
export declare const DICTATION_WORD_KINDS: Readonly<Record<DictationWordKind, string>>

export type DictationWord = { display: string; shown: string; lead: string; trail: string; glued: boolean; index: number; start: number; end: number; units: string[][]; kind: DictationWordKind }
export type DictationResultWord = { display: string; shown: string; lead: string; trail: string; glued: boolean; kind: DictationWordKind; status: DictationStatus; typed: string | null }
export type DictationMissed = { word: string; kind: DictationWordKind }
export type DictationResult = { words: DictationResultWord[]; missed: DictationMissed[]; asked: number; correct: number; extra: number }

export declare function dictationWords(sentence: string): DictationWord[]
export declare function wordKind(display: string, index?: number): DictationWordKind
export declare function dictationBlanks(sentence: string): number[]
export declare function compareDictation(sentence: string, mode: 'sentence', input: string): DictationResult
export declare function compareDictation(sentence: string, mode: 'blanks', input: Record<number, string>): DictationResult
export declare function lemmaCandidates(word: string): string[]
export declare function dictationCause(input: { missed: DictationMissed[]; unknown?: string[]; isKnown?: (word: string) => boolean }): DictationCause
