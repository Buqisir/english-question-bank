import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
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

export async function readToday(signal?: AbortSignal) {
  const search = new URLSearchParams({ tz: learnerTimeZone() })
  return readJson<Today>(await apiFetchKeepingNetworkErrors(`/api/listening-today?${search}`, { cache: 'no-store', signal }))
}

export type RecentMaterial = MaterialRef & { lastAt: string }

export async function readRecentMaterials(signal?: AbortSignal) {
  return readJson<{ items: RecentMaterial[] }>(await apiFetchKeepingNetworkErrors('/api/listening-replay/recent?limit=40', { cache: 'no-store', signal }))
}

export async function readAttemptedKeys(signal?: AbortSignal) {
  const { keys } = await readJson<{ keys: string[] }>(await apiFetchKeepingNetworkErrors('/api/listening-replay/attempted', { cache: 'no-store', signal }))
  return new Set(keys)
}

/** 听写卡答一次（和单词复习同一个接口、同一个排程）。 */
export async function answerDictationCard(card: TodayCard, rating: 'again' | 'good', durationMs: number) {
  const clientMutationId = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`
  return readJson<{ results: { status: string }[] }>(await apiFetchKeepingNetworkErrors('/api/word-review/answers', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ answers: [{ clientMutationId, cardId: card.id, rating, reviewedAt: new Date().toISOString(), durationMs }] }),
  }))
}

/** 核对时记作答（同题本页）。 */
/** 今日听力里核对一段：一次核对是一次练习（入口 today），先进本机发件箱再发。 */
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
