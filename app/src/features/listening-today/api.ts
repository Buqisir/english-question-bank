import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { flushStudyOutbox, pendingRecords, type PendingRecord } from '../../services/studyOutbox.ts'
import { NotebookError } from '../listening-notebook/api'
import type { CheckedSession } from '../listening-notebook/MaterialPractice'
import { sendAttempts } from '../listening-notebook/outbox'
import type { MaterialEntry } from '../listening-notebook/practiceUnits'

/** 今日听力和连播里的一段材料：只有快照里的信息，点开时再取题和录音（readMistakeMaterial）。 */
export type MaterialRef = {
  paperId: string
  segmentId: string
  groupId: string
  questionId: string
  paperTitle: string | null
  questionNumbers: number[] | null
  topic: { themeGroup: string | null; subtopic: string | null } | null
}

export type TodayInterval = { unit: 'minute' | 'hour' | 'day'; value: number }

export type TodayCard = {
  id: string
  sentence: string
  label: string
  isNew: boolean
  anchor: { paperId: string; groupId: string; questionId: string; segmentId: string; sentenceId: string; startSec: number; endSec: number }
  next: { again: TodayInterval; good: TodayInterval }
}

export type TodayItem =
  | (MaterialRef & { kind: 'fresh'; done: boolean; reason: { kind: 'weakest'; stemType: { id: string; label: string } } | { kind: 'explore' } })
  | { kind: 'dictation'; done: boolean; target: number; doneCount: number; cards: TodayCard[] }
  | (MaterialRef & { kind: 'replay'; done: boolean; reason: { kind: 'wrong' | 'oldest'; lastAt: string } })

export type Today = {
  dayKey: string
  weakest: { id: string; label: string } | null
  items: TodayItem[]
  total: number
  remaining: number
}

async function readJson<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new NotebookError(response.status, result?.code)
  if (!result) throw new Error('Missing listening response')
  return result as T
}

export function learnerTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return 'UTC' }
}

/** 今天已经做了、还没传上的，也算做过：不然断网做完再打开，同一句听写又要写一遍。 */
export function withPending(today: Today, pending: readonly PendingRecord[], now = new Date()): Today {
  const rated = new Set(pending.flatMap(item => item.kind === 'review' ? item.cardId : []))
  const checked = new Set(pending.flatMap(item => item.kind === 'attempt' && item.session?.entry === 'today'
    && new Date(item.occurredAt).toDateString() === now.toDateString() ? `${item.paperId}|${item.session.segmentId}` : []))
  const items = today.items.map((item): TodayItem => {
    if (item.kind !== 'dictation') return checked.has(`${item.paperId}|${item.segmentId}`) ? { ...item, done: true } : item
    const cards = item.cards.filter(card => !rated.has(card.id))
    const doneCount = Math.min(item.target, item.doneCount + item.cards.length - cards.length)
    return { ...item, cards, doneCount, done: doneCount >= item.target }
  })
  return { ...today, items, remaining: items.filter(item => !item.done).length }
}

export async function readToday(userId: string, signal?: AbortSignal) {
  await flushStudyOutbox(userId)
  // 读之前和读之后都看一眼：读的这会儿刚传上的，服务器算这份结果时可能还没有。
  const before = pendingRecords(userId)
  const search = new URLSearchParams({ tz: learnerTimeZone() })
  const today = await readJson<Today>(await apiFetchKeepingNetworkErrors(`/api/listening-today?${search}`, { cache: 'no-store', signal }))
  return withPending(today, [...before, ...pendingRecords(userId)])
}

export type RecentMaterial = MaterialRef & { lastAt: string }

export async function readRecentMaterials(signal?: AbortSignal) {
  return readJson<{ items: RecentMaterial[] }>(await apiFetchKeepingNetworkErrors('/api/listening-replay/recent?limit=40', { cache: 'no-store', signal }))
}

export async function readAttemptedKeys(signal?: AbortSignal) {
  const { keys } = await readJson<{ keys: string[] }>(await apiFetchKeepingNetworkErrors('/api/listening-replay/attempted', { cache: 'no-store', signal }))
  return new Set(keys)
}

/** 今日听力里核对一段：一次核对是一次练习（入口 today），先进本机待发箱再发。 */
export function recordAttempts(userId: string | undefined, attempts: { entry: MaterialEntry; choice: string | null }[], session: CheckedSession) {
  const lead = attempts[0]?.entry
  if (!lead) return
  sendAttempts(userId, {
    items: attempts.map(({ entry, choice }) => ({
      ...entry.source, sourceAssetVersion: entry.publication.sourceAssetVersion,
      publicationDigest: entry.publication.publicationDigest, choice,
    })),
    session: {
      id: session.id, entry: 'today', paperId: lead.source.paperId, segmentId: lead.audio.segmentId,
      startedAt: session.startedAt, checkedAt: new Date().toISOString(), plays: session.plays, unlimited: session.unlimited, device: session.device,
    },
  })
}

/** 连播里听了一段（只听不答）：每段每次进页记一次练习（入口 replay），暂停再放不重记。失败不打扰。 */
export function recordReplaySession(session: { paperId: string; segmentId: string; notebookId: string | null }) {
  void apiFetchKeepingNetworkErrors('/api/listening-sessions', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: crypto.randomUUID(), entry: 'replay', ...session, startedAt: new Date().toISOString(), plays: 1,
      device: window.matchMedia('(min-width: 900px)').matches ? 'wide' : 'narrow' }),
  }).catch(() => {})
}

/** 按钮上的间隔：「明天」「3 天后」「10 分钟后」。 */
export function intervalText({ unit, value }: TodayInterval) {
  if (unit === 'day' && value === 1) return '明天'
  return `${value} ${unit === 'minute' ? '分钟' : unit === 'hour' ? '小时' : '天'}后`
}

export const todayHref = () => `?${new URLSearchParams({ view: 'listening-today' })}`
export const replayHref = (notebookId?: string) =>
  `?${new URLSearchParams({ view: 'listening-replay', ...notebookId ? { notebookId } : {} })}`
