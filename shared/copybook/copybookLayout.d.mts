import type { CopybookBlock, CopybookRecipe, CopybookRule, CopybookSheet, CopybookSize } from './copybookRecipe.mjs'

export interface CopybookRuleItem { type: 'rule'; x: number; y: number; width: number; pitch: number; rule: CopybookRule; blockId: string }
export interface CopybookHandItem { type: 'hand'; x: number; y: number; text: string; size: number; lineHeight: number; ink: 'grey' | 'red' | 'dark'; blockId: string }
export interface CopybookSerifItem { type: 'serif'; x: number; y: number; text: string; italic: boolean; size: number; lineHeight: number; blockId: string }
export type CopybookItem = CopybookRuleItem | CopybookHandItem | CopybookSerifItem

export interface CopybookPageLayout {
  number: number
  count: number
  items: CopybookItem[]
  blocks: Array<{ blockId: string; top: number; bottom: number }>
}

export interface CopybookLayoutResult { recipe: CopybookRecipe; pages: CopybookPageLayout[]; pageCount: number; errors: string[] }

export const COPYBOOK_PAGE: Readonly<{
  width: number; height: number; contentLeft: number; contentWidth: number; top: number; headerHeight: number
  bodyTop: number; bodyBottom: number; footerBaseline: number; blockGap: number
  serifSize: number; serifLineHeight: number; serifToRows: number
}>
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
