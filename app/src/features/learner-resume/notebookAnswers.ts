/**
 * 听力题本里没核对的作答，换设备不丢（个人空间 N5，learner_resume_items kind `listening-answer`）。
 *
 * 分界线是「核对」（听力规划线程 2026-12-10 定）：这里只存没核对的草稿选项。核对或「重做」时写一条
 * choice 为 null 的墓碑；已核对的作答以 listening_attempts 和听力线程的表为准，本机已核对的状态
 * 不会被服务器上的草稿或墓碑改掉。
 */
import {
  ANSWER_KEY_PATTERN, NOTEBOOK_SCOPE_PATTERN, OPTION_ID_PATTERN,
  type ListeningAnswerValue,
} from '../../../../shared/learner-resume/merge.mjs'
import { fetchResume, pendingResume, queueResume, type ServerResumeItem } from './resumeSync.ts'

type AnswerState = { choice: string | null; checked: boolean }
type AnswerItem = { id: string; publication: { publicationDigest: string } }

export const notebookAnswerScope = (notebookId: string) => `notebook:${notebookId}`
const answerKey = (item: AnswerItem) => `${item.id}|${item.publication.publicationDigest}`

/**
 * 记一题的作答。核对过（或没选）就是墓碑。
 * 听力线程的前端要整段清草稿时，用 clearNotebookAnswers 一次传这段的所有题；重复调用没有副作用。
 */
export function queueNotebookAnswer(notebookId: string, item: AnswerItem, answer: AnswerState, now = new Date()) {
  const choice = answer.checked ? null : answer.choice
  queueNotebookValues(notebookId, [[item, choice]], now)
}

export function clearNotebookAnswers(notebookId: string, items: readonly AnswerItem[], now = new Date()) {
  queueNotebookValues(notebookId, items.map(item => [item, null]), now)
}

function queueNotebookValues(notebookId: string, values: [AnswerItem, string | null][], now: Date) {
  const scope = notebookAnswerScope(notebookId)
  if (!NOTEBOOK_SCOPE_PATTERN.test(scope)) return
  const touchedAt = now.toISOString()
  queueResume(values
    .filter(([item, choice]) => ANSWER_KEY_PATTERN.test(answerKey(item)) && (choice === null || OPTION_ID_PATTERN.test(choice)))
    .map(([item, choice]) => ({ kind: 'listening-answer' as const, scope, key: answerKey(item), value: { choice }, touchedAt })))
}

export function readNotebookAnswers(notebookId: string, signal?: AbortSignal) {
  const scope = notebookAnswerScope(notebookId)
  if (!NOTEBOOK_SCOPE_PATTERN.test(scope)) return Promise.resolve(null)
  return fetchResume<ListeningAnswerValue>('listening-answer', scope, signal)
}

type LocalAnswer = { choice: string | null; checked: boolean; at?: string; revealed?: boolean }

function readLocal(storage: Storage, key: string): LocalAnswer | null {
  try {
    const parsed = JSON.parse(storage.getItem(key) ?? 'null')
    return parsed && typeof parsed === 'object' ? parsed as LocalAnswer : null
  } catch { return null }
}

const time = (value: string | undefined) => {
  const parsed = Date.parse(value ?? '')
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 把服务器上的草稿合进本机（练习组件打开时从本机读）。
 * - 本机已核对的不动（已核对不在服务器上，以作答记录为准）。
 * - 本机还有没发出去的改动的不动（它更新，稍后会发上去）。
 * - 其余按时间：服务器的更新就用服务器的（草稿写进来，墓碑把本机草稿清掉）。
 * 返回改了几题。
 */
export function applyNotebookAnswers(notebookId: string, server: readonly ServerResumeItem<ListeningAnswerValue>[],
  localKeyOf: (itemId: string, publicationDigest: string) => string, storage: Storage | null = safeStorage()) {
  if (!storage) return 0
  const pending = pendingResume('listening-answer', notebookAnswerScope(notebookId))
  let changed = 0
  for (const remote of server) {
    if (pending.has(remote.key)) continue
    const split = remote.key.lastIndexOf('|')
    if (split <= 0) continue
    const localKey = localKeyOf(remote.key.slice(0, split), remote.key.slice(split + 1))
    const local = readLocal(storage, localKey)
    if (local?.checked) continue
    if (local && time(local.at) >= time(remote.touchedAt)) continue
    const choice = remote.value?.choice ?? null
    if (choice === null && !local?.choice) continue
    try {
      // 看过讲评再重做的标记只在本机有，合草稿时留着；只当天算，前一天的不带到今天。
      const revealed = local?.revealed === true && new Date(time(local.at)).toDateString() === new Date(time(remote.touchedAt)).toDateString()
      if (choice === null && !revealed) storage.removeItem(localKey)
      else storage.setItem(localKey, JSON.stringify({ choice, checked: false, ...(revealed && { revealed }), at: remote.touchedAt }))
      changed += 1
    } catch { /* 本机存不下时照用本机原来的。 */ }
  }
  return changed
}

function safeStorage(): Storage | null {
  try { return typeof window !== 'undefined' ? window.localStorage : null } catch { return null }
}
