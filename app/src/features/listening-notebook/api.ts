import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import type { DictationCause, DictationMissed, DictationMode } from '../../../../shared/listening-rec/dictation.mjs'
import type { ListeningMaterialAnalysis, ListeningQuestionAnalysis } from '../../domain/listeningAnalysis'

export type Notebook = {
  id: string
  name: string
  itemCount: number
  createdAt: string
  updatedAt: string
}

type Source = { paperId: string; groupId: string; questionId: string }
type Publication = { versionName: string; sourceAssetVersion: number; publicationDigest: string }
export type AddQuestion = Source & Pick<Publication, 'sourceAssetVersion' | 'publicationDigest'>

export type NotebookQuestion = {
  questionId: string
  questionNo: number
  stem: string
  options: { optionId: string; label: string; text: string }[]
  officialAnswer: string | null
  answer: string | null
}

type Entry = { id: string; position: number; source: Source }
type ReadableEntry = Entry & {
  publication: Publication
  paperTitle: string | null
  question: NotebookQuestion
  /** 分享页：答案、原文和讲评要交了这段的作答才从服务器取（体检 S13）。 */
  answersHidden?: boolean
}
export type ReadyEntry = ReadableEntry & {
  availability: 'ready'
  audio: {
    url: string
    segmentId: string
    firstQuestionId: string
    questionNumbers: number[]
    startSeconds: number
    endSeconds: number
  } | null
  transcript: string | null
  material: ListeningMaterialAnalysis | null
  analysis: ListeningQuestionAnalysis | null
}

export type SharedNotebookEntry = ReadyEntry
  | (ReadableEntry & { availability: 'changed'; currentPublication: Publication; notice: string })

export type NotebookEntry = (SharedNotebookEntry | (Entry & { availability: 'unavailable' })) & { addedAt: string }

export class NotebookError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, code?: string) {
    super(code ?? `HTTP ${status}`)
    this.status = status
    this.code = code
  }
}

export function notebookErrorCopy(error: unknown, action: string) {
  if (error instanceof NotebookError) {
    if (error.status === 401) return '登录已失效。请重新登录后重试。'
    if (error.code === 'LISTENING_NOTEBOOK_NOT_FOUND') return '题本或题目已不存在，或当前账号无法访问。'
    if (error.code === 'LISTENING_NOTEBOOK_ITEM_ALREADY_ADDED') return '这道题已重新加入题本，原条目无法撤销移出。'
    if (error.code === 'LISTENING_NOTEBOOK_SOURCE_CHANGED') return '原卷版本已更新。请刷新整卷后重新选题。'
    if (error.code === 'LISTENING_NOTEBOOK_QUESTION_INVALID' || error.code === 'LISTENING_NOTEBOOK_SOURCE_UNAVAILABLE') {
      return '当前来源无法收题。请刷新整卷后重新选题。'
    }
    if (error.status === 404) return `${action}失败，所需内容暂不可用。`
  }
  return `${action}失败，请重试。`
}

export { MISTAKES_NOTEBOOK_ID } from './mistakesRoute'

export function notebookHref(id: string) {
  return `?${new URLSearchParams({ view: 'listening-notebook', notebookId: id })}`
}

export function notebookShareUrl(shareId: string) {
  const search = new URLSearchParams({ view: 'listening-notebook-share', shareId })
  return new URL(`/?${search}`, window.location.origin).href
}

export function validNotebookName(name: string) {
  const length = [...name.trim()].length
  return length > 0 && length <= 100
}

async function readResponse<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new NotebookError(response.status, result?.code)
  if (!result) throw new Error('Missing notebook response')
  return result as T
}

async function request<T>(path = '', method = 'GET', body?: object): Promise<T> {
  return readResponse<T>(await apiFetchKeepingNetworkErrors(`/api/listening-notebooks${path}`, {
    method,
    cache: 'no-store',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }))
}

const notebookPath = (id: string) => `/${encodeURIComponent(id)}`
const itemPath = (id: string, item: string) => `${notebookPath(id)}/items/${encodeURIComponent(item)}`
export const listNotebooks = () => request<{ notebooks: Notebook[] }>()
export const createNotebook = (name: string) => request<{ notebook: Notebook }>('', 'POST', { name: name.trim() })
export const readNotebook = (id: string) =>
  request<{ notebook: Notebook & { shareId: string | null }; items: NotebookEntry[] }>(notebookPath(id))
