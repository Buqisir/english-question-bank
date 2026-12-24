/**
 * C6a-4 paper-asset -> PaperSurface adapter.
 *
 * This is the official source=paper-asset bridge. It consumes the reviewed
 * paper-asset-v1 fixture and reviewed Reading Choice analysis JSON, then emits
 * the same neutral PaperSurface payload the legacy PI adapter emits.
 *
 * Rules:
 * - no React, no DOM, no fetch, no router reads
 * - no fallback to answerKey as explanation
 * - no fallback to legacy PI report or old RA module
 * - only the requested group is rendered in C6a-4
 */

import type { CanonicalReadingSurfaceFigureBlock, CanonicalReadingSurfaceParagraphBlock } from '../../../../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import { joinedParagraphId, withJoinedPassage } from '../../../../shared/analysis/joinedPassage.mjs'
import { segmentPaperText } from '../../../../shared/papersurface/segmentPaperText.mjs'
import { resolveFigureMarker } from '../../../../shared/figures/resolveFigureMarker.mjs'
import { readingProseText, type ReadingProseGroup } from '../../../../shared/analysis/readingProse.mjs'
import { figureEvidenceTexts } from '../../../../shared/analysis/figureEvidence.mjs'
import type {
  PaperEvidence,
  PaperTextRange,
  PaperQuestion,
  PaperTextFigure,
  PaperTextMap,
  PaperTextParagraph,
} from '../../../../shared/papersurface/types'
import type {
  PaperAssetV1,
  PaperContentGroup,
  PaperContentQuestion,
  ReadingChoiceAnalysis,
  OptionAnalysisItem,
  LocationParaphrase,
  TrapDiagnosis,
} from '../../domain/paperAsset.ts'
import type {
  LoadBar,
  PaperIntelligenceReport,
  PaperSurfaceData,
  PassageStructure,
  QuestionAnalysis,
} from './paperIntelligenceTypes.ts'
import {
  buildObjectiveTeachingView,
  projectObjectiveTeachingSource,
  type ObjectiveTeachingGroup,
  type ObjectiveTeachingView,
  type FigureTeachingEvidence,
  type FigureTeachingRange,
} from './objectiveTeachingContentAdapter.ts'

export type ReviewedReadingChoiceAnalysisV1 = {
  schemaVersion: 'reading-choice-analysis-v1'
  paperId: string
  sourceAssetVersion: number
  targetGroups: string[]
  meta?: Record<string, unknown>
  groups: Record<
    string,
    ObjectiveTeachingGroup & {
      overview?: string
      discourseStructure?: {
        summary?: string
        paragraphs?: Array<{
          paragraphId: string
          summary: string
          function: string
        }>
      }
    }
  >
  questions: Record<string, ReadingChoiceAnalysis>
}

export type PaperAssetEvidenceRowView = {
  evidenceId: string
  role: 'primary' | 'supporting' | 'trap'
  paragraphId: string
  quote: string
  figureRegion?: FigureTeachingRange
}

export type PaperAssetOptionAnalysisView = {
  label: string
  text: string
  translationZh: string
  status: 'correct' | 'wrong'
  trapLabel: string | null
  trapPrimaryType: string | null
  trapSecondaryLabel: string | null
  trapSubtype: string | null
  trapExplanation: string | null
  trapEvidenceRows: PaperAssetEvidenceRowView[]
  /**
   * r2-trap-audit摘牌机制 — plain passthrough of `trap.suspension`, `null`
   * when the trap is not suspended. This is intentionally NOT interpreted
   * here: the adapter is a contract file (plan.md: "只许做 suspension 字段
   * 透传所需的最小改动；panel/analysisText 的门控逻辑不进 adapter") — every
   * field above (trapLabel/trapSecondaryLabel/trapSubtype/trapExplanation/
   * trapEvidenceRows) is computed exactly as it was pre-cut, unconditionally.
   * `badge` (标签贴错，解释仍可用) vs `row` (子结构坏死，整行不显) display
   * gating is PaperAssetAnalysisPanel.tsx's job (and analysisText.mjs's job
   * for the teacher-version text join), each reading this field itself.
   */
  trapSuspension: { level: 'badge' | 'row'; reason: string } | null
}

