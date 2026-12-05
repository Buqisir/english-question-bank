export const PAPER_SLICE_MAX_GROUPS: number
export function readSliceGroupIds(values: unknown): string[]
export function sliceOpenPayload<C, A, F>(input: { consumption: C; asset: A; figures: F }, groupIds: string[]): {
  consumption: C; asset: A; figures: F; groupIds: string[]
}
export function assertScreenSlice<C>(consumption: C, paperId: string, groupIds: ReadonlyArray<string>): C
