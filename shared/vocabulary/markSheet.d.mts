export type MarkState = 'marked' | 'empty' | 'unsure'
export type MarkBox = { state: MarkState; ratio: number; fine: number; point: [number, number] }
export type MarkPoint = [number, number]
export const MARK_SHEET_PAGE_SIZE: number
export const MARK_SHEET: Readonly<{ rowsPerColumn: number; boxSize: number; done: MarkPoint; codeBits: number; codeStart: number; codeStep: number }>
export function markSheetBoxes(count: number): Array<{ spelling: MarkPoint; meaning: MarkPoint }>
export function markSheetCode(sheetId: string, page: number): number[]
export function matchMarkSheetPage(code: number[], sheetId: string, pageCount: number): number | null
export function readMarkSheet(image: { gray: Uint8Array; width: number; height: number }, count: number): {
  boxes: Array<{ spelling: MarkBox; meaning: MarkBox }>
  done: MarkBox
  code: number[]
  project: (point: MarkPoint) => MarkPoint
} | null