export type PaperAssetQuestionAnalysisView = {
  questionId: string
  questionNo: string
  skillLabel: string
  questionFocus: string
  stem: string
  stemTranslationZh: string
  answer: string
  supportEvidenceId: string | null
  supportEvidenceRows: PaperAssetEvidenceRowView[]
  /** 「见图」：答案只在图里的题，指明哪张图、看哪里；没有原文可标。 */
  seeFigure: string[]
  options: PaperAssetOptionAnalysisView[]
  locationParaphrases: LocationParaphrase[]
}

export type PaperAssetSurfaceModel = {
  report: PaperIntelligenceReport
  passageStructures: Record<string, PassageStructure>
  surfaceData: PaperSurfaceData
  overview: string
  teachingContent: ObjectiveTeachingView | null
  analysisByQuestionId: Record<string, PaperAssetQuestionAnalysisView>
  evidenceKindById: Record<string, 'support' | 'trap'>
  defaultQuestionId: string | null
}

/**
 * figure-render cut (fig-token P0) — one entry of a paper's
 * figures/manifest.json (app/public/paper-assets/<paperId>/latest/figures/
 * manifest.json). Read-only data the adapter consumes; never written here.
 */
export type PaperFigureManifestEntry = {
  figureId: string
  groupId?: string
  kind?: string
  file: string
  caption?: string
  placeholderMarker: string
}

export type BuildPaperAssetSurfaceModelInput = {
  asset: PaperAssetV1
  analysis: ReviewedReadingChoiceAnalysisV1
  groupId: string
  /**
   * figure-render cut: OPTIONAL, defaults to `[]` — every existing caller
   * that omits it keeps byte-identical `textMap.paragraphs[].text`
   * behavior (no paragraph ever gets a `figure` field, PA SW-3 additivity
   * discipline mirroring I15's blankFocusMode gating). The paper's
   * figures/manifest.json `figures` array, fetched by the caller
   * (PaperBrowsePage.tsx) — this adapter stays pure (no fetch, I12).
   */
  canonicalFigures?: ReadonlyArray<CanonicalReadingSurfaceFigureBlock>
  /**
   * The Canonical reading paragraphs, when the group renders from Canonical: their title/subtitle
   * roles and joined page-break paragraphs give the analysis's paragraph marks the same places the
   * companion PDF prints (server/exports/companion-analysis/source.mjs).
   */
  canonicalParagraphs?: ReadonlyArray<CanonicalReadingSurfaceParagraphBlock>
  figures?: ReadonlyArray<PaperFigureManifestEntry>
  /**
   * figure-render cut: OPTIONAL — the resolved asset base
   * (`/paper-assets/<paperId>/latest`) used to build each figure's `<img>`
   * src (`${assetBase}/figures/<file>`). Required for a manifest match to
   * actually resolve to a renderable image; omitting it while `figures` is
   * non-empty degrades a matched figure to the placeholder card rather
   * than emitting a broken/empty `src` (never silently broken, plan.md
   * rule 3).
   */
  assetBase?: string
}

const SECTION_BY_READING_GROUP_ID: Record<string, string> = {
  'group-2024-jslk-reading-a': 'A',
  'group-2024-jslk-reading-b': 'B',
  'group-2024-jslk-reading-c': 'C',
  'group-2024-jslk-reading-d': 'D',
}

const skillLabels: Record<string, string> = {
  detail: '细节理解',
  inference: '推理判断',
  mainIdea: '主旨大意',
  wordMeaning: '词义猜测',
  authorPurpose: '写作目的',
  attitude: '态度观点',
  title: '标题归纳',
  structure: '篇章结构',
}

