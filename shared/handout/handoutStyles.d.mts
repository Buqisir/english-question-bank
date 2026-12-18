import type { HandoutTheme } from './handoutRecipe.mjs'
export declare const HANDOUT_PAGE: Readonly<{ widthMm: number; heightMm: number; bodyTopMm: number; bodyLeftMm: number; bodyWidthMm: number; bodyHeightMm: number; halfWidthMm: number; colGapMm: number }>
export declare const MM_TO_PX: number
export declare const HANDOUT_BODY_HEIGHT_PX: number
export declare const HANDOUT_THEME_TOKENS: Readonly<Record<HandoutTheme, Record<string, string>>>
export declare function handoutThemeVars(theme?: HandoutTheme): string
export declare const HANDOUT_CSS: string
export declare const HANDOUT_HALF_WIDTH_PX: number
export declare const HANDOUT_COL2_X_PX: number
