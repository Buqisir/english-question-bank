// 文字测量（课件台一期）：生成函数靠它估文本框高度，再留 8% 余量。可注入，方便在 Node 里测。

export type TextRun = {
  text: string
  /** 'en' 用 Times New Roman，'zh' 用 Microsoft YaHei（导出字体名）。 */
  script: 'en' | 'zh'
  bold?: boolean
}

export type TextBlockSpec = {
  /** 一段一项；段与段之间换行。 */
  paragraphs: TextRun[][]
  /** 字号（画布像素）。 */
  fontSize: number
  /** 行高倍数（和 dsl 文本元素的 lineHeight 一样）。 */
  lineHeight: number
  /** 文本框宽度（画布像素），已含左右内边距。 */
  width: number
  /** 段后距（画布像素），默认 0。 */
  paragraphGap?: number
}

export type TextMeasurer = {
  (spec: TextBlockSpec): { height: number; lines: number }
  /** 一小段文字（同一种字体）一行排开的宽度，画布像素。 */
  widthOf: (text: string, fontSize: number, run: { script: 'en' | 'zh'; bold?: boolean }) => number
}

/** 文本框内边距（画布像素，左右上下各一份），和编辑器、导出器的默认值一致。 */
export declare const DECK_TEXT_PADDING: 10
/** 高度余量：8%。 */
export declare const DECK_HEIGHT_MARGIN: 0.08

/** Node 和测试用：按字符宽度表估算（中文 1em，英文按 Times 平均字宽），宁大勿小。 */
export declare function estimateTextMeasurer(): TextMeasurer
/** 浏览器用：OffscreenCanvas / canvas 的 measureText 逐词折行。没有 canvas 时退回估算。 */
export declare function createCanvasTextMeasurer(): TextMeasurer

/** 导出字体名。 */
export declare const DECK_FONT_EN: 'Times New Roman'
export declare const DECK_FONT_ZH: 'Microsoft YaHei'
/** 文本框高度：测出的文字高 + 上下内边距，再留 8% 余量，取整。 */
export declare function boxHeight(measure: TextMeasurer, spec: TextBlockSpec): number

/** 第一段里字符区间 [from, to) 落在哪几行：每行一个矩形，相对文本框左上角（含内边距）。断行和测量同一套。 */
export declare function locateRange(measure: TextMeasurer, spec: TextBlockSpec, from: number, to: number): { x: number; y: number; w: number; h: number }[]
