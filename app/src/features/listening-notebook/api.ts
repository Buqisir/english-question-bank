import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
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
type ReadableEntry = Entry & { publication: Publication; paperTitle: string | null; question: NotebookQuestion }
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

// 听力「再练同类」（Spec v2 第一刀）：核对时记作答，按错题推同类材料。
export type AttemptItem = AddQuestion & { choice: string | null }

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

export type SimilarResult = {
  available: boolean
  mode: 'new' | 'seen'
  seed: { stemType: { id: string; label: string }; trap: { id: string; label: string } | null } | null
  materials: SimilarCard[]
}

export async function readSimilarMaterial(card: SimilarCard, signal?: AbortSignal): Promise<SimilarMaterial> {
  const search = new URLSearchParams({ paperId: card.paperId, segmentId: card.segmentId })
  const { entries } = await readResponse<{ entries: ReadyEntry[] }>(await apiFetchKeepingNetworkErrors(`/api/listening-recommendations/material?${search}`, { cache: 'no-store', signal }))
  return { ...card, entries }
}

export async function recordListeningAttempts(items: AttemptItem[]) {
  return readResponse<{ recorded: number }>(await apiFetchKeepingNetworkErrors('/api/listening-attempts', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
  }))
}

export async function readSimilarMaterials(seed: { paperId: string; questionId: string; choice: string | null }, mode: 'new' | 'seen', signal: AbortSignal) {
  const search = new URLSearchParams({ paperId: seed.paperId, questionId: seed.questionId, mode })
  if (seed.choice) search.set('choice', seed.choice)
  return readResponse<SimilarResult>(await apiFetchKeepingNetworkErrors(`/api/listening-recommendations?${search}`, { cache: 'no-store', signal }))
}
