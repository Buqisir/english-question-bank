// 字帖 materials from one published paper. 1 期 (planning thread 2026-12-10):
// reading passages, the 读后续写 material and its two openings, and the
// writing model essays (范文). 2 期 (thread 「把题库内容一键做成字帖」):
// 填好答案的全文 for 完形 / 语法填空 / 七选五 and the listening transcripts.
// Read only when the teacher picks that paper (or opens a copybook made from
// it): one slice request, plus the paper's writing analysis when it has a
// writing group and its listening analysis when it has a listening group.
// Never prefetch or walk other papers.
//
// Answers and 范文 follow the paper page's visibility: the slice carries the
// answer key exactly as the paper page gets it, and the analysis files are
// served through the same publication gate as the paper page's lecture.
// Runtime uses no model: answers are put back into the text by
// shared/copybook/copybookBankText.mjs.
//
// Every preset carries a body fingerprint (passageFingerprint over the text
// it brings) and an anchor naming which material of the group it is, so a
// saved copybook can tell when the paper was repaired (原文已更新).
//
// The asset keeps a paragraph the printed page broke (page end, column, line
// wrap) as separate halves; the paper page shows it whole. Every text here
// reads the passage through the slice's canonical blocks, as that page does
// (ADR-0031, BUB-744).
import type { CopybookBlock, CopybookSourcePart } from '../../../../shared/copybook/copybookRecipe.mjs'
import { COPYBOOK_LIMITS, cleanPaperSourceText } from '../../../../shared/copybook/copybookRecipe.mjs'
import { fillBlankText, grammarAnswerText, transcriptText } from '../../../../shared/copybook/copybookBankText.mjs'
import { passageFingerprint } from '../../../../shared/content-fingerprint/fingerprint.mjs'
import { canonicalGroupBlocks, withJoinedPassage } from '../../../../shared/analysis/joinedPassage.mjs'
import type { JoinedPassageParagraph } from '../../../../shared/analysis/joinedPassage.mjs'
import { selectedFamilyContractIdForGroup } from '../../../../shared/paper-canonical/consumerProjection.mjs'
import { continuationEssayDisplayText } from '../../../../shared/writing/continuationAnalysis.mjs'
import { groupDisplayName } from '../../domain/groupDisplayName.ts'
import { paperSliceUrl } from '../../auth/paperBrowseBoot.ts'
import { apiErrorFromResponse, apiFetch } from '../../services/httpClient.ts'

export type CopybookMaterialPreset = Partial<CopybookBlock> & {
  /** Which material of the group this block is (stable across paper versions). */
  anchor: string
  /** passageFingerprint of what this block brings from the paper (text, or the 续写 opening). */
  fingerprint: string | null
  /** 填好答案的全文: the answers' word positions in text (挖空默写 「挖答案位」). */
  answerWords?: number[]
}

export type CopybookMaterial = {
  key: string
  groupId: string
  part: CopybookSourcePart
  kind: string
  title: string
  text: string
  /** The blocks this material lands as by default (续写: one per paragraph). */
  presets: CopybookMaterialPreset[]
}

type SliceParagraph = { paragraphId: string; text: string }
type SliceGroup = {
  groupId: string
  groupType?: string
  title?: string
  writingTaskId?: string
  questionIds?: string[]
  optionBank?: Array<{ label?: string; text?: string }>
  clozeText?: string
  grammarText?: string
  passage?: { paragraphs?: Array<JoinedPassageParagraph<SliceParagraph>> }
}
type SliceQuestion = {
  questionId?: string
  questionNo?: number
  groupId?: string
  options?: Array<{ label?: string; text?: string }>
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
  /** The canonical blocks of the same groups, cut from the paper page's plan. */
  consumption?: unknown
  asset?: {
    paper?: { title?: string; assetVersion?: number }
    content?: { groups?: Record<string, SliceGroup>; questions?: Record<string, SliceQuestion>; writingTasks?: Record<string, SliceWritingTask> }
    answerKey?: { answers?: Record<string, { answer?: unknown } | undefined> }
  }
}

type ListeningMaterialFile = {
  segmentId?: string
  questionIds?: string[]
  transcript?: string
  sentences?: Array<{ speaker?: string; en?: string }>
}
export type ListeningAnalysisFile = { schemaVersion?: string; materials?: Record<string, ListeningMaterialFile> }

