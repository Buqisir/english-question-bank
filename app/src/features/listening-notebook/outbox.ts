// 听力作答发件箱（听力作答底座 A，2026-12-10）：核对时先存本机，再发；断网、关页、服务器忙时留着，
// 页面加载、恢复联网、回到前台时补发。每道题带客户端 id，服务器按 (账号, id) 去重，重发不会记两次。
// 不用 Service Worker（规划：学生有网但网差，补发就够）。
// - 每条记下当时的账号，补发前核对当前登录的是同一个人，不是就不发、留着（换账号不把前一个人的作答记到后一个人名下）。
// - 未登录的分享页不进发件箱。
// - 上限 200 条、7 天，超出丢最旧的并记一次日志。
// - 未核对的选项草稿不在这里（归个人空间 learner_resume_items）。
import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import type { AttemptItem, DictationCauseInfo, DictationSave } from './api'

export const OUTBOX_KEY = 'eqb.listening.outbox.v1'
export const OUTBOX_MAX_ITEMS = 200
export const OUTBOX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export type PracticeEntry = 'notebook' | 'mistakes' | 'similar' | 'paper' | 'today' | 'replay'

export type PracticeSession = {
  id: string
  entry: PracticeEntry
  paperId: string
  segmentId: string | null
  notebookId?: string | null
  startedAt?: string | null
  checkedAt?: string | null
  plays?: number | null
  unlimited?: boolean | null
  revealed?: boolean | null
  device?: 'narrow' | 'wide' | null
}

export type AttemptsBody = { items: (AttemptItem & { clientId: string })[]; occurredAt: string; session?: PracticeSession }

type Pending = { id: string; userId: string; path: '/api/listening-attempts' | '/api/listening-dictations'; body: object; queuedAt: number }

const newId = () => crypto.randomUUID()

function read(): Pending[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.id === 'string' && typeof item.userId === 'string') : []
  } catch {
    return []
  }
}

function write(items: Pending[]) {
  try {
    if (items.length) localStorage.setItem(OUTBOX_KEY, JSON.stringify(items))
    else localStorage.removeItem(OUTBOX_KEY)
  } catch {
    // 本机存不下（隐私模式、满了）：这次只能直接发，不影响做题。
  }
}

/** 留下 7 天内、最新的 200 条；丢了的记一次日志。 */
export function trimOutbox(items: Pending[], now = Date.now()) {
  const kept = items.filter(item => now - item.queuedAt <= OUTBOX_MAX_AGE_MS).slice(-OUTBOX_MAX_ITEMS)
  if (kept.length < items.length) console.warn(`[listening-outbox] 丢弃 ${items.length - kept.length} 条超过 7 天或超出 200 条的待发作答`)
  return kept
}

function remove(id: string) {
  write(read().filter(item => item.id !== id))
}

/** 能不能再试：断网、超时、服务器忙、登录过期都留着；请求本身不对（4xx）的丢掉，再发也一样。 */
const retryable = (status: number) => status === 401 || status === 408 || status === 429 || status >= 500

let flushing: Promise<void> | null = null
/** 正在补发时又进来的记录不在这一轮的快照里：这一轮顺利发完就再跑一轮，不用等下一次触发。 */
let queuedDuringFlush = false

