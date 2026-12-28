// 导出 PPT（课件台一期，BUB-473）：@openmaic/exporter 出 pptx，再补「点击出现」和 DEFLATE 重新打包。
// shared/deck 不直接 import 第三方包：三个库由调用方注入（浏览器里是 app/src/features/deck/openmaic/ 适配层，
// Node 检查里从 app/node_modules 取），这样全站只有适配层一个地方 import @openmaic/*。
import type { DeckPage, DeckRecipeV1, DeckSlide } from './recipe.d.mts'

export type DeckExportDeps = {
  /** @openmaic/exporter/pptx 的 exportPptx。 */
  exportPptx: (slides: unknown[], options: { ratioPx2Inch?: number; ratioPx2Pt?: number; speakerNotes?: readonly (string | undefined)[]; onWarning?: (message: string, error?: unknown) => void }) => Promise<Blob>
  /** @openmaic/dsl 的 normalizeSlide。 */
  normalizeSlide: (slide: DeckSlide) => unknown
  /** jszip 的默认导出（JSZip 类）。 */
  JSZip: unknown
}

export type DeckExportOptions = {
  /**
   * 答案怎么放：'click'（默认）答案元素在 PowerPoint 里点击出现，按 revealSteps 分步；
   * 'shown' 答案直接显示（每题一页照放映最后一步的样子，不把四张讲解卡叠在一起）；'hidden' 去掉答案元素（学生版：接口留着，一期页面不放入口）。
   * 'click' 时某个答案元素在 pptx 里对不上形状或对出多个，这个答案改为直接显示并 onWarning，
   * 绝不把动画挂到别的形状上。
   */
  answers?: 'click' | 'shown' | 'hidden'
  /**
   * 页面尺寸：'wide'（默认）13.333 × 7.5 英寸，和 PowerPoint、WPS 新建演示一样，老师把页复制进自己的课件不缩小；
   * 'standard' 10 × 5.625 英寸（导出器原样）。两种都是 16:9，版面一样，只是整体缩放。
   */
  size?: 'wide' | 'standard'
  /** 只导出这些页（按页 id，顺序照配方）；不给时导出全部。 */
  pageIds?: readonly string[]
  onWarning?: (message: string) => void
}

export type DeckExportResult = {
  /** 浏览器里是 Blob，Node 里是 Uint8Array。 */
  data: Blob | Uint8Array
  bytes: number
  pages: number
  /** 建议文件名：「<课件标题>.pptx」，去掉文件名不允许的字符。 */
  fileName: string
  /**
   * answers 为 'click' 时，对不上形状、改为直接显示的答案元素个数（0 表示都能点击出现）。
   * 页面用它给老师一句人话提示；onWarning 的文案带元素 id，是给开发看的。
   */
  shownAnswers: number
}

export type DeckPptxSize = { ratioPx2Inch: number; cx: number; cy: number }
/** 两种页面尺寸：ratioPx2Inch 交给导出器，cx/cy 写进 presentation.xml（EMU）。 */
export declare const DECK_PPTX_SIZES: { readonly wide: DeckPptxSize; readonly standard: DeckPptxSize }

export declare function exportDeckPptx(recipe: DeckRecipeV1, deps: DeckExportDeps, options?: DeckExportOptions): Promise<DeckExportResult>

/**
 * 补丁本身（导出检查也单独用）：给 pptx 的第 i 页按 steps[i] 加点击出现（淡入）的时间线，
 * 每步一次点击、组内同时出现，上一步里讲完就收的元素（isTransientRevealId）同时退出；再整体 DEFLATE 重新打包。steps[i] 里是该页上元素的 id，
 * 用 elements[i]（该页导出时的元素，顺序照画布）把元素对到 pptx 里的形状。
 * 每页还会去掉段内重复的 <a:pPr>（见 dedupeParagraphProps）。
 * size 是导出时用的页面尺寸（默认 standard，即导出器原样）；不是 standard 时顺便改写 presentation.xml 的页面尺寸。
 */
export declare function addClickReveal(
  pptx: Blob | Uint8Array | ArrayBuffer,
  pages: readonly { elements: DeckSlide['elements']; steps: string[][] }[],
  JSZip: unknown,
  onWarning?: (message: string) => void,
  size?: DeckPptxSize,
): Promise<Blob | Uint8Array>

/** 一段（<a:p>）里只留段首的 <a:pPr>：导出器给每个 run 都写了一个，不合 OOXML。addClickReveal 对每页都做。 */
export declare function dedupeParagraphProps(xml: string): string

/** 原文、题干、选项文本框的行距改成固定磅值（lineHeight × 字号）：导出器写的是百分比，PPT 里标色块会对不上字。addClickReveal 对每页都做。 */
export declare function exactLineSpacing(xml: string, elements: DeckSlide['elements']): string

export type DeckPptxShape = { tag: string; id: string; x: number | null; y: number | null; cx: number | null; cy: number | null }
/** pptx 一页 XML 里的顶层形状（id 和几何，EMU）。 */
export declare function slideShapes(xml: string): DeckPptxShape[]
/**
 * 把一页的答案步骤对到形状 id：按导出器 0.1.0 每种元素出几个形状逐个对，再核对几何。
 * resolved 是元素 id → 形状 id；shown 是对不上或对出多个、改为直接显示的元素。
 */
export declare function matchRevealShapes(
  shapes: readonly DeckPptxShape[],
  elements: DeckSlide['elements'],
  steps: string[][],
  size?: DeckPptxSize,
): { groups: string[][]; shown: { id: string; reason: string }[]; resolved?: Map<string, string> }

export type { DeckPage }
