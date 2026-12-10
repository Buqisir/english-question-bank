// 字帖 materials from one published paper (1 期 scope, planning thread
// 2026-12-10): reading passages, the 读后续写 material and its two openings,
// and the writing model essays (范文). Read only when the teacher picks that
// paper: one slice request, plus the paper's writing analysis when it has a
// writing group. Never prefetch or walk other papers. Filled-in cloze/grammar
// texts and listening transcripts are 2 期.
//
// 范文 follow the paper page's answer visibility: the analysis file is served
// through the same publication gate as the paper page's lecture, and only to
// a signed-in teacher (the editor itself needs an account to save).
import type { CopybookBlock, CopybookSourcePart } from '../../../../shared/copybook/copybookRecipe.mjs'
import { COPYBOOK_LIMITS, cleanPaperSourceText } from '../../../../shared/copybook/copybookRecipe.mjs'
import { continuationEssayDisplayText } from '../../../../shared/writing/continuationAnalysis.mjs'
import { groupDisplayName } from '../../domain/groupDisplayName.ts'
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
  assetBase?: string
  asset?: { paper?: { title?: string; assetVersion?: number }; content?: { groups?: Record<string, SliceGroup>; writingTasks?: Record<string, SliceWritingTask> } }
}

export const cleanPaperText = cleanPaperSourceText

// Only reading passages: 七选五, 完形 and 语法填空 have numbered blanks that
// need their answers filled in (2 期).

type EssayAnalysis = {
  taskType?: string
  modelAnswer?: string
  officialModelAnswer?: string
  applicationAnalysis?: { standard?: { essay?: string }; advanced?: { essay?: string } }
  continuationAnalysis?: { standard?: { essay?: string }; advanced?: { essay?: string } }
}
export type WritingAnalysisFile = { groups?: Record<string, { writing?: EssayAnalysis }> }

/** A model essay keeps its paragraphs (blank-line separated in the analysis). */
function essayText(essay: string | undefined, continuation: boolean) {
  if (typeof essay !== 'string' || !essay.trim()) return ''
  const display = continuation ? continuationEssayDisplayText(essay) : essay
  return display.split(/\n[ \t]*\n/u).map(paragraph => cleanPaperText(paragraph)).filter(Boolean).join('\n')
}

/** The essays a writing group offers, official first; duplicates dropped. */
export function modelEssays(analysis: EssayAnalysis | undefined) {
  if (!analysis) return []
  const continuation = analysis.taskType === 'continuation'
  const detail = continuation ? analysis.continuationAnalysis : analysis.applicationAnalysis
  const candidates: Array<[string, string | undefined]> = [
    ['官方范文', analysis.officialModelAnswer],
    ['范文 · 标准版', detail?.standard?.essay ?? analysis.modelAnswer],
    ['范文 · 提高版', detail?.advanced?.essay],
  ]
  const seen = new Set<string>()
  const result: Array<{ title: string; text: string }> = []
  for (const [title, essay] of candidates) {
    const text = essayText(essay, continuation)
    if (!text || seen.has(text)) continue
    seen.add(text)
    result.push({ title, text })
  }
  return result
}

export function materialsFromSlice(payload: SlicePayload, groupIds: string[], writing?: WritingAnalysisFile | null): CopybookMaterial[] {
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
        key: `${groupId}:passage`, groupId, part: 'passage', kind: groupDisplayName({ groupType: 'reading', title: group.title }), title: paragraphs[0].slice(0, 60), text: passage,
        presets: [{ layout: 'copy' }],
      })
    }
    const task = tasks.find(each => each.groupId === groupId)
    const essays = modelEssays(writing?.groups?.[groupId]?.writing)
    const kind = task?.taskType === 'continuation' ? '读后续写' : '应用文'
    for (const [index, essay] of essays.entries()) {
      result.push({
        key: `${groupId}:essay:${index}`, groupId, part: 'modelEssay', kind, title: essay.title, text: essay.text,
        presets: [{ layout: 'copy' }],
      })
    }
    if (task?.taskType === 'continuation') {
      const material = cleanPaperText(task.materialText ?? '')
      if (material) {
        result.push({ key: `${groupId}:material`, groupId, part: 'passage', kind: '读后续写', title: '原文材料', text: material, presets: [{ layout: 'write', size: 'exam' }] })
      }
      const starters = (task.continuationStarters ?? []).map(cleanPaperText).filter(Boolean).map(starter => Array.from(starter).slice(0, COPYBOOK_LIMITS.starter).join(''))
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
  const hasWriting = Object.values(payload.asset?.content?.groups ?? {}).some(group => group.groupType === 'writing')
  let writing: WritingAnalysisFile | null = null
  if (hasWriting && payload.assetBase?.startsWith('/paper-assets/')) {
    // No 范文 is not an error: the paper may simply have no analysis yet.
    const analysis = await apiFetch(`${payload.assetBase}/analyses/writing-analysis-v1.json`, { signal, credentials: 'same-origin' }).catch(() => null)
    if (analysis?.ok) writing = (await analysis.json().catch(() => null)) as WritingAnalysisFile | null
  }
  return {
    paperVersion: payload.asset?.paper?.assetVersion ?? null,
    materials: materialsFromSlice(payload, groupIds, writing),
  }
}
