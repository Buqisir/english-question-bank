// 学习记录待发箱（BUB-654，2026-12-23）：作答、听写、复习卡的「记得/忘了」先存本机，再发给服务器。
// 从 listening-notebook/outbox.ts 长出来的，单词复习原来自己的待传队列也并了进来。页面不直接用 record()，
// 用 features/listening-notebook/outbox.ts 和 services/wordReview.ts 里按种类写好的几个。
// 不用 Service Worker（规划：学生有网但网差，补发就够）。
//
// - 一条记录占一个本机键：两个标签页同时存、同时删，不会用自己手里的旧整表盖掉对方刚存的。
// - 补发挂在登录外壳（AuthGate），不挂在某一页；同一时间只有一个标签页在发（Web Locks）。别的标签页刚删的，
//   这一页可能晚一点才看到（实测机器很忙时有），会再发一次；没有锁的浏览器也会，都靠服务器按编号去重。
// - 存过的不再改：听写对照后再点「不认识」是另存一条（编号后面加 ~时间），发的时候只发最新那条。原来是改同一个键，
//   另一页正在发旧的、还没看到新的时，会把刚点的那一下删掉或盖回去。
// - 按账号分开，只发现在登录的这个人的；请求带 x-eqb-owner，登录的人在别的标签页换了，服务器回 409，记录留着。
// - 发不出去（断网、登录过期、限流、整个服务没起来）就停，等下次；单条出错的留着，先发后面的；服务器明确不收的跳过并记日志。
// - 作答时间在存的那一刻定下，补发不改。
// - 上限 500 条、30 天（服务器收旧作答的上限 MAX_BACKDATE_MS），超出丢最旧的并记日志。
import { useCallback, useSyncExternalStore } from 'react'
import type { AttemptItem } from '../features/listening-notebook/api.ts'
import { KEEPSAKE_TIME_ZONE_HEADER } from '../../../shared/keepsakes/keepsakes.mjs'
import { apiFetchKeepingNetworkErrors } from './httpClient.ts'

export const STUDY_OUTBOX_PREFIX = 'eqb.study-outbox.v1|'
export const STUDY_OUTBOX_MAX_ITEMS = 500
export const STUDY_OUTBOX_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
/** 没有账号的开放模式（本机新装、检查脚本）。 */
export const OPEN_MODE_USER = 'local'

const REVIEW_BATCH = 100
export const REQUEST_TIMEOUT_MS = 30_000
/** 连着这么多条都是服务器出错，多半不是某一条的问题：这一轮先停。 */
const MAX_FAILURES_IN_A_ROW = 5
const RETRY_FIRST_MS = 15_000
const RETRY_MAX_MS = 5 * 60_000
/** fetch keepalive 所有请求合计上限 64 KB，超了直接失败。 */
const KEEPALIVE_MAX_CHARS = 15_000

export type PracticeEntry = 'notebook' | 'find' | 'mistakes' | 'similar' | 'paper' | 'today' | 'replay'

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

export type ReviewRating = 'again' | 'good' | 'easy'
/** 三选一、自己想再翻、新词小测、早就认识。 */
export type ReviewAnswerMode = 'choice' | 'self' | 'quiz' | 'known'

type Bodies = {
  attempts: { items: (AttemptItem & { clientId: string })[]; occurredAt: string; session?: PracticeSession }
  dictation: { clientId: string; occurredAt: string; paperId: string; questionId: string; sentenceId?: string; sentenceText?: string } & Record<string, unknown>
  /** 听写过的句子放进复习。不由页面存：听写发到了，模块自己接着发这一条。 */
  'dictation-card': { paperId: string; questionId: string; sentenceId: string; sentenceText?: string }
  /** 词书的新词还没有卡，cardId 是 null，按 senseKey 认。旧版本存下的只有 cardId。 */
  review: { clientMutationId: string; cardId: string | null; senseKey?: string; rating: ReviewRating; answerMode?: ReviewAnswerMode; reviewedAt: string; durationMs?: number }
}
type Kind = keyof Bodies
type StudyRecord = { [K in Kind]: { id: string; kind: K; userId: string; at: number; tries: number; body: Bodies[K]; /** 复习作答送出去过，服务器可能已经收下了。 */ sent?: true } }[Kind]
type Stored = { key: string; record: StudyRecord }

