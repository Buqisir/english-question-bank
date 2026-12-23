import type { KeepsakeKind } from './keepsakes.mjs'

export type FieldPlant = {
  key: string
  kind: KeepsakeKind
  species: string
  /** 种下那天（用户本地日 YYYY-MM-DD）。 */
  day: string
  feeds: string[]
  seed: number
  form: number
  plot: number
  /** 自己撒种长出来的那株，写母株的 key。 */
  parent: string | null
  /** 开白花的鲁冰花。 */
  white: boolean
  /** 碰巧才有的那两株（昙花、四叶草）是哪天看见的，别的是 null。 */
  found: string | null
  /** 四叶草：又碰见的那个词。 */
  word?: string
}

export declare const FIELD_KINDS: readonly KeepsakeKind[]
export declare const FIELD_SPECIES: readonly string[]
export declare const FOUND_PLANTS: Readonly<Record<string, { species: string; lead: number }>>
export declare const FEED_BRANCH_DAYS: readonly number[]
export declare const FEED_SOW_DAYS: readonly number[]
export declare const FIELD_PLOTS: number
export declare function fieldSpecies(coveSeed: string, kind: string): string | null
export declare function coveField(coveSeed: string, items: ReadonlyArray<{ id: string; kind: string; day: string; occurredAt: string }>): FieldPlant[]
