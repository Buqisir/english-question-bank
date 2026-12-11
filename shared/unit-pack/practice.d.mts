// shared/unit-pack/practice.mjs 的类型（前端用；服务端直接用 .mjs）。
export type PracticeType = 'blank' | 'form' | 'zh'
export type PracticeCounts = Partial<Record<PracticeType, number>>
export type PracticeEntry = { type: PracticeType; wordKey: string; sid: string }

export type ResolvedPracticeEntry = PracticeEntry & {
  headword: string
  text: string
  target: { start: number; end: number }
  answer: string
  firstLetter: string
  firstLetters: string[]
  notes: Array<{ start: number; end: number; glossZh: string }>
  adapted: boolean
  sourceTitle: string
  sourceTier: string | null
  originalText: string | null
  base?: string
  zh?: string
}

export const UNIT_PRACTICE_KIND: 'unit-pack-practice'
export const UNIT_PRACTICE_TYPES: PracticeType[]
export const UNIT_PRACTICE_DEFAULT_EDITION: string
export const UNIT_PRACTICE_DEFAULT_COUNTS: Readonly<Record<PracticeType, number>>
export const UNIT_PRACTICE_MAX_PER_TYPE: number
export const UNIT_PRACTICE_MAX_ITEMS: number
export const UNIT_PRACTICE_MAX_PER_WORD: number
export const UNIT_PRACTICE_PAGE_LINES: number

export class UnitPracticeError extends Error {
  status: number
  code: string
  constructor(message: string, status?: number, code?: string)
}

export function normalizePracticeCounts(raw?: PracticeCounts | null): Record<PracticeType, number>
export function selectPracticeEntries(pack: unknown, options?: {
  counts?: PracticeCounts
  wordKeys?: string[]
  onePage?: boolean
  exclude?: Iterable<string>
  headLines?: number
}): {
  entries: PracticeEntry[]
  counts: Record<PracticeType, number>
  shortBy: PracticeCounts
  trimmedForPage: PracticeCounts
}
export function resolvePracticeEntry(pack: unknown, entry: PracticeEntry): ResolvedPracticeEntry | null
export function isRegularForm(answer: string, word: unknown): boolean
export function textbookPos(word: unknown): Set<string>
export function estimatePrintLines(item: ResolvedPracticeEntry): number
export function sourceTitle(source: unknown): string
export function trimPracticeToPage<E extends { type: PracticeType }>(entries: E[], options: {
  cost: (entry: E) => number
  sectionCost: (type: PracticeType) => number
  budget: number
}): { entries: E[]; trimmedForPage: Partial<Record<PracticeType, number>> }
export function looksLikeSentence(item: { text: string; target?: { start: number; end: number }; answer?: string }): boolean
export function quotesBalanced(text: string): boolean
