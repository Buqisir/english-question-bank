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

type Entry = { id: string; position: number; addedAt: string; source: Source }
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

export type NotebookEntry = ReadyEntry
  | (ReadableEntry & { availability: 'changed'; currentPublication: Publication; notice: string })
  | (Entry & { availability: 'unavailable' })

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

export function validNotebookName(name: string) {
  const length = [...name.trim()].length
  return length > 0 && length <= 100
}

async function request<T>(path = '', method = 'GET', body?: object): Promise<T> {
  const response = await fetch(`/api/listening-notebooks${path}`, {
    method,
    cache: 'no-store',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new NotebookError(response.status, result?.code)
  if (!result) throw new Error('Missing notebook response')
  return result as T
}

const notebookPath = (id: string) => `/${encodeURIComponent(id)}`
const itemPath = (id: string, item: string) => `${notebookPath(id)}/items/${encodeURIComponent(item)}`
export const listNotebooks = () => request<{ notebooks: Notebook[] }>()
export const createNotebook = (name: string) => request<{ notebook: Notebook }>('', 'POST', { name: name.trim() })
export const readNotebook = (id: string) => request<{ notebook: Notebook; items: NotebookEntry[] }>(notebookPath(id))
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
