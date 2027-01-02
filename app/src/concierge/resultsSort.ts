/**
 * 搜索结果的排序（BUB-807）：默认按相关度；「最新」按考试年月，不是收录日期。
 * 浏览页本来就按考试年月从新到旧排（defaultFeed.ts），所以只有搜索结果要选。
 */
import type { ConciergeSearchHit } from './conciergeSearch.ts'

export type ResultsSort = 'relevance' | 'newest'

const examMonth = ({ group }: ConciergeSearchHit) =>
  (Number.isFinite(group.year) ? group.year : 0) * 100 + (group.month ?? 0)

/** 年月一样的保持原来的相关度先后；没有年份的排最后，没有月份的排在那一年最后（同 buildDefaultFeed）。 */
export function sortHits<T extends ConciergeSearchHit>(hits: T[], sort: ResultsSort): T[] {
  return sort === 'newest' ? [...hits].sort((a, b) => examMonth(b) - examMonth(a)) : hits
}