const ENDPOINT: Record<Kind, string> = {
  attempts: '/api/listening-attempts',
  dictation: '/api/listening-dictation-results',
  'dictation-card': '/api/listening-today/dictation-cards',
  review: '/api/word-review/answers',
}

/** 一条记录现在怎样了。response：服务器的回应；被另一个标签页代发时拿不到，是 null。 */
export type SendState = { status: 'saved'; response: unknown } | { status: 'pending' } | { status: 'rejected' }

/** 还没传上的记录。作答一题一条（一次核对几题就是几条）。 */
export type PendingRecord =
  | { kind: 'attempt'; paperId: string; groupId: string; questionId: string; choice: string | null; marked: boolean; occurredAt: string; session: PracticeSession | null }
  | { kind: 'dictation'; paperId: string; questionId: string; sentenceId: string | null; occurredAt: string }
  | { kind: 'review'; cardId: string | null; senseKey: string | null; rating: ReviewRating; occurredAt: string }

// ---------- 本机存取 ----------

/** 本机存不下（隐私模式、满了）的记录：只在这一页里留着，照样补发。 */
const unpersisted = new Map<string, string>()

const userPrefix = (userId: string) => `${STUDY_OUTBOX_PREFIX}${encodeURIComponent(userId)}|`
const keyOf = (record: Pick<StudyRecord, 'userId' | 'id'>) => `${userPrefix(record.userId)}${record.id}`

function parse(key: string, raw: string | null): Stored | null {
  try {
    const record = JSON.parse(raw ?? '') as StudyRecord
    return record && Object.hasOwn(ENDPOINT, record.kind) && record.body && Number.isFinite(record.at)
      && (record.kind !== 'attempts' || Array.isArray(record.body.items)) ? { key, record } : null
  } catch {
    return null
  }
}

function localKeys(prefix: string) {
  try {
    return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '').filter(key => key.startsWith(prefix))
  } catch {
    return []
  }
}

function readRaw(key: string) {
  try {
    return unpersisted.get(key) ?? localStorage.getItem(key)
  } catch {
    return null
  }
}

/** 这个人还没发出去的，按存的先后。 */
function list(userId: string): Stored[] {
  const prefix = userPrefix(userId)
  const keys = new Set([...localKeys(prefix), ...[...unpersisted.keys()].filter(key => key.startsWith(prefix))])
  return [...keys].flatMap(key => parse(key, readRaw(key)) ?? []).sort((a, b) => a.record.at - b.record.at)
}

function write(record: StudyRecord) {
  const key = keyOf(record)
  const raw = JSON.stringify(record)
  try {
    localStorage.setItem(key, raw)
    unpersisted.delete(key)
  } catch {
    unpersisted.set(key, raw)
  }
  return { key, record }
}

function erase(key: string) {
  unpersisted.delete(key)
  try { localStorage.removeItem(key) } catch { /* 本机存储不可用时，记录只在 unpersisted 里。 */ }
}

/** 同一次听写改过几遍，是几条记录；去掉 ~ 后面的就是同一个。 */
const sameThing = (key: string) => key.replace(/~\d+$/, '')
const isPending = (userId: string, key: string) => list(userId).some(item => sameThing(item.key) === sameThing(key))
/** 同一次听写只留最新那条。items 按先后。 */
const latestOnly = (items: Stored[]) => [...new Map(items.map(item => [sameThing(item.key), item])).values()]

/** 条数上限只在存新记录时用：旧键刚接过来可能超过它，要先发，不能先删。 */
function trim(userId: string, maxItems: number, now = Date.now()) {
  const items = list(userId)
  const recent = items.filter(({ record }) => now - record.at <= STUDY_OUTBOX_MAX_AGE_MS)
  const kept = new Set(recent.slice(-maxItems))
  const dropped = items.filter(item => !kept.has(item))
  for (const { key } of dropped) erase(key)
  if (dropped.length) console.warn(`[study-outbox] 丢弃 ${dropped.length} 条超过 30 天或超出 ${maxItems} 条的待发记录`)
}

