// 从题库数据生成课件页（课件台一期，BUB-473）。纯函数，运行时不调模型。
import type { DeckPage, DeckPageKind, DeckPageRef, DeckRecipeV1 } from './recipe.d.mts'
import type { DeckSource } from './source.d.mts'
import type { TextMeasurer } from './measure.d.mts'

export type DeckGenerateOptions = {
  /** 文字测量；浏览器里传 createCanvasTextMeasurer()，Node 里不传时用估算。 */
  measure?: TextMeasurer
  /**
   * 二维码图片（PNG data URL），给 qr 页用；适配层 loadDeckQrImage(source.qrUrl) 生成。
   * 不给时 qr 页只有网址文字。
   */
  qrImage?: string | null
}

export type DeckPageKindOption = {
  kind: Exclude<DeckPageKind, 'text' | 'blank'>
  /** 中文名，如「每题一页」。 */
  label: string
  /** 勾上后会生成几页。 */
  pageCount: number
  /** 开始页默认勾不勾（distractor、qr 默认不勾）。 */
  defaultSelected: boolean
}

/** 开始页用：这组题能生成哪几类页、各几页。没有数据的类不列。顺序就是课件里的顺序。 */
export declare function deckPageKindOptions(source: DeckSource, options?: DeckGenerateOptions): DeckPageKindOption[]

/** 一键生成整套：按 deckPageKindOptions 的顺序，只出勾上的类。title 不给时用「<卷名> · <题组名> 讲评」。 */
export declare function generateDeckRecipe(
  source: DeckSource,
  kinds: readonly DeckPageKind[],
  options?: DeckGenerateOptions & { title?: string },
): DeckRecipeV1

/** 「加一页」用：一类页的全部页（如每题一页的 4 页）。这类没有数据时为空数组。 */
export declare function generatePagesOfKind(
  source: DeckSource,
  kind: Exclude<DeckPageKind, 'text' | 'blank'>,
  options?: DeckGenerateOptions,
): DeckPage[]

/**
 * 「重新生成这一页」：按 page.origin.ref 重新生成同一页，保留 page.id。
 * 老师自己加的页（origin 为 null），或题库里已没有这部分内容时为 null。
 */
export declare function regenerateDeckPage(source: DeckSource, page: DeckPage, options?: DeckGenerateOptions): DeckPage | null

/** 生成一页（按来源）。没有这部分内容时为 null。 */
export declare function generateDeckPage(source: DeckSource, ref: DeckPageRef, options?: DeckGenerateOptions): DeckPage | null

/** 「加一页」里的文字页：标题 + 正文两个文本框，内容是占位字。 */
export declare function createTextPage(): DeckPage
/** 空白页：只有底色。 */
export declare function createBlankPage(): DeckPage

/** 页面类型中文名（缩略图、加一页面板用）。 */
export declare const DECK_PAGE_KIND_LABELS: Readonly<Record<DeckPageKind, string>>

/** 配色（取自 DESIGN.md）。 */
export declare const DECK_COLORS: Readonly<Record<'paper' | 'ink' | 'muted' | 'slate' | 'line' | 'answer' | 'answerBg' | 'head' | 'white', string>>
/** 装饰元素的角色（顶条、短横线、分栏线）：不参与「生成块不重叠」检查。 */
export declare const DECK_DECORATION_ROLES: readonly string[]