export const cleanPaperText = cleanPaperSourceText

const FILLED_KINDS: Record<string, { family: 'cloze' | 'grammarFill' | 'sevenChoices'; name: string }> = {
  cloze: { family: 'cloze', name: '完形填空' },
  grammarFill: { family: 'grammarFill', name: '语法填空' },
  sevenChoices: { family: 'sevenChoices', name: '七选五' },
}

/** The group with its broken paragraphs whole again; as it came when the paper has no canonical plan for it. */
function joinedGroup(group: SliceGroup, groupId: string, consumption: unknown): SliceGroup {
  if (!consumption || !group.passage?.paragraphs?.length) return group
  try {
    const family = selectedFamilyContractIdForGroup({ consumption, groupId })
    return family ? withJoinedPassage(group, canonicalGroupBlocks(consumption, family, groupId)) : group
  } catch (error) {
    // The text is still right, only broken where the page broke it.
    console.error(`[copybook-joins] ${groupId}`, error)
    return group
  }
}

/**
 * The 续写 story. The task keeps it as one string, a line per printed half; the
 * same lines stand in the group's passage (before the 两段开头语), where the
 * joins are known. No join, or no such run of paragraphs: the string as it is.
 */
export function continuationMaterial(materialText: string, paragraphs: ReadonlyArray<SliceParagraph>, joined: ReadonlyArray<JoinedPassageParagraph<SliceParagraph>>) {
  const lines = materialText.split('\n')
  const start = paragraphs.findIndex((_, index) => lines.every((line, offset) => paragraphs[index + offset]?.text === line))
  if (start < 0) return materialText
  const story = new Set(paragraphs.slice(start, start + lines.length).map(paragraph => paragraph.paragraphId))
  const whole = joined.filter(paragraph => [paragraph, ...(paragraph.parts ?? [])].some(part => story.has(part.paragraphId)))
  // A join that crosses either end of the story would bring other text along.
  if (whole.some(paragraph => paragraph.parts?.some(part => !story.has(part.paragraphId)))) return materialText
  return whole.map(paragraph => paragraph.text).join('\n')
}

/** One preset from a paper: its anchor and body fingerprint come with it. */
function preset(anchor: string, fields: Partial<CopybookBlock> & { answerWords?: number[] }, body: string): CopybookMaterialPreset {
  return { ...fields, anchor, fingerprint: passageFingerprint(body) }
}

/**
 * 填好答案的全文: the answers go back into the blanks. A group whose answers
 * the reader cannot see, or whose blanks do not all line up, offers nothing
 * rather than a text with a wrong or missing answer.
 */
export function filledText(group: SliceGroup, payload: SlicePayload) {
  const kind = FILLED_KINDS[group.groupType ?? '']
  if (!kind) return null
  const questions = payload.asset?.content?.questions ?? {}
  const answers = payload.asset?.answerKey?.answers ?? {}
  const blanks = []
  for (const questionId of group.questionIds ?? []) {
    const question = questions[questionId]
    const raw = answers[questionId]?.answer
    if (!question || !Number.isInteger(question.questionNo) || typeof raw !== 'string') return null
    const letter = raw.trim().toUpperCase()
    const answer = kind.family === 'grammarFill' ? grammarAnswerText(raw)
      : kind.family === 'cloze' ? question.options?.find(option => option.label?.trim().toUpperCase() === letter)?.text
      : group.optionBank?.find(option => option.label?.trim().toUpperCase() === letter)?.text
    if (!answer?.trim()) return null
    blanks.push({ questionNo: question.questionNo as number, answer })
  }
  const paragraphs = group.passage?.paragraphs?.length
    ? group.passage.paragraphs.map(paragraph => paragraph.text ?? '')
    : [group.clozeText ?? group.grammarText ?? '']
  const result = fillBlankText({ kind: kind.family, paragraphs, blanks })
  return result.ok ? { name: kind.name, text: result.text, answerWords: result.answerWords } : null
}

const questionNumber = (id: string) => Number(id.match(/(\d+)$/u)?.[1] ?? NaN)

