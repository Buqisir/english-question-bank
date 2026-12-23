import type { MySpaceArtifact, MySpaceFolder } from '../domain/questionBank'
import { createOnce, createRequestHeaders } from './createOnce.ts'
import { draftContentKey } from './draftPapers.ts'
import { directDownloadTarget, saveBlobToTarget, type FileSaveTarget } from './fileDownload.ts'
import { apiErrorFromResponse, apiFetch, apiPath } from './httpClient.ts'
import type { DraftPaperProduct } from '../../../shared/draftPaperProducts.mjs'

export type MySpaceSnapshot = {
  folders: MySpaceFolder[]
  artifacts: MySpaceArtifact[]
}

export async function fetchMySpace(folderId?: string | null): Promise<MySpaceSnapshot> {
  const query = folderId ? `?folderId=${encodeURIComponent(folderId)}` : ''
  const response = await apiFetch(apiPath(`/api/my-space${query}`))
  if (!response.ok) throw await apiErrorFromResponse(response)
  return (await response.json()) as MySpaceSnapshot
}

export async function createMySpaceFolder(name: string): Promise<MySpaceFolder> {
  const response = await apiFetch(apiPath('/api/my-space/folders'), {
    body: JSON.stringify({ name }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const data = (await response.json()) as { folder: MySpaceFolder }
  return data.folder
}

export async function renameMySpaceFolder(id: string, name: string): Promise<MySpaceFolder> {
  const response = await apiFetch(apiPath(`/api/my-space/folders/${encodeURIComponent(id)}`), {
    body: JSON.stringify({ name }),
    headers: { 'content-type': 'application/json' },
    method: 'PATCH',
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const data = (await response.json()) as { folder: MySpaceFolder }
  return data.folder
}

export async function deleteMySpaceFolder(id: string): Promise<void> {
  const response = await apiFetch(apiPath(`/api/my-space/folders/${encodeURIComponent(id)}`), { method: 'DELETE' })
  if (!response.ok) throw await apiErrorFromResponse(response)
}

// 排版没排成就退回的错误码（server/renderErrors.mjs）：还没走到保存那一步，不用马上自动再排一遍。
const PDF_NOT_SAVED_CODES = ['RENDER_TIMEOUT', 'RENDERER_BUSY', 'RENDERER_DISCONNECTED', 'RENDERER_CANCELLED'] as const

// 本页改名、移动、删除过几次 PDF。存 PDF 没收到回信后动过文件柜子，再存就是新的一次，不把改过名的旧件当成刚存的。
let artifactEdits = 0

export function saveDraftPaperToMySpace(input: {
  draftPaperId: string
  product: DraftPaperProduct
  folderId?: string | null
  fileName?: string
}): Promise<{ artifact: MySpaceArtifact; reusedRecentPdf: boolean; pageCount: number }> {
  const intentKey = JSON.stringify(['my-space-pdf', input.draftPaperId, draftContentKey(input.draftPaperId),
    input.product, input.folderId ?? null, input.fileName ?? '', artifactEdits])
  return createOnce(intentKey, async (requestId) => {
    const response = await apiFetch(apiPath('/api/my-space/artifacts'), {
      body: JSON.stringify(input),
      headers: { 'content-type': 'application/json', ...createRequestHeaders(requestId) },
      method: 'POST',
    })
    if (!response.ok) throw await apiErrorFromResponse(response)
    return (await response.json()) as { artifact: MySpaceArtifact; reusedRecentPdf: boolean; pageCount: number }
  }, { notDone: PDF_NOT_SAVED_CODES })
}

export async function updateMySpaceArtifact(id: string, changes: { fileName?: string; folderId?: string | null }): Promise<MySpaceArtifact> {
  artifactEdits += 1
  const response = await apiFetch(apiPath(`/api/my-space/artifacts/${encodeURIComponent(id)}`), {
    body: JSON.stringify(changes),
    headers: { 'content-type': 'application/json' },
    method: 'PATCH',
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const { artifact } = (await response.json()) as { artifact: MySpaceArtifact }
  return artifact
}

export async function deleteMySpaceArtifact(id: string): Promise<void> {
  artifactEdits += 1
  const response = await apiFetch(apiPath(`/api/my-space/artifacts/${encodeURIComponent(id)}`), { method: 'DELETE' })
  if (!response.ok) throw await apiErrorFromResponse(response)
}

export async function downloadMySpaceArtifact(
  artifact: MySpaceArtifact,
  target: FileSaveTarget = directDownloadTarget(),
): Promise<void> {
  const response = await apiFetch(apiPath(artifact.fileUrl))
  if (!response.ok) throw await apiErrorFromResponse(response)
  const blob = await response.blob()
  await saveBlobToTarget(blob, artifact.fileName || '英语草稿卷.pdf', target)
}
