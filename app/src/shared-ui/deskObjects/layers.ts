/** 露几层边：1 份不叠，2、4、8、16 份各多一层，最多 4 层。厚薄看得出多少，但不用数。 */
export function deskLayers(count: number): number {
  return count > 1 ? Math.min(4, Math.floor(Math.log2(count))) : 0
}