const trapLabels: Record<string, string> = {
  sourceLexicalTrap: '原词照搬',
  polarityReversal: '黑白颠倒',
  scopeShift: '范围偷换',
  entityMismatch: '对象错配',
  unsupportedClaim: '无中生有',
}

export function buildPaperAssetSurfaceModel(
  input: BuildPaperAssetSurfaceModelInput,
): PaperAssetSurfaceModel {
  const { asset, groupId, figures = [], assetBase } = input
  if (asset.schemaVersion !== 'paper-asset-v1') {
    throw new Error('[C6a-4] paper asset schemaVersion must be paper-asset-v1.')
  }
  if (input.analysis.schemaVersion !== 'reading-choice-analysis-v1') {
    throw new Error('[C6a-4] reviewed analysis schemaVersion must be reading-choice-analysis-v1.')
  }
  if (input.analysis.paperId !== asset.paper.paperId) {
    throw new Error('[C6a-4] reviewed analysis paperId does not match paper asset.')
  }

  const assetGroup = asset.content.groups[groupId]
  if (!assetGroup) {
    throw new Error(`[C6a-4] paper-asset group not found: ${groupId}`)
  }
  const group = withJoinedPassage(assetGroup, input.canonicalParagraphs)
  if (group.groupType !== 'reading') {
    throw new Error(`[C6a-4] source=paper-asset currently supports reading groups only: ${groupId}`)
  }
  if (!group.passage?.paragraphs?.length) {
    throw new Error(`[C6a-4] reading group has no confirmed passage paragraphs: ${groupId}`)
  }

  // The analysis names paragraphs as [[paragraphId]] / [[paragraphId|words]] (讲解, 错项理由, 定位关系);
  // print them the way this passage labels them, as the companion PDF does (投屏实测 2026-12-10).
  const analysis = withPassagePlaces(input.analysis, groupId, group.questionIds,
    proseGroup(group.passage.paragraphs, input.canonicalParagraphs))

  const paperSection = SECTION_BY_READING_GROUP_ID[groupId] ?? group.title.replace(/^Reading\s+/i, '').trim()
  if (!paperSection) {
    throw new Error(`[C6a-4] cannot derive paper section for group: ${groupId}`)
  }

  const groupAnalysis = analysis.groups[groupId]
  const passageStructure: PassageStructure = {
    section: paperSection,
    paragraphs: group.passage.paragraphs.map((paragraph, index) => ({
      id: paragraph.paragraphId,
      label: index === 0 ? '标题' : `P${index}`,
      text: paragraph.text,
    })),
  }

  const questions = buildQuestions(asset, analysis, group, paperSection)
  const textMap = buildTextMap(asset, group, paperSection, figures, assetBase)
  const quoted = quotedEvidence(analysis, group, textMap)
  // PaperSurface marks inside one sentence: a quote over a sentence break has no mark there.
  const evidence: PaperEvidence[] = quoted.flatMap(({ range, ...item }) => range ? [{ ...item, range }] : [])
  let teachingSource: ReturnType<typeof projectObjectiveTeachingSource> = { annotations: [], evidence: [], figureEvidence: [] }
  let teachingContent: ObjectiveTeachingView | null
  try {
    const source = projectObjectiveTeachingSource(groupAnalysis, group.passage.paragraphs, textMap, undefined, input.canonicalFigures)
    teachingContent = buildObjectiveTeachingView(groupAnalysis, Object.fromEntries(
      group.questionIds.map((questionId) => [
        questionId,
        String(asset.content.questions[questionId]?.questionNo ?? ''),
      ]),
    // Reading answers are option letters: the clue is where it is answered.
    ), { answersInText: false })
    teachingSource = source
  } catch (error) {
    // Walk-through and import checks look for this tag (BUB-629).
    console.error(`[lecture-unrenderable] ${groupId}: whole-passage teaching: ${error instanceof Error ? error.message : String(error)}`)
    teachingContent = {
      unavailable: true,
      discourseSummary: '', discourseItems: [], translationParagraphs: [], longSentences: [],
    }
  }
  const analysisByQuestionId = buildAnalysisViews(asset, analysis, group, quoted, teachingSource.figureEvidence)
  const evidenceKindById = Object.fromEntries(
    [...quoted, ...(teachingSource.figureEvidence ?? [])].map((item) => [item.id, item.kind === 'trap' ? 'trap' : 'support'] as const),
  )

  return {
    report: buildShellReport({
      asset,
      group,
      groupId,
      paperSection,
      groupAnalysis,
      questions,
    }),
    passageStructures: { [paperSection]: passageStructure },
    surfaceData: {
      textMap,
      questions,
      evidence: [...evidence, ...teachingSource.evidence],
      annotations: teachingSource.annotations,
    },
    overview: typeof groupAnalysis?.overview === 'string' ? groupAnalysis.overview.trim() : '',
    teachingContent,
    analysisByQuestionId,
    evidenceKindById,
    defaultQuestionId: group.questionIds[0] ?? null,
  }
}

