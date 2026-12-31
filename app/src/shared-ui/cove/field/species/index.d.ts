export type FieldSpecies = {
  key: string
  zh: string
  en: string
  alias?: string
  /** 哪里的花。 */
  place: string
  /** 那里的人怎么叫它。 */
  local?: { text: string; roman: string; lang: string; code: string } | null
  /** 打苞前只看得到叶子：[英文, 中文]。 */
  leaf: [string, string]
  sentence: string
  gloss: string
  /** 第几天开满。 */
  full: number
  height: number
}
export declare const SPECIES: Record<string, FieldSpecies>
