// 弱点概览的取行规则（单放一个文件：组件文件只导出组件，快速刷新才认得出；也方便检查脚本直接导入）。
import { STEM_TYPES } from '../../../../shared/listening-rec/taxonomy.mjs'

import type { SkillCell } from './api'

export type { SkillCell }

/** 做过不满这个数的设问类型不列（和数据底座 weakestStem 的 minSeen=3 一致）。 */
export const SKILLS_MIN_SEEN = 3

export const stemLabel = (key: string) => (STEM_TYPES as Record<string, string>)[key] ?? null

/** 要画的行：认得的设问类型、做过 ≥ 3 道，分数从低到高（一样低时做过多的在前）。 */
export function skillRows(stem: readonly SkillCell[]) {
  return stem
    .filter(cell => cell.seen >= SKILLS_MIN_SEEN && stemLabel(cell.key))
    .toSorted((a, b) => a.score - b.score || b.seen - a.seen)
}

/** 带「只看这类错题」的那一行：最靠前、有错、而且列表里真有这类错题的。 */
export function weakestRow(rows: readonly SkillCell[], mistakesByStem: ReadonlyMap<string, number>) {
  return rows.find(cell => cell.wrong > 0 && (mistakesByStem.get(cell.key) ?? 0) > 0) ?? null
}
