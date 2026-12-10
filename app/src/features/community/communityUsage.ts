import { useEffect, useSyncExternalStore } from 'react'
import { apiFetch, apiPath } from '../../services/httpClient.ts'

/**
 * 社区「N 人用过」（ADR-0029，规划文档 C1）：批量取卷和题组的用过人数。
 *
 * 同一帧里各处要的编号攒成一次 GET /api/community/summary；结果在页面里缓存 5 分钟。
 * 服务器只回满 3 人的编号，没回的就是「不显示」，这里记成 null，不再重复问。
 * 取不到（网络、401）也记成 null：人数是次要信息，不报错、不重试。
 */

export type CommunityUsage = { usedBy: number; usedByRecent: number | null }
type Entry = { value: CommunityUsage | null; at: number }
type Summary = { papers?: Record<string, CommunityUsage>; groups?: Record<string, CommunityUsage> }

const TTL_MS = 5 * 60_000
const MAX_IDS_PER_REQUEST = 300
const cache = new Map<string, Entry>()
const inFlight = new Set<string>()
const queued = new Set<string>()
const listeners = new Set<() => void>()
let version = 0
let flushTimer: ReturnType<typeof setTimeout> | null = null

const paperKey = (id: string) => `p:${id}`
const groupKey = (id: string) => `g:${id}`

function notify() {
  version += 1
  for (const listener of listeners) listener()
}

function fresh(key: string, now: number) {
  const entry = cache.get(key)
  return Boolean(entry && now - entry.at < TTL_MS)
}

async function requestBatch(keys: string[]) {
  const papers = keys.filter(key => key.startsWith('p:')).map(key => key.slice(2))
  const groups = keys.filter(key => key.startsWith('g:')).map(key => key.slice(2))
  const params = new URLSearchParams()
  if (papers.length) params.set('papers', papers.join(','))
  if (groups.length) params.set('groups', groups.join(','))
  let summary: Summary = {}
  try {
    const response = await apiFetch(apiPath(`/api/community/summary?${params}`))
    if (response.ok) summary = await response.json() as Summary
  } catch {
    summary = {}
  }
  const at = Date.now()
  for (const id of papers) cache.set(paperKey(id), { value: summary.papers?.[id] ?? null, at })
  for (const id of groups) cache.set(groupKey(id), { value: summary.groups?.[id] ?? null, at })
  for (const key of keys) inFlight.delete(key)
  notify()
}

function flush() {
  flushTimer = null
  const keys = [...queued]
  queued.clear()
  for (let start = 0; start < keys.length; start += MAX_IDS_PER_REQUEST) {
    void requestBatch(keys.slice(start, start + MAX_IDS_PER_REQUEST))
  }
}

function want(keys: string[]) {
  const now = Date.now()
  let added = false
  for (const key of keys) {
    if (fresh(key, now) || inFlight.has(key)) continue
    inFlight.add(key)
    queued.add(key)
    added = true
  }
  if (added && !flushTimer) flushTimer = setTimeout(flush, 0)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 测试用：清掉页面里的缓存。 */
export function resetCommunityUsageCache() {
  cache.clear()
  inFlight.clear()
  queued.clear()
  notify()
}

/** 「12 人用过」；没满门槛或还没取到时返回 null。 */
export function usedByLabel(usage: CommunityUsage | null | undefined): string | null {
  return usage?.usedBy ? `${usage.usedBy} 人用过` : null
}

/**
 * 取一批卷和题组的用过人数。返回的两个查表函数在结果到了以后会让组件重新渲染。
 * 编号列表变了才发新请求（按内容比较，不按数组引用）。
 */
export function useCommunityUsage(paperIds: readonly (string | null | undefined)[], groupIds: readonly (string | null | undefined)[] = []) {
  useSyncExternalStore(subscribe, () => version, () => version)
  const papers = [...new Set(paperIds.filter((id): id is string => Boolean(id)))]
  const groups = [...new Set(groupIds.filter((id): id is string => Boolean(id)))]
  const signature = `${papers.join(',')}|${groups.join(',')}`
  useEffect(() => {
    want([...papers.map(paperKey), ...groups.map(groupKey)])
    // signature 已经覆盖 papers 和 groups 的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])
  return {
    paper: (id: string | null | undefined) => (id ? cache.get(paperKey(id))?.value ?? null : null),
    group: (id: string | null | undefined) => (id ? cache.get(groupKey(id))?.value ?? null : null),
  }
}
