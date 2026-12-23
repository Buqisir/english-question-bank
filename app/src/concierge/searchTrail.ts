/**
 * searchTrail — 一次搜索和它之后的点开、加入草稿卷，用随机 searchId 串起来报给服务器（BUB-631）。
 *
 * 只记提交后出了结果的搜索，不记打字过程。贴一段英文找原卷的不发原文，只发字数。
 * 点开 / 加入只在题组属于「眼前这次搜索」的结果、或和结果同卷（sibling）时才记，同一次搜索里同一个目标只记一次；
 * 清空搜索框或再搜一次，前一次就断开。纯逻辑，不碰界面。
 */

import { isPastedEnglish } from '../../../shared/search-log/pasted.mjs'
import type { ConciergeSearchHit, ConciergeSearchHints } from './conciergeSearch.ts'
import { aggregatePaperResults } from './aggregatePaperResults.ts'

export type SearchLogSource = 'server' | 'local' | 'locate'

export type SearchLogEntry =
  | {
      event: 'search'
      searchId: string
      visit: string
      query?: string
      pasted?: true
      queryLength: number
      hits: number
      source: SearchLogSource
      weak?: true
      relaxed: ConciergeSearchHints['relaxed']
      topGroupIds: string[]
    }
  | { event: 'opened' | 'added'; searchId: string; visit: string; groupId: string; rank: number; sibling?: true }
  | { event: 'opened'; searchId: string; visit: string; paperId: string; rank: number }

export type SearchTrailInput = {
  query: string
  source: SearchLogSource
  hits: ConciergeSearchHit[]
  relaxed?: ConciergeSearchHints['relaxed']
  weak?: boolean
}

// 服务器写入前会打码并截到 200 字；这里只防超长输入撑大请求。
const QUERY_MAX_CHARS = 1000
const TOP_GROUPS = 10

// crypto.randomUUID 只在 https 和 localhost 有；手机连局域网地址调试时没有它。
function randomId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

type Search = { searchId: string; hits: ConciergeSearchHit[]; seen: Set<string> }

export function createSearchTrail({ send }: { send: (entry: SearchLogEntry) => void }) {
  const visit = randomId()
  let current: Search | null = null

  // 记录出任何错都不能影响找题。
  const report = (build: () => SearchLogEntry | null) => {
    try {
      const entry = build()
      if (entry) send(entry)
    } catch (error) {
      console.warn('[search-log]', error)
    }
  }

  const paperRank = (search: Search, paperId: string | null | undefined) => (paperId
    ? aggregatePaperResults(search.hits).findIndex((paper) => paper.groups[0]?.group.canonicalPaperId === paperId) + 1 : 0)

  const noteGroup = (search: Search | null, event: 'opened' | 'added', groupId: string, paperId?: string | null) => report(() => {
    if (!search || search.seen.has(`${event}:${groupId}`)) return null
    const hitRank = search.hits.findIndex((hit) => hit.group.id === groupId) + 1
    const rank = hitRank || paperRank(search, paperId)
    if (!rank) return null
    search.seen.add(`${event}:${groupId}`)
    return { event, searchId: search.searchId, visit, groupId, rank, ...(hitRank ? {} : { sibling: true as const }) }
  })

  return {
    clear() {
      current = null
    },
    begin({ query, source, hits, relaxed = [], weak = false }: SearchTrailInput) {
      report(() => {
        const searchId = randomId()
        current = { searchId, hits, seen: new Set() }
        const pasted = source === 'locate' || isPastedEnglish(query)
        return {
          event: 'search', searchId, visit,
          ...(pasted ? { pasted: true as const } : { query: query.slice(0, QUERY_MAX_CHARS) }),
          queryLength: query.length,
          hits: hits.length,
          source,
          ...(weak ? { weak: true as const } : {}),
          relaxed,
          topGroupIds: hits.slice(0, TOP_GROUPS).map((hit) => hit.group.id),
        }
      })
    },
    opened: (groupId: string, paperId?: string | null) => noteGroup(current, 'opened', groupId, paperId),
    /** 点「加入」时先取住眼前这次搜索，服务器确认后再记：确认前又搜了别的，也不会算错。 */
    startAdd: () => {
      const search = current
      return (groupId: string, paperId?: string | null) => noteGroup(search, 'added', groupId, paperId)
    },
    /** 点「看整卷」：没有具体题组，记卷号；名次是这份卷在结果里排第几行（没筛选时的顺序）。 */
    paperOpened: (paperId: string) => report(() => {
      if (!current || current.seen.has(`paper:${paperId}`)) return null
      const rank = paperRank(current, paperId)
      if (!rank) return null
      current.seen.add(`paper:${paperId}`)
      return { event: 'opened', searchId: current.searchId, visit, paperId, rank }
    }),
  }
}
