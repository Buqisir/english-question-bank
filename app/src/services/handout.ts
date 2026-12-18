// 讲义台（BUB-535）的保存：和字帖同一套文档接口 /api/workshop/documents，tool = 'handout'。
import type { HandoutRecipe } from '../../../shared/handout/handoutRecipe.mjs'
import { directDownloadTarget, saveBlobToTarget } from './fileDownload.ts'
import { apiErrorFromResponse, apiFetch, apiPath, decodeHeaderValue } from './httpClient.ts'

export type HandoutDocument = {
  id: string
  tool: 'handout'
  title: string
  revision: number
  updatedAt: string
  recipe: HandoutRecipe
}

export class HandoutConflictError extends Error {
  readonly document: HandoutDocument
  constructor(document: HandoutDocument) {
    super('这份讲义在别处改过了')
    this.document = document
  }
}

const json = (body: unknown): RequestInit => ({
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json' },
})

export async function fetchHandoutDocument(id: string): Promise<HandoutDocument> {
  const response = await apiFetch(apiPath(`/api/workshop/documents/${encodeURIComponent(id)}`))
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { document: HandoutDocument }).document
}

export async function createHandoutDocument(recipe: HandoutRecipe): Promise<HandoutDocument> {
  const response = await apiFetch(apiPath('/api/workshop/documents'), {
    ...json({ tool: 'handout', title: recipe.title.trim() || '未命名讲义', recipe }),
    method: 'POST',
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { document: HandoutDocument }).document
}

export async function saveHandoutDocument(id: string, recipe: HandoutRecipe, baseRevision: number): Promise<HandoutDocument> {
  const response = await apiFetch(apiPath(`/api/workshop/documents/${encodeURIComponent(id)}`), {
    ...json({ title: recipe.title.trim() || '未命名讲义', recipe, baseRevision }),
    method: 'PUT',
  })
  if (response.status === 409) {
    const body = (await response.json().catch(() => null)) as { document?: HandoutDocument } | null
    if (body?.document) throw new HandoutConflictError(body.document)
  }
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { document: HandoutDocument }).document
}

/** 「存为我的模板」：配方原样存一份（tool = handout-template），名字由老师起。 */
export async function saveHandoutTemplate(name: string, recipe: HandoutRecipe): Promise<{ id: string }> {
  const response = await apiFetch(apiPath('/api/workshop/documents'), {
    ...json({ tool: 'handout-template', title: name, recipe: { ...recipe, title: name } }),
    method: 'POST',
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { document: { id: string } }).document
}

export async function listHandoutTemplates(): Promise<{ id: string; title: string; updatedAt: string }[]> {
  const response = await apiFetch(apiPath('/api/workshop/documents?tool=handout-template'))
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { documents: { id: string; title: string; updatedAt: string }[] }).documents
}

export async function fetchHandoutTemplate(id: string): Promise<HandoutRecipe> {
  const response = await apiFetch(apiPath(`/api/workshop/documents/${encodeURIComponent(id)}`))
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { document: { recipe: HandoutRecipe } }).document.recipe
}

export async function listHandoutDocuments(): Promise<{ id: string; title: string; updatedAt: string }[]> {
  const response = await apiFetch(apiPath('/api/workshop/documents?tool=handout'))
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { documents: { id: string; title: string; updatedAt: string }[] }).documents
}

/** 导出 PDF（第 4 步）：服务端按同一份排版量、摆、打印，页数和屏幕一致。传当前配方（含没存的改动）。 */
export async function downloadHandoutPdf(recipe: HandoutRecipe) {
  const target = directDownloadTarget()
  const response = await apiFetch(apiPath('/api/workshop/pdf'), { ...json({ recipe }), method: 'POST' })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const name = decodeHeaderValue(response.headers.get('x-file-name')) || `${recipe.title || '讲义'}.pdf`
  await saveBlobToTarget(await response.blob(), name, target)
  return { pageCount: Number.parseInt(response.headers.get('x-handout-page-count') ?? '', 10) || 0 }
}
