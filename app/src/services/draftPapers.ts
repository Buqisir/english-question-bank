import type { DraftPaper, DraftPaperItem, DraftPaperSummary, DraftPrintForm } from '../domain/questionBank'
import { createOnce, createRequestHeaders } from './createOnce.ts'
import { directDownloadTarget, normalizeDownloadFileName, saveBlobToTarget, type FileSaveTarget } from './fileDownload.ts'
import { apiErrorFromResponse, apiFetch, apiPath, decodeHeaderValue, readJsonResponse } from './httpClient.ts'
import { draftEditFingerprint } from '../../../shared/draftEditFingerprint.mjs'
import { DRAFT_PAPER_PRODUCTS, type DraftPaperProduct } from '../../../shared/draftPaperProducts.mjs'

// print-form 收口（plan.md Forbidden 追授）：printForm 已并入 domain 的
// DraftPaperSummary（engine-rewire 合并后并行锁解除），施工期的交叉类型
// 绕行（DraftPaper & { printForm }）已退役——单一类型真源回归 questionBank.ts。
export type { DraftPrintForm } from '../domain/questionBank'

// 草稿卷内容块（单元练习、单句语法填空等）：服务端 GET 把它们单独放在 blocks 里，和题组共用 orderIndex。
// 工作台、结构栏、页轨、导出键都只看 items，所以这里把块合进 items（BUB-386 线上 bug：只有块的卷显示「0 组」、
// 卷面空白、导出灰掉）。块的条目 id 就是块 id（draft-block-…），groupId 是卷面锚点「block:<块 id>」。
// 删除、恢复、前置分页按 id / groupId 转到 /blocks 接口；排序走草稿卷 PATCH items（服务端两张表都认）。
export const DRAFT_BLOCK_GROUP_PREFIX = 'block:'
const DRAFT_BLOCK_ITEM_ID = /^draft-block-[0-9a-f-]{36}$/

export function isContentBlockItemId(itemId: string): boolean {
  return DRAFT_BLOCK_ITEM_ID.test(itemId)
}

// 服务器最近一次给的每份草稿卷的内容指纹，和本页改过几次草稿卷。新建（复制、空白卷、存 PDF）没收到回信后再点，
// 内容没变、中间也没改过别的，才算同一次；改过了就是新的一次。
const lastSeenContent = new Map<string, string>()
let draftEdits = 0

export function draftContentKey(draftPaperId: string): string {
  return `${draftEdits}:${lastSeenContent.get(draftPaperId) ?? ''}`
}

export function withBlockItems(draftPaper: DraftPaper): DraftPaper {
  const merged = mergeBlockItems(draftPaper)
  if (merged?.id && Array.isArray(merged.items)) lastSeenContent.set(merged.id, draftEditFingerprint(merged))
  return merged
}

function mergeBlockItems(draftPaper: DraftPaper): DraftPaper {
  const blocks = draftPaper?.blocks ?? []
  if (!blocks.length || draftPaper.items.some((item) => item.contentBlock)) return draftPaper
  const blockItems: DraftPaperItem[] = blocks.map((block) => {
    const online = Number(block.view?.onlineCount ?? 0)
    return {
      id: block.id,
      draftPaperId: draftPaper.id,
      groupId: `${DRAFT_BLOCK_GROUP_PREFIX}${block.id}`,
      sourcePaperId: '',
      orderIndex: Number(block.orderIndex || 0),
      pageBreakBefore: block.pageBreakBefore === true,
      printReady: online > 0,
      printUnavailableReason: online > 0 ? null : '这一块的题都已下线',
      questionGroup: null,
      groupMissing: false,
      contentBlock: {
        kind: block.kind,
        label: block.view?.label || '内容块',
        questionCount: online,
        offlineCount: Number(block.view?.offlineCount ?? 0),
      },
      createdAt: block.createdAt ?? '',
      updatedAt: block.updatedAt ?? '',
    }
  })
  const items = [...draftPaper.items, ...blockItems].sort((a, b) => a.orderIndex - b.orderIndex)
  return { ...draftPaper, items, itemCount: items.length }
}

