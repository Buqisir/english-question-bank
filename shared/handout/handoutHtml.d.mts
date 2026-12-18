import type { HandoutBlock, HandoutMark, HandoutRun } from './handoutRecipe.mjs'
export declare function escapeHandoutHtml(text: string): string
export declare const HANDOUT_MARK_TAGS: Readonly<Record<HandoutMark, readonly [string, string]>>
export declare const HANDOUT_MARK_ORDER: readonly HandoutMark[]
export declare function handoutRunsHtml(runs: HandoutRun[]): string
export declare function handoutTextblockTag(block: HandoutBlock): { tag: string; className: string }
export declare function handoutBlockClass(block: HandoutBlock): string
export declare function handoutBlockHtml(block: HandoutBlock): string