function buildTextMap(
  asset: PaperAssetV1,
  group: PaperContentGroup,
  paperSection: string,
  figures: ReadonlyArray<PaperFigureManifestEntry>,
  assetBase: string | undefined,
): PaperTextMap {
  return {
    paperId: asset.paper.paperId,
    paragraphs: (group.passage?.paragraphs ?? []).map((paragraph): PaperTextParagraph => {
      const figure = resolveParagraphFigure(paragraph.text, figures, assetBase)
      return {
        id: paragraph.paragraphId,
        section: paperSection,
        sentences: segmentSentencesForParagraph(paragraph.text, paragraph.paragraphId),
        ...(figure ? { figure } : {}),
      }
    }),
  }
}

/**
 * figure-render cut — paragraph-granular figure resolution (plan.md
 * behavior rule 1 / PA MF-4): the paragraph's WHOLE text must start with a
 * manifest marker for this to fire; a marker mid-paragraph, or a paragraph
 * that also carries real prose alongside the marker, is deliberately left
 * as `undefined` here (renders as normal text, marker and all — the same
 * "don't silently eat prose" discipline `resolveFigureMarker` documents).
 * `figures` empty (paper has no manifest, or caller omitted it) always
 * short-circuits to `undefined` — zero behavior change from pre-cut.
 */
function resolveParagraphFigure(
  text: string,
  figures: ReadonlyArray<PaperFigureManifestEntry>,
  assetBase: string | undefined,
): PaperTextFigure | undefined {
  if (figures.length === 0) return undefined
  const resolved = resolveFigureMarker(text, figures)
  if (!resolved) return undefined
  if (resolved.kind === 'placeholder') return { kind: 'placeholder' }
  // resolved.kind === 'figure' — a manifest match with no assetBase to
  // resolve a real `src` degrades to the placeholder card rather than
  // emitting a broken/empty image src (plan.md rule 3: never silently
  // broken).
  if (!assetBase) return { kind: 'placeholder' }
  return { kind: 'figure', src: `${assetBase}/figures/${resolved.figure.file}`, alt: resolved.figure.figureId }
}

function segmentSentencesForParagraph(
  text: string,
  paragraphId: string,
): Array<{ id: string; text: string; tokens: never[] }> {
  if (!text.trim()) return []
  const segmented = segmentPaperText(text, { sectionId: paragraphId })
  const first = segmented.paragraphs[0]
  if (!first) return []
  return first.sentences.map((sentence, index) => ({
    id: `${paragraphId}-s${index}`,
    text: sentence.text,
    tokens: [] as never[],
  }))
}

