export declare const PAPER_COVER_NAME_RULES: Readonly<{
  rulesetId: string
  lineWidthPt: number
  maxFontSizePt: number
  minFontSizePt: number
  stepPt: number
  matrixFontSizePt: number
  matrixLineHeightPt: number
  matrixItemGapEm: number
  segmentGapEm: number
}>
export type PaperCoverName =
  | { kind: 'line'; text: string; fontSizePt: number; fits: boolean }
  | { kind: 'matrix'; lead: string; matrix: string[][]; rest: string; fontSizePt: number; fits: boolean }
export declare function boldTextWidthPt(text: string, sizePt: number): number
export declare function matrixWidthPt(rows: string[][]): number
export declare function lightTrimPaperName(paperName: string): string
export declare function paperCoverName(input: {
  sourceType?: string | null
  paperId?: string | null
  paperName?: string | null
  /** 送审门禁、verify 用：对照表过期时抛 PAPER_COVER_NAME_STALE。默认只警告。 */
  strict?: boolean
}): PaperCoverName | null
export declare function paperCoverNameText(cover: PaperCoverName | null): string | null
export declare function coverNameChunks(text: string): string[]
