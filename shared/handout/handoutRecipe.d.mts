export type HandoutMark = 'b' | 'u' | 'dot' | 'hl' | 'blank' | 'note'
export type HandoutRun = { t: string; m?: HandoutMark[]; n?: string }
export type HandoutParas = HandoutRun[][]
export type HandoutTheme = 'mist' | 'mono' | 'large'
export type HandoutSpace = 'tight' | 'normal' | 'loose'
export type HandoutColor = 'mint' | 'amber' | 'coral' | 'slate' | 'gray'
export type HandoutWidth = 'full' | 'half'
export type HandoutBoxVariant = 'kbox' | 'caution' | 'panel'
export type HandoutLook = { style?: string; color?: HandoutColor; width?: HandoutWidth; space?: HandoutSpace; pageBreak?: boolean }
export type HandoutHeadingBlock = { id: string; type: 'heading'; level: 1 | 2; text: HandoutRun[]; pageBreak?: boolean }
export type HandoutTextBlock = { id: string; type: 'text'; text: HandoutRun[]; list?: 'bullet' | 'number'; space?: HandoutSpace; pageBreak?: boolean }
export type HandoutBoxBlock = HandoutLook & { id: string; type: 'box'; variant: HandoutBoxVariant; title: HandoutRun[]; body: HandoutParas }
/** 例题卡从题库选的题：留着出处引用，以后联动和「换」用（现在只有单句语法填空）。 */
export type HandoutExampleRef =
  | { kind: 'blank'; ids: string[]; facets?: string[] }
  | { kind: 'question'; ids: string[]; paperId: string; groupId: string; groupType: 'reading' | 'cloze'; facets?: string[]; anchor?: string; origin?: string }
