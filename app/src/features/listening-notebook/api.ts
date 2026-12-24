import { createOnce, createRequestHeaders } from '../../services/createOnce.ts'
import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { isBrowserNetworkFailure } from '../shared/errorCopy'
import type { DictationCause, DictationMissed, DictationMode } from '../../../../shared/listening-rec/dictation.mjs'
import type { ListeningMaterialAnalysis, ListeningQuestionAnalysis } from '../../domain/listeningAnalysis'
import type { ConnectedSpeechMarks } from '../../shared-ui/connectedSpeechMarkRules'
import { timeZoneHeaders } from '../cove/coveApi.ts'

export type Notebook = {
  id: string
  name: string
  itemCount: number
  createdAt: string
  updatedAt: string
  /** 每段练到哪（列表页的进度格），和题本页的进度同一个来源。服务器没读出来时不给。 */
  progress?: { units: number; practised: number; wrong: number; marks: ('new' | 'wrong' | 'right')[] }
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
    /** 省流量音轨（F2）：服务器开关打开且有 Opus 时才有。 */
    renditions?: ReadonlyArray<{ id: string; url: string; mediaType: string; byteLength: number }>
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

// 先说哪样东西没拿到、没办成（「题本没读到」），不说「读取题本失败」。
const MISSED: Record<string, string> = {
  读取题本: '题本没读到', 读取错题: '错题没读到', 找题: '题没取到', 加入题本: '没加进题本', 记错题: '错题没记上',
  删除题本: '题本没删掉', 保存题本: '题本没存上', 创建分享: '分享链接没建好', 撤销分享: '分享没撤掉',
  移出题目: '题目没移出', 撤销移出: '题目没放回去', 移动题目: '题目没挪动',
}

/**
 * 题本的报错（DESIGN.md §9 关怀）：确实是浏览器断网才说「网络没连上」；判不出的（服务器出错、超时）
 * 用共用的「暂时没连上，稍后再试」，不把服务器的问题说成学生的网络问题。
 */
export function notebookErrorCopy(error: unknown, action: string) {
  const missed = MISSED[action] ?? `${action}没成功`
  if (isBrowserNetworkFailure(error)) return `网络没连上，${missed}。`
  if (error instanceof NotebookError) {
    if (error.status === 401) return '登录过期了，重新登录后再试。'
    if (error.code === 'LISTENING_NOTEBOOK_NOT_FOUND') return '题本或题目已不存在，或当前账号无法访问。'
    if (error.code === 'LISTENING_NOTEBOOK_ITEM_ALREADY_ADDED') return '这道题已重新加入题本，原条目无法撤销移出。'
    if (error.code === 'LISTENING_NOTEBOOK_SOURCE_CHANGED') return '原卷版本已更新，刷新整卷后重新选题。'
    if (error.code === 'LISTENING_NOTEBOOK_QUESTION_INVALID' || error.code === 'LISTENING_NOTEBOOK_SOURCE_UNAVAILABLE') {
      return '这一段现在收不了题，刷新整卷后重新选题。'
    }
    if (error.status === 404) return `${missed}，需要的内容已经不在了。`
  }
  return `${missed}，稍后再试。`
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

async function request<T>(path = '', method = 'GET', body?: object, headers?: Record<string, string>): Promise<T> {
  return readResponse<T>(await apiFetchKeepingNetworkErrors(`/api/listening-notebooks${path}`, {
    method,
    cache: 'no-store',
    ...(body && { headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }),
  }))
}

const notebookPath = (id: string) => `/${encodeURIComponent(id)}`
const itemPath = (id: string, item: string) => `${notebookPath(id)}/items/${encodeURIComponent(item)}`
export const listNotebooks = () => request<{ notebooks: Notebook[] }>()
/** intent：打开这一次对话框的标记（newIntent()）。同一次打开、同一个名字，回信丢了再点也只建一本。 */
export const createNotebook = (name: string, intent: string) => createOnce(
  JSON.stringify(['listening-notebook', intent, name.trim()]),
  requestId => request<{ notebook: Notebook }>('', 'POST', { name: name.trim() }, createRequestHeaders(requestId)))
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
/** 按给的顺序重排整本。题本刚在别处改过（题目对不上）时 409 LISTENING_NOTEBOOK_ORDER_CONFLICT，要重新读一遍。 */
export const reorderNotebookItems = (id: string, itemIds: string[]) =>
  request<{ positions: Pick<NotebookEntry, 'id' | 'position'>[] }>(`${notebookPath(id)}/order`, 'PUT', { itemIds })
/** 换题本的回执，原样交回去就能撤销。newItemId 为 null：那本里本来就有这道题。 */
export type NotebookTransfer = { notebook: Notebook; created: boolean; moved: { itemId: string; newItemId: string | null }[] }
/** 把几道题换到另一本（或一本新建的）题本，要么全换过去，要么都不动。 */
export const transferNotebookItems = (id: string, itemIds: string[], to: { notebookId: string } | { name: string }) =>
  request<NotebookTransfer>(`${notebookPath(id)}/transfer`, 'POST', { itemIds, to })
export const undoNotebookTransfer = (id: string, { notebook, created, moved }: NotebookTransfer) =>
  request<{ restored: number; deleted: boolean }>(`${notebookPath(id)}/transfer/undo`, 'POST', { notebookId: notebook.id, created, moved })
export const createNotebookShare = (id: string) => request<{ shareId: string }>(`${notebookPath(id)}/share`, 'POST')
export const revokeNotebookShare = (id: string) => request<{ shareId: null }>(`${notebookPath(id)}/share`, 'DELETE')

export async function readSharedNotebook(shareId: string, signal: AbortSignal) {
  return readResponse<{ notebook: Pick<Notebook, 'id' | 'name' | 'itemCount'>; items: SharedNotebookEntry[] }>(
    await apiFetchKeepingNetworkErrors(`/api/public/listening-notebooks/${encodeURIComponent(shareId)}`, {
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
    await apiFetchKeepingNetworkErrors(`/api/public/listening-notebooks/${encodeURIComponent(shareId)}/review`, {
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
  /** wrong：错过之后还没做对；again：做错的当天又做对了，隔天再做对一遍才算会。练会了的没有这一项。 */
  state?: 'wrong' | 'again'
  /** 已经不是做错的那天，现在做对就算会。 */
  due?: boolean
  /** 重练过，作答还没传上（本页按待发箱标的，服务器没有）。 */
  unsent?: boolean
  /** 这道错之后听写过证据句时的错因（第三刀）。 */
  cause: DictationCauseInfo | null
}

export type DictationCauseInfo = { id: DictationCause; label: string; hint: string }

export type DictationSave = {
  /** 一次对照一个；之后改「不认识」用同一个。 */
  clientId: string
  paperId: string
  questionId: string
  sourceAssetVersion: number
  mode: DictationMode
  asked: number
  correct: number
  missed: DictationMissed[]
  unknown: string[]
  /** 听写的是哪一句：对照后把这句放进复习排程（今日听力的到期听写）。 */
  sentenceId?: string
  /** 那一句的原文：补发时卷子可能重新发布过，服务器按它认出是不是同一句。 */
  sentenceText?: string
  /** 这一句是在哪次练习（核对那次的 session）里听写的；没核对过就不带。 */
  sessionId?: string
}

/** saved 的 cause 是 null：由另一个标签页代发，错因没拿到。pending：已记在本机，发到后还会来一次 saved。 */
export type DictationSaveState =
  | { status: 'saved'; cause: DictationCauseInfo | null }
  | { status: 'pending' }
  | { status: 'rejected' }

export type SaveDictation = (dictation: DictationSave, onUpdate: (state: DictationSaveState) => void) => void

export type MaterialLength = 'short' | 'long' | 'talk'
/** notebooks：已经收了这一段全部题的题本。 */
export type FoundMaterial = SimilarCard & { length: MaterialLength; notebooks: { id: string; name: string }[] }
export const foundKey = (item: Pick<SimilarCard, 'paperId' | 'segmentId'>) => `${item.paperId}|${item.segmentId}`
export type FoundPage = {
  /** 标签快照还没准备好时是 false。 */
  available: boolean
  total: number
  /** 同样条件下另一边（做过的 / 没做过的）还有几段。 */
  otherTotal: number
  /** 下一页从这里接着翻；null 是到头了。 */
  next: string | null
  facets: { lengths: Partial<Record<MaterialLength, number>>; themes: { id: string; count: number }[] }
  materials: FoundMaterial[]
}
export type FindQuery = { stemType: string; length: MaterialLength | null; theme: string | null; seen: boolean }

/** 按问法、长短、话题翻全库的听力材料；默认只给没做过的。 */
export async function findListeningMaterials({ stemType, length, theme, seen }: FindQuery, after: string | null, signal?: AbortSignal) {
  const search = new URLSearchParams({ stemType, ...length && { length }, ...theme && { theme }, ...seen && { seen: '1' }, ...after && { after } })
  return readResponse<FoundPage>(await apiFetchKeepingNetworkErrors(`/api/listening-materials?${search}`, { cache: 'no-store', signal }))
}

export type MistakeGroup = { trap: { id: string; label: string; hint: string } | null; items: MistakeItem[] }

export async function readMistakes(signal?: AbortSignal) {
  return readResponse<{ total: number; groups: MistakeGroup[]; mastered?: MistakeItem[]; masteredTotal?: number }>(
    await apiFetchKeepingNetworkErrors('/api/listening-mistakes', { cache: 'no-store', signal, headers: timeZoneHeaders() }))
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
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', ...timeZoneHeaders() }, body: JSON.stringify({ items }),
  }))
}

export async function readSimilarMaterials(seed: { paperId: string; questionId: string; choice: string | null }, mode: 'new' | 'seen', signal: AbortSignal, focus: SimilarFocus = 'similar') {
  const search = new URLSearchParams({ paperId: seed.paperId, questionId: seed.questionId, mode, focus })
  if (seed.choice) search.set('choice', seed.choice)
  return readResponse<SimilarResult>(await apiFetchKeepingNetworkErrors(`/api/listening-recommendations?${search}`, { cache: 'no-store', signal, headers: timeZoneHeaders() }))
}

/** 一段材料的连读弱读标注（只有 A 档）；没标、没登录、卷子不可见都当没有，不报错。 */
export async function readConnectedSpeech(paperId: string, segmentId: string, signal?: AbortSignal): Promise<ConnectedSpeechMarks | null> {
  try {
    const query = new URLSearchParams({ paperId, segmentId })
    const response = await apiFetchKeepingNetworkErrors(`/api/listening-connected-speech?${query}`, { cache: 'no-store', signal })
    if (!response.ok) return null
    const body = await response.json() as { segments?: Record<string, { sentences?: ConnectedSpeechMarks }> }
    const sentences = body.segments?.[segmentId]?.sentences
    return sentences && Object.values(sentences).some(list => list.length) ? sentences : null
  } catch {
    return null
  }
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