function buildQuestions(
  asset: PaperAssetV1,
  analysis: ReviewedReadingChoiceAnalysisV1,
  group: PaperContentGroup,
  paperSection: string,
): PaperQuestion[] {
  return group.questionIds.map((questionId, index) => {
    const question = readQuestion(asset, questionId)
    const questionAnalysis = analysis.questions[questionId]
    const options = (question.options ?? []).map((option) => {
      const optionAnalysis = questionAnalysis?.optionAnalysis?.find((item) => item.label === option.label)
      return {
        label: option.label,
        text: option.text,
        translation: optionAnalysis?.optionTranslationZh,
      }
    })
    return {
      id: question.questionId,
      section: paperSection,
      order: index,
      questionNo: String(question.questionNo),
      stem: question.stem,
      stemTranslation: questionAnalysis?.stemTranslationZh,
      options,
    }
  })
}

type QuotedEvidence = {
  id: string
  questionId: string
  kind: 'support' | 'trap'
  /** The paragraph as the paper prints it: a half's id reads as the joined paragraph's. */
  paragraphId: string
  /** null when the quote runs over a sentence break, so no single sentence holds it. */
  range: PaperTextRange | null
}

/** Every quote the passage really has. One the passage does not have is left out rather than guessed. */
function quotedEvidence(
  analysis: ReviewedReadingChoiceAnalysisV1,
  group: PaperContentGroup,
  textMap: PaperTextMap,
): QuotedEvidence[] {
  const paragraphs = group.passage?.paragraphs ?? []
  const found: QuotedEvidence[] = []
  const add = (questionId: string, kind: QuotedEvidence['kind'], id: string, item?: { paragraphId: string; quote?: string }) => {
    if (!item?.quote) return
    const { quote } = item
    const paragraphId = joinedParagraphId(paragraphs, item.paragraphId)
    const range = resolveQuoteInTextMap(paragraphId, quote, textMap)
    // 「U. S.」「E. D. Hirsch」 read as sentence ends, and some quotes are two sentences long (BUB-633).
    // The Canonical paper marks a quote by its words, so the lecture still lists it.
    if (!range && !paragraphs.some((paragraph) => paragraph.paragraphId === paragraphId && paragraph.text.includes(quote))) return
    found.push({ id, questionId, kind, paragraphId, range })
  }
  for (const questionId of group.questionIds) {
    const questionAnalysis = analysis.questions[questionId]
    if (!questionAnalysis) continue
    const correct = questionAnalysis.optionAnalysis.find((item) => item.status === 'correct')
    correct?.evidence?.forEach((item, index) => 'quote' in item && add(questionId, 'support', `${questionId}-support-${index + 1}`, item))
    for (const option of questionAnalysis.optionAnalysis) {
      if (option.status !== 'wrong') continue
      option.trapEvidence?.forEach((item, index) =>
        add(questionId, 'trap', `${questionId}-trap-${option.label.toLowerCase()}-${index + 1}`, item))
    }
  }
  return found
}

function resolveQuoteInTextMap(
  paragraphId: string,
  quote: string,
  textMap: PaperTextMap,
): PaperTextRange | null {
  const paragraphs = textMap.paragraphs.filter((paragraph) => paragraph.id === paragraphId)
  for (const paragraph of paragraphs) {
    for (const sentence of paragraph.sentences) {
      const index = sentence.text.indexOf(quote)
      if (index !== -1) {
        return {
          sentenceId: sentence.id,
          start: index,
          end: index + quote.length,
        }
      }
    }
  }
  return null
}

