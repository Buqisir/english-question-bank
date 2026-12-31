// 找题检索第一期（BUB-502）：GET /api/search/groups。服务器按画像、搜法、英文关键词和英文原文的词面索引排序，
// 只回题组号、命中字段和命中的查询词段。索引没建好（503 warming）、限流、断网时回 null，页面退回浏览器里的检索。
import { apiFetch, apiPath } from './httpClient.ts'

export type GroupSearchField = 'profile' | 'phrases' | 'phrasesEn' | 'keywords' | 'prompt' | 'english'
export type GroupSearchRelaxed = 'year' | 'genre' | 'section' | 'family'

export type GroupSearchResponse = {
  version: string
  parsed: {
    family: string | null
    genre: string | null
    year: number | null
    sectionLetters: string[]
    unsupported: 'listening' | null
    text: string
  }
  relaxed: GroupSearchRelaxed[]
  hits: Array<{ groupId: string; matchedFields: GroupSearchField[]; matchedSegments: string[] }>
}

// 服务器 3 秒没回就退回本地检索，不让老师干等（本地检索原来是即刻出结果的）。
const GROUP_SEARCH_TIMEOUT_MS = 3000

export async function fetchGroupSearch(query: string, signal?: AbortSignal): Promise<GroupSearchResponse | null> {
  try {
    const timeout = AbortSignal.timeout(GROUP_SEARCH_TIMEOUT_MS)
    const response = await apiFetch(apiPath(`/api/search/groups?q=${encodeURIComponent(query)}`), {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) {
      // 冷启动的 503 warming、429 都要把正文收掉，不让请求一直挂着（词典第二档 12-11 的坑）。
      await response.body?.cancel().catch(() => undefined)
      return null
    }
    const data = (await response.json()) as GroupSearchResponse
    return Array.isArray(data?.hits) ? data : null
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
}