let lastAt = 0
/** 同一毫秒里存的几条也分先后。 */
function nextAt() {
  lastAt = Math.max(Date.now(), lastAt + 1)
  return lastAt
}

// ---------- 接过旧的两个本机键（2026-12-23 以前的版本） ----------

const LEGACY_LISTENING_KEY = 'eqb.listening.outbox.v1'
/** 旧地址和老师的听写单撞了，学生的听写从没存进去过。 */
const LEGACY_DICTATION_PATH = '/api/listening-dictations'
const LEGACY_REVIEW_PREFIX = 'eqb-word-review-outbox:'

function legacyItems(key: string): Record<string, unknown>[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item === 'object') : []
  } catch {
    return []
  }
}

const adoptedKeys = new Set<string>()

/** 编号沿用旧的：搬到一半关了页，下次再搬是同一条。先写新键，再删旧键。 */
function adoptLegacy() {
  const adopted: StudyRecord[] = []
  for (const key of localKeys(LEGACY_LISTENING_KEY).filter(key => key === LEGACY_LISTENING_KEY)) {
    for (const { id, userId, path, body, queuedAt } of legacyItems(key)) {
      const kind = path === ENDPOINT.attempts ? 'attempts' : path === LEGACY_DICTATION_PATH ? 'dictation' : null
      if (kind && typeof id === 'string' && typeof userId === 'string' && body) {
        const own = kind === 'dictation' ? (body as Bodies['dictation']).clientId : null
        adopted.push({ id: `${kind}:${own ?? id}`, kind, userId, at: Number(queuedAt) || Date.now(), tries: 0, body } as StudyRecord)
      }
    }
  }
  const reviewKeys = localKeys(LEGACY_REVIEW_PREFIX)
  for (const key of reviewKeys) {
    for (const body of legacyItems(key) as Bodies['review'][]) {
      if (typeof body.clientMutationId !== 'string') continue
      const at = Date.parse(body.reviewedAt)
      adopted.push({ id: `review:${body.clientMutationId}`, kind: 'review', userId: key.slice(LEGACY_REVIEW_PREFIX.length),
        at: Number.isFinite(at) ? at : Date.now(), tries: 0, body })
    }
  }
  for (const record of adopted) {
    // 本机满了时旧键要多留一会儿，这一页里搬过的不再搬，免得发到了又发。
    if (!adoptedKeys.has(keyOf(record))) write(record)
    adoptedKeys.add(keyOf(record))
  }
  // 有一条没写进本机（满了）就先不删旧键：删了，关页就没了。
  if (adopted.some(record => unpersisted.has(keyOf(record)))) return
  for (const key of [LEGACY_LISTENING_KEY, ...reviewKeys]) {
    try { localStorage.removeItem(key) } catch { /* 存储不可用，也就没有旧的。 */ }
  }
}

// ---------- 通知 ----------

const changeListeners = new Set<() => void>()
const sentListeners = new Map<string, Set<() => void>>()
const waiters = new Map<string, (state: SendState) => void>()
/** 发过、没发出去、在等下次的账号。 */
const stalled = new Set<string>()

const notifyChange = () => { for (const listener of changeListeners) listener() }
const notifySent = (userId: string) => { for (const listener of sentListeners.get(userId) ?? []) listener() }

function tell(key: string, state: SendState) {
  const waiter = waiters.get(sameThing(key))
  if (state.status !== 'pending') waiters.delete(sameThing(key))
  waiter?.(state)
}

/** 等结果的那几条：还在本机的是没传上；不在了的是另一个标签页发掉的。 */
function tellLeftovers(userId: string) {
  for (const key of [...waiters.keys()]) {
    if (key.startsWith(userPrefix(userId))) tell(key, !isPending(userId, key) ? { status: 'saved', response: null } : { status: 'pending' })
  }
}

// ---------- 发送 ----------

type Outcome = { kind: 'sent' | 'rejected'; response: unknown } | { kind: 'later' } | { kind: 'stop' }

