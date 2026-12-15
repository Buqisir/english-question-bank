import { useEffect, useSyncExternalStore } from 'react'
import { apiFetch, apiPath } from '../../services/httpClient.ts'
import { useCurrentUser } from '../../auth/AuthGate.tsx'

/**
 * 社区「N 人用过」（ADR-0029，规划文档 C1）：批量取卷和题组的用过人数。
 *
 * 同一帧里各处要的编号攒成一次 GET /api/community/summary；结果在页面里缓存 5 分钟。
 * 服务器只回满 3 人的编号，没回的就是「不显示」，这里记成 null，不再重复问。
 * 取不到（网络、401）也记成 null：人数是次要信息，不报错、不重试。
 */

export type CommunityUsage = { usedBy: number; usedByRecent: number | null }
/** 两维评价（C2）满 5 人时的汇总；difficulty 是 -2..2 或 'split'（看法不一）。 */
export type CommunityRatingSummary = {
  ratedBy: number
  worthShare: number
  difficulty: -2 | -1 | 0 | 1 | 2 | 'split'
  qualityScore: number
  lowerBound: number
}
type Entry = { value: CommunityUsage | null; rating: CommunityRatingSummary | null; at: number }
type Summary = {
  papers?: Record<string, CommunityUsage>
  groups?: Record<string, CommunityUsage>
  ratings?: { papers?: Record<string, CommunityRatingSummary>; groups?: Record<string, CommunityRatingSummary> }
}

const TTL_MS = 5 * 60_000
const MAX_IDS_PER_REQUEST = 80
const cache = new Map<string, Entry>()
const inFlight = new Set<string>()
const queued = new Set<string>()
const listeners = new Set<() => void>()
let version = 0
let flushTimer: ReturnType<typeof setTimeout> | null = null

// 缓存键带上当前账号：同一个标签页里换了账号（Owner 退出、成员登录），不会读到上一个账号看得到的人数。
const paperKey = (user: string, id: string) => `${user}|p:${id}`
const groupKey = (user: string, id: string) => `${user}|g:${id}`

function notify() {
  version += 1
  for (const listener of listeners) listener()
}

function fresh(key: string, now: number) {
  const entry = cache.get(key)
  return Boolean(entry && now - entry.at < TTL_MS)
}

async function requestBatch(user: string, keys: string[]) {
  const prefix = `${user}|`
  const papers = keys.filter(key => key.startsWith(`${prefix}p:`)).map(key => key.slice(prefix.length + 2))
  const groups = keys.filter(key => key.startsWith(`${prefix}g:`)).map(key => key.slice(prefix.length + 2))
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
  for (const id of papers) {
    cache.set(paperKey(user, id), { value: summary.papers?.[id] ?? null, rating: summary.ratings?.papers?.[id] ?? null, at })
  }
  for (const id of groups) {
    cache.set(groupKey(user, id), { value: summary.groups?.[id] ?? null, rating: summary.ratings?.groups?.[id] ?? null, at })
  }
  for (const key of keys) inFlight.delete(key)
  notify()
}

function flush() {
  flushTimer = null
  const byUser = new Map<string, string[]>()
  for (const key of queued) {
    const user = key.slice(0, key.indexOf('|'))
    byUser.set(user, [...(byUser.get(user) ?? []), key])
  }
  queued.clear()
  for (const [user, keys] of byUser) {
    for (let start = 0; start < keys.length; start += MAX_IDS_PER_REQUEST) {
      void requestBatch(user, keys.slice(start, start + MAX_IDS_PER_REQUEST))
    }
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

/** 难度五档的说法（以近三年全国卷为参照）。 */
export const RATING_DIFFICULTY_LABEL: Record<-2 | -1 | 0 | 1 | 2, string> = {
  [-2]: '比高考容易很多',
  [-1]: '比高考略易',
  0: '和高考相当',
  1: '比高考略难',
  2: '比高考难很多',
}

/** 「6 人评 · 值得做 83% · 比高考略难」；不到 5 人（服务器不回）时返回 null。 */
export function ratingLabel(rating: CommunityRatingSummary | null | undefined): string | null {
  if (!rating?.ratedBy) return null
  const difficulty = rating.difficulty === 'split' ? '难度看法不一' : RATING_DIFFICULTY_LABEL[rating.difficulty]
  return `${rating.ratedBy} 人评 · 值得做 ${rating.worthShare}% · ${difficulty}`
}

/** 列表行、顶栏那一小段次要文字：用过人数和评价，有哪段出哪段。 */
export function communityLine(usage: CommunityUsage | null | undefined, rating: CommunityRatingSummary | null | undefined): string | null {
  const parts = [usedByLabel(usage), ratingLabel(rating)].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

const SHORT_DIFFICULTY: Record<-2 | -1 | 0 | 1 | 2, string> = { [-2]: '容易很多', [-1]: '略易', 0: '难度相当', 1: '略难', 2: '难很多' }

/** 手机卷名那一行放不下整句：有评价时只出「值得做 83% · 略难」，没有时出「12 人用过」。 */
export function communityShortLine(usage: CommunityUsage | null | undefined, rating: CommunityRatingSummary | null | undefined): string | null {
  if (rating?.ratedBy) {
    return `值得做 ${rating.worthShare}% · ${rating.difficulty === 'split' ? '难度看法不一' : SHORT_DIFFICULTY[rating.difficulty]}`
  }
  return usedByLabel(usage)
}

/** 评价刚提交：把这一份卷 / 这个题组的缓存作废并重新问（服务器那边也有几分钟缓存，人数可能晚一点变）。 */
export function forgetCommunitySummary(kind: 'paper' | 'group', id: string) {
  const suffix = `|${kind === 'paper' ? 'p' : 'g'}:${id}`
  const stale = [...cache.keys()].filter(key => key.endsWith(suffix))
  for (const key of stale) cache.delete(key)
  want(stale)
  notify()
}

/**
 * 取一批卷和题组的用过人数。返回的两个查表函数在结果到了以后会让组件重新渲染。
 * 编号列表变了才发新请求（按内容比较，不按数组引用）。
 */
export function useCommunityUsage(paperIds: readonly (string | null | undefined)[], groupIds: readonly (string | null | undefined)[] = []) {
  useSyncExternalStore(subscribe, () => version, () => version)
  const user = useCurrentUser()?.id ?? ''
  const papers = [...new Set(paperIds.filter((id): id is string => Boolean(id)))]
  const groups = [...new Set(groupIds.filter((id): id is string => Boolean(id)))]
  const signature = `${user}|${papers.join(',')}|${groups.join(',')}`
  useEffect(() => {
    want([...papers.map(id => paperKey(user, id)), ...groups.map(id => groupKey(user, id))])
    // signature 已经覆盖 papers 和 groups 的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])
  return {
    paper: (id: string | null | undefined) => (id ? cache.get(paperKey(user, id))?.value ?? null : null),
    group: (id: string | null | undefined) => (id ? cache.get(groupKey(user, id))?.value ?? null : null),
    paperRating: (id: string | null | undefined) => (id ? cache.get(paperKey(user, id))?.rating ?? null : null),
    groupRating: (id: string | null | undefined) => (id ? cache.get(groupKey(user, id))?.rating ?? null : null),
  }
}