export const renameNotebook = (id: string, name: string) =>
  request<{ notebook: Notebook }>(notebookPath(id), 'PATCH', { name: name.trim() })
export const deleteNotebook = (id: string) => request<{ deleted: true }>(notebookPath(id), 'DELETE')
export const addNotebookItems = (id: string, items: AddQuestion[]) =>
  request<{ items: NotebookEntry[]; addedCount: number }>(`${notebookPath(id)}/items`, 'POST', { items })
export const removeNotebookItem = (id: string, item: string) => request<{ removed: true }>(itemPath(id, item), 'DELETE')
export const restoreNotebookItem = (id: string, item: string) =>
  request<{ item: NotebookEntry }>(`${itemPath(id, item)}/restore`, 'POST')
export const moveNotebookItem = (id: string, item: string, direction: 'up' | 'down') =>
  request<{ positions: Pick<NotebookEntry, 'id' | 'position'>[] }>(`${itemPath(id, item)}/move`, 'POST', { direction })
export const createNotebookShare = (id: string) => request<{ shareId: string }>(`${notebookPath(id)}/share`, 'POST')
export const revokeNotebookShare = (id: string) => request<{ shareId: null }>(`${notebookPath(id)}/share`, 'DELETE')

export async function readSharedNotebook(shareId: string, signal: AbortSignal) {
  return readResponse<{ notebook: Pick<Notebook, 'id' | 'name' | 'itemCount'>; items: SharedNotebookEntry[] }>(
    await fetch(`/api/public/listening-notebooks/${encodeURIComponent(shareId)}`, {
      cache: 'no-store', credentials: 'omit', signal,
    }),
  )
}

/** 交一段材料的作答，取回这段的答案、原文和讲评（optionId 为 null 是这题没选）。 */
export type SharedReview = {
  id: string
  question: Pick<NotebookQuestion, 'officialAnswer' | 'answer'>
  transcript?: string | null
  material?: ListeningMaterialAnalysis | null
  analysis?: ListeningQuestionAnalysis | null
}

export async function reviewSharedNotebook(shareId: string, items: { itemId: string; optionId: string | null }[]) {
  return readResponse<{ items: SharedReview[] }>(
    await fetch(`/api/public/listening-notebooks/${encodeURIComponent(shareId)}/review`, {
      method: 'POST', cache: 'no-store', credentials: 'omit',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
    }),
  )
}

// 听力「再练同类」（Spec v2 第一刀）：核对时记作答，按错题推同类材料。
export type AttemptItem = AddQuestion & { choice: string | null; marked?: boolean; clientId?: string }

/** 推荐卡片：只有离线快照里的信息，题和录音等学生点开时再取（readSimilarMaterial）。 */
export type SimilarCard = {
  paperId: string
  segmentId: string
  paperTitle: string | null
  questionNumbers: number[]
  topic: { themeGroup: string | null; subtopic: string | null }
  reasons: { kind: 'stemType' | 'trap' | 'topic'; label: string }[]
}

export type SimilarMaterial = SimilarCard & { entries: ReadyEntry[] }

export type SimilarFocus = 'similar' | 'trap'

export type SimilarResult = {
  available: boolean
  mode: 'new' | 'seen'
  seed: { stemType: { id: string; label: string }; trap: { id: string; label: string } | null } | null
  /** 这类坑现在还错着几道（含这一道）。 */
  trapMisses?: number
  materials: SimilarCard[]
}

export type MistakeItem = Source & {
  sourceAssetVersion: number
  segmentId: string
  choice: string | null
  attemptedAt: string
  /** 考完在整卷页自己记的（不是在网站上做错的）。 */
  marked: boolean
  /** 那次一起核对的这段材料里每题选的字母。 */
  segmentChoices: Record<string, string | null>
  paperTitle: string | null
  questionNo: number
  stemType: { id: string; label: string } | null
  contentFp?: string | null
  /** 这道错之后听写过证据句时的错因（第三刀）。 */
  cause: DictationCauseInfo | null
}

export type DictationCauseInfo = { id: DictationCause; label: string; hint: string }

