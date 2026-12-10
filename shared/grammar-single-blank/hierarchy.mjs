// 语法单空题库的考点层级（Owner 2026-12-10 13:1x PT 定，规划线程转达）：
// 有提示词 / 无提示词 → 大类 → 考点 →（非谓语多一层：按成分）→ 判断路线。
// 入口一「语法考点」左栏、手机逐层列表、以后单元学习都引用这一份；叫法在 labels.mjs。
// 节点 id：大类用点号路径（given.verb）；考点就是 facetKey；非谓语的成分是 `${facetKey}~成分`。
// 路线层不在这里写死：按库里实际题数现算（不少于 5 道才单列，其余并「其他」），见 routeLayer。

import { GRAMMAR_FACETS, grammarRouteLabel, grammarRoutesOf } from './labels.mjs'

export const ROUTE_MIN_ITEMS = 5
export const OTHER_ROUTE = 'other'

const NON_FINITE = 'grammar-fill.given.verb.non-finite'

/** 非谓语按成分：按路线键前缀归类。顺序就是显示顺序；前缀长的写在前（object-complement 先于 object）。 */
export const NON_FINITE_ROLES = [
  { role: 'adverbial', label: '作状语', prefixes: ['adverbial-'] },
  { role: 'attributive', label: '作定语', prefixes: ['attributive-'] },
  { role: 'object', label: '作宾语', prefixes: ['object-verb-', 'object-form-', 'object-wh-', 'object-preposition', 'object-but-'] },
  { role: 'subject', label: '作主语', prefixes: ['subject-direct-', 'subject-infinitive', 'subject-passive-', 'subject-fixed-'] },
  { role: 'predicative', label: '作表语', prefixes: ['predicative-'] },
  { role: 'object-complement', label: '作宾补', prefixes: ['object-complement-'] },
  { role: 'subject-complement', label: '作主补', prefixes: ['subject-complement-'] },
  // Owner 列的是上面 7 个；库里还有少量同位语，单列一个（0 道不显示）。
  { role: 'appositive', label: '作同位语', prefixes: ['appositive-'] },
]

export function nonFiniteRoleOf(route) {
  if (!route) return null
  return NON_FINITE_ROLES.find(entry => entry.prefixes.some(prefix => route.startsWith(prefix)))?.role ?? null
}

const facet = (facetKey, label) => ({ facetKey, label })

/** 静态层级。facet 节点的 label 是树里的短叫法（右侧标题用完整路径，所以两个「代词」不会混）。 */
const TREE = [
  {
    id: 'given', label: '有提示词', children: [
      { id: 'given.verb', label: '动词', children: [facet('grammar-fill.given.verb.finite', '谓语动词'), facet(NON_FINITE, '非谓语动词')] },
      { id: 'given.noun', label: '名词', children: [facet('grammar-fill.given.noun.number', '名词的数'), facet('grammar-fill.given.noun.genitive', '名词的格')] },
      { id: 'given.adjective', label: '形容词和副词', children: [facet('grammar-fill.given.adjective.comparison', '比较等级')] },
      {
        id: 'given.conversion', label: '词形转换', children: [
          { id: 'given.conversion.to-noun', label: '变名词', children: [
            facet('grammar-fill.given.conversion.noun-to-noun', '名词→名词'),
            facet('grammar-fill.given.conversion.adjective-to-noun', '形容词→名词'),
            facet('grammar-fill.given.conversion.verb-to-noun', '动词→名词'),
          ] },
          { id: 'given.conversion.to-adjective', label: '变形容词', children: [
            facet('grammar-fill.given.conversion.noun-to-adjective', '名词→形容词'),
            facet('grammar-fill.given.conversion.adjective-to-adjective', '形容词→形容词'),
            facet('grammar-fill.given.conversion.verb-to-adjective', '动词→形容词'),
          ] },
          { id: 'given.conversion.to-adverb', label: '变副词', children: [
            facet('grammar-fill.given.conversion.adjective-to-adverb', '形容词→副词'),
            facet('grammar-fill.given.conversion.verb-to-adverb', '动词→副词'),
          ] },
          { id: 'given.conversion.to-verb', label: '变动词', children: [
            facet('grammar-fill.given.conversion.noun-to-verb', '名词→动词'),
          ] },
        ],
      },
      facet('grammar-fill.given.pronoun', '代词'),
      facet('grammar-fill.given.numeral', '数词'),
    ],
  },
  {
    id: 'no-hint', label: '无提示词', children: [
      facet('grammar-fill.no-hint.article', '冠词'),
      facet('grammar-fill.no-hint.preposition', '介词'),
      facet('grammar-fill.no-hint.pronoun', '代词（it、that、those）'),
      { id: 'no-hint.conjunction', label: '连词和从句', children: [
        facet('grammar-fill.no-hint.conjunction.coordinating', '并列连词'),
        facet('grammar-fill.no-hint.conjunction.relative-clause', '定语从句'),
        facet('grammar-fill.no-hint.conjunction.noun-clause', '名词性从句'),
        facet('grammar-fill.no-hint.conjunction.adverbial-clause', '状语从句'),
        facet('grammar-fill.no-hint.conjunction.cleft', '强调句'),
      ] },
    ],
  },
]