function buildAnalysisViews(
  asset: PaperAssetV1,
  analysis: ReviewedReadingChoiceAnalysisV1,
  group: PaperContentGroup,
  evidence: QuotedEvidence[],
  figureEvidence: FigureTeachingEvidence[] = [],
): Record<string, PaperAssetQuestionAnalysisView> {
  const paragraphIdByEvidenceId = new Map(evidence.map((item) => [item.id, item.paragraphId]))

  const out: Record<string, PaperAssetQuestionAnalysisView> = {}
  for (const questionId of group.questionIds) {
    const question = readQuestion(asset, questionId)
    const questionAnalysis = analysis.questions[questionId]
    if (!questionAnalysis) continue

    const correct = questionAnalysis.optionAnalysis.find((item) => item.status === 'correct')
    const supportEvidenceRows: PaperAssetEvidenceRowView[] = (correct?.evidence ?? []).flatMap(
      (item, index) => {
        if (!('quote' in item)) return []
        const evidenceId = `${questionId}-support-${index + 1}`
        const paragraphId = paragraphIdByEvidenceId.get(evidenceId)
        return paragraphId !== undefined
          ? [{
              evidenceId,
              role: item.role,
              paragraphId,
              quote: item.quote,
            }]
          : []
      },
    )

    supportEvidenceRows.push(...figureEvidence.filter(item => item.questionId === questionId && item.kind === 'support').map(item => ({
      evidenceId: item.id, role: 'supporting' as const, paragraphId: '', quote: item.quote, figureRegion: item.target,
    })))
    out[questionId] = {
      questionId,
      questionNo: String(question.questionNo),
      skillLabel: skillLabels[questionAnalysis.skill?.primary] ?? questionAnalysis.skill?.primary ?? '阅读理解',
      questionFocus: questionAnalysis.questionFocus,
      stem: question.stem,
      stemTranslationZh: questionAnalysis.stemTranslationZh,
      answer: asset.answerKey.answers[questionId]?.answer ?? '',
      supportEvidenceId: supportEvidenceRows[0]?.evidenceId ?? null,
      supportEvidenceRows,
      seeFigure: figureEvidenceTexts(correct?.evidence).map((text) => `见图：${text}`),
      options: (question.options ?? []).map((option) => {
        const row = questionAnalysis.optionAnalysis.find((item) => item.label === option.label)
        const trapEvidenceRows: PaperAssetEvidenceRowView[] = (row?.trapEvidence ?? []).flatMap(
          (item, index) => {
            const evidenceId = `${questionId}-trap-${option.label.toLowerCase()}-${index + 1}`
            const paragraphId = paragraphIdByEvidenceId.get(evidenceId)
            return paragraphId !== undefined
              ? [{
                  evidenceId,
                  role: 'trap',
                  paragraphId,
                  quote: item.quote,
                }]
              : []
          },
        )
        trapEvidenceRows.push(...figureEvidence.filter(item => item.questionId === questionId
          && item.kind === 'trap' && item.optionLabel === option.label).map(item => ({
          evidenceId: item.id, role: 'trap' as const, paragraphId: '', quote: item.quote, figureRegion: item.target,
        })))
        const trap = row?.status === 'wrong' ? row.trap : undefined
        // r2-trap-audit — adapter contract stays a plain field passthrough
        // (plan.md: adapter only does the minimal change the suspension
        // field needs to transmit; the badge/row display DECISION belongs
        // to the consumer — PaperAssetAnalysisPanel.tsx for the panel,
        // analysisText.mjs for the teacher-version text join — not here).
        // trapLabel/trapSecondaryLabel/trapSubtype/trapExplanation/
        // trapEvidenceRows below are computed exactly as pre-cut, for every
        // option regardless of suspension; only `trapSuspension` is new.
        return {
          label: option.label,
          text: option.text,
          translationZh: row?.optionTranslationZh ?? '',
          status: row?.status ?? 'wrong',
          trapLabel: trap
            ? trapLabels[trap.primaryType] ?? trap.primaryType
            : null,
          trapPrimaryType: trap?.primaryType ?? null,
          trapSecondaryLabel: trap?.secondaryType
            ? trapLabels[trap.secondaryType] ?? trap.secondaryType
            : null,
          trapSubtype: trap && 'subtype' in trap ? formatTrapSubtype(trap.subtype) : null,
          trapExplanation: row && row.status === 'wrong' && trap
            ? describeTrap(row)
            : null,
          trapEvidenceRows,
          trapSuspension: trap?.suspension
            ? { level: trap.suspension.level, reason: trap.suspension.reason }
            : null,
        }
      }),
      // 「见图」的题没有原文可对，讲解那条不带 targetText。
      locationParaphrases: (questionAnalysis.locationParaphrases ?? []).map((pair) => ({ ...pair, targetText: pair.targetText ?? '' })),
    }
  }
  return out
}

