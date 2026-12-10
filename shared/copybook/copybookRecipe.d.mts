export type CopybookLayoutKind = 'trace' | 'copy' | 'write' | 'recall'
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
}

export interface CopybookRecipe {
  schemaVersion: 1
  tool: 'copybook'
  title: string
  paper: { size: 'A4'; font: CopybookFont; nameField: CopybookNameField }
  blocks: CopybookBlock[]
  roster?: { studentIds: string[] }
}

export const COPYBOOK_TOOL: 'copybook'
export const COPYBOOK_SCHEMA_VERSION: 1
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
}>

export function defaultCopybookRecipe(title?: string): CopybookRecipe
export function createCopybookBlock(id: string, fields?: Partial<CopybookBlock>): CopybookBlock
export function cleanCopybookText(value: unknown): string
export function validateCopybookRecipe(raw: unknown): { ok: boolean; recipe: CopybookRecipe; errors: string[] }

/** Paper text for a copybook: drops Chinese glosses, adds a missing space after punctuation, keeps every other character. */
export function cleanPaperSourceText(value: unknown): string
