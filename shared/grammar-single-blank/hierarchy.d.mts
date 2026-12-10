export declare const ROUTE_MIN_ITEMS: number
export declare const OTHER_ROUTE: 'other'
export declare const NON_FINITE_ROLES: ReadonlyArray<{ role: string; label: string; prefixes: string[] }>
export declare function nonFiniteRoleOf(route: string | null | undefined): string | null
export type GrammarTreeNode = {
  id: string
  kind: 'category' | 'facet' | 'role' | 'route'
  label: string
  count: number
  facetKey?: string
  role?: string
  route?: string
  children: GrammarTreeNode[]
}
export declare function buildGrammarTree(facetCounts: ReadonlyArray<{ facetKey: string; count: number; routes?: ReadonlyArray<{ route: string; count: number }> }>): GrammarTreeNode[]
export declare function findGrammarNode(tree: readonly GrammarTreeNode[], id: string | null | undefined): { node: GrammarTreeNode; path: GrammarTreeNode[] } | null
export declare function facetKeysUnder(node: GrammarTreeNode | null | undefined): string[]
export declare function itemInGrammarNode(node: GrammarTreeNode | null | undefined, item: { facetKey: string; route: string | null }, path?: readonly GrammarTreeNode[]): boolean
export declare function grammarFacetTrail(facetKey: string): string[]