export type DictationSave = {
  id?: string
  paperId: string
  questionId: string
  sourceAssetVersion: number
  mode: DictationMode
  asked: number
  correct: number
  missed: DictationMissed[]
  unknown: string[]
  /** 客户端 id：重发同一条只记一次（outbox.ts 自动加）。 */
  clientId?: string
  occurredAt?: string
}

/** 听写证据句对照后记一笔；带 id 时改那一笔（对照后再点「不认识」的词）。服务器按高考词表判错因。 */
export async function saveDictation(dictation: DictationSave) {
  return readResponse<{ id: string; cause: DictationCauseInfo }>(await apiFetchKeepingNetworkErrors('/api/listening-dictations', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dictation),
  }))
}

export type MistakeGroup = { trap: { id: string; label: string; hint: string } | null; items: MistakeItem[] }

export async function readMistakes(signal?: AbortSignal) {
  return readResponse<{ total: number; groups: MistakeGroup[] }>(await apiFetchKeepingNetworkErrors('/api/listening-mistakes', { cache: 'no-store', signal }))
}

/** 一段材料的题和录音（当前发布版本）：推荐卡片和我的错题点开时才取，服务器读一卷约 1 秒。 */
export async function readMaterialEntries(paperId: string, segmentId: string, signal?: AbortSignal) {
  const search = new URLSearchParams({ paperId, segmentId })
  const { entries } = await readResponse<{ entries: ReadyEntry[] }>(await apiFetchKeepingNetworkErrors(`/api/listening-recommendations/material?${search}`, { cache: 'no-store', signal }))
  return entries
}

/** 我的错题点开一道：服务器按题找所在那段，没标签的卷也能打开。 */
export async function readMistakeMaterial(item: { paperId: string; groupId: string; questionId: string }, signal?: AbortSignal) {
  const search = new URLSearchParams({ paperId: item.paperId, groupId: item.groupId, questionId: item.questionId })
  const { entries } = await readResponse<{ entries: ReadyEntry[] }>(await apiFetchKeepingNetworkErrors(`/api/listening-mistakes/material?${search}`, { cache: 'no-store', signal }))
  return entries
}

export async function readSimilarMaterial(card: SimilarCard, signal?: AbortSignal): Promise<SimilarMaterial> {
  return { ...card, entries: await readMaterialEntries(card.paperId, card.segmentId, signal) }
}

/** 直接发一批作答（自记错题要结果）。核对后的作答走 outbox.ts 的 sendAttempts，断网能补发。 */
export async function recordListeningAttempts(items: AttemptItem[]) {
  return readResponse<{ recorded: number; duplicates?: number; answeredCorrectly?: string[] }>(await apiFetchKeepingNetworkErrors('/api/listening-attempts', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
  }))
}

export async function readSimilarMaterials(seed: { paperId: string; questionId: string; choice: string | null }, mode: 'new' | 'seen', signal: AbortSignal, focus: SimilarFocus = 'similar') {
  const search = new URLSearchParams({ paperId: seed.paperId, questionId: seed.questionId, mode, focus })
  if (seed.choice) search.set('choice', seed.choice)
  return readResponse<SimilarResult>(await apiFetchKeepingNetworkErrors(`/api/listening-recommendations?${search}`, { cache: 'no-store', signal }))
}

/** 材料进度（底座 A）：键 `${paperId}|${segmentId}`。 */
export type UnitProgress = {
  sessions: number
  attempts: number
  lastAt: string | null
  lastTotal: number | null
  lastWrongs: number | null
  dictations: number
  lastDictationAt: string | null
  listens: number
}

/** 一本题本里每段材料的进度；items 是题本条目 id → 材料键（没做过的条目不在里面）。 */
export async function readNotebookProgress(notebookId: string, signal?: AbortSignal) {
  const search = new URLSearchParams({ notebookId })
  return readResponse<{ units: Record<string, UnitProgress>; items: Record<string, string> }>(
    await apiFetchKeepingNetworkErrors(`/api/listening-progress/units?${search}`, { cache: 'no-store', signal }))
}

export type SkillCell = { key: string; seen: number; wrong: number; score: number }

/** 技能格（设问类型、陷阱、错因），每组按分数从低到高。 */
export async function readListeningSkills(signal?: AbortSignal) {
  return readResponse<{ stem: SkillCell[]; trap: SkillCell[]; cause: SkillCell[] }>(
    await apiFetchKeepingNetworkErrors('/api/listening-skills', { cache: 'no-store', signal }))
}