export async function fetchDraftPapers(): Promise<DraftPaperSummary[]> {
  const response = await apiFetch(apiPath('/api/draft-papers'))
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const data = (await response.json()) as { draftPapers: DraftPaperSummary[] }
  return data.draftPapers
}

export async function fetchCurrentDraftPaperSummary(): Promise<{ id: string; count: number } | null> {
  const response = await apiFetch(apiPath('/api/draft-papers/current?summary=1'))
  if (!response.ok) throw await apiErrorFromResponse(response)
  const data: unknown = await response.json()
  if (!data || typeof data !== 'object' || !Object.hasOwn(data, 'draftSummary') || !('draftSummary' in data) || Object.keys(data).length !== 1) {
    throw new Error('草稿卷摘要回执无效')
  }
  return parseCurrentDraftPaperSummary(data.draftSummary)
}

export function parseCurrentDraftPaperSummary(summary: unknown): { id: string; count: number } | null {
  if (summary === null) return null
  if (!summary || typeof summary !== 'object' || !('id' in summary) || !('count' in summary)
    || typeof summary.id !== 'string' || !summary.id.trim()
    || typeof summary.count !== 'number' || !Number.isSafeInteger(summary.count) || summary.count < 0
    || Object.keys(summary).length !== 2) {
    throw new Error('草稿卷摘要回执无效')
  }
  return { id: summary.id, count: summary.count }
}

export async function fetchCurrentDraftPaper(create = true): Promise<DraftPaper> {
  const response = await apiFetch(apiPath(`/api/draft-papers/current${create ? '?create=1' : ''}`))
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const data = (await response.json()) as { draftPaper: DraftPaper }
  return withBlockItems(data.draftPaper)
}

