// 课件用到的中文名，和讲评栏、语法考点页同一份表。
import { GRAMMAR_FACETS } from '../grammar-single-blank/labels.mjs'

export { SKILL_LABELS, TRAP_LABELS } from '../analysisLabels.mjs'

/** 语法填空考点。 */
export const GRAMMAR_POINT_LABELS = Object.freeze(
  Object.fromEntries(GRAMMAR_FACETS.map(({ facetKey, label }) => [facetKey, label])),
)
