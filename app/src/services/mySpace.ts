import type { MySpaceArtifact, MySpaceFolder } from '../domain/questionBank'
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

export async function saveDraftPaperToMySpace(input: {
  draftPaperId: string
  product: DraftPaperProduct
  folderId?: string | null
  fileName?: string
}): Promise<{ artifact: MySpaceArtifact; reusedRecentPdf: boolean; pageCount: number }> {
  const response = await apiFetch(apiPath('/api/my-space/artifacts'), {
    body: JSON.stringify(input),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return (await response.json()) as { artifact: MySpaceArtifact; reusedRecentPdf: boolean; pageCount: number }
}

export async function updateMySpaceArtifact(id: string, changes: { fileName?: string; folderId?: string | null }): Promise<MySpaceArtifact> {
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