export type HandoutExampleBlock = HandoutLook & { id: string; type: 'example'; label: HandoutRun[]; source: HandoutRun[]; stem: HandoutParas; analysis: HandoutParas; ref?: HandoutExampleRef }
export type HandoutTableBlock = HandoutLook & { id: string; type: 'table'; rows: HandoutParas[][] }
export type HandoutWritingBlock = HandoutLook & { id: string; type: 'writing'; lines: number }
export type HandoutResKind = 'group' | 'blank' | 'words'
export type HandoutResRole = 'p' | 'q' | 'o' | 'w' | 'h' | 'a'
export type HandoutResRef = { ids: string[]; paperId?: string; facets?: string[]; hash: string; at?: string }
export type HandoutResSnap = { title: HandoutRun[]; source: HandoutRun[]; body: { k: HandoutResRole; t: HandoutRun[] }[]; answers: { q: string; a: string }[] }
export type HandoutResBlock = { id: string; type: 'res'; kind: HandoutResKind | 'answers'; cols?: 1 | 2; ref: HandoutResRef; snap: HandoutResSnap; pageBreak?: boolean }
export type HandoutBlock = (HandoutHeadingBlock | HandoutTextBlock | HandoutBoxBlock | HandoutExampleBlock | HandoutTableBlock | HandoutWritingBlock | HandoutResBlock) & { teacher?: boolean; part?: HandoutPartKey; solo?: boolean }
export type HandoutBlockType = HandoutBlock['type']
export type HandoutFloat = { id: string; page: number; x: number; y: number; w: number; body: HandoutParas; style: 'note' | 'plain' }
export type HandoutPartKey = 'original' | 'answers' | 'analysis' | 'guide' | 'sentences' | 'words' | 'listening' | 'writing' | 'drill' | 'translation'
/** 讲评讲义的内容清单：has 这份卷有数据的项；off 关着的项；pending 默认关、还没生成的项；answersAt 答案跟在每题后面 / 汇到文末。 */
export type HandoutContents = { has: HandoutPartKey[]; off: HandoutPartKey[]; answersAt: 'inline' | 'end'; paperId?: string; pending?: HandoutPartKey[] }
export type HandoutPage = { folio: boolean; nameLine: boolean; header: boolean; footer: boolean; footerText: string; answers: boolean; edition: 'student' | 'teacher'; headFont: 'serif' | 'sans'; contents?: HandoutContents }
export declare const HANDOUT_PARTS: readonly { key: HandoutPartKey; label: string; on: boolean; teacher?: boolean }[]
export declare function handoutAnswerPageOn(page: HandoutPage | null | undefined): boolean
export declare function handoutBlockShown(block: { teacher?: boolean; part?: HandoutPartKey; solo?: boolean } | null | undefined, page: HandoutPage | null | undefined): boolean
export declare const HANDOUT_PAGE_DEFAULTS: Readonly<HandoutPage>
export type HandoutRecipe = {
  schemaVersion: 1
  tool: 'handout'
  title: string
  theme: HandoutTheme
  page: HandoutPage
  blocks: HandoutBlock[]
  floats: HandoutFloat[]
}
export type HandoutLevel = { key: string; label: string }
export declare const HANDOUT_TOOL: 'handout'
export declare const HANDOUT_SCHEMA_VERSION: 1
export declare const HANDOUT_TEXT_BLOCKS: readonly HandoutBlockType[]
export declare const HANDOUT_BLOCK_TYPES: readonly HandoutBlockType[]
export declare const HANDOUT_BOX_VARIANTS: readonly HandoutBoxVariant[]
export declare const HANDOUT_MARKS: readonly HandoutMark[]
export declare const HANDOUT_THEMES: readonly HandoutTheme[]
export declare const HANDOUT_COLOR_LEVELS: readonly HandoutLevel[]
export declare const HANDOUT_WIDTH_LEVELS: readonly HandoutLevel[]
export declare const HANDOUT_SPACE_LEVELS: readonly HandoutLevel[]
export declare const HANDOUT_LIST_LEVELS: readonly HandoutLevel[]
export declare const HANDOUT_WRITING_LINES: readonly number[]
export declare const HANDOUT_STYLE_LEVELS: Readonly<Record<HandoutBoxVariant | 'example' | 'table' | 'writing', readonly HandoutLevel[]>>
export declare const HANDOUT_COLORABLE: readonly string[]
export declare const HANDOUT_HALFABLE: readonly string[]
export declare const HANDOUT_LIMITS: Readonly<{ title: number; blocks: number; blockText: number; resText: number; resParas: number; resAnswers: number; totalText: number; footerText: number; runs: number; paragraphs: number; tableRows: number; tableCols: number; floats: number; note: number; idChars: number }>
export declare function newHandoutBlockId(): string
export declare function runsText(runs: HandoutRun[] | undefined): string
export declare function handoutBlockText(block: HandoutBlock): string
export declare function handoutBlockFields(block: HandoutBlock): [string, HandoutParas][]
export declare function normalizeRuns(runs: HandoutRun[] | undefined): HandoutRun[]
export declare function textRuns(text: string): HandoutRun[]
export declare function createHandoutBlock(type: HandoutBlockType, fields?: Record<string, unknown>): HandoutBlock
export declare function createHandoutFloat(page: number, fields?: Partial<HandoutFloat>): HandoutFloat
export declare function defaultHandoutRecipe(title?: string): HandoutRecipe
export declare function validateHandoutRecipe(raw: unknown): { ok: boolean; recipe: HandoutRecipe | null; errors: { path: string; message: string }[] }
export declare const HANDOUT_RES_KINDS: readonly HandoutResKind[]
export declare const HANDOUT_RES_ROLES: readonly HandoutResRole[]
export declare function handoutAnswerBlock(recipe: Pick<HandoutRecipe, 'blocks'> & { page?: HandoutPage }): HandoutResBlock | null
export declare function handoutSnapHash(snap: HandoutResSnap): string

export function handoutExampleFromBlank(input: {
  itemId: string
  stem: { before: string; hint?: string | null; after: string }
  facetKey?: string
  answers?: string[]
  reason?: string
  facetLabel?: string
  sourceLine?: string
}): { stem: HandoutRun[][]; analysis: HandoutRun[][]; source: HandoutRun[]; ref: Extract<HandoutExampleRef, { kind: 'blank' }> }

export function handoutRotatePick(order: string[], current: Iterable<string>, count?: number): string[]
