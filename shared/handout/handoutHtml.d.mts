import type { HandoutBlock, HandoutFloat, HandoutMark, HandoutPage, HandoutParas, HandoutRun } from './handoutRecipe.mjs'
export declare function escapeHandoutHtml(text: string): string
export declare const HANDOUT_MARK_TAGS: Readonly<Record<HandoutMark, readonly [string, string]>>
export declare const HANDOUT_MARK_ORDER: readonly HandoutMark[]
export declare function handoutRunsHtml(runs: HandoutRun[]): string
export declare function handoutTextblockTag(block: HandoutBlock): { tag: string; className: string }
export declare function handoutBlockClass(block: HandoutBlock): string
export declare function handoutFieldHtml(key: string, paras: HandoutParas, extraClass?: string): string
export declare function handoutBlockInnerHtml(block: HandoutBlock): string
export declare function handoutBlockHtml(block: HandoutBlock, ctx?: { n?: number }): string
export declare function handoutFloatHtml(item: HandoutFloat): string
export declare function handoutSheetChromeHtml(page: Partial<HandoutPage>, ctx?: { index?: number; title?: string }): string
