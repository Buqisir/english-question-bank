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
}

export declare const FIELD_KINDS: readonly KeepsakeKind[]
export declare const FIELD_SPECIES: readonly string[]
export declare const FEED_BRANCH_DAYS: readonly number[]
export declare const FEED_SOW_DAYS: readonly number[]
export declare const FIELD_PLOTS: number
export declare function fieldSpecies(coveSeed: string, kind: string): string | null
export declare function coveField(coveSeed: string, items: ReadonlyArray<{ id: string; kind: string; day: string; occurredAt: string }>): FieldPlant[]