// The paragraphs the analysis's marks address, as the companion PDF reads them: the asset's
// paragraphs with the Canonical title/subtitle roles, and a paragraph cut at a page break (its right
// half has no Canonical block of its own) carrying the joined Canonical text.
function proseGroup(
  paragraphs: ReadonlyArray<{ paragraphId: string; text: string }>,
  canonicalParagraphs: ReadonlyArray<CanonicalReadingSurfaceParagraphBlock> = [],
): ReadingProseGroup {
  if (!canonicalParagraphs.length) return { passage: { paragraphs } }
  const canonical = new Map(canonicalParagraphs.map((block) => [block.nodeId, block]))
  const out: Array<{ paragraphId: string; text: string; role?: string }> = []
  for (const paragraph of paragraphs) {
    const block = canonical.get(paragraph.paragraphId)
    if (!block) {
      const joined = out.at(-1)
      const joinedBlock = joined && canonical.get(joined.paragraphId)
      if (joined && joinedBlock) joined.text = joinedBlock.text
      else out.push({ paragraphId: paragraph.paragraphId, text: paragraph.text })
      continue
    }
    out.push({
      paragraphId: paragraph.paragraphId,
      text: paragraph.text,
      ...(block.role === 'title' || block.role === 'subtitle' ? { role: block.role } : {}),
    })
  }
  return { passage: { paragraphs: out } }
}

// Every string of this group's analysis that carries a paragraph mark, with the mark printed as
// its passage place. Strings without a mark are returned as they are.
function withPassagePlaces<T extends { questions: Record<string, unknown>; groups: Record<string, unknown> }>(
  analysis: T,
  groupId: string,
  questionIds: readonly string[],
  group: ReadingProseGroup,
): T {
  const resolve = (value: unknown): unknown => {
    if (typeof value === 'string') return value.includes('[[') ? readingProseText(value, group) : value
    if (Array.isArray(value)) return value.map(resolve)
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolve(entry)]))
    }
    return value
  }
  const questions = { ...analysis.questions }
  for (const questionId of questionIds) {
    if (questionId in questions) questions[questionId] = resolve(questions[questionId])
  }
  const groups = groupId in analysis.groups ? { ...analysis.groups, [groupId]: resolve(analysis.groups[groupId]) } : analysis.groups
  return { ...analysis, questions, groups }
}

function formatTrapSubtype(subtype: string): string {
  const labels: Record<string, string> = {
    oppositeAction: '动作相反',
    oppositeAttitude: '态度相反',
    oppositeTrend: '趋势相反',
    causeEffectReversal: '因果颠倒',
    timeOrderReversal: '顺序颠倒',
    negationReversal: '否定反转',
    overgeneralization: '以偏概全',
    overstatement: '范围扩大',
    understatement: '范围缩小',
    conditionRemoved: '条件丢失',
  }
  return labels[subtype] ?? subtype
}

