// 字帖 (copybook) documents and PDF. The routes are the PDF/storage thread's
// (「做字帖的 PDF 输出和保存」, agreed 2026-12-10): /api/workshop/documents and
// /api/workshop/pdf. The recipe is validated on both sides with
// shared/copybook/copybookRecipe.mjs.
import type { CopybookRecipe } from '../../../shared/copybook/copybookRecipe.mjs'
import { OPEN_MODE_USER } from './copybookLocalCopies.ts'
import { createOnce, createRequestHeaders } from './createOnce.ts'
import { directDownloadTarget, saveBlobToTarget } from './fileDownload.ts'
import { apiErrorFromResponse, apiFetch, apiPath, decodeHeaderValue } from './httpClient.ts'

export type WorkshopDocumentSummary = {
  id: string
  tool: 'copybook'
  title: string
  revision: number
  updatedAt: string
}

export type WorkshopDocument = WorkshopDocumentSummary & { recipe: CopybookRecipe }

export class WorkshopConflictError extends Error {
  readonly document: WorkshopDocument
  constructor(document: WorkshopDocument) {
    super('这份字帖在别处改过了')
    this.document = document
  }
}

const json = (body: unknown) => ({
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json' },
})

export async function fetchCopybookDocument(id: string): Promise<WorkshopDocument> {
  const response = await apiFetch(apiPath(`/api/workshop/documents/${encodeURIComponent(id)}`))
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { document: WorkshopDocument }).document
}

/**
 * 这份内容是谁的。登录过期、别的窗口换了人时，请求带的已经是另一个人的登录：服务器看到对不上就退回，不建进他的账号。
 * 改已有的不用带：别人的字帖编号在他那里本来就查不到。
 */
const ownerHeaders = (owner: string | undefined): Record<string, string> => owner && owner !== OPEN_MODE_USER ? { 'x-eqb-owner': owner } : {}

/** 一次「想建字帖」在 createOnce 里的名字；要提前知道或接着用它的编号时也用这个。 */
export const copybookCreateKey = (intent: string) => `copybook:${intent}`

/**
 * 新建一份字帖。intentKey 见 createOnce.ts。
 * replayed：服务器给回的是上一次（回信丢了的那次）建好的，里面可能是当时的旧内容，调用方要接着把现在的内容存上去。
 */
export function createCopybookDocument(recipe: CopybookRecipe, intentKey: string, owner?: string): Promise<{ document: WorkshopDocument; replayed: boolean }> {
  return createOnce(copybookCreateKey(intentKey), async (requestId) => {
    const { body, headers } = json({ tool: 'copybook', title: recipe.title.trim() || '字帖', recipe })
    const response = await apiFetch(apiPath('/api/workshop/documents'), {
      body, headers: { ...headers, ...createRequestHeaders(requestId), ...ownerHeaders(owner) }, method: 'POST',
    })
    if (!response.ok) throw await apiErrorFromResponse(response)
    const created = (await response.json()) as { document: WorkshopDocument; replayed?: boolean }
    return { document: created.document, replayed: created.replayed === true }
  })
}

// 本页改过几次已有的字帖、重读过几次列表。复制的 intentKey 带上它：改过东西之后再点「复制」，是新的一次。
let copybookEdits = 0
export const copybookEditCount = () => copybookEdits
export function noteCopybookEdit() { copybookEdits += 1 }

export async function saveCopybookDocument(id: string, recipe: CopybookRecipe, baseRevision: number): Promise<WorkshopDocument> {
  noteCopybookEdit()
  const response = await apiFetch(apiPath(`/api/workshop/documents/${encodeURIComponent(id)}`), {
    ...json({ title: recipe.title.trim() || '字帖', recipe, baseRevision }),
    method: 'PUT',
  })
  if (response.status === 409) {
    const body = (await response.json().catch(() => null)) as { document?: WorkshopDocument } | null
    if (body?.document) throw new WorkshopConflictError(body.document)
  }
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { document: WorkshopDocument }).document
}

/** 关网页时的最后一次：keepalive 的请求网页关了也会发完，但正文总共只许 64 KiB。发了返回 true，不等回信。 */
export function sendCopybookOnClose(recipe: CopybookRecipe, base: { id: string; revision: number } | null, requestId: () => string, owner: string): boolean {
  const title = recipe.title.trim() || '字帖'
  const { body, headers } = json(base ? { title, recipe, baseRevision: base.revision } : { tool: 'copybook', title, recipe })
  if (new Blob([body]).size > 60 * 1024) return false
  noteCopybookEdit()
  void apiFetch(apiPath(`/api/workshop/documents${base ? `/${encodeURIComponent(base.id)}` : ''}`), {
    body, headers: { ...headers, ...(!base && { ...createRequestHeaders(requestId()), ...ownerHeaders(owner) }) }, method: base ? 'PUT' : 'POST', keepalive: true,
  }).catch(() => undefined)
  return true
}

// One PDF for the saved document (or, unsaved, for the recipe itself);
// studentIds prints one named copy per student.
export async function downloadCopybookPdf(input: { documentId?: string | null; recipe: CopybookRecipe; studentIds?: string[] }) {
  const target = directDownloadTarget()
  const body = input.documentId
    ? { documentId: input.documentId, ...(input.studentIds?.length && { studentIds: input.studentIds }) }
    : { recipe: input.recipe, ...(input.studentIds?.length && { studentIds: input.studentIds }) }
  const response = await apiFetch(apiPath('/api/workshop/pdf'), { ...json(body), method: 'POST' })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const name = decodeHeaderValue(response.headers.get('x-file-name')) || `${input.recipe.title || '字帖'}.pdf`
  await saveBlobToTarget(await response.blob(), name, target)
  const count = (header: string) => Number.parseInt(response.headers.get(header) ?? '', 10) || 0
  return { pageCount: count('x-copybook-page-count'), students: count('x-copybook-students'), skipped: count('x-copybook-skipped-students') }
}