/** 把这个账号的待发记录按顺序发出去；遇到发不出去的就停，下次再来。 */
export function flushOutbox(userId: string | null | undefined): Promise<void> {
  if (!userId || typeof window === 'undefined') return Promise.resolve()
  if (flushing) return flushing
  // flushing 在登记之后才清，而且只清自己：以前在 async 函数的 finally 里清，没有待发记录时函数同步跑完，
  // 清在登记之前，flushing 就永远停在已完成的 promise 上，这一页之后的作答都不再发（D 第二批的浏览器检查发现）。
  queuedDuringFlush = false
  const run = (async (): Promise<boolean> => {
    for (const item of read().filter(entry => entry.userId === userId)) {
      let response: Response
      try {
        response = await apiFetchKeepingNetworkErrors(item.path, {
          method: 'POST', cache: 'no-store', keepalive: true,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(item.body),
        })
      } catch {
        return false
      }
      if (response.ok) remove(item.id)
      // 登录过期、限流：后面的也发不出去，停。服务器出错：可能只是这一条的问题，留着它、接着发后面的（审查 Nit 7）。
      // 502/503/504 是整个服务暂时不可用，也停，别每次把 200 条都发一遍。
      else if ([401, 429, 502, 503, 504].includes(response.status)) return false
      else if (retryable(response.status)) continue
      else {
        console.warn(`[listening-outbox] 服务器拒收一条作答（${response.status}），已丢弃`)
        remove(item.id)
      }
    }
    return true
  })()
  const done = run.then(finished => {
    if (flushing === done) flushing = null
    if (finished && queuedDuringFlush) void flushOutbox(userId)
  }, () => { if (flushing === done) flushing = null })
  flushing = done
  return done
}

function enqueue(userId: string, path: Pending['path'], body: object) {
  const item: Pending = { id: newId(), userId, path, body, queuedAt: Date.now() }
  if (flushing) queuedDuringFlush = true
  write(trimOutbox([...read(), item]))
  return item
}

/** 核对后记一批作答：给每题配客户端 id，先进发件箱再发。不等结果、不打扰学生。 */
export function sendAttempts(userId: string | null | undefined, body: { items: AttemptItem[]; session?: PracticeSession }) {
  if (!userId) return
  const full: AttemptsBody = {
    ...body, occurredAt: new Date().toISOString(), items: body.items.map(item => ({ ...item, clientId: newId() })),
  }
  enqueue(userId, '/api/listening-attempts', full)
  void flushOutbox(userId)
}

/**
 * 记一次听写，要服务器判的错因，所以先直接发；断网时进发件箱留着补发，并照旧抛错让页面提示。
 * 带 id 的是改已有那条（对照后点「不认识」），不进发件箱：原来那条补发到了以后学生还能再点。
 */
export async function sendDictation(userId: string | null | undefined, dictation: DictationSave & { sessionId?: string }) {
  const body = dictation.id ? dictation : { ...dictation, clientId: newId(), occurredAt: new Date().toISOString() }
  let response: Response
  try {
    response = await apiFetchKeepingNetworkErrors('/api/listening-dictations', {
      method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
  } catch (error) {
    if (userId && !dictation.id) enqueue(userId, '/api/listening-dictations', body)
    throw error
  }
  if (!response.ok && retryable(response.status) && userId && !dictation.id) enqueue(userId, '/api/listening-dictations', body)
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) throw Object.assign(new Error(result?.code ?? `HTTP ${response.status}`), { status: response.status, code: result?.code })
  return result as { id: string; cause: DictationCauseInfo }
}

let listening: { userId: string; stop: () => void } | null = null

/** 页面挂上时调：立刻补发一次，之后恢复联网、回到前台时再补。返回卸载函数。 */
export function startListeningOutbox(userId: string | null | undefined) {
  if (!userId || typeof window === 'undefined') return () => {}
  if (listening?.userId === userId) return () => {}
  listening?.stop()
  const flush = () => { void flushOutbox(userId) }
  const visible = () => { if (document.visibilityState === 'visible') flush() }
  window.addEventListener('online', flush)
  document.addEventListener('visibilitychange', visible)
  const stop = () => {
    window.removeEventListener('online', flush)
    document.removeEventListener('visibilitychange', visible)
    if (listening?.userId === userId) listening = null
  }
  listening = { userId, stop }
  flush()
  return stop
}

/** 这台设备上属于这个账号、还没发出去的条数（页面要提示「有 N 条待同步」时用）。 */
export function pendingCount(userId: string | null | undefined) {
  return userId ? read().filter(item => item.userId === userId).length : 0
}
