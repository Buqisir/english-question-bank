/**
 * searchTrail — 一次搜索和它之后的点开、加入草稿卷，用随机 searchId 串起来报给服务器（BUB-631）。
 *
 * 只记提交后出了结果的搜索，不记打字过程。贴一段英文找原卷的不发原文，只发字数。
 * 点开 / 加入只在题组属于「眼前这次搜索」的结果时才记，同一次搜索里同一个目标只记一次；
 * 清空搜索框或再搜一次，前一次就断开。纯逻辑，不碰界面。
 */

import { isPassageLocateQuery } from '../../../shared/passage-locate/fingerprint.mjs'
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
  | { event: 'opened' | 'added'; searchId: string; visit: string; groupId: string; rank: number }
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

export function createSearchTrail({ send }: { send: (entry: SearchLogEntry) => void }) {
  const visit = randomId()
  let current: { searchId: string; hits: ConciergeSearchHit[]; seen: Set<string> } | null = null

  // 记录出任何错都不能影响找题。
  const report = (build: () => SearchLogEntry | null) => {
    try {
      const entry = build()
      if (entry) send(entry)
    } catch (error) {
      console.warn('[search-log]', error)
    }
  }

  const noteGroup = (event: 'opened' | 'added', groupId: string) => report(() => {
    if (!current || current.seen.has(`${event}:${groupId}`)) return null
    const index = current.hits.findIndex((hit) => hit.group.id === groupId)
    if (index < 0) return null
    current.seen.add(`${event}:${groupId}`)
    return { event, searchId: current.searchId, visit, groupId, rank: index + 1 }
  })

  return {
    clear() {
      current = null
    },
    begin({ query, source, hits, relaxed = [], weak = false }: SearchTrailInput) {
      report(() => {
        const searchId = randomId()
        current = { searchId, hits, seen: new Set() }
        const pasted = source === 'locate' || isPassageLocateQuery(query)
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
    opened: (groupId: string) => noteGroup('opened', groupId),
    added: (groupId: string) => noteGroup('added', groupId),
    /** 点「看整卷」：没有具体题组，记卷号；名次是这份卷在结果里排第几行（没筛选时的顺序）。 */
    paperOpened: (paperId: string) => report(() => {
      if (!current || current.seen.has(`paper:${paperId}`)) return null
      const index = aggregatePaperResults(current.hits).findIndex((paper) => paper.groups[0]?.group.canonicalPaperId === paperId)
      if (index < 0) return null
      current.seen.add(`paper:${paperId}`)
      return { event: 'opened', searchId: current.searchId, visit, paperId, rank: index + 1 }
    }),
  }
}
