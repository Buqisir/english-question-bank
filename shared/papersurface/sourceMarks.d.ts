/** Type declarations for `shared/papersurface/sourceMarks.mjs` (keep .d.mts and .d.ts in sync). */
export function displaySourceMarks<T extends string>(marks: ReadonlyArray<T> | undefined): ReadonlyArray<T> | undefined
export function sourceMarksAttr(marks: ReadonlyArray<string> | undefined): string | undefined
export function displaysBold(marks: ReadonlyArray<string> | undefined): boolean
