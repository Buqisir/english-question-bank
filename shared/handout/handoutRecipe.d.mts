export type HandoutMark = 'b' | 'u' | 'dot' | 'hl' | 'blank'
export type HandoutRun = { t: string; m?: HandoutMark[] }
export type HandoutTheme = 'mist' | 'mono' | 'large'
export type HandoutHeadingBlock = { id: string; type: 'heading'; level: 1 | 2; text: HandoutRun[]; pageBreak?: boolean }
export type HandoutTextBlock = { id: string; type: 'text'; text: HandoutRun[]; pageBreak?: boolean }
export type HandoutBlock = HandoutHeadingBlock | HandoutTextBlock
export type HandoutBlockType = HandoutBlock['type']
export type HandoutRecipe = {
  schemaVersion: 1
  tool: 'handout'
  title: string
  theme: HandoutTheme
  page: { folio: boolean; nameLine: boolean }
  blocks: HandoutBlock[]
  floats: unknown[]
}
export declare const HANDOUT_TOOL: 'handout'
export declare const HANDOUT_SCHEMA_VERSION: 1
export declare const HANDOUT_TEXT_BLOCKS: readonly HandoutBlockType[]
export declare const HANDOUT_BLOCK_TYPES: readonly HandoutBlockType[]
export declare const HANDOUT_MARKS: readonly HandoutMark[]
export declare const HANDOUT_THEMES: readonly HandoutTheme[]
export declare const HANDOUT_LIMITS: Readonly<{ title: number; blocks: number; blockText: number; totalText: number; runs: number; idChars: number }>
export declare function newHandoutBlockId(): string
export declare function runsText(runs: HandoutRun[] | undefined): string
export declare function normalizeRuns(runs: HandoutRun[] | undefined): HandoutRun[]
export declare function textRuns(text: string): HandoutRun[]
export declare function createHandoutBlock(type: 'heading', fields?: { level?: 1 | 2; text?: HandoutRun[] }): HandoutHeadingBlock
export declare function createHandoutBlock(type: 'text', fields?: { text?: HandoutRun[]; pageBreak?: boolean }): HandoutTextBlock
export declare function defaultHandoutRecipe(title?: string): HandoutRecipe
export declare function validateHandoutRecipe(raw: unknown): { ok: boolean; recipe: HandoutRecipe | null; errors: { path: string; message: string }[] }
