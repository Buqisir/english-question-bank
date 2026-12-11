// 导出 PPT（课件台一期，BUB-473）：@openmaic/exporter 出 pptx，再补「点击出现」和 DEFLATE 重新打包。
// shared/deck 不直接 import 第三方包：三个库由调用方注入（浏览器里是 app/src/features/deck/openmaic/ 适配层，
// Node 检查里从 app/node_modules 取），这样全站只有适配层一个地方 import @openmaic/*。
import type { DeckPage, DeckRecipeV1, DeckSlide } from './recipe.d.mts'

export type DeckExportDeps = {
  /** @openmaic/exporter/pptx 的 exportPptx。 */
  exportPptx: (slides: unknown[], options: { speakerNotes?: readonly (string | undefined)[]; onWarning?: (message: string, error?: unknown) => void }) => Promise<Blob>
  /** @openmaic/dsl 的 normalizeSlide。 */
  normalizeSlide: (slide: DeckSlide) => unknown
  /** jszip 的默认导出（JSZip 类）。 */
  JSZip: unknown
}

export type DeckExportOptions = {
  /**
   * 答案怎么放：'click'（默认）答案元素在 PowerPoint 里点击出现，按 revealSteps 分步；
   * 'shown' 答案直接显示；'hidden' 去掉答案元素（学生版：接口留着，一期页面不放入口）。
   * 'click' 时某个答案元素在 pptx 里对不上形状或对出多个，这个答案改为直接显示并 onWarning，
   * 绝不把动画挂到别的形状上。
   */
  answers?: 'click' | 'shown' | 'hidden'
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
}

export declare function exportDeckPptx(recipe: DeckRecipeV1, deps: DeckExportDeps, options?: DeckExportOptions): Promise<DeckExportResult>

/**
 * 补丁本身（导出检查也单独用）：给 pptx 的第 i 页按 steps[i] 加点击出现（淡入）的时间线，
 * 每步一次点击、组内同时出现；再整体 DEFLATE 重新打包。steps[i] 里是该页上元素的 id，
 * 用 elements[i]（该页导出时的元素，顺序照画布）把元素对到 pptx 里的形状。
 */
export declare function addClickReveal(
  pptx: Blob | Uint8Array | ArrayBuffer,
  pages: readonly { elements: DeckSlide['elements']; steps: string[][] }[],
  JSZip: unknown,
  onWarning?: (message: string) => void,
): Promise<Blob | Uint8Array>

export type DeckPptxShape = { tag: string; id: string; x: number | null; y: number | null; cx: number | null; cy: number | null }
/** pptx 一页 XML 里的顶层形状（id 和几何，EMU）。 */
export declare function slideShapes(xml: string): DeckPptxShape[]
/**
 * 把一页的答案步骤对到形状 id：按导出器 0.1.0 每种元素出几个形状逐个对，再核对几何。
 * shown 是对不上或对出多个、改为直接显示的元素。
 */
export declare function matchRevealShapes(
  shapes: readonly DeckPptxShape[],
  elements: DeckSlide['elements'],
  steps: string[][],
): { groups: string[][]; shown: { id: string; reason: string }[] }

export type { DeckPage }