function routeEntries(facetKey, routeCounts, unrouted, scope) {
  // scope：只算这些路线（非谓语某个成分下的）；null 表示整个考点。
  const order = grammarRoutesOf(facetKey)
  const rank = route => { const at = order.indexOf(route); return at < 0 ? order.length : at }
  const inScope = [...routeCounts].filter(([route]) => !scope || scope(route))
  const big = inScope.filter(([, count]) => count >= ROUTE_MIN_ITEMS).sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1])
  const total = inScope.reduce((sum, [, count]) => sum + count, 0) + (scope ? 0 : unrouted)
  // 够数的不到两条就不分路线层（规划线程 12-10 验收意见）。
  if (big.length < 2) return []
  const nodes = big.map(([route, count]) => ({ route, label: grammarRouteLabel(facetKey, route), count }))
  const rest = total - big.reduce((sum, [, count]) => sum + count, 0)
  if (rest > 0) nodes.push({ route: OTHER_ROUTE, label: '其他', count: rest })
  return nodes
}

/**
 * 按库里的题数把层级填成一棵树：每个节点 { id, label, count, kind, facetKey?, role?, route?, children }。
 * kind：category（大类）| facet（考点）| role（非谓语成分）| route（路线）。0 道的节点去掉。
 * @param {Array<{facetKey: string, count: number, routes?: Array<{route: string, count: number}>}>} facetCounts  /facets 接口的 facets
 */
export function buildGrammarTree(facetCounts) {
  const byFacet = new Map(facetCounts.map(entry => [entry.facetKey, entry]))
  function facetNode(spec) {
    const entry = byFacet.get(spec.facetKey)
    const count = entry?.count ?? 0
    if (!count) return null
    const routeCounts = new Map((entry.routes ?? []).filter(r => r.route).map(r => [r.route, r.count]))
    const unrouted = count - [...routeCounts.values()].reduce((sum, value) => sum + value, 0)
    let children
    if (spec.facetKey === NON_FINITE) {
      const roleNodes = NON_FINITE_ROLES.map(({ role, label }) => {
        const scope = route => nonFiniteRoleOf(route) === role
        const roleCount = [...routeCounts].filter(([route]) => scope(route)).reduce((sum, [, n]) => sum + n, 0)
        if (!roleCount) return null
        const id = `${spec.facetKey}~${role}`
        return { id, kind: 'role', label, count: roleCount, facetKey: spec.facetKey, role,
          children: routeEntries(spec.facetKey, routeCounts, 0, scope).map(r => ({ id: `${id}~${r.route}`, kind: 'route', facetKey: spec.facetKey, role, ...r, children: [] })) }
      }).filter(Boolean)
      const placed = roleNodes.reduce((sum, node) => sum + node.count, 0)
      if (count - placed > 0) roleNodes.push({ id: `${spec.facetKey}~${OTHER_ROUTE}`, kind: 'role', label: '其他', count: count - placed, facetKey: spec.facetKey, role: OTHER_ROUTE, children: [] })
      children = roleNodes
    } else {
      children = routeEntries(spec.facetKey, routeCounts, unrouted, null)
        .map(r => ({ id: `${spec.facetKey}~${r.route}`, kind: 'route', facetKey: spec.facetKey, ...r, children: [] }))
    }
    return { id: spec.facetKey, kind: 'facet', label: spec.label, count, facetKey: spec.facetKey, children }
  }
  function walk(spec) {
    if (spec.facetKey) return facetNode(spec)
    const children = spec.children.map(walk).filter(Boolean)
    if (!children.length) return null
    return { id: spec.id, kind: 'category', label: spec.label, count: children.reduce((sum, node) => sum + node.count, 0), children }
  }
  return TREE.map(walk).filter(Boolean)
}

/** 在树里找节点，连同从根到它的路径（含它自己）。找不到返回 null。 */
export function findGrammarNode(tree, id) {
  if (!id) return null
  const stack = tree.map(node => [node, [node]])
  while (stack.length) {
    const [node, path] = stack.pop()
    if (node.id === id) return { node, path }
    for (const child of node.children) stack.push([child, [...path, child]])
  }
  return null
}

/** 节点下面所有考点（选上层 = 选它下面全部）。 */
export function facetKeysUnder(node) {
  if (!node) return []
  if (node.facetKey) return [node.facetKey]
  return node.children.flatMap(facetKeysUnder)
}

/** 判断一道题在不在这个节点下。route 节点的「其他」= 同一范围里没单列的路线。 */
export function itemInGrammarNode(node, item, path = []) {
  if (!node) return true
  if (node.kind === 'category') return facetKeysUnder(node).includes(item.facetKey)
  if (item.facetKey !== node.facetKey) return false
  if (node.kind === 'facet') return true
  if (node.kind === 'role') {
    if (node.role !== OTHER_ROUTE) return nonFiniteRoleOf(item.route) === node.role
    return !NON_FINITE_ROLES.some(entry => entry.role === nonFiniteRoleOf(item.route))
  }
  // route
  if (node.role && nonFiniteRoleOf(item.route) !== node.role) return false
  if (node.route !== OTHER_ROUTE) return item.route === node.route
  const parent = path.at(-2)
  const listed = new Set((parent?.children ?? []).map(child => child.route).filter(route => route && route !== OTHER_ROUTE))
  return !listed.has(item.route)
}

/** 考点键 → 它在层级里的大类路径叫法（「有提示词 / 动词」），给练习纸、讲评栏等只知道考点的地方用。 */
export function grammarFacetTrail(facetKey) {
  function search(nodes, trail) {
    for (const spec of nodes) {
      if (spec.facetKey === facetKey) return [...trail, spec.label]
      if (spec.children) {
        const found = search(spec.children, [...trail, spec.label])
        if (found) return found
      }
    }
    return null
  }
  return search(TREE, []) ?? [GRAMMAR_FACETS.find(f => f.facetKey === facetKey)?.label ?? facetKey]
}
