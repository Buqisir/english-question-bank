/**
 * Grammar-fill facet labels. Personal teaching frameworks are retired.
 * Keys and labels come from shared/grammar-single-blank/labels.mjs; the registry
 * name remains compatible with existing consumers and drift checks.
 */
import { GRAMMAR_FACETS, isAdverbAnswer } from '../../../../shared/grammar-single-blank/labels.mjs'

export const FACET_FRAMEWORKS: Record<string, { labelZh: string }> = Object.fromEntries(
  GRAMMAR_FACETS.map(({ facetKey, label }) => [facetKey, { labelZh: label }]),
)

/** 讲评栏考点行：ago 要写副词，规则在 shared/grammar-single-blank/labels.mjs。 */
export function grammarFacetLabelZh(facetKey: string, answer?: string | null): string {
  if (isAdverbAnswer(facetKey, answer)) return '副词'
  return FACET_FRAMEWORKS[facetKey]?.labelZh ?? ''
}
