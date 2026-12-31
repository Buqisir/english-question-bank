/**
 * 语法考点视图的纯函数：层级节点和 URL、手机逐层、前端筛选、出处。层级本身在 shared/grammar-single-blank/hierarchy.mjs。不碰 React 和网络。
 */
import {
  GRAMMAR_FACETS,
  grammarAnswerFacetLabel,
  grammarAnswerRouteLabel,
  grammarFacetLabel,
  grammarRouteLabel,
  grammarRoutesOf,
} from '../../../../shared/grammar-single-blank/labels.mjs'
import {
  findGrammarNode,
  nonFiniteRoleOf,
  type GrammarTreeNode,
} from '../../../../shared/grammar-single-blank/hierarchy.mjs'
import type { GrammarBlankItem } from '../../services/grammarSingleBlank.ts'
import { grammarSourceLine } from '../../../../shared/grammar-single-blank/sourceLine.mjs'

/** 手机「现在练」一组最多几道（规划线程 12-10 定 10）。 */
export const PRACTICE_SET_SIZE = 10
/** 一张练习纸最多几道（answers 批量接口上限 50）。 */
export const SHEET_MAX_ITEMS = 50

/** 树里默认展开到第二层：第一层（有提示词 / 无提示词）都开着。 */
export function defaultExpanded(tree: readonly GrammarTreeNode[]): Set<string> {
  return new Set(tree.map(node => node.id))
}

/** 讲评栏「同考点的空」等老链接只带 facet / route：换成树里的节点 id（路线没单列就停在考点或成分上）。 */
export function resolveLegacyNode(tree: readonly GrammarTreeNode[], facetKey: string | null, route: string | null): string | null {
  if (!facetKey) return null
  const facet = findGrammarNode(tree, facetKey)
  if (!facet) return null
  if (!route) return facetKey
  const stack = [...facet.node.children]
  while (stack.length) {
    const node = stack.pop()!
    if (node.kind === 'route' && node.route === route) return node.id
    stack.push(...node.children)
  }
  const role = nonFiniteRoleOf(route)
  if (role && findGrammarNode(tree, `${facetKey}~${role}`)) return `${facetKey}~${role}`
  return facetKey
}

/** 手机上这一层是「往下点的列表」还是「题目列表」：大类、下面还分成分的考点是列表；其余是题目（路线做成胶囊）。 */
export function phoneScreen(node: GrammarTreeNode | null): 'root' | 'list' | 'items' {
  if (!node) return 'root'
  if (node.kind === 'category') return 'list'
  if (node.kind === 'facet' && node.children.some(child => child.kind === 'role')) return 'list'
  return 'items'
}

/** 手机题目页顶上的路线胶囊：在路线上时给它的兄弟，在考点 / 成分上时给它下面的路线。 */
export function routeChipsFor(found: { node: GrammarTreeNode; path: GrammarTreeNode[] } | null): { owner: GrammarTreeNode; routes: GrammarTreeNode[] } | null {
  if (!found) return null
  const owner = found.node.kind === 'route' ? found.path.at(-2) : found.node
  if (!owner) return null
  const routes = owner.children.filter(child => child.kind === 'route')
  return routes.length ? { owner, routes } : null
}

/** 右侧标题的完整路径：「有提示词 / 动词 / 非谓语动词 / 作状语」。 */
export function pathLabels(path: readonly GrammarTreeNode[]): string[] {
  return path.map(node => node.label)
}

/** 题目行上的路线小标签：只给叫法表里有的（没叫法的英文键不露）。 */
export function routeTag(item: GrammarBlankItem): string | null {
  if (!item.route || !grammarRoutesOf(item.facetKey).includes(item.route)) return null
  return grammarRouteLabel(item.facetKey, item.route)
}

/** 并发拉几个考点的题（选上层 = 它下面全部考点），一次最多 4 个请求。 */
export async function mapLimited<T, R>(list: readonly T[], limit: number, task: (value: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length)
  let next = 0
  async function worker() {
    while (next < list.length) {
      const at = next++
      out[at] = await task(list[at])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker))
  return out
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

/** 出处一行：「2023年新课标Ⅰ卷 第 62 题」，多套卷收录时加「等 N 套」；卷名用不了时只写「2024 高考真题」，绝不露内部编号。
 * 规则在 shared（草稿卷导出的答案页同用一个）。 */
export function sourceLine(item: GrammarBlankItem): string {
  return grammarSourceLine(item.sources)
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

export { grammarAnswerFacetLabel, grammarAnswerRouteLabel, grammarFacetLabel }
