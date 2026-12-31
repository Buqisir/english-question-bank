import type { CanonicalFigureBlock } from '../paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'

export const FIGURE_PARAGRAPH_JOIN: string
export const FIGURE_WHOLE: 'whole'
export function figureContrast(a: string, b: string): number
export function figureLinks(block: CanonicalFigureBlock): ReadonlyArray<null | {
  readonly kind: 'link' | 'rail'
  readonly at?: number
  readonly last?: boolean
  readonly into: ReadonlyArray<boolean>
  readonly out: boolean
  readonly lines: ReadonlyArray<string>
}>
export type FigureBlockNode = {
  readonly tag: string
  readonly attrs: Readonly<Record<string, string>>
  readonly style?: Readonly<Record<string, string>>
  readonly children: ReadonlyArray<FigureBlockNode | string>
}

export function figureBlockTree(block: CanonicalFigureBlock, options?: {
  interactive?: boolean
  layout?: 'wide' | 'stacked'
  idPrefix?: string
  imageHref?: string
  width?: string
}): FigureBlockNode
export function figureBlockHtml(tree: FigureBlockNode | string): string
export function figureBlockRuns(block: CanonicalFigureBlock): ReadonlyArray<{ readonly text: string; readonly marks?: ReadonlyArray<string> }>
