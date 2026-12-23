/**
 * 搜索结果先按篇章排还是按卷排（BUB-523，2026-12-23）。
 *
 * 老师要拿走的是一篇（加入草稿卷的最小单位是篇章），所以默认篇章在前。
 * 例外：搜的就是某套卷（「温州二模」「2024 新课标I卷」），整卷的篇章几乎都中了，这时按卷排才对。
 * 只看命中盖住了多少，不猜查询里的字：服务器检索和本地检索都适用。
 */
import type { QuestionGroupCard } from '../domain/questionBank.ts'
import type { PaperResult } from './aggregatePaperResults.ts'

export type ResultsView = 'passages' | 'papers'

/** 按篇章看时一批多少篇。 */
export const PASSAGE_PAGE_SIZE = 20

const WHOLE_PAPER_COVERAGE = 0.8

export function defaultResultsView(results: readonly PaperResult[], questionGroups: readonly QuestionGroupCard[]): ResultsView {
  const paperIds = new Set<string>()
  let hits = 0
  for (const paper of results) {
    const id = paper.groups[0]?.group.canonicalPaperId
    // 认不出整卷的（其他来源）没法算盖住多少，照篇章算。
    if (!id) return 'passages'
    paperIds.add(id)
    hits += paper.hitContext.hitGroupIds.length
  }
  if (!hits) return 'passages'
  const all = questionGroups.reduce((sum, group) => sum + (group.canonicalPaperId && paperIds.has(group.canonicalPaperId) ? 1 : 0), 0)
  return all > 0 && hits / all >= WHOLE_PAPER_COVERAGE ? 'papers' : 'passages'
}