function timeZoneHeaders(): Record<string, string> {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return zone ? { [KEEPSAKE_TIME_ZONE_HEADER]: zone } : {}
  } catch {
    return {}
  }
}

function requestBody(records: StudyRecord[]) {
  const [first] = records
  if (first.kind === 'review') return { answers: records.map(record => record.body) }
  if (first.kind === 'dictation') {
    // 哪一句是给接着放进复习那一条用的，听写接口不收。
    const body: Record<string, unknown> = { ...first.body }
    delete body.sentenceId
    delete body.sentenceText
    return body
  }
  return first.body
}

async function post(records: StudyRecord[]): Promise<Outcome> {
  const { kind, userId } = records[0]
  const body = JSON.stringify(requestBody(records))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await apiFetchKeepingNetworkErrors(ENDPOINT[kind], {
      method: 'POST', cache: 'no-store', keepalive: body.length <= KEEPALIVE_MAX_CHARS, signal: controller.signal, body,
      headers: { 'Content-Type': 'application/json', ...timeZoneHeaders(), ...(userId === OPEN_MODE_USER ? {} : { 'x-eqb-owner': userId }) },
    })
    // 不是 JSON 的回应不是我们的服务器给的（校园网登录页、代理的错误页），不能当成存上了或不收。
    const result = await response.json().catch(() => null) as { code?: string; retryable?: boolean } | null
    if (response.ok) return result ? { kind: 'sent', response: result } : { kind: 'later' }
    // 登录过期、限流、整个服务没起来、登录的人换了：后面的也发不出去。
    if ([401, 429, 502, 503, 504].includes(response.status) || result?.code === 'study_owner_changed') return { kind: 'stop' }
    // 不收就从本机删掉了，所以要接口自己明说：带着错误码、又不是让稍后再试的。别的（数据库正忙的 409、
    // 新旧版本交接时没有这个地址的 404、来源不对的 403）都留着，最多 30 天。
    const refused = [400, 404, 409, 413, 422].includes(response.status) && result?.code && !result.retryable
    return refused ? { kind: 'rejected', response: result } : { kind: 'later' }
  } catch {
    return controller.signal.aborted ? { kind: 'later' } : { kind: 'stop' }
  } finally {
    clearTimeout(timer)
  }
}

const cardsAsked = new Set<string>()

/** 听写发到了，接着把这句放进复习。先存这一条再删听写那条：中途关页也不会漏。 */
function followUp({ userId, kind, body }: StudyRecord) {
  if (kind !== 'dictation' || !body.sentenceId) return
  const { paperId, questionId, sentenceId, sentenceText } = body
  const id = `dictation-card:${paperId}:${questionId}:${sentenceId}`
  const asked = `${userId}|${id}`
  if (cardsAsked.has(asked)) return
  cardsAsked.add(asked)
  write({ id, kind: 'dictation-card', userId, at: nextAt(), tries: 0, body: { paperId, questionId, sentenceId, sentenceText } })
}

function settle(item: Stored, outcome: { kind: 'sent' | 'rejected'; response: unknown }) {
  if (outcome.kind === 'sent') followUp(item.record)
  else console.warn(`[study-outbox] 服务器不收一条记录（${item.record.kind}，${JSON.stringify(outcome.response)}），已跳过`)
  erase(item.key)
  // 发送途中又改过的，等新的那条发到了再说。
  if (!isPending(item.record.userId, item.key)) tell(item.key, outcome.kind === 'sent' ? { status: 'saved', response: outcome.response } : { status: 'rejected' })
}

/** 只有新版服务器认得的作答：词书新词还没有卡、「早就认识」。旧版说 invalid 时先留着，等它换成新版。 */
const needsNewServer = ({ kind, body }: StudyRecord) => kind === 'review' && (!body.cardId || body.rating === 'easy')

