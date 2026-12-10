// 字帖 (copybook) documents and PDF. The routes are the PDF/storage thread's
// (「做字帖的 PDF 输出和保存」, agreed 2026-12-10): /api/workshop/documents and
// /api/workshop/pdf. The recipe is validated on both sides with
// shared/copybook/copybookRecipe.mjs.
import type { CopybookRecipe } from '../../../shared/copybook/copybookRecipe.mjs'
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

const json = (body: unknown): RequestInit => ({
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json' },
})

export async function fetchCopybookDocument(id: string): Promise<WorkshopDocument> {
  const response = await apiFetch(apiPath(`/api/workshop/documents/${encodeURIComponent(id)}`))
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { document: WorkshopDocument }).document
}

export async function createCopybookDocument(recipe: CopybookRecipe): Promise<WorkshopDocument> {
  const response = await apiFetch(apiPath('/api/workshop/documents'), {
    ...json({ tool: 'copybook', title: recipe.title.trim() || '字帖', recipe }),
    method: 'POST',
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { document: WorkshopDocument }).document
}

export async function saveCopybookDocument(id: string, recipe: CopybookRecipe, baseRevision: number): Promise<WorkshopDocument> {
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
