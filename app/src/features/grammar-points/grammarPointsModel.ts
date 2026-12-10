/**
 * 语法考点视图的纯函数：考点分组、路线并「其他」、前端筛选、题面拼字。不碰 React 和网络。
 */
import {
  GRAMMAR_FACET_GROUPS,
  GRAMMAR_FACETS,
  grammarFacetLabel,
  grammarRouteLabel,
  grammarRoutesOf,
} from '../../../../shared/grammar-single-blank/labels.mjs'
import type { GrammarBlankItem, GrammarFacetCount } from '../../services/grammarSingleBlank.ts'
import { paperHeadline } from '../../concierge/paperHeadline.ts'
import { shortPaperName } from '../../concierge/paperShortName.ts'

/** 路线层只单列题数够的（规划线程 12-10 定：每条不少于 5 道），不够的并进「其他」。 */
export const ROUTE_MIN_ITEMS = 5
export const OTHER_ROUTE = 'other'
/** 手机「现在练」一组最多几道（规划线程 12-10 定 10）。 */
export const PRACTICE_SET_SIZE = 10
/** 一张练习纸最多几道（answers 批量接口上限 50）。 */
export const SHEET_MAX_ITEMS = 50

export type FacetGroupView = {
  key: string
  label: string
  facets: Array<{ facetKey: string; label: string; count: number }>
}

export function facetGroups(counts: GrammarFacetCount[]): FacetGroupView[] {
  const byKey = new Map(counts.map((entry) => [entry.facetKey, entry.count]))
  return GRAMMAR_FACET_GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    facets: GRAMMAR_FACETS
      .filter((facet) => facet.group === group.key && (byKey.get(facet.facetKey) ?? 0) > 0)
      .map((facet) => ({ facetKey: facet.facetKey, label: facet.label, count: byKey.get(facet.facetKey) ?? 0 })),
  })).filter((group) => group.facets.length > 0)
}

export type RouteView = { route: string; label: string; count: number }

/** 一个考点的路线层：够数的按表里的顺序单列，其余（含没标路线的）并成「其他」放最后。够数的不到两条时不分层。 */
export function routeViews(facetKey: string, items: GrammarBlankItem[]): RouteView[] {
  const counts = new Map<string, number>()
  for (const item of items) {
    const key = item.route ?? OTHER_ROUTE
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const order = grammarRoutesOf(facetKey)
  const rank = (route: string) => {
    const at = order.indexOf(route)
    return at < 0 ? order.length : at
  }
  const big = [...counts].filter(([route, count]) => route !== OTHER_ROUTE && count >= ROUTE_MIN_ITEMS)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1])
  const otherCount = items.length - big.reduce((sum, [, count]) => sum + count, 0)
  const views = big.map(([route, count]) => ({ route, label: grammarRouteLabel(facetKey, route), count }))
  if (otherCount > 0 && views.length > 0) views.push({ route: OTHER_ROUTE, label: '其他', count: otherCount })
  // 单列的路线不到两条（只有「某路线 + 其他」）就不分层：层级只在真能分开时才出现（规划线程 12-10 验收意见）。
  return big.length >= 2 ? views : []
}

export function inRoute(item: GrammarBlankItem, route: string | null, routes: RouteView[]): boolean {
  if (!route || routes.length === 0) return true
  if (route !== OTHER_ROUTE) return item.route === route
  return !routes.some((view) => view.route !== OTHER_ROUTE && view.route === item.route)
}

export type SourceFilter = 'all' | 'real' | 'mock'
export type ItemFilters = { source: SourceFilter; year: number | null; singleOnly: boolean }
export const DEFAULT_FILTERS: ItemFilters = { source: 'all', year: null, singleOnly: false }

const primary = (item: GrammarBlankItem) => item.sources[0]

export function matchesFilters(item: GrammarBlankItem, filters: ItemFilters): boolean {
  if (filters.singleOnly && item.contextKind !== 'single') return false
  if (filters.source !== 'all' && !item.sources.some((source) => source.real === (filters.source === 'real'))) return false
  if (filters.year !== null && !item.sources.some((source) => source.year === filters.year)) return false
  return true
}

export function yearsOf(items: GrammarBlankItem[]): number[] {
  const years = new Set<number>()
  for (const item of items) for (const source of item.sources) if (source.year) years.add(source.year)
  return [...years].sort((a, b) => b - a)
}

export function hasMock(items: GrammarBlankItem[]): boolean {
  return items.some((item) => item.sources.some((source) => !source.real))
}

/** 卷名能不能直接给人看：导题占位名（source / paper）、内部编号、空串都不行。 */
function usableTitle(title: string | undefined, paperId: string): boolean {
  const text = title?.trim() ?? ''
  if (!text || text === paperId) return false
  if (/^(source|paper|untitled)$/iu.test(text)) return false
  return !/^[a-z0-9][a-z0-9._-]*$/iu.test(text)
}

/** 出处一行：「2023 新课标I卷 第 62 题」，模拟卷带「模拟」，多套卷收录时加「等 N 套」。卷名用找题卷行同一套短名；
 * 卷名不能用时只写「2024 高考真题」「2026 模拟卷」，绝不露内部编号。 */
export function sourceLine(item: GrammarBlankItem): string {
  const source = primary(item)
  if (!source) return ''
  const more = item.sources.length > 1 ? ` 等 ${item.sources.length} 套` : ''
  const yearPrefix = source.year ? `${source.year} ` : ''
  if (!usableTitle(source.title, source.paperId)) {
    return `${yearPrefix}${source.real ? '高考真题' : '模拟卷'} 第 ${source.blankNo} 题${more}`
  }
  const raw = source.title.replace(/[-－—]\s*答案版$/u, '')
  const name = shortPaperName(paperHeadline(raw, null, source.year))
  const year = source.year && !name.startsWith(String(source.year)) ? yearPrefix : ''
  return `${year}${name}${source.real ? '' : ' 模拟'} 第 ${source.blankNo} 题${more}`
}

/** 从一类里随机抽 n 道（Fisher–Yates，不改原数组）。 */
export function sampleItems<T>(items: readonly T[], n: number, random: () => number = Math.random): T[] {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy.slice(0, n)
}

/** 练习纸默认排法：按考点分组（照考点表的顺序），组内真题在前、年份新在前。 */
export function sheetOrder(items: GrammarBlankItem[]): GrammarBlankItem[] {
  const facetRank = new Map(GRAMMAR_FACETS.map((facet, index) => [facet.facetKey, index]))
  return [...items].sort((a, b) => (facetRank.get(a.facetKey) ?? 99) - (facetRank.get(b.facetKey) ?? 99)
    || Number(primary(b)?.real) - Number(primary(a)?.real)
    || (primary(b)?.year ?? 0) - (primary(a)?.year ?? 0))
}

export function facetTitle(facetKey: string | null): string {
  return facetKey ? grammarFacetLabel(facetKey) : '语法考点'
}

export { grammarFacetLabel, grammarRouteLabel }