/** 复习卡一批里逐条有结果：只有被点名不收的那条算没收。 */
function reviewOutcomes(items: Stored[], response: unknown) {
  const results = (response as { results?: { clientMutationId?: string; status?: string }[] }).results ?? []
  const statusOf = new Map(results.map(result => [result.clientMutationId, result]))
  return items.map(item => {
    const result = item.record.kind === 'review' ? statusOf.get(item.record.body.clientMutationId) : undefined
    if (result?.status === 'invalid' && needsNewServer(item.record)) return { item, outcome: { kind: 'later' as const } }
    return { item, outcome: { kind: result?.status === 'invalid' || result?.status === 'missing' ? 'rejected' as const : 'sent' as const, response: result ?? response } }
  })
}

/** 这句的作答还没传上时，服务器认不出这句是哪道题：等作答到了再放。 */
function waitsForAttempt({ kind, userId, body }: StudyRecord) {
  return kind === 'dictation-card' && list(userId).some(({ record }) => record.kind === 'attempts'
    && record.body.items.some(item => item.paperId === body.paperId && item.questionId === body.questionId))
}

let signedInAs: string | null | undefined
/** 没有登录外壳的地方（检查用的单页）不拦。 */
const maySend = (userId: string) => signedInAs === undefined || signedInAs === userId

/**
 * 这一轮还能发的，出过错的排后面，别每次都挡在前头。同一张复习卡的几次作答要按先后到服务器（先「忘了」后「记得」，
 * 反过来排程就错了）：前一次没发到，后面的跟着排后；前一次这一轮没发成，后面的也等下一轮。
 */
function inSendOrder(items: Stored[], tried: Set<string>) {
  const cardTries = new Map<string, number>()
  const ordered = items.map(item => {
    if (item.record.kind !== 'review') return { item, tries: tried.has(item.key) ? Infinity : item.record.tries }
    // 新词第一次作答时还没有卡，之后才有编号：卡和词义有一个相同就是同一张。
    const { cardId, senseKey } = item.record.body
    const names = [cardId && `card ${cardId}`, senseKey && `sense ${senseKey}`].filter(name => typeof name === 'string')
    const tries = tried.has(item.key) ? Infinity : Math.max(item.record.tries, ...names.map(name => cardTries.get(name) ?? 0))
    for (const name of names) cardTries.set(name, tries)
    return { item, tries }
  })
  return ordered.filter(({ tries }) => tries < Infinity).sort((a, b) => a.tries - b.tries).map(({ item }) => item)
}

/** 把现有的都试一遍，返回发到了几条。 */
async function sendAll(userId: string) {
  const tried = new Set<string>()
  let oneByOne = false
  let sent = 0
  let failures = 0
  while (maySend(userId) && failures < MAX_FAILURES_IN_A_ROW && !takingBack.has(userId)) {
    const items = list(userId)
    const latest = new Set(latestOnly(items))
    for (const item of items) if (!latest.has(item)) erase(item.key)
    const waiting = inSendOrder([...latest], tried)
    if (!waiting.length) break
    const [first] = waiting
    const batch = first.record.kind === 'review' && !oneByOne
      ? waiting.filter(({ record }) => record.kind === 'review').slice(0, REVIEW_BATCH) : [first]
    // 先记下再送：送到一半关了页，或回应丢了，撤销时才知道要问服务器。断网时送不出去，不用记。
    if (first.record.kind === 'review' && navigator.onLine !== false) {
      for (const { record } of batch) if (!record.sent) write(Object.assign(record, { sent: true as const }))
    }
    const outcome = await post(batch.map(({ record }) => record))
    if (outcome.kind === 'stop') break
    if (batch.length > 1 && outcome.kind !== 'sent') {
      // 整批没收：不知道坏的是哪条，拆开一条一条发。
      oneByOne = true
      continue
    }
    for (const { key } of batch) tried.add(key)
    if (outcome.kind === 'later' || (outcome.kind === 'rejected' && waitsForAttempt(first.record))) {
      failures = outcome.kind === 'later' ? failures + 1 : 0
      write({ ...first.record, tries: first.record.tries + 1 } as StudyRecord)
      continue
    }
    failures = 0
    const settled = first.record.kind === 'review' && outcome.kind === 'sent' ? reviewOutcomes(batch, outcome.response) : [{ item: first, outcome }]
    for (const { item, outcome: each } of settled) {
      if (each.kind === 'later') {
        write({ ...item.record, tries: item.record.tries + 1 } as StudyRecord)
        continue
      }
      settle(item, each)
      if (each.kind === 'sent') sent += 1
    }
    notifyChange()
  }
  return sent
}

