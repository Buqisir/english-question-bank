// 字帖 materials from one published paper (1 期 scope, planning thread
// 2026-12-10): reading passages, the 读后续写 material and its two openings.
// Read only when the teacher picks that paper, one slice request per pick:
// never prefetch or walk other papers. Filled-in cloze/grammar texts and
// listening transcripts are 2 期.
import type { CopybookBlock, CopybookSourcePart } from '../../../../shared/copybook/copybookRecipe.mjs'
import { cleanCopybookText } from '../../../../shared/copybook/copybookRecipe.mjs'
import { paperSliceUrl } from '../../auth/paperBrowseBoot.ts'
import { apiErrorFromResponse, apiFetch } from '../../services/httpClient.ts'

export type CopybookMaterial = {
  key: string
  groupId: string
  part: CopybookSourcePart
  kind: string
  title: string
  text: string
  /** The blocks this material lands as by default (续写: one per paragraph). */
  presets: Array<Partial<CopybookBlock>>
}

type SliceGroup = {
  groupId: string
  groupType?: string
  title?: string
  writingTaskId?: string
  passage?: { paragraphs?: Array<{ text?: string }> }
}
type SliceWritingTask = {
  groupId?: string
  taskType?: string
  title?: string
  materialText?: string
  continuationStarters?: string[]
}
type SlicePayload = {
  version?: string
  asset?: { paper?: { title?: string; assetVersion?: number }; content?: { groups?: Record<string, SliceGroup>; writingTasks?: Record<string, SliceWritingTask> } }
}

// Paper text from OCR often lacks the space after punctuation and carries
// Chinese glosses such as interfere(妨碍); a copybook shows clean English.
export function cleanPaperText(text: string) {
  return cleanCopybookText(text
    .replace(/[(（][^()（）]*[⺀-鿿][^()（）]*[)）]/gu, '')
    .replace(/([,;:])(?=[A-Za-z“‘"])/gu, '$1 ')
    .replace(/([.!?])(?=[A-Z][a-z])/gu, '$1 ')
    .replace(/([.!?,])(?=[“‘])/gu, '$1 '))
}

// Only reading passages: 七选五, 完形 and 语法填空 have numbered blanks that
// need their answers filled in (2 期).

export function materialsFromSlice(payload: SlicePayload, groupIds: string[]): CopybookMaterial[] {
  const groups = payload.asset?.content?.groups ?? {}
  const tasks = Object.values(payload.asset?.content?.writingTasks ?? {})
  const result: CopybookMaterial[] = []
  for (const groupId of groupIds) {
    const group = groups[groupId]
    if (!group) continue
    const paragraphs = (group.passage?.paragraphs ?? []).map(paragraph => cleanPaperText(paragraph.text ?? '')).filter(text => text.length > 1)
    const passage = paragraphs.join('\n')
    if (passage && group.groupType === 'reading') {
      result.push({
        key: `${groupId}:passage`, groupId, part: 'passage', kind: group.title || '原文', title: paragraphs[0].slice(0, 60), text: passage,
        presets: [{ layout: 'copy' }],
      })
    }
    const task = tasks.find(each => each.groupId === groupId)
    if (task?.taskType === 'continuation') {
      const material = cleanPaperText(task.materialText ?? '')
      if (material) {
        result.push({ key: `${groupId}:material`, groupId, part: 'passage', kind: '读后续写', title: '原文材料', text: material, presets: [{ layout: 'write', size: 'exam' }] })
      }
      const starters = (task.continuationStarters ?? []).map(cleanPaperText).filter(Boolean)
      if (starters.length) {
        result.push({
          key: `${groupId}:starters`, groupId, part: 'sentence', kind: '读后续写', title: '两段开头语 + 答题卡横线', text: '',
          presets: starters.map((starter, index) => ({ layout: 'recall' as const, starter, prompt: index ? '续写第二段。' : '续写第一段。', lines: 9 })),
        })
      }
    }
  }
  return result
}

export async function fetchPaperMaterials(paperId: string, groupIds: string[], signal?: AbortSignal) {
  const response = await apiFetch(paperSliceUrl(paperId, groupIds), { signal, credentials: 'same-origin', cache: 'no-store' })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const payload = (await response.json()) as SlicePayload
  return {
    paperVersion: payload.asset?.paper?.assetVersion ?? null,
    materials: materialsFromSlice(payload, groupIds),
  }
}
