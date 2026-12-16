import type { CopybookBlock, CopybookRecipe, CopybookRule, CopybookSheet, CopybookSize } from './copybookRecipe.mjs'

export interface CopybookRuleItem { type: 'rule'; x: number; y: number; width: number; pitch: number; rule: CopybookRule; blockId: string }
export interface CopybookHandItem { type: 'hand'; x: number; y: number; text: string; size: number; lineHeight: number; ink: 'grey' | 'red' | 'dark' | 'greyFaint' | 'redFaint' | 'hint'; blockId: string }
export interface CopybookSerifItem { type: 'serif'; x: number; y: number; text: string; italic: boolean; size: number; lineHeight: number; role?: 'tick' | 'number' | 'blank-number' | 'answer-heading' | 'answer'; blockId: string }
/** A blank's stroke on the baseline (挖空) or a faint one (渐隐); y is the baseline. */
export interface CopybookGapItem { type: 'gap'; x: number; y: number; width: number; tone: 'blank' | 'faint'; blockId: string }
/** Where a 挖空 block's word sits, for picking it on the paper; not drawn. */
export interface CopybookWordItem { type: 'word'; x: number; y: number; width: number; height: number; index: number; text: string; blank: boolean; blockId: string }
export type CopybookItem = CopybookRuleItem | CopybookHandItem | CopybookSerifItem | CopybookGapItem | CopybookWordItem

export interface CopybookPageLayout {
  number: number
  count: number
  items: CopybookItem[]
  blocks: Array<{ blockId: string; top: number; bottom: number }>
  /** 一周练字册: the day this page belongs to. */
  day: number | null
  /** 限时抄写 strip, on a session's first page only. */
  timer: { minutes: number | null; words: number } | null
  /** 挖空答案页. */
  answer?: boolean
}

/** printPageCount: A4 faces per printed copy (A3 对折 pads to a multiple of 4). */
export interface CopybookLayoutResult {
  recipe: CopybookRecipe; pages: CopybookPageLayout[]; pageCount: number; printPageCount: number
  /** 挖空答案页, printed once after every copy; answerPrintCount counts their A4 faces. */
  answerPages: CopybookPageLayout[]; answerPrintCount: number
  errors: string[]
}

export const COPYBOOK_PAGE: Readonly<{
  width: number; height: number; contentLeft: number; contentWidth: number; top: number; headerHeight: number
  bodyTop: number; bodyBottom: number; footerBaseline: number; blockGap: number
  serifSize: number; serifLineHeight: number; serifToRows: number
  timerStrip: number; sentenceGap: number; marginSize: number; blankNumberSize: number; answerGap: number
}>
export function answerEntries(recipe: CopybookRecipe): Array<{ blockId: string; label: string; answers: string[] }>
export const BLANK_STRETCH: number
export const BLANK_MIN: number
export function wrapSenseGroups(text: string, maxWidth: number, measure: (value: string) => number): string[]
export function blockDays(recipe: CopybookRecipe): Array<number | null>
export function bookletSides(pageCount: number): { total: number; sides: Array<[number, number]> }
export const COPYBOOK_PITCH: Readonly<Record<CopybookSize, number>>
export const COPYBOOK_SHEET_PITCH: Readonly<Record<CopybookSheet, number>>
export const COPYBOOK_SHEET_LINES: Readonly<Record<CopybookSheet, number>>
export const HAND_SIZE_RATIO: number

export function textWidthEm(text: string, face?: 'hand' | 'serif' | 'serifItalic'): number
export function baselineOffset(face: 'hand' | 'serif' | 'serifItalic', size: number, lineHeight: number): number
export function wrapText(text: string, maxWidth: number, measure: (value: string) => number): string[]
export function blockPitch(block: CopybookBlock): number
export function blockRule(block: CopybookBlock): CopybookRule
export function guideLines(rule: CopybookRule, pitch: number): { solid: number[]; dashed: number[] }
export function autoLineCount(block: CopybookBlock): number
export function blockLineCount(block: CopybookBlock): number
export class CopybookRecipeError extends Error {
  code: 'COPYBOOK_RECIPE_INVALID'
  errors: string[]
  constructor(errors: string[])
}
/** Throws CopybookRecipeError on an invalid recipe unless preview is set. */
export function layoutCopybook(recipe: unknown, options?: { preview?: boolean }): CopybookLayoutResult
