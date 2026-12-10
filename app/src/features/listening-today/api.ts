import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { NotebookError, recordListeningAttempts } from '../listening-notebook/api'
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
export function recordAttempts(attempts: { entry: MaterialEntry; choice: string | null }[]) {
  void recordListeningAttempts(attempts.map(({ entry, choice }) => ({
    ...entry.source, sourceAssetVersion: entry.publication.sourceAssetVersion,
    publicationDigest: entry.publication.publicationDigest, choice,
  }))).catch(() => {})
}

/** 按钮上的间隔：「明天」「3 天后」「10 分钟后」。 */
export function intervalText({ unit, value }: TodayInterval) {
  if (unit === 'day' && value === 1) return '明天'
  return `${value} ${unit === 'minute' ? '分钟' : unit === 'hour' ? '小时' : '天'}后`
}

export const todayHref = () => `?${new URLSearchParams({ view: 'listening-today' })}`
export const replayHref = (notebookId?: string) =>
  `?${new URLSearchParams({ view: 'listening-replay', ...notebookId ? { notebookId } : {} })}`
