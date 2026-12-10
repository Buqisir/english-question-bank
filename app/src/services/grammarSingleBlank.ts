/**
 * 语法单空题库接口（grammar-single-blank-api-v1，后端 server/grammar-single-blank/routes.mjs）。
 * 题面接口不带本空答案；答案、思考点只从 check（一道）和 answers（一批）拿。
 */
import { apiPath, requestJson } from './httpClient.ts'

export type GrammarBlankStem = { before: string; hint: string | null; after: string }

export type GrammarBlankSource = {
  paperId: string
  title: string
  year: number | null
  real: boolean
  sourceType: string | null
  groupId: string
  questionId: string
  blankNo: number
}

export type GrammarBlankItem = {
  itemId: string
  stem: GrammarBlankStem
  facetKey: string
  route: string | null
  contextKind: 'single' | 'context'
  sentenceCount: number
  qcStatus: string
  sources: GrammarBlankSource[]
}

export type GrammarFacetCount = { facetKey: string; count: number; routes: Array<{ route: string; count: number }> }

export type GrammarBlankEvidence = {
  type: string
  text: string
  relation: string | null
  at: { part: 'before' | 'after'; start: number; end: number } | null
}

export type GrammarBlankFeedback = {
  itemId: string
  answers: string[]
  reason: string | null
  teachingNote: string | null
  evidence: GrammarBlankEvidence[]
  facetKey: string
  route: string | null
}

export type GrammarBlankCheck = GrammarBlankFeedback & { correct: boolean }

const BASE = '/api/grammar-single-blank'

export async function fetchGrammarFacets(): Promise<GrammarFacetCount[]> {
  const body = await requestJson<{ facets: GrammarFacetCount[] }>(apiPath(`${BASE}/facets`))
  return body.facets
}

/** 一个考点的全部题（接口每页 ≤50，一个考点最多百来道，前端取全后自己筛真题/年份/单句）。 */
export async function fetchGrammarItemsOfFacet(facetKey: string, signal?: AbortSignal): Promise<GrammarBlankItem[]> {
  const items: GrammarBlankItem[] = []
  let cursor: string | null = null
  for (let page = 0; page < 20; page += 1) {
    const params = new URLSearchParams({ facet: facetKey, limit: '50' })
    if (cursor) params.set('cursor', cursor)
    const body: { items: GrammarBlankItem[]; nextCursor: string | null } =
      await requestJson(apiPath(`${BASE}/items?${params}`), { signal })
    items.push(...body.items)
    cursor = body.nextCursor
    if (!cursor) break
  }
  return items
}

const jsonPost = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

export async function checkGrammarBlank(itemId: string, response: string): Promise<GrammarBlankCheck> {
  return requestJson(apiPath(`${BASE}/check`), jsonPost({ itemId, response }))
}

export async function fetchGrammarBlankAnswers(itemIds: string[]): Promise<{ items: GrammarBlankFeedback[]; missing: string[] }> {
  return requestJson(apiPath(`${BASE}/answers`), jsonPost({ itemIds }))
}
