/**
 * 换设备不丢（个人空间 N5）：本机仍是第一份，断网照常用；登录的学生顺手在服务器存一份。
 *
 * - 写：先进本机的待发队列（localStorage，刷新、断网都不丢），停手约 2 秒合并成一次批量 PUT；
 *   切走页面（pagehide / 转到后台）时用 keepalive 补发一次。失败不提示，队列留着，
 *   下次操作、下次回到页面或下次打开网站再发。同一条只留最新一份，慢网上不会越堆越多。
 * - 读：打开首页 / 题本时 GET 一次，按 shared/learner-resume/merge.mjs 的规则和本机合并。
 * 没登录（或代理账号）不发任何请求。
 */
import { apiFetch } from '../../services/httpClient.ts'
import { MAX_BATCH_ITEMS, type LearnerResumeKind } from '../../../../shared/learner-resume/merge.mjs'

export type ResumeItem<V = unknown> = { kind: LearnerResumeKind; scope: string; key: string; value: V; touchedAt: string }
export type ServerResumeItem<V = unknown> = { key: string; value: V; touchedAt: string; updatedAt: string }

const FLUSH_DELAY_MS = 2000
const PENDING_PREFIX = 'eqb-resume-pending'
const ENDPOINT = '/api/learner-resume'

const pendingKey = (learnerId: string) => `${PENDING_PREFIX}:${learnerId}`
const itemId = (item: Pick<ResumeItem, 'kind' | 'scope' | 'key'>) => JSON.stringify([item.kind, item.scope, item.key])

function storage(): Storage | null {
  try { return typeof window !== 'undefined' ? window.localStorage : null } catch { return null }
}

function readPending(learnerId: string): ResumeItem[] {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(pendingKey(learnerId)) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((item): item is ResumeItem =>
      typeof item?.kind === 'string' && typeof item?.scope === 'string' && typeof item?.key === 'string'
      && typeof item?.touchedAt === 'string' && typeof item?.value === 'object') : []
  } catch { return [] }
}

function writePending(learnerId: string, items: ResumeItem[]) {
  try {
    const store = storage()
    if (!store) return
    if (items.length) store.setItem(pendingKey(learnerId), JSON.stringify(items))
    else store.removeItem(pendingKey(learnerId))
  } catch { /* 本机存不下时只是这次不同步。 */ }
}

let learner: string | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let inFlight = false
let listening = false
/** 切走页面时 visibilitychange 和 pagehide 常常连着来：同一批只用 keepalive 发一次。 */
let lastKeepalive = ''

/** AuthGate 换账号会整页重挂 App；这里只记当前是谁，换人时不把上一个人的队列发出去。 */
export function setResumeLearner(learnerId: string | null) {
  if (learner === learnerId) return
  learner = learnerId
  if (timer) { clearTimeout(timer); timer = null }
  if (!learnerId || typeof window === 'undefined') return
  if (!listening) {
    listening = true
    window.addEventListener('pagehide', () => { void flushResume({ keepalive: true }) })
    document.addEventListener('visibilitychange', () => {
      void flushResume({ keepalive: document.visibilityState === 'hidden' })
    })
    window.addEventListener('online', () => { void flushResume() })
  }
  if (readPending(learnerId).length) void flushResume()
}

export function resumeLearner() {
  return learner
}

/** 记一条（同一条只留最新的一份），稍后合并发出。 */
export function queueResume(items: ResumeItem[]) {
  const learnerId = learner
  if (!learnerId || !items.length) return
  const merged = new Map(readPending(learnerId).map(item => [itemId(item), item]))
  // 本机的改动是先后发生的，后记的就是最新的。
  for (const item of items) merged.set(itemId(item), item)
  writePending(learnerId, [...merged.values()])
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { timer = null; void flushResume() }, FLUSH_DELAY_MS)
}

/** 把待发队列发出去；发成功的从队列里删掉（发送期间又改过的那条留着下次发）。 */
export async function flushResume({ keepalive = false } = {}) {
  const learnerId = learner
  if (!learnerId || (inFlight && !keepalive)) return
  const pending = readPending(learnerId)
  if (!pending.length) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  const batch = pending.slice(0, MAX_BATCH_ITEMS)
  const body = JSON.stringify({ items: batch })
  if (keepalive) {
    if (body === lastKeepalive) return
    lastKeepalive = body
  } else inFlight = true
  try {
    const response = await apiFetch(ENDPOINT, {
      method: 'PUT', cache: 'no-store', keepalive,
      headers: { 'Content-Type': 'application/json' },
      body,
    })
    if (learner !== learnerId) return
    // 400 是这批里有本机旧数据不合规矩：丢掉这批，免得一直卡住后面的。其他失败留着下次再发。
    if (!response.ok && response.status !== 400) return
    const sent = new Map(batch.map(item => [itemId(item), item.touchedAt]))
    writePending(learnerId, readPending(learnerId).filter(item => sent.get(itemId(item)) !== item.touchedAt))
    if (pending.length > batch.length && !keepalive) setTimeout(() => { void flushResume() }, 0)
  } catch {
    // 断网：留着，下次再发。
  } finally {
    if (!keepalive) inFlight = false
  }
}

/** 读服务器上的一份；读不到（断网、没登录）返回 null，页面照用本机的。 */
export async function fetchResume<V>(kind: LearnerResumeKind, scope = '', signal?: AbortSignal): Promise<ServerResumeItem<V>[] | null> {
  if (!learner) return null
  const query = new URLSearchParams({ kind, ...(scope && { scope }) })
  try {
    const response = await apiFetch(`${ENDPOINT}?${query}`, { cache: 'no-store', signal })
    if (!response.ok) return null
    const result = await response.json() as { items?: ServerResumeItem<V>[] }
    return Array.isArray(result?.items) ? result.items : null
  } catch {
    return null
  }
}

/** 还没发出去的本机改动，合并服务器那份时它们优先（服务器还不知道）。 */
export function pendingResume(kind: LearnerResumeKind, scope: string): Map<string, ResumeItem> {
  const learnerId = learner
  if (!learnerId) return new Map()
  return new Map(readPending(learnerId).filter(item => item.kind === kind && item.scope === scope).map(item => [item.key, item]))
}
