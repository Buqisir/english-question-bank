export type CopybookLayoutKind = 'trace' | 'copy' | 'write' | 'recall' | 'cloze' | 'sentences' | 'fade'
export type CopybookHint = 'none' | 'first'
export type CopybookSteps = 'model' | 'modelTrace'
export type CopybookFold = 'none' | 'a3'
export type CopybookRule = 'four' | 'single'
export type CopybookSize = 'exam' | 'standard' | 'large'
export type CopybookInk = 'grey' | 'red'
export type CopybookSheet = 'guangdong' | 'national'
export type CopybookFont = 'gel' | 'pen'
export type CopybookNameField = 'blank' | 'each'
export type CopybookSourcePart = 'modelEssay' | 'passage' | 'filledText' | 'sentence' | 'transcript'

export type CopybookSource =
  | { kind: 'input' }
  | {
    kind: 'bank'
    paperId: string | null
    paperVersion: number | null
    groupId: string | null
    part: CopybookSourcePart
    fingerprint: string | null
    /** Which material of the group (passage, filled, transcript:<segment>, essay:<kind>, material, starter:<n>); null on 1 期 blocks. */
    anchor?: string | null
    label: string
  }

export interface CopybookBlock {
  id: string
  source: CopybookSource
  text: string
  layout: CopybookLayoutKind
  rule: CopybookRule
  size: CopybookSize
  ink: CopybookInk
  lines: number | null
  sheet: CopybookSheet
  prompt: string
  starter: string
  /** 挖空: word indexes (copybookWords) left blank. */
  blanks: number[]
  hint: CopybookHint
  /** Answer positions of 填好答案的全文 (bank thread), word indexes. */
  answerWords: number[]
  /** 好句逐句练 / 渐隐: sentence indexes to practise; null or empty = all. */
  picks: number[] | null
  steps: CopybookSteps
  /** 一周练字册: 1 = 周一 … 7 = 周日; null = same day as the block before. */
  day: number | null
  /** 挖空 每 N 词 A 卷 / B 卷, labelled on the paper and the answer page. */
  variant: 'A' | 'B' | null
}

export interface CopybookRecipe {
  schemaVersion: 2
  tool: 'copybook'
  title: string
  paper: {
    size: 'A4'; font: CopybookFont; nameField: CopybookNameField
    /** 限时抄写: null = off; minutes null = only record the time taken. */
    timer: { minutes: number | null } | null
    week: boolean
    fold: CopybookFold
    /** 挖空: print an answer page at the end (once, after every student's copy). */
    answerKey: boolean
  }
  blocks: CopybookBlock[]
  roster?: { studentIds: string[] }
}

export const COPYBOOK_TOOL: 'copybook'
export const COPYBOOK_SCHEMA_VERSION: 2
export const COPYBOOK_READABLE_VERSIONS: readonly number[]
export const COPYBOOK_HINTS: readonly CopybookHint[]
export const COPYBOOK_STEPS: readonly CopybookSteps[]
export const COPYBOOK_FOLDS: readonly CopybookFold[]
export const COPYBOOK_DAY_NAMES: readonly string[]
export const COPYBOOK_VARIANTS: readonly ['A', 'B']
export const COPYBOOK_LAYOUTS: readonly CopybookLayoutKind[]
export const COPYBOOK_RULES: readonly CopybookRule[]
export const COPYBOOK_SIZES: readonly CopybookSize[]
export const COPYBOOK_INKS: readonly CopybookInk[]
export const COPYBOOK_SHEETS: readonly CopybookSheet[]
export const COPYBOOK_FONTS: readonly CopybookFont[]
export const COPYBOOK_NAME_FIELDS: readonly CopybookNameField[]
export const COPYBOOK_SOURCE_PARTS: readonly CopybookSourcePart[]
export const COPYBOOK_LIMITS: Readonly<{
  title: number; blocks: number; blockText: number; totalText: number; prompt: number
  starter: number; label: number; minLines: number; maxLines: number; roster: number
  wordIndex: number; picks: number; minMinutes: number; maxMinutes: number
}>

export function defaultCopybookRecipe(title?: string): CopybookRecipe
export function createCopybookBlock(id: string, fields?: Partial<CopybookBlock>): CopybookBlock
export function cleanCopybookText(value: unknown): string
export function validateCopybookRecipe(raw: unknown): { ok: boolean; recipe: CopybookRecipe; errors: string[] }

/** Paper text for a copybook: drops Chinese glosses, adds a missing space after punctuation, keeps every other character. */
export function cleanPaperSourceText(value: unknown): string

export interface CopybookWord { index: number; token: string; lead: string; core: string; trail: string; start: number; end: number }
/** Words of a text as 挖空 counts them (whitespace tokens with a letter or digit). */
export function copybookWords(text: unknown): CopybookWord[]
/** Sentences of a text (rule-based; every input line is a boundary too). */
export function copybookSentences(text: unknown): string[]