/** The listening materials (one per recording segment) that belong to a group. */
function groupTranscripts(group: SliceGroup, payload: SlicePayload, listening: ListeningAnalysisFile | null) {
  if (group.groupType !== 'listening' || listening?.schemaVersion !== 'listening-analysis-v1') return []
  const ids = new Set(group.questionIds ?? [])
  const questions = payload.asset?.content?.questions ?? {}
  const numbers = new Set((group.questionIds ?? []).map(id => questions[id]?.questionNo ?? questionNumber(id)).filter(Number.isFinite))
  return Object.values(listening.materials ?? {})
    .filter(material => (material.questionIds ?? []).some(id => ids.has(id) || numbers.has(questionNumber(id))))
    .map((material) => {
      const nos = (material.questionIds ?? []).map(questionNumber).filter(Number.isFinite).sort((a, b) => a - b)
      const range = nos.length > 1 && nos.every((no, index) => no === nos[0] + index) ? `${nos[0]}–${nos.at(-1)}` : nos.join('、')
      const segment = material.segmentId?.match(/(\d+)$/u)?.[1]
      return {
        segmentId: material.segmentId ?? `q${nos[0]}`,
        sortKey: nos[0] ?? 0,
        title: [segment && `第 ${segment} 段`, range && `第 ${range} 题`].filter(Boolean).join(' · ') || '听力原文',
        text: transcriptText(material),
      }
    })
    .filter(material => material.text.length > 1)
    .sort((a, b) => a.sortKey - b.sortKey)
}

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
  const candidates: Array<[string, string, string | undefined]> = [
    ['official', '参考范文', // Several official essays come numbered; the number is not for tracing.
      analysis.officialModelAnswer?.replace(/^范文 \d+\n/gmu, '')],
    ['standard', '范文 · 标准版', detail?.standard?.essay ?? analysis.modelAnswer],
    ['advanced', '范文 · 提高版', detail?.advanced?.essay],
  ]
  const seen = new Set<string>()
  const result: Array<{ anchor: string; title: string; text: string }> = []
  for (const [anchor, title, essay] of candidates) {
    const text = essayText(essay, continuation)
    if (!text || seen.has(text)) continue
    seen.add(text)
    result.push({ anchor: `essay:${anchor}`, title, text })
  }
  return result
}

