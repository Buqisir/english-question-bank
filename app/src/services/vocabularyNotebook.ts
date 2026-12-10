import { apiErrorFromResponse, apiFetch, readJsonResponse } from './httpClient.ts'

const NOTEBOOK_CHANGE_CHANNEL = 'eqb-vocabulary-notebook'

export function openNotebookChannel() {
  try {
    return new BroadcastChannel(NOTEBOOK_CHANGE_CHANNEL)
  } catch {
    return null
  }
}

export function notifyNotebookChanged(sender: BroadcastChannel | null) {
  const channel = sender ?? openNotebookChannel()
  try {
    try {
      channel?.postMessage({ type: 'changed' })
    } finally {
      if (!sender) channel?.close()
    }
  } catch {
    // The saving view still has its own receipt and can refresh without messaging.
  }
}

export type NotebookPaper = {
  paperId: string
  paperTitle: string
  entryCount: number
  lastAddedAt: string
}

export type NotebookRange = { start: number; end: number; quote: string }

export type NotebookContext = {
  id: string
  entryId: string
  source: {
    selectedText: string
    sentenceText: string
    selectionInSentence: { start: number; end: number }
    sourceKind: 'sentence' | 'fragment'
    role: string
  }
  glossZh: string | null
  translationZh: string | null
  targetRanges: NotebookRange[]
  enrichment: {
    glossStatus: string
    translationStatus: string
    alignmentStatus: string
    retryable: boolean
  }
}

export type NotebookEntry = {
  id: string
  paperId?: string
  groupId: string
  groupLabel: string
  groupOrder: number
  headword: string
  pronunciations: Array<{ pos: string; items: Array<{ dialect: string; ipa: string }> }>
  meanings: string[]
  contexts: NotebookContext[]
}

export type NotebookPaperDetail = {
  paperId: string
  paperTitle: string
  entryCount: number
  revisions: Array<{
    sourceRevision: string
    groups: Array<{ groupId: string; groupLabel: string; entries: NotebookEntry[] }>
  }>
}

// BUB-332：失败一律抛 ApiError（断网是 status 0），给老师看的话由 errorCopy 换，不再把服务器原话或 not_authenticated 显示出来。
async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<T>(response)
}

export function fetchNotebookPapers() {
  return apiFetch('/api/vocabulary-notebook/papers').then((response) => readJson<{ papers: NotebookPaper[] }>(response))
}

export function fetchNotebookPaper(paperId: string) {
  return apiFetch(`/api/vocabulary-notebook/papers/${encodeURIComponent(paperId)}`).then((response) => readJson<NotebookPaperDetail>(response))
}

export function fetchNotebookSelectionState(body: {
  paperId: string
  sourceRevision: string
  segments: Array<{ streamId: string; start: number; end: number; selectedText: string }>
}) {
  return apiFetch('/api/vocabulary-notebook/selection-state', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // The read-only check never replays, but the shared request shape caps the id at 80 characters.
    body: JSON.stringify({ schemaVersion: 'vocabulary-notebook-add-v1', clientMutationId: `state-${crypto.randomUUID()}`, ...body }),
  }).then((response) => readJson<{ state: 'not-added' | 'entry-exists' | 'occurrence-exists'; contextId: string | null; entryId: string | null }>(response))
}

export function addNotebookContext(body: {
  clientMutationId: string
  paperId: string
  sourceRevision: string
  segments: Array<{ streamId: string; start: number; end: number; selectedText: string }>
}) {
  return apiFetch('/api/vocabulary-notebook/contexts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ schemaVersion: 'vocabulary-notebook-add-v1', ...body }),
  }).then((response) => readJson<{ created: boolean; contextId: string; entryId: string; state: string }>(response))
}

export function enrichNotebookContext(contextId: string) {
  return apiFetch(`/api/vocabulary-notebook/contexts/${encodeURIComponent(contextId)}/enrich`, { method: 'POST' })
    .then((response) => readJson<{ saved?: boolean; discarded?: boolean }>(response))
}

async function deleteNotebookItem<T>(url: string): Promise<T> {
  const response = await apiFetch(url, { method: 'DELETE' })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return (await response.json()) as T
}

export function deleteNotebookContext(contextId: string) {
  return deleteNotebookItem<{ deleted: true; entryId: string; entryRemoved: boolean }>(
    `/api/vocabulary-notebook/contexts/${encodeURIComponent(contextId)}`,
  )
}

// With paperId only this paper's occurrences go; the word stays while other papers still hold it.
export function deleteNotebookEntry(entryId: string, paperId?: string) {
  const scope = paperId ? `?paperId=${encodeURIComponent(paperId)}` : ''
  return deleteNotebookItem<{ deleted: true; contexts: number; remainingContexts: number; entryRemoved: boolean }>(
    `/api/vocabulary-notebook/entries/${encodeURIComponent(entryId)}${scope}`,
  )
}