function withLock<T>(userId: string, action: () => Promise<T>): Promise<T> {
  return typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request(`eqb.study-outbox:${userId}`, action) as Promise<T> : action()
}

const running = new Map<string, Promise<void>>()
/** 正在撤销的人：发完手上这个请求就让开。 */
const takingBack = new Map<string, number>()
const runAgain = new Set<string>()
let retryTimer: ReturnType<typeof setTimeout> | undefined
let retryCount = 0

function retryLater(userId: string) {
  if (signedInAs !== userId) return
  clearTimeout(retryTimer)
  if (!stalled.has(userId)) return
  retryTimer = setTimeout(() => {
    // 在后台时不试，回到前台会补。
    if (document.visibilityState === 'visible') void run(userId)
  }, Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** retryCount))
  retryCount += 1
}

function run(userId: string): Promise<void> {
  if (!maySend(userId)) return Promise.resolve()
  const current = running.get(userId)
  if (current) {
    // 正在发时又存了一条：这一轮可能没看到它，发完再来一轮。
    runAgain.add(userId)
    return current
  }
  const job = runRounds(userId)
  running.set(userId, job)
  return job
}

async function runRounds(userId: string) {
  // 先让 run() 登记好再开始。
  await Promise.resolve()
  let sent = 0
  do {
    runAgain.delete(userId)
    adoptLegacy()
    trim(userId, Infinity)
    if (list(userId).length) sent += await withLock(userId, () => sendAll(userId)).catch(() => 0)
  } while (runAgain.has(userId) && maySend(userId) && !takingBack.has(userId))
  running.delete(userId)
  if (!list(userId).length) {
    stalled.delete(userId)
    retryCount = 0
  } else if (maySend(userId)) stalled.add(userId)
  tellLeftovers(userId)
  notifyChange()
  if (sent) notifySent(userId)
  retryLater(userId)
}

// ---------- 对外 ----------

/** 存一条，马上发。同一个 id 再存就是改那一次的内容，作答时间保持第一次的。 */
export function record<K extends Exclude<Kind, 'dictation-card'>>(userId: string, kind: K, id: string, body: Bodies[K], onState?: (state: SendState) => void) {
  const key = keyOf({ userId, id: `${kind}:${id}` })
  const before = list(userId).findLast(item => sameThing(item.key) === key)?.record
  const occurredAt = before && 'occurredAt' in before.body ? { occurredAt: before.body.occurredAt } : {}
  if (onState) waiters.set(key, onState)
  // 两次之间系统时钟往回拨过，也要排在前一次后面。
  const at = Math.max(nextAt(), (before?.at ?? 0) + 1)
  write({ id: kind === 'dictation' ? `${kind}:${id}~${at}` : `${kind}:${id}`, kind, userId, at, tries: 0, body: { ...body, ...occurredAt } } as StudyRecord)
  trim(userId, STUDY_OUTBOX_MAX_ITEMS)
  notifyChange()
  void run(userId)
}

/**
 * 收回一条作答。没送出去过的从本机拿掉就行；送出去过的（回应可能丢在路上），以服务器撤没撤成为准：
 * 撤成了才从本机拿掉，没撤成的留着，可以再点一次。正在发的等手上这一个请求，不等整轮。
 */
export async function takeBackReview<T extends string>(userId: string, clientMutationId: string, undoOnServer: () => Promise<T | 'undone' | 'missing'>) {
  const key = keyOf({ userId, id: `review:${clientMutationId}` })
  takingBack.set(userId, (takingBack.get(userId) ?? 0) + 1)
  try {
    // 旧浏览器没有跨标签页的锁，先等本页发完手上这个。
    await running.get(userId)
    return await withLock(userId, async () => {
      const pending = list(userId).find(item => item.key === key)
      const status = pending && !pending.record.sent ? 'undone' : await undoOnServer()
      if (!pending || (status !== 'undone' && status !== 'missing')) return status
      erase(key)
      return 'undone'
    })
  } finally {
    const others = (takingBack.get(userId) ?? 1) - 1
    if (others) takingBack.set(userId, others)
    else takingBack.delete(userId)
    notifyChange()
    if (list(userId).length) void run(userId)
  }
}

