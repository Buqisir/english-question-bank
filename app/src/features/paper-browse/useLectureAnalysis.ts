// 讲评解析和参考范文：读到了什么（useLectureAnalysisState），开讲评时去读（useLoadLectureAnalysis）。
// 分成两个是为了让读解析的 effect 仍排在开卷加载之后；开卷加载换卷时要清掉这里的状态，所以写入口也给出去。
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { errorText } from '../shared/errorCopy'
import type { UnofficialReferenceEssay } from '../paper-intelligence/WritingPaperPage'
import { buildPaperAssetSurfaceModel, type ReviewedReadingChoiceAnalysisV1 } from '../paper-intelligence/paperAssetSurfaceAdapter.ts'
import { buildSevenChoicesSurfaceModel, type ReviewedSevenChoicesAnalysisV1 } from '../paper-intelligence/sevenChoicesSurfaceAdapter.ts'
import { canonicalConsumptionForGroup, canonicalModeForGroup, type WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import { buildClozeAnalysisSurfaceModel, type ClozeAnalysisSurfaceModel, type ReviewedClozeAnalysisV1 } from '../paper-intelligence/clozeAnalysisSurfaceAdapter.ts'
import { buildGrammarFillAnalysisSurfaceModel, type GrammarFillAnalysisSurfaceModel, type ReviewedGrammarFillAnalysisV1 } from '../paper-intelligence/grammarFillAnalysisSurfaceAdapter.ts'
import { isContinuationAnalysisV3 } from '../../../../shared/writing/continuationAnalysisV3.mjs'
import { isNarrativeContinuationWritingAnalysis, type PaperAssetV1, type PaperContentBlock, type WritingAnalysis } from '../../domain/paperAsset.ts'
import type { ListeningAnalysisV1 } from '../../domain/listeningAnalysis.ts'
import { analysisCoversGroup, fetchLectureFile, reportUnrenderableLecture } from './lectureAvailability.ts'
import { nextPaint } from './nextPaint.ts'
import type { GroupModel } from './paperSheetModels.ts'

type PaperBrowseSourceReferences = {
  schemaVersion: string
  paperId: string
  groups: { groupId: string; essays?: { entries?: unknown[] } }[]
}

function isReferenceEssay(value: unknown): value is UnofficialReferenceEssay {
  const essay = value as UnofficialReferenceEssay | null
  return Boolean(essay && typeof essay.referenceId === 'string'
    && (essay.provenance === 'unofficial' || essay.authority === 'source_reference')
    && Array.isArray(essay.paragraphs) && essay.paragraphs.every(paragraph =>
      paragraph && typeof paragraph.paragraphId === 'string' && typeof paragraph.text === 'string'))
}

export async function fetchPaperBrowseSupplement<T>(base: string, relativePath: string, signal?: AbortSignal): Promise<T | null> {
  try {
    const response = await apiFetchKeepingNetworkErrors(`${base}/${relativePath}`, { signal })
    return response.ok ? await response.json() as T : null
  } catch {
    return null
  }
}

// 讲评解析按需加载。'unavailable' 表示没有这组的解析，讲评栏由獭獭举着「还没做好」（BUB-739）；
// 'unrenderable' 表示解析文件在、但这组显示不出来，讲评栏换一句说法并在控制台留错误（BUB-629）。
export type LectureAnalysisEntry =
  | { kind: 'listening'; analysis: ListeningAnalysisV1 }
  | { kind: 'cloze'; model: ClozeAnalysisSurfaceModel }
  | { kind: 'grammarFill'; model: GrammarFillAnalysisSurfaceModel }
  | { kind: 'writing'; analysis: WritingAnalysis }
  | { kind: 'unavailable' }
  | { kind: 'unrenderable' }

type WritingAnalysisFilePayload = {
  groups?: Record<string, { writing?: WritingAnalysis } | undefined>
}

function isRenderableWritingAnalysis(value: unknown): value is WritingAnalysis {
  if (!value || typeof value !== 'object') return false
  const analysis = value as Record<string, unknown>
  if (
    !['application', 'continuation'].includes(String(analysis.taskType ?? ''))
    || (analysis.modelAnswer !== undefined && typeof analysis.modelAnswer !== 'string')
  ) return false
  if (analysis.taskType === 'application') {
    return (
      analysis.highlightExpressions === undefined
      || Array.isArray(analysis.highlightExpressions)
    )
  }
  if (isNarrativeContinuationWritingAnalysis(analysis)) return true
  if (isContinuationAnalysisV3(analysis.continuationAnalysis)) return true
  if (!Array.isArray(analysis.highlightExpressions)) return false
  const continuationDesign = analysis.continuationDesign
  if (!continuationDesign || typeof continuationDesign !== 'object') {
    return false
  }
  const design = continuationDesign as Record<string, unknown>
  return (
    typeof design.theme === 'string'
    && Array.isArray(design.paragraphs)
    && design.paragraphs.length === 2
    && design.paragraphs.every(
      (paragraph) => typeof paragraph === 'string',
    )
  )
}

export function useLectureAnalysisState() {
  const [unofficialEssays, setUnofficialEssays] = useState<Record<string, UnofficialReferenceEssay[]>>({})
  const [analysisLoadError, setAnalysisLoadError] = useState('')
  // 刀 2: 讲评态首次打开时按需补拉的 cloze/grammarFill/writing 解析。
  const [lectureAnalysisByGroupId, setLectureAnalysisByGroupId] = useState<
    Record<string, LectureAnalysisEntry>
  >({})
  const [lectureAnalysisFetched, setLectureAnalysisFetched] = useState(false)
  const [lectureAnalysisLoading, setLectureAnalysisLoading] = useState(false)

  return {
    unofficialEssays, setUnofficialEssays, analysisLoadError, setAnalysisLoadError, lectureAnalysisByGroupId, setLectureAnalysisByGroupId,
    lectureAnalysisFetched, setLectureAnalysisFetched, lectureAnalysisLoading, setLectureAnalysisLoading,
  }
}

export function useLoadLectureAnalysis({ lectureOpen, asset, assetBase, canonicalConsumption, groupModels, setGroupModels, lectureAnalysis }: {
  lectureOpen: boolean
  asset: PaperAssetV1 | null
  assetBase: string | null
  canonicalConsumption: WholePaperConsumption | null
  groupModels: Record<string, GroupModel>
  /** 阅读、七选五的讲评并进卷面模型（loadLectureAnalyses 末尾一次写回）。 */
  setGroupModels: Dispatch<SetStateAction<Record<string, GroupModel>>>
  lectureAnalysis: ReturnType<typeof useLectureAnalysisState>
}): void {
  const {
    setUnofficialEssays, setAnalysisLoadError, setLectureAnalysisByGroupId,
    lectureAnalysisFetched, setLectureAnalysisFetched, setLectureAnalysisLoading,
  } = lectureAnalysis
  // Writing and listening sidecars are admitted only when lecture opens.
  useEffect(() => {
    if (!lectureOpen || !asset || !assetBase) return
    const writingGroupIds = Object.entries(asset.content.groups)
      .filter(([, group]) => group.groupType === 'writing')
      .map(([groupId]) => groupId)
    const listeningGroupIds = Object.entries(asset.content.groups)
      .filter(([, group]) => group.groupType === 'listening')
      .map(([groupId]) => groupId)
    if (writingGroupIds.length === 0 && listeningGroupIds.length === 0) return
    let cancelled = false

    void (async () => {
      const [writing, listening] = await Promise.all([
        writingGroupIds.length
          ? // ?essays=1：服务端读出时把原卷范文的整段接回来（BUB-667），换个地址避开旧的一年缓存。
          fetchLectureFile<WritingAnalysisFilePayload>(`${assetBase}/analyses/writing-analysis-v1.json?essays=1`)
          : Promise.resolve(null),
        listeningGroupIds.length
          ? // ?sentences=5：服务端读出时合印刷折行（BUB-478）、去掉印着的题号（BUB-638、BUB-665）、每句起止换成放录音用的（BUB-669），换个地址避开旧的一年缓存。
          fetchLectureFile<ListeningAnalysisV1>(`${assetBase}/analyses/listening-analysis-v1.json?sentences=5`)
          : Promise.resolve(null),
      ])
      if (cancelled) return
      const entries: Record<string, LectureAnalysisEntry> = {}
      for (const groupId of writingGroupIds) {
        const analysis = writing?.analysis?.groups?.[groupId]?.writing
        if (isRenderableWritingAnalysis(analysis)) entries[groupId] = { kind: 'writing', analysis }
        else if (writing?.failed) entries[groupId] = { kind: 'unrenderable' }
        else if (analysis) {
          reportUnrenderableLecture(groupId, 'writing analysis has an unknown shape')
          entries[groupId] = { kind: 'unrenderable' }
        } else entries[groupId] = { kind: 'unavailable' }
      }
      const listeningReadable = listening?.analysis?.schemaVersion === 'listening-analysis-v1'
      if (listening?.analysis && !listeningReadable) {
        reportUnrenderableLecture('listening', `unknown schemaVersion ${String(listening.analysis.schemaVersion)}`)
      }
      for (const groupId of listeningGroupIds) {
        entries[groupId] = listening?.analysis && listeningReadable
          ? { kind: 'listening', analysis: listening.analysis }
          : { kind: listening?.analysis || listening?.failed ? 'unrenderable' : 'unavailable' }
      }
      setLectureAnalysisByGroupId((previous) => ({ ...entries, ...previous }))
    })()

    return (): void => {
      cancelled = true
    }
  }, [lectureOpen, asset, assetBase])

  // Canonical paper models can open independently of their teaching sidecars.
  useEffect(() => {
    if (!lectureOpen) return
    if (lectureAnalysisFetched) return
    if (!asset || !assetBase || !canonicalConsumption) return
    let cancelled = false
    let settled = false
    const wholePaperConsumption = canonicalConsumption
    setLectureAnalysisLoading(true)

    async function loadLectureAnalyses(): Promise<void> {
      const loadedAsset = asset as PaperAssetV1
      const base = assetBase as string
      const groupBlocks = loadedAsset.content.blocks.filter(
        (block): block is Extract<PaperContentBlock, { type: 'group' }> => block.type === 'group',
      )
      const groupIdsByType = (groupType: string): string[] =>
        groupBlocks
          .map((block) => block.groupId)
          .filter((groupId) => loadedAsset.content.groups[groupId]?.groupType === groupType)

      const entries: Record<string, LectureAnalysisEntry> = {}

      const [readingFile, sevenChoicesFile, references] = await Promise.all([
        groupIdsByType('reading').length
          ? fetchLectureFile<ReviewedReadingChoiceAnalysisV1>(`${base}/analyses/reading-choice-analysis-v1.json`) : null,
        groupIdsByType('sevenChoices').length
          ? fetchLectureFile<ReviewedSevenChoicesAnalysisV1>(`${base}/analyses/seven-choices-analysis-v1.json`) : null,
        groupIdsByType('writing').length
          ? fetchPaperBrowseSupplement<PaperBrowseSourceReferences>(base, 'source-references-v1.json') : null,
      ])
      const unofficialByGroup: Record<string, UnofficialReferenceEssay[]> = references
        && /^source-references-v[1-7]$/.test(references.schemaVersion)
        && references.paperId === loadedAsset.paper.paperId && Array.isArray(references.groups)
        ? Object.fromEntries(references.groups.flatMap(group =>
            typeof group?.groupId === 'string' && Array.isArray(group.essays?.entries)
              ? [[group.groupId, group.essays.entries.filter(isReferenceEssay)]] : [],
          ))
        : {}
      const readingAnalysis = readingFile?.analysis ?? null
      const sevenChoicesAnalysis = sevenChoicesFile?.analysis ?? null
      const unrenderable = (groupId: string, error: unknown): void => {
        reportUnrenderableLecture(groupId, error)
        entries[groupId] = { kind: 'unrenderable' }
      }
      const covers = (analysis: unknown, groupId: string): boolean =>
        analysisCoversGroup(analysis, groupId, loadedAsset.content.groups[groupId]?.questionIds)
      // 每一类题的讲评要连着算十几到二十几毫秒。一口气算完会占住刚点开那几帧，讲评栏晚一拍才动，
      // 所以每一类之前先让出一帧。
      if (readingAnalysis) await nextPaint()
      if (cancelled) return
      const additions: Record<string, GroupModel> = {}
      for (const groupId of groupIdsByType('reading')) {
        const entry = groupModels[groupId]
        if (readingFile?.failed && !(entry?.kind === 'reading' && Object.keys(entry.model.analysisByQuestionId).length)) {
          entries[groupId] = { kind: 'unrenderable' }
        }
        if (!readingAnalysis || entry?.kind !== 'reading' || !entry.model.canonicalReadingBlocks.length) continue
        try {
          const model = buildPaperAssetSurfaceModel({
            asset: loadedAsset, analysis: readingAnalysis, groupId, assetBase: base,
            canonicalFigures: entry.model.canonicalReadingBlocks.filter(block => block.kind === 'figure'),
            canonicalParagraphs: entry.model.canonicalReadingBlocks.flatMap(block => block.kind === 'paragraph' ? [block] : []),
          })
          additions[groupId] = {
            kind: 'reading',
            model: {
              ...entry.model,
              surfaceData: { ...entry.model.surfaceData, evidence: model.surfaceData.evidence },
              overview: model.overview, teachingContent: model.teachingContent,
              analysisByQuestionId: model.analysisByQuestionId, evidenceKindById: model.evidenceKindById,
            },
          }
        } catch (error) {
          // Keep the validated reading surface if the optional sidecar is unusable.
          if (covers(readingAnalysis, groupId)) unrenderable(groupId, error)
        }
      }
      if (sevenChoicesAnalysis) await nextPaint()
      if (cancelled) return
      for (const groupId of groupIdsByType('sevenChoices')) {
        const shown = groupModels[groupId]
        if (sevenChoicesFile?.failed && !(shown?.kind === 'sevenChoices' && shown.model.chains.length)) {
          entries[groupId] = { kind: 'unrenderable' }
        }
        if (!sevenChoicesAnalysis) continue
        try {
          if (canonicalModeForGroup(wholePaperConsumption, 'seven-choices', groupId) !== 'canonical') continue
          const model = buildSevenChoicesSurfaceModel({
            asset: loadedAsset, analysis: sevenChoicesAnalysis, groupId, canonicalConsumption: wholePaperConsumption,
          })
          additions[groupId] = { kind: 'sevenChoices', model }
          if (!model.chains.length && covers(sevenChoicesAnalysis, groupId)) {
            unrenderable(groupId, 'seven-choices chains do not match the paper')
          }
        } catch (error) {
          // The legacy path already obtained any analysis needed for its paper.
          if (covers(sevenChoicesAnalysis, groupId)
            && !(shown?.kind === 'sevenChoices' && shown.model.chains.length)) unrenderable(groupId, error)
        }
      }

      const clozeGroupIds = groupIdsByType('cloze')
      if (clozeGroupIds.length > 0) {
        const { analysis, failed } = await fetchLectureFile<ReviewedClozeAnalysisV1>(`${base}/analyses/cloze-analysis-v1.json`)
        await nextPaint()
        if (cancelled) return
        for (const groupId of clozeGroupIds) {
          if (!analysis || !covers(analysis, groupId)) {
            entries[groupId] = { kind: failed ? 'unrenderable' : 'unavailable' }
            continue
          }
          try {
            entries[groupId] = {
              kind: 'cloze',
              model: buildClozeAnalysisSurfaceModel({
                asset: loadedAsset,
                analysis,
                groupId,
                canonicalConsumption: canonicalConsumptionForGroup(wholePaperConsumption, 'cloze', groupId),
              }),
            }
          } catch (error) {
            unrenderable(groupId, error)
          }
        }
      }

      const grammarFillGroupIds = groupIdsByType('grammarFill')
      if (grammarFillGroupIds.length > 0) {
        const { analysis, failed } = await fetchLectureFile<ReviewedGrammarFillAnalysisV1>(`${base}/analyses/grammar-fill-analysis-v1.json`)
        await nextPaint()
        if (cancelled) return
        for (const groupId of grammarFillGroupIds) {
          if (!analysis || !covers(analysis, groupId)) {
            entries[groupId] = { kind: failed ? 'unrenderable' : 'unavailable' }
            continue
          }
          try {
            entries[groupId] = {
              kind: 'grammarFill',
              model: buildGrammarFillAnalysisSurfaceModel({
                asset: loadedAsset,
                analysis,
                groupId,
                canonicalConsumption: canonicalConsumptionForGroup(wholePaperConsumption, 'grammar-fill', groupId),
              }),
            }
          } catch (error) {
            unrenderable(groupId, error)
          }
        }
      }

      if (cancelled) return
      setAnalysisLoadError('')
      setGroupModels(previous => ({ ...previous, ...additions }))
      setUnofficialEssays(unofficialByGroup)
      setLectureAnalysisByGroupId((previous) => ({ ...previous, ...entries }))
      setLectureAnalysisFetched(true)
    }

    void loadLectureAnalyses().catch(error => {
      if (!cancelled) setAnalysisLoadError(errorText(error))
    }).finally(() => {
      settled = true
      if (!cancelled) setLectureAnalysisLoading(false)
    })
    return (): void => {
      cancelled = true
      // 已经取完的不再设一遍，省一次整页重画。
      if (!settled) setLectureAnalysisLoading(false)
    }
  }, [lectureOpen, lectureAnalysisFetched, asset, assetBase, canonicalConsumption, groupModels])
}
