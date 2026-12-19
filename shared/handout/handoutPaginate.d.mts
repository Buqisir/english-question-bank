export type HandoutLine = { top: number; bottom: number; glue?: boolean }
export type HandoutUnit = { top: number; bottom: number; kind: 'p' | 'q' | 'o' | 'cell'; title: boolean; chars: number; text?: string; bold?: boolean; passage?: boolean }
export type HandoutMeasured = { height: number; lines: HandoutLine[] | null }
export type HandoutPaginateItem = HandoutMeasured & { id: string; keepWithNext?: boolean; keepWithPrev?: boolean; pageBreak?: boolean; half?: boolean; framed?: boolean }
export type HandoutFrag = { id: string; page: number; y: number; fromY: number; toY: number; col?: 0 | 1 }
export declare function groupLineRects(rects: Iterable<DOMRect>, originTop: number): HandoutLine[]
export declare function measureHandoutBlock(el: Element, textEl: Element | null, options?: { textOnly?: boolean }): HandoutMeasured
export declare function textLineRects(textEl: Element): DOMRect[]
export declare function paginateHandout(items: HandoutPaginateItem[], bodyHeight: number): { frags: HandoutFrag[]; pageCount: number }
export declare function textUnits(textEl: Element, originTop: number): HandoutUnit[]
export declare function markLineGlue(lines: HandoutLine[], units: HandoutUnit[]): HandoutLine[]
export declare function handoutLooseBreaks(items: HandoutPaginateItem[], frags: HandoutFrag[], bodyHeight: number): { page: number; room: number; need: number; id: string }[]