export function materialsFromSlice(payload: SlicePayload, groupIds: string[], writing?: WritingAnalysisFile | null, listening?: ListeningAnalysisFile | null): CopybookMaterial[] {
  const groups = payload.asset?.content?.groups ?? {}
  const tasks = Object.values(payload.asset?.content?.writingTasks ?? {})
  const result: CopybookMaterial[] = []
  for (const groupId of groupIds) {
    const source = groups[groupId]
    if (!source) continue
    const group = joinedGroup(source, groupId, payload.consumption)
    const paragraphs = (group.passage?.paragraphs ?? []).map(paragraph => cleanPaperText(paragraph.text ?? '')).filter(text => text.length > 1)
    const passage = paragraphs.join('\n')
    if (passage && group.groupType === 'reading') {
      result.push({
        key: `${groupId}:passage`, groupId, part: 'passage', kind: groupDisplayName({ groupType: 'reading', title: group.title }), title: paragraphs[0].slice(0, 60), text: passage,
        presets: [preset('passage', { layout: 'copy' }, passage)],
      })
    }
    const filled = filledText(group, payload)
    if (filled) {
      result.push({
        key: `${groupId}:filled`, groupId, part: 'filledText', kind: filled.name, title: '填好答案的全文', text: filled.text,
        presets: [preset('filled', { layout: 'copy', answerWords: filled.answerWords }, filled.text)],
      })
    }
    for (const transcript of groupTranscripts(group, payload, listening ?? null)) {
      result.push({
        key: `${groupId}:transcript:${transcript.segmentId}`, groupId, part: 'transcript', kind: '听力原文', title: transcript.title, text: transcript.text,
        presets: [preset(`transcript:${transcript.segmentId}`, { layout: 'copy' }, transcript.text)],
      })
    }
    const task = tasks.find(each => each.groupId === groupId)
    const essays = modelEssays(writing?.groups?.[groupId]?.writing)
    const kind = task?.taskType === 'continuation' ? '读后续写' : '应用文'
    for (const essay of essays) {
      result.push({
        key: `${groupId}:${essay.anchor}`, groupId, part: 'modelEssay', kind, title: essay.title, text: essay.text,
        presets: [preset(essay.anchor, { layout: 'copy' }, essay.text)],
      })
    }
    if (task?.taskType === 'continuation') {
      const material = cleanPaperText(continuationMaterial(task.materialText ?? '', source.passage?.paragraphs ?? [], group.passage?.paragraphs ?? []))
      if (material) {
        result.push({ key: `${groupId}:material`, groupId, part: 'passage', kind: '读后续写', title: '原文材料', text: material, presets: [preset('material', { layout: 'write', size: 'exam' }, material)] })
      }
      const starters = (task.continuationStarters ?? []).map(cleanPaperText).filter(Boolean).map(starter => Array.from(starter).slice(0, COPYBOOK_LIMITS.starter).join(''))
      if (starters.length) {
        result.push({
          key: `${groupId}:starters`, groupId, part: 'sentence', kind: '读后续写', title: '两段开头语 + 答题卡横线', text: '',
          presets: starters.map((starter, index) => preset(`starter:${index}`, { layout: 'recall' as const, starter, prompt: index ? '续写第二段。' : '续写第一段。', lines: 9 }, starter)),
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
  const hasListening = Object.values(payload.asset?.content?.groups ?? {}).some(group => group.groupType === 'listening')
  // No 范文 or transcript is not an error: the paper may simply have no analysis yet.
  const readAnalysis = async <T,>(file: string): Promise<T | null> => {
    if (!payload.assetBase?.startsWith('/paper-assets/')) return null
    const response = await apiFetch(`${payload.assetBase}/analyses/${file}`, { signal, credentials: 'same-origin' }).catch(() => null)
    return response?.ok ? ((await response.json().catch(() => null)) as T | null) : null
  }
  const [writing, listening] = await Promise.all([
    hasWriting ? readAnalysis<WritingAnalysisFile>('writing-analysis-v1.json?essays=1') : null,
    hasListening ? readAnalysis<ListeningAnalysisFile>('listening-analysis-v1.json?sentences=5') : null,
  ])
  return {
    paperVersion: payload.asset?.paper?.assetVersion ?? null,
    materials: materialsFromSlice(payload, groupIds, writing, listening),
  }
}

export type BankPaperRef = { paperId: string; name: string; paperVersion: number | null }

/** The block fields one preset adds: the paper's text plus a source that remembers where it came from. */
export function blockFieldsFromPreset(item: CopybookMaterial, { anchor, fingerprint, ...fields }: CopybookMaterialPreset, paper: BankPaperRef): Partial<CopybookBlock> {
  const label = `${paper.name} · ${item.kind}`
  return {
    text: item.text,
    ...fields,
    source: {
      kind: 'bank', paperId: paper.paperId, paperVersion: paper.paperVersion, groupId: item.groupId,
      part: item.part, fingerprint, anchor, label: Array.from(label).slice(0, COPYBOOK_LIMITS.label).join(''),
    },
  }
}

/**
 * 「⋯ 做成字帖」 from a group page: what one click puts on the paper. The
 * filled-in text first (that is why a teacher starts from a 完形 / 语法填空 /
 * 七选五), else the reading passage, else every transcript of the listening
 * group, else the first 范文 of a writing group.
 */
export function primaryMaterials(items: CopybookMaterial[], groupId: string) {
  const mine = items.filter(item => item.groupId === groupId)
  for (const part of ['filledText', 'passage', 'transcript'] as const) {
    const found = mine.filter(item => item.part === part && item.text)
    if (found.length) return part === 'transcript' ? found : found.slice(0, 1)
  }
  return mine.filter(item => item.part === 'modelEssay').slice(0, 1)
}

/** The fresh preset for a saved block, found by its group and anchor; null when the paper no longer has it. */
export function freshPresetFor(items: CopybookMaterial[], groupId: string, anchor: string) {
  for (const item of items) {
    if (item.groupId !== groupId) continue
    const found = item.presets.find(each => each.anchor === anchor)
    if (found) return { item, preset: found }
  }
  return null
}
