// 个人空间「我的东西」里的字帖列表（字帖二期）：列出、改名、复制、删除。接口是字帖 PDF 和保存线程的
// /api/workshop/documents（server/workshop/workshopRoutes.mjs）。编辑器存的是配方，配方里也有标题
// （编辑器保存时用配方标题当文档名），所以改名、复制都把配方标题一起改，两边不会对不上。
import { COPYBOOK_LIMITS } from '../../../shared/copybook/copybookRecipe.mjs'
import { copybookEditCount, createCopybookDocument, fetchCopybookDocument, noteCopybookEdit, saveCopybookDocument, WorkshopConflictError, type WorkshopDocument, type WorkshopDocumentSummary } from './copybook.ts'
import { forgetCopybook, settleCopybookSaves } from './copybookSaver.ts'
import { apiErrorFromResponse, apiFetch, apiPath } from './httpClient.ts'

export type CopybookShelfItem = Pick<WorkshopDocumentSummary, 'id' | 'title' | 'revision' | 'updatedAt'>

export async function fetchCopybookShelf(): Promise<CopybookShelfItem[]> {
  // 编辑器刚离开、最后一笔还在路上：先等它，不然列表里是旧名字。
  await settleCopybookSaves()
  const response = await apiFetch(apiPath('/api/workshop/documents?tool=copybook'))
  if (!response.ok) throw await apiErrorFromResponse(response)
  const body = (await response.json()) as { documents: CopybookShelfItem[] }
  // 列表重新读过，上一次没收到回信的副本已经看得见了：再点「复制」是要新的一份。
  noteCopybookEdit()
  return body.documents.map(({ id, title, revision, updatedAt }) => ({ id, title, revision, updatedAt }))
}

/** 标题按码点截到配方上限（和服务端一样，不把 emoji 截成半个）。 */
export function clampCopybookTitle(title: string): string {
  const text = title.replace(/\s+/g, ' ').trim()
  return [...text].slice(0, COPYBOOK_LIMITS.title).join('').trim()
}

export function copybookCopyTitle(title: string): string {
  const suffix = ' 副本'
  const room = COPYBOOK_LIMITS.title - [...suffix].length
  return `${[...title.trim()].slice(0, room).join('').trim()}${suffix}`
}

function withTitle(document: WorkshopDocument, title: string) {
  return { ...document.recipe, title }
}

/** 改名：取最新一版、换标题再存。别处刚好改过（409）就在最新版上再换一次，只重试一次。 */
export async function renameCopybookDocument(id: string, nextTitle: string): Promise<WorkshopDocument> {
  const title = clampCopybookTitle(nextTitle)
  await settleCopybookSaves()
  const current = await fetchCopybookDocument(id)
  try {
    return await saveCopybookDocument(id, withTitle(current, title), current.revision)
  } catch (error) {
    if (!(error instanceof WorkshopConflictError)) throw error
    return saveCopybookDocument(id, withTitle(error.document, title), error.document.revision)
  }
}

/** 复制：整份配方存成一份新字帖，名字加「副本」。 */
export async function duplicateCopybookDocument(id: string): Promise<WorkshopDocument> {
  await settleCopybookSaves()
  const source = await fetchCopybookDocument(id)
  const intentKey = `copy:${id}:${source.revision}:${copybookEditCount()}`
  return (await createCopybookDocument(withTitle(source, copybookCopyTitle(source.title)), intentKey)).document
}

export async function deleteCopybookDocument(id: string): Promise<void> {
  noteCopybookEdit()
  const response = await apiFetch(apiPath(`/api/workshop/documents/${encodeURIComponent(id)}`), { method: 'DELETE' })
  if (!response.ok) throw await apiErrorFromResponse(response)
  forgetCopybook(id)
}
