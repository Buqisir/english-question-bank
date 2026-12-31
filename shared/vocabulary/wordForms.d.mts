export function getOptionalVocabularySpellings(headword: string): [string, string] | null
export function getVocabularyHeadwordForms(headword: string): string[]
export function getVocabularyDictationAnswer(headword: string, mode: 'syllables' | 'forms', firstSpelling?: string): string
