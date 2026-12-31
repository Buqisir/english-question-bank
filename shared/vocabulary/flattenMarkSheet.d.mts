import type { readMarkSheet } from './markSheet.mjs'
export const MARK_SHEET_ORIGIN: readonly [number, number]
export const A4_SIZE: readonly [number, number]
export function flattenMarkSheet(
  photo: { data: Uint8ClampedArray | Uint8Array; width: number; height: number },
  sheet: NonNullable<ReturnType<typeof readMarkSheet>>,
  count: number,
  perMm?: number,
): { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number }