// similar-workbench-swap (E7): thin wrapper around the specific-draft-paper
// sibling of addGroupToCurrentDraftPaper above (`POST /api/draft-papers/:id/items`,
// already existed in server/draft-paper/draftPaperRoutes.mjs pre-cut — no
// server change here, Forbidden). Takes an explicit `insertIndex` (0-based
// slot the new item lands at) and `pageBreakBefore` so the swap drawer's
// 替换/加入 actions can place the candidate at an exact position instead of
// always appending — same options shape draftPaperStore.mjs's
// addGroupToDraftPaper/restoreDraftPaperItem already accept server-side.
export async function addGroupToDraftPaper(
  draftPaperId: string,
  groupId: string,
  options: { insertIndex?: number; pageBreakBefore?: boolean } = {},
): Promise<DraftPaper> {
  const response = await draftWriteFetch(apiPath(`/api/draft-papers/${encodeURIComponent(draftPaperId)}/items`), {
    body: JSON.stringify({ groupId, ...options }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const data = (await response.json()) as { draftPaper: DraftPaper }
  return withBlockItems(data.draftPaper)
}

export async function fetchDraftPaper(id: string, versionType: 'student' | 'teacher' = 'student'): Promise<DraftPaper> {
  const response = await apiFetch(
    apiPath(`/api/draft-papers/${encodeURIComponent(id)}?versionType=${versionType}`),
  )
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const data = (await response.json()) as { draftPaper: DraftPaper }
  return withBlockItems(data.draftPaper)
}

export async function addGroupToCurrentDraftPaper(groupId: string): Promise<{ draftPaper: DraftPaper; addedItemId: string | null }> {
  const response = await draftWriteFetch(apiPath('/api/draft-papers/current/items'), {
    body: JSON.stringify({ groupId }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const data = (await response.json()) as { draftPaper: DraftPaper; addedItemId?: string | null }
  return { draftPaper: withBlockItems(data.draftPaper), addedItemId: data.addedItemId ?? null }
}

/** 整卷加入当前草稿卷（BUB-326）：一次请求，已经在卷里的由服务器跳过；要么都加上，要么都不加。 */
export async function addGroupsToCurrentDraftPaper(groupIds: string[]): Promise<{
  draftPaper: DraftPaper
  added: Array<{ groupId: string; itemId: string }>
  skippedGroupIds: string[]
}> {
  const response = await draftWriteFetch(apiPath('/api/draft-papers/current/items/batch'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ groupIds }),
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const data = (await response.json()) as { draftPaper: DraftPaper; added: Array<{ groupId: string; itemId: string }>; skippedGroupIds: string[] }
  return { ...data, draftPaper: withBlockItems(data.draftPaper) }
}

/** 一次移出几组（撤销整卷加入）；已经不在卷里的由服务器跳过，removedGroupIds 是真正移出的。 */
export async function removeDraftPaperItems(draftPaperId: string, itemIds: string[]): Promise<{ draftPaper: DraftPaper; removedGroupIds: string[] }> {
  const response = await draftWriteFetch(apiPath(`/api/draft-papers/${encodeURIComponent(draftPaperId)}/items/remove`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemIds }),
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const data = (await response.json()) as { draftPaper: DraftPaper; removedGroupIds: string[] }
  return { ...data, draftPaper: withBlockItems(data.draftPaper) }
}

/** 草稿卷内容块（单句语法填空等）放进当前草稿卷（没有就新建），放在最后。 */
export async function addBlockToCurrentDraftPaper(
  kind: string,
  payload: Record<string, unknown>,
): Promise<{ draftPaper: DraftPaper; addedBlockId: string | null }> {
  const response = await draftWriteFetch(apiPath('/api/draft-papers/current/blocks'), {
    body: JSON.stringify({ kind, payload }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const data = (await response.json()) as { draftPaper: DraftPaper; addedBlockId?: string | null }
  return { draftPaper: withBlockItems(data.draftPaper), addedBlockId: data.addedBlockId ?? null }
}

export async function migrateAssemblyBasketToDraftPaper(groupIds: string[]): Promise<{
  draftPaper: DraftPaper
  migratedCount: number
  skippedCount: number
}> {
  const response = await draftWriteFetch(apiPath('/api/draft-papers/migrate-assembly-basket'), {
    body: JSON.stringify({ groupIds }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const data = (await response.json()) as {
    draftPaper: DraftPaper
    migratedCount: number
    skippedCount: number
  }
  return { ...data, draftPaper: withBlockItems(data.draftPaper) }
}

// The workbench preview: the server renders the 学生卷 once (draft-paper-v2 spec section 2/5,
// no layout search) and tags it with the DOM contract (`.preview-page` + `data-group-id`).
// pdfBytes stay server-side; the PDF export reuses the same render.
// `pageBreakSuggestions` are derived from that one render (draftPaperStore.mjs
// derivePageBreakSuggestions), never from extra trial renders.
export type DraftPageBreakSuggestion = { itemId: string; groupId: string; reason: string }
export type DraftPaperPagination = {
  paginatedHtml: string
  pageCount: number
  reused: boolean
  pageBreakSuggestions: DraftPageBreakSuggestion[]
  // Both forms' suggestions from the same render, so an A4/A3 switch needs no
  // second request (草稿卷提速第 1 步, BUB-325).
  pageBreakSuggestionsByForm?: Record<DraftPrintForm, DraftPageBreakSuggestion[]>
}

async function requestDraftPaperPagination(id: string, signal?: AbortSignal): Promise<DraftPaperPagination> {
  // fonts=web: the HTML names the website's cached font files instead of
  // embedding ~32 MB of base64 (server/paper-fonts.mjs withWebPaperFonts).
  const response = await apiFetch(
    apiPath(`/api/draft-papers/${encodeURIComponent(id)}/pagination?product=student&fonts=web`),
    { signal },
  )
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  // BUB-323 B5: the body is large and can break off mid-read; that becomes a
  // retryable ApiError (readJsonResponse) instead of a raw TypeError. A read
  // stopped by our own abort stays an AbortError, which callers ignore.
  try {
    return await readJsonResponse<DraftPaperPagination>(response)
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    throw error
  }
}

// 草稿卷提速第 1 步 (BUB-325): opening a draft starts its pagination early
// (alongside the draft itself, or on the click that opens it) and the
// workbench's first pagination request picks that up. A head start is used at
// most once, for 15 seconds, and only if no draft write from this tab started
// or finished after it was issued (any workbench instance, mounted or not), so
// it can never show a page from before a change. A failed head start is
// dropped at once so the workbench asks again instead of showing the error.
const PAGINATION_HEAD_START_MS = 15_000
type PaginationHeadStart = { at: number; epoch: number; promise: Promise<DraftPaperPagination> }
const paginationHeadStarts = new Map<string, PaginationHeadStart>()
let pendingDraftWrites = 0
let draftWriteEpoch = 0

export function startDraftPaperPagination(id: string): void {
  if (pendingDraftWrites > 0) return
  const existing = paginationHeadStarts.get(id)
  if (existing && existing.epoch === draftWriteEpoch && Date.now() - existing.at < PAGINATION_HEAD_START_MS) return
  const entry: PaginationHeadStart = { at: Date.now(), epoch: draftWriteEpoch, promise: requestDraftPaperPagination(id) }
  entry.promise.catch(() => {
    if (paginationHeadStarts.get(id) === entry) paginationHeadStarts.delete(id)
  })
  paginationHeadStarts.set(id, entry)
}

function draftWriteFetch(...args: Parameters<typeof apiFetch>): ReturnType<typeof apiFetch> {
  draftEdits += 1
  return draftCreateFetch(...args)
}

// 新建一份草稿卷：预排版照样作废，但不算「改过草稿卷」，否则重试自己就成了新的一次。
function draftCreateFetch(...args: Parameters<typeof apiFetch>): ReturnType<typeof apiFetch> {
  pendingDraftWrites += 1
  draftWriteEpoch += 1
  paginationHeadStarts.clear()
  return apiFetch(...args).finally(() => {
    pendingDraftWrites -= 1
    draftWriteEpoch += 1
    paginationHeadStarts.clear()
  })
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

export async function fetchDraftPaperPagination(id: string, signal?: AbortSignal): Promise<DraftPaperPagination> {
  const early = paginationHeadStarts.get(id)
  paginationHeadStarts.delete(id)
  if (early && early.epoch === draftWriteEpoch && pendingDraftWrites === 0
    && Date.now() - early.at < PAGINATION_HEAD_START_MS) return abortable(early.promise, signal)
  return requestDraftPaperPagination(id, signal)
}

export type DraftReplacement = {
  targetGroupId: string
  replacementItemId: string
  expectedFingerprint: string
}

export async function replaceDraftPaperItem(
  draftPaperId: string,
  itemId: string,
  input: DraftReplacement,
): Promise<DraftPaper> {
  const response = await draftWriteFetch(
    apiPath(`/api/draft-papers/${encodeURIComponent(draftPaperId)}/items/${encodeURIComponent(itemId)}/replace`),
    {
      body: JSON.stringify(input),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    },
  )
  if (!response.ok) throw await apiErrorFromResponse(response)
  const data = (await response.json()) as { draftPaper: DraftPaper }
  return withBlockItems(data.draftPaper)
}

export async function updateDraftPaper(
  id: string,
  input: Partial<Pick<DraftPaper, 'title' | 'studentLabel'>> & {
    printForm?: DraftPrintForm
    items?: Array<{ id: string; pageBreakBefore: boolean }>
    expectedFingerprint?: string
  },
  options: { keepalive?: boolean } = {},
): Promise<DraftPaper> {
  const response = await draftWriteFetch(apiPath(`/api/draft-papers/${encodeURIComponent(id)}`), {
    ...options,
    body: JSON.stringify(input),
    headers: { 'content-type': 'application/json' },
    method: 'PATCH',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const data = (await response.json()) as { draftPaper: DraftPaper }
  return withBlockItems(data.draftPaper)
}

export async function patchDraftPaperItem(
  draftPaperId: string,
  itemId: string,
  input: { pageBreakBefore: boolean },
): Promise<DraftPaper> {
  const kind = isContentBlockItemId(itemId) ? 'blocks' : 'items'
  const response = await draftWriteFetch(
    apiPath(`/api/draft-papers/${encodeURIComponent(draftPaperId)}/${kind}/${encodeURIComponent(itemId)}`),
    {
      body: JSON.stringify(input),
      headers: { 'content-type': 'application/json' },
      method: 'PATCH',
    },
  )
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const data = (await response.json()) as { draftPaper: DraftPaper }
  return withBlockItems(data.draftPaper)
}

export async function deleteDraftPaperItem(draftPaperId: string, itemId: string): Promise<{
  draftPaper: DraftPaper
  removed: { itemId: string; groupId: string; orderIndex: number; pageBreakBefore: boolean }
}> {
  if (isContentBlockItemId(itemId)) {
    // 内容块软删，同一个 id 撤销时原样放回（restoreDraftPaperItem 按 groupId 的 block: 前缀转过去）。
    const response = await draftWriteFetch(
      apiPath(`/api/draft-papers/${encodeURIComponent(draftPaperId)}/blocks/${encodeURIComponent(itemId)}`),
      { method: 'DELETE' },
    )
    if (!response.ok) throw await apiErrorFromResponse(response)
    const data = (await response.json()) as {
      draftPaper: DraftPaper
      removed: { blockId: string; orderIndex: number; pageBreakBefore: boolean }
    }
    return {
      draftPaper: withBlockItems(data.draftPaper),
      removed: { itemId, groupId: `${DRAFT_BLOCK_GROUP_PREFIX}${itemId}`, orderIndex: data.removed.orderIndex, pageBreakBefore: data.removed.pageBreakBefore },
    }
  }
  const response = await draftWriteFetch(
    apiPath(`/api/draft-papers/${encodeURIComponent(draftPaperId)}/items/${encodeURIComponent(itemId)}`),
    { method: 'DELETE' },
  )
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const data = (await response.json()) as {
    draftPaper: DraftPaper
    removed: { itemId: string; groupId: string; orderIndex: number; pageBreakBefore: boolean }
  }
  return { ...data, draftPaper: withBlockItems(data.draftPaper) }
}

export async function restoreDraftPaperItem(
  draftPaperId: string,
  input: { groupId: string; orderIndex: number; pageBreakBefore: boolean },
): Promise<DraftPaper> {
  const blockId = input.groupId.startsWith(DRAFT_BLOCK_GROUP_PREFIX) ? input.groupId.slice(DRAFT_BLOCK_GROUP_PREFIX.length) : null
  const response = await draftWriteFetch(
    apiPath(blockId
      ? `/api/draft-papers/${encodeURIComponent(draftPaperId)}/blocks/${encodeURIComponent(blockId)}/restore`
      : `/api/draft-papers/${encodeURIComponent(draftPaperId)}/items/restore`),
    {
      body: JSON.stringify(blockId ? { orderIndex: input.orderIndex, pageBreakBefore: input.pageBreakBefore } : input),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    },
  )
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const data = (await response.json()) as { draftPaper: DraftPaper }
  return withBlockItems(data.draftPaper)
}

export async function downloadDraftPaperPdf(
  draftPaperId: string,
  product: DraftPaperProduct,
  target: FileSaveTarget = directDownloadTarget(),
): Promise<{ fileName: string; pageCount: number }> {
  const response = await draftWriteFetch(apiPath(`/api/draft-papers/${encodeURIComponent(draftPaperId)}/print-pdf`), {
    body: JSON.stringify({ product }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const blob = await response.blob()
  const defaultFileName = `英语草稿卷-${DRAFT_PAPER_PRODUCTS[product]}.pdf`
  const fileName = decodeHeaderValue(response.headers.get('x-file-name')) || defaultFileName
  await saveBlobToTarget(blob, fileName, target)
  return {
    // 提示行「已下载：文件名」用（走查第四节第 8 条）；和浏览器真正存下的名字同一套清洗。
    fileName: normalizeDownloadFileName(fileName),
    // 导出时只告诉老师一共几页（draft-paper-v2 spec section 2）。
    pageCount: Number(response.headers.get('x-paper-page-count') || 0),
  }
}

// 草稿卷第二轮线程 3（BUB-467）：卷名旁菜单「新建空白卷」「复制一份」。两者都让新卷成为当前草稿卷。
// 回信丢了会用同一个编号自动再发一次，不多建（BUB-630，createOnce.ts）。
export function createBlankDraftPaper(input: { title?: string } = {}): Promise<DraftPaper> {
  return createOnce(JSON.stringify(['draft-blank', draftEdits, input.title ?? '']), async (requestId) => {
    const response = await draftCreateFetch(apiPath('/api/draft-papers'), {
      body: JSON.stringify(input),
      headers: { 'content-type': 'application/json', ...createRequestHeaders(requestId) },
      method: 'POST',
    })
    if (!response.ok) throw await apiErrorFromResponse(response)
    const data = (await response.json()) as { draftPaper: DraftPaper }
    return withBlockItems(data.draftPaper)
  })
}

export function copyDraftPaper(draftPaperId: string): Promise<DraftPaper> {
  return createOnce(JSON.stringify(['draft-copy', draftPaperId, draftContentKey(draftPaperId)]), async (requestId) => {
    const response = await draftCreateFetch(apiPath(`/api/draft-papers/${encodeURIComponent(draftPaperId)}/copy`), {
      headers: createRequestHeaders(requestId), method: 'POST',
    })
    if (!response.ok) throw await apiErrorFromResponse(response)
    const data = (await response.json()) as { draftPaper: DraftPaper }
    return withBlockItems(data.draftPaper)
  })
}

/** 单元练习一键出纸（BUB-386）：按练法和题数从单元包挑题，新建草稿卷或加进当前草稿卷。 */
export type UnitPracticeType = 'blank' | 'form' | 'zh'
export type UnitPracticeCounts = Record<UnitPracticeType, number>
export type UnitPracticeSummary = {
  counts: UnitPracticeCounts
  picked: number
  shortBy: Partial<UnitPracticeCounts>
  trimmedForPage: Partial<UnitPracticeCounts>
}
export type UnitPracticeRequest = {
  counts: UnitPracticeCounts
  answersAtEnd?: boolean
  /** 卷名下印「班级 ____ 姓名 ____」，不传就印。 */
  nameLine?: boolean
  target?: 'new' | 'current'
  wordKeys?: string[]
}

function unitPracticePath(unitKey: string): string {
  return apiPath(`/api/unit-packs/${encodeURIComponent(unitKey)}/practice`)
}

/** 只看挑得出几道（不写草稿卷）。 */
export async function previewUnitPractice(unitKey: string, request: UnitPracticeRequest, signal?: AbortSignal): Promise<UnitPracticeSummary> {
  const response = await apiFetch(unitPracticePath(unitKey), {
    body: JSON.stringify({ ...request, dryRun: true }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal,
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<UnitPracticeSummary>(response)
}

export async function createUnitPractice(unitKey: string, request: UnitPracticeRequest): Promise<UnitPracticeSummary & {
  draftPaperId: string
  addedBlockId: string | null
  target: 'new' | 'current'
}> {
  const response = await draftWriteFetch(unitPracticePath(unitKey), {
    body: JSON.stringify(request),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse(response)
}