function describeTrap(option: OptionAnalysisItem): string {
  const trap = option.trap
  if (!trap) return ''
  switch (trap.primaryType) {
    case 'sourceLexicalTrap':
      return trap.relationNote
    case 'polarityReversal':
    case 'scopeShift':
    case 'entityMismatch':
      return trap.explanation
    case 'unsupportedClaim':
      return trap.explanation
    default:
      // r2-trap-audit — general robustness fix, independent of suspension:
      // the corpus can (and, per this cut's own scan, does — the confirmed
      // `primaryType: 'timeOrderReversal'` record) contain a primaryType
      // outside the five variants above (schema gate 漏网, rogueType per
      // trap-audit-lib.mjs). The switch above used to fall through to an
      // exhaustiveness assertNever() that THROWS for any such value — this
      // adapter is a display-layer read, so it degrades to a best-effort
      // field read (mirroring the five known shapes' own field names)
      // instead of crashing the whole model build. Whether that field is
      // shown at all in the panel is still the panel's own suspension-level
      // gating decision (trapSuspension.level === 'badge' → shown, 'row' →
      // hidden), not this function's.
      return readTrapExplanationFieldsBestEffort(trap)
  }
}

function readTrapExplanationFieldsBestEffort(trap: TrapDiagnosis): string {
  if ('relationNote' in trap && trap.relationNote) return trap.relationNote
  if ('explanation' in trap && trap.explanation) return trap.explanation
  return ''
}

function buildShellReport(input: {
  asset: PaperAssetV1
  group: PaperContentGroup
  groupId: string
  paperSection: string
  groupAnalysis: ReviewedReadingChoiceAnalysisV1['groups'][string] | undefined
  questions: PaperQuestion[]
}): PaperIntelligenceReport {
  const { asset, group, groupId, paperSection, groupAnalysis, questions } = input
  const outlineParagraphs = groupAnalysis?.discourseStructure?.paragraphs ?? []
  return {
    schemaVersion: 'paper-asset-v1-as-paper-intelligence-shell',
    generatedAt: '',
    generator: {
      promptVersion: 'c6a-4-paper-asset-loader',
      modelId: null,
      runId: 'paper-asset-loader',
    },
    sourcePaper: {
      paperId: asset.paper.paperId,
      paperName: asset.paper.title,
      year: 2024,
      region: '九省联考',
      section: '阅读理解',
      sourceFile: asset.sources.docx?.fileName,
    },
    passages: [
      {
        paperSection,
        passageTitle: group.title,
        questionGroupId: groupId,
        loads: emptyLoads(),
        aiInitialBand: {
          band: '—',
          basis: 'paper-asset source',
        },
        passageOutline: {
          mainIdea: groupAnalysis?.discourseStructure?.summary ?? groupAnalysis?.overview ?? group.title,
          logicalLayers: outlineParagraphs.map((paragraph) => paragraph.summary),
        },
        keyChunks: [],
        questions: questions.map((question, index): QuestionAnalysis => ({
          questionNo: question.questionNo,
          paperSection,
          questionIndexInPassage: index,
          stem: question.stem,
          stemTranslation: question.stemTranslation ?? '',
          answer: asset.answerKey.answers[question.id]?.answer ?? '',
          teacherQuestionType: '',
          keywords: [],
          locatingSentence: '',
          answerSentence: '',
          answerEvidence: {
            quote: '',
            explanationZh: '',
          },
          distractorAnalysis: [],
          synonymSummary: '',
          surfaceType: '',
          answeringMove: '',
          tCard: '',
          boundaryFlags: [],
          reviewNeeded: false,
          options: question.options.map((option) => ({
            label: option.label,
            content: option.text,
          })),
        })),
      },
    ],
  }
}

function emptyLoads(): PaperIntelligenceReport['passages'][number]['loads'] {
  const bar = (label: string): LoadBar => ({
    label,
    score: 0,
    shortReason: '',
    evidenceItems: [],
  })
  return {
    vocabularyChunkLoad: bar('词汇词块'),
    grammarLoad: bar('语法'),
    discourseStructureLoad: bar('语篇结构'),
    topicBackgroundLoad: bar('话题背景'),
    evidenceFindingLoad: bar('证据定位'),
  }
}

function readQuestion(asset: PaperAssetV1, questionId: string): PaperContentQuestion {
  const question = asset.content.questions[questionId]
  if (!question) {
    throw new Error(`[C6a-4] paper-asset question not found: ${questionId}`)
  }
  return question
}