/**
 * 想先补发再读数据时等一下，最多 waitMs。离线、没有待发、刚失败还在等重试时立刻返回（失败过的在后台再试一次）。
 */
export async function flushStudyOutbox(userId: string | null | undefined, waitMs = 3000) {
  if (!userId || typeof window === 'undefined') return
  adoptLegacy()
  if (!list(userId).length) return
  const waitingToRetry = stalled.has(userId) && !running.has(userId)
  const job = run(userId)
  if (waitingToRetry || navigator.onLine === false) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([job, new Promise<void>(resolve => { timer = setTimeout(resolve, waitMs) })])
  clearTimeout(timer)
}

/** 还没传上的记录，按作答先后。 */
export function pendingRecords(userId: string | null | undefined): PendingRecord[] {
  if (!userId) return []
  return latestOnly(list(userId)).flatMap(({ record }): PendingRecord[] => {
    if (record.kind === 'attempts') {
      const { items, occurredAt, session = null } = record.body
      return items.map(({ paperId, groupId, questionId, choice, marked = false }) => ({ kind: 'attempt', paperId, groupId, questionId, choice, marked, occurredAt, session }))
    }
    if (record.kind === 'dictation') {
      const { paperId, questionId, sentenceId = null, occurredAt } = record.body
      return [{ kind: 'dictation', paperId, questionId, sentenceId, occurredAt }]
    }
    if (record.kind === 'review') return [{ kind: 'review', cardId: record.body.cardId, senseKey: record.body.senseKey ?? null, rating: record.body.rating, occurredAt: record.body.reviewedAt }]
    return []
  })
}

/** 「还有 N 条学习记录没传上」的 N：正常发送的那一会儿是 0，发过没发出去才有数。 */
export function unsentCount(userId: string | null | undefined) {
  return userId && stalled.has(userId) ? pendingRecords(userId).length : 0
}

function subscribeChange(listener: () => void) {
  changeListeners.add(listener)
  return () => { changeListeners.delete(listener) }
}

export function useUnsentCount(userId: string | null | undefined) {
  return useSyncExternalStore(subscribeChange, useCallback(() => unsentCount(userId), [userId]))
}

/** 发到了一批就叫一次（别的标签页发的也叫）：页面据此重读进度。返回取消函数。 */
export function onStudyOutboxSent(userId: string, listener: () => void) {
  const listeners = sentListeners.get(userId) ?? new Set()
  sentListeners.set(userId, listeners.add(listener))
  return () => { listeners.delete(listener) }
}

/** 登录外壳确认了现在是谁就调：立刻补发，之后恢复联网、回到前台、失败后隔一会儿再补。返回停下的函数。 */
export function startStudyOutbox(userId: string | null) {
  signedInAs = userId
  if (!userId) return () => {}
  let sentElsewhere: ReturnType<typeof setTimeout> | undefined
  const now = () => {
    retryCount = 0
    void run(userId)
  }
  const onVisible = () => { if (document.visibilityState === 'visible') now() }
  const onStorage = ({ key, newValue }: StorageEvent) => {
    if (!key?.startsWith(userPrefix(userId))) return
    if (!list(userId).length) stalled.delete(userId)
    notifyChange()
    if (newValue !== null) return
    clearTimeout(sentElsewhere)
    sentElsewhere = setTimeout(() => {
      if (!running.has(userId)) tellLeftovers(userId)
      notifySent(userId)
    }, 300)
  }
  window.addEventListener('online', now)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('storage', onStorage)
  now()
  return () => {
    window.removeEventListener('online', now)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('storage', onStorage)
    clearTimeout(sentElsewhere)
    clearTimeout(retryTimer)
    if (signedInAs === userId) signedInAs = null
  }
}
