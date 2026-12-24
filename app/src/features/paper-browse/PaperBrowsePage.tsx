/**
 * PaperBrowsePage — 刀B 整卷预览页 v1 → flow-panel 刀 2（点题联动 + 五解析面板搬家）。
 *
 * Route: `?view=paper-browse&paperId=<id>[&focusGroupId=<gid>]`.
 *
 * Streams the whole paper-asset in document order (content.blocks) as one
 * `<PaperSurface>` mount per question-group card, reusing the same
 * per-groupType adapters the Paper Intelligence harness uses
 * (`buildPaperAssetSurfaceModel` / `buildSevenChoicesSurfaceModel` /
 * `buildClozePaperView` / `buildGrammarFillPaperView`), while canonical
 * Reading and Writing semantics come only from the whole-paper Consumption
 * Plan.
 *
 * 挑题态（讲评关）is READ-ONLY, unchanged from 刀 1: every group's
 * `onFocusIntent` is a no-op, `lectureFocus` is always `null` — zero
 * evidence/annotation interaction, zero new network requests.
 *
 * 讲评态（讲评开）adds real point-and-focus wiring (刀 2), reusing the
 * exact five解析面板 + adapters the Paper Intelligence harness
 * (`PaperIntelligencePaperSurfaceHarness.tsx`, read-only reference) uses:
 *   - Clicking a question on any group's PaperSurface fires
 *     `onFocusIntent('request-lecture-focus')`; the page becomes the
 *     single writer of `lectureSelection` (which group + question + seeded
 *     evidence/option is active) and makes that group the 讲评栏 target —
 *     including cross-group clicks.
 *   - The 讲评栏 body renders the解析面板 matching the active group's
 *     `groupType` (SevenChoicesAnalysisPanel / PaperAssetAnalysisPanel /
 *     ClozeAnalysisPanel / GrammarFillAnalysisPanel / WritingAnalysisPanel),
 *     fed by the SAME adapters the解析页 harness uses — "整卷看的和单个题组
 *     点进去看的是一个东西，只统一了宽度" (owner).
 *   - Lecture opens the analyses and reference essays on demand, after the
 *     paper surface has loaded. Legacy families also load any analysis they
 *     need to construct the surface. A missing/failed analysis degrades that
 *     group's 讲评栏 to "解析未发布" without crashing or blocking other
 *     groups; the group's卷面 PaperSurface mount keeps rendering its plain
 *     (non-analysis) view.
 *   - Panel-triggered `onSelectOption` / `onSelectEvidence` write back into
 *     `lectureSelection`, which becomes the active group's `lectureFocus`
 *     prop — PaperSurface paints the matching evidence highlight itself.
 *   - When 讲评态 is closed, or for any group that isn't the current 讲评栏
 *     target, `onFocusIntent`/`lectureFocus` revert to the 刀 1 no-op/null
 *     shape — no cross-group highlight leakage, and 挑题态 stays exactly
 *     as before (`onFocusIntent={() => {}}`, `lectureFocus={null}`).
 *   - PaperSurface itself is untouched (zero modification); all card
 *     chrome and the 加入草稿卷 action bar live in this page.
 *   - Unknown/unsupported block or group types render a placeholder row
 *     instead of crashing.
 *
 * Draft actions reuse the same `draftPaperButtonState` machine as the
 * detail page (looked up from App's loaded `questionGroups` by groupId,
 * which is the paper-asset `groupId` verbatim — see
 * `server/api.mjs#buildPaperAssetQuestionGroupCard`: `id: groupId`).
 * The dock shows the active group’s available actions. There is
 * no remove action and no whole-paper "整卷加入" action (aggregate add is
 * out of scope per aggregatePaperResults.ts:8-11).
 */
import { communityLine, communityShortLine, useCommunityUsage } from '../community/communityUsage.ts'
import { RateDialog, type RateTarget } from '../community/RateDialog.tsx'
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AlertTriangle, BoardList, BookOpen, ExternalLink, List, Maximize, PaperLined, Presentation, RefreshCw, Scissors, Star } from '../../icons'
import { copybookFromSourceHref } from '../copybook/copybookLinks.ts'
import { ThanksMoment } from '../../shared-ui/ThanksMoment.tsx'
import { ReportProblemDialog, type ReportTarget } from '../member-reports/ReportProblemDialog.tsx'
import { PaperThanksLine } from '../member-reports/PaperThanksLine.tsx'
import { reportPaperTitle } from '../member-reports/memberReportsApi.ts'
import { Button, ButtonLink } from '../../shared-ui/Button.tsx'
import { DockedSheet, type DockedSheetSnap } from '../../shared-ui/DockedSheet.tsx'
import { SelectField } from '../../shared-ui/Field.tsx'
import { SegmentedField } from '../../shared-ui/OptionField.tsx'
import { ContentSwap } from '../../shared-ui/ContentSwap.tsx'
import { ObjectiveTeachingContent } from '../paper-intelligence/ObjectiveTeachingContent.tsx'
import type { ObjectiveTeachingView } from '../paper-intelligence/objectiveTeachingContentAdapter.ts'
import { Notice } from '../../shared-ui/Notice.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { PaperGroupSkeleton, Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy, useSlowWait } from '../../shared-ui/useDelayedBusy.ts'
import { pageNavigationStartedAt } from '../../components/pageShellMotion.ts'
import { useRowReveal } from '../../shared-ui/useRowReveal.ts'
import { Menu, type MenuEntry } from '../../shared-ui/Menu.tsx'
import { fetchPaperVocabReport, type PaperVocabReport } from '../../services/paperDictionary.ts'
import { Popover } from '../../shared-ui/Popover.tsx'
import { StickyActionBar } from '../../shared-ui/StickyActionBar.tsx'
import { mountCanonicalReadingEvidenceAnchor } from './readingEvidenceAnchor.ts'
import { PaperSurface } from '../../shared-ui/papersurface/PaperSurface'
import { VerifiedPaperFontScope } from '../../shared-ui/papersurface/PaperFontGate'
import { ensurePaperFontRuns } from '../../shared-ui/papersurface/paperFontLoader'
import { paperSurfaceFontRuns } from '../../shared-ui/papersurface/paperSurfaceFontRuns'
import { useLecturePaperFonts } from './useLecturePaperFonts'
import { nextPaint } from './nextPaint.ts'
import { preloadPaperFonts } from '../../shared-ui/papersurface/preloadPaperFonts'
import { ListeningSegmentPlayer, listeningPlayerSwitchEvent } from './ListeningSegmentPlayer'
import { PaperReviewControls } from './PaperReviewControls'
import { useAuthLease, useCurrentUser, useIsOpenMode, useIsOwnerView } from '../../auth/AuthGate'
import { capturePaperBrowseDraftRead, claimPaperBrowseBoot, claimPaperSheetBoot, paperSheetGroupsByPaper, paperSliceUrl,
  type PaperBrowseDraftClock, type PaperBrowseDraftRead } from '../../auth/paperBrowseBoot.ts'
import { recheckSession } from '../../auth/session.ts'
import { AddNotebookDialog, type NotebookSelection } from '../listening-notebook/AddNotebookDialog'
import { MarkMistakesDialog, type MistakeSelection } from '../listening-notebook/MarkMistakesDialog'
import { Toast } from '../../shared-ui/Toast'
import { firstListeningSectionRange, wholeListeningPaperRange } from '../../../../shared/paper-canonical/listeningPlayback.mjs'
// one-sheet-paper: 卷面字体/边距 token 只读消费——同 PaperSurface.tsx /
// WritingPaperPage.tsx 的注入手法（CSS custom properties on a shared
// ancestor），不是 shared-ui/papersurface/** 或 paper-intelligence/**
// 内部文件，纯数据 primitives，import-only 零改动。
import { paperSurfaceTokens } from '../../../../shared/papersurface/tokens.mjs'
import { deckGroupKind } from '../../../../shared/deck/groupKind.mjs'
import {
  sevenChoicesRhythm,
} from '../../../../shared/paper-canonical/sevenChoicesRhythm.mjs'
import {
  clozeRhythm,
} from '../../../../shared/paper-canonical/clozeRhythm.mjs'
import {
  grammarFillRhythm,
} from '../../../../shared/paper-canonical/grammarFillRhythm.mjs'
import type { GrammarFillScreenRuling } from '../../../../shared/papersurface/blankRuling.mjs'
import { errorCopy, errorText, isBrowserNetworkFailure, isChineseReason, type ErrorCopy } from '../shared/errorCopy'
import { tracePaperOpen } from '../../services/paperOpenTrace'
import { ApiError, apiFetch, apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import {
  paperTypographyRuntime,
  sectionHeadingRuntime,
  sectionHeadingTextRuns,
} from '../../../../shared/paper-canonical/sectionHeadingContract.mjs'
import {
  resolveGrammarFillPublicGeometryFixture,
} from '../../../../shared/paper-canonical/grammarFillPublicGeometryFixtures.mjs'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { FluidHoverList } from '../../components/FluidHoverList'
import { DownloadFeedbackIcon } from '../../icons/MotionIcons'
import { DraftAddButton } from '../../shared-ui/DraftAddButton.tsx'
import { WritingPaperPage, type UnofficialReferenceEssay } from '../paper-intelligence/WritingPaperPage'
import {
  buildPaperAssetSurfaceModel,
  type PaperAssetSurfaceModel,
  type ReviewedReadingChoiceAnalysisV1,
} from '../paper-intelligence/paperAssetSurfaceAdapter.ts'
import {
  buildCanonicalConsumptionSurfaceData,
  buildCanonicalApplicationWritingConsumptionSurfaceData,
  buildCanonicalContinuationWritingConsumptionSurfaceData,
  buildCanonicalReadingConsumptionSurfaceData,
  type CanonicalApplicationWritingPromptBlock,
  type CanonicalReadingSurfaceBlock,
} from '../../../../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import {
  projectCanonicalWritingChrome,
  projectCanonicalConsumerGroup,
  selectConsumerGroupMode,
  selectedFamilyContractIdForGroup,
} from '../../../../shared/paper-canonical/consumerProjection.mjs'
// figure-render cut: separate import line (not folded into the block
// above) so verify-paper-browse.mjs's `buildPaperAssetSurfaceModel...from
// '../paper-intelligence/'` proximity regex keeps matching unchanged.
import type { PaperFigureManifestEntry } from '../paper-intelligence/paperAssetSurfaceAdapter.ts'
import {
  buildSevenChoicesSurfaceModel,
  type SevenChoicesSurfaceModel,
  type ReviewedSevenChoicesAnalysisV1,
} from '../paper-intelligence/sevenChoicesSurfaceAdapter.ts'
import {
  buildClozePaperView,
  type ClozePaperViewModel,
} from '../paper-intelligence/clozePaperViewAdapter.ts'
import {
  buildGrammarFillPaperView,
  type GrammarFillPaperViewModel,
} from '../paper-intelligence/grammarFillPaperViewAdapter.ts'
import {
  canonicalModeForGroup,
  canonicalConsumptionForGroup,
  loadScreenConsumption,
  type WholePaperConsumption,
} from '../paper-intelligence/canonicalConsumptionClient.ts'
import {
  buildWritingPaperView,
  type WritingPaperViewModel,
} from '../paper-intelligence/writingPaperViewAdapter.ts'
import {
  projectAssetBlocksToCanonicalConsumption,
} from './paperBrowseCanonicalAssetProjection.ts'
import { resolveScreenPaperAsset } from './paperBrowseSourceCapture.ts'
import { loadPaperBrowseOpen, loadPaperSlice, type PaperBrowseOpenData } from './paperBrowseOpenClient.ts'
import type { PaperBrowsePrefetch } from './paperBrowsePrefetch.ts'
import { usePhoneChromeAutoHide } from './usePhoneChromeAutoHide.ts'
import {
  buildClozeAnalysisSurfaceModel,
  type ClozeAnalysisSurfaceModel,
  type ReviewedClozeAnalysisV1,
} from '../paper-intelligence/clozeAnalysisSurfaceAdapter.ts'
import {
  buildGrammarFillAnalysisSurfaceModel,
  type GrammarFillAnalysisSurfaceModel,
  type ReviewedGrammarFillAnalysisV1,
} from '../paper-intelligence/grammarFillAnalysisSurfaceAdapter.ts'
import { findWritingBlockRange } from '../paper-intelligence/writingPageModel.mjs'
import { useSevenChoicesPaperHighlights } from '../paper-intelligence/useSevenChoicesPaperHighlights.ts'
import { SevenChoicesAnalysisPanel } from '../paper-intelligence/SevenChoicesAnalysisPanel'
import { PaperAssetAnalysisPanel } from '../paper-intelligence/PaperAssetAnalysisPanel'
import { ClozeAnalysisPanel } from '../paper-intelligence/ClozeAnalysisPanel'
import { GrammarFillAnalysisPanel } from '../paper-intelligence/GrammarFillAnalysisPanel'
import { ContinuationAnalysisPanel } from './ContinuationAnalysisPanel'
import { ListeningAnalysisPanel } from './ListeningAnalysisPanel'
import {
  getRetainedWritingLecture,
  RetainedReviewCard,
} from './RetainedWritingLecture.tsx'
import {
  EssayVariantBar,
  essayOf,
  getWritingLectureV4,
  WritingLectureV4Rail,
  type EssayVariant,
} from './WritingLectureV4.tsx'
import { isContinuationAnalysisV3 } from '../../../../shared/writing/continuationAnalysisV3.mjs'
// 刀 2 修复轮 ③: 阅读跨栏证据动线 —— import-only 复用解析页 harness 同款
// 组件（见 PaperIntelligencePaperSurfaceHarness.tsx ~1567 行的接线），零
// 修改。只对阅读题组接入（卷面显影原则：完形/语法填空原位型只给证据高亮，
// 七选五混血用衔接句高亮，均不做动线——见 plan.md「卷面显影原则」）。
import { PaperIntelligenceEvidenceLine } from '../paper-intelligence/preview/paperIntelligenceEvidenceLine'
import '../paper-intelligence/paperIntelligence.css'
import type {
  AnswerKeyEntry,
  PaperAssetV1,
  PaperContentBlock,
  PaperContentGroup,
  WritingAnalysis,
} from '../../domain/paperAsset.ts'
import { isNarrativeContinuationWritingAnalysis } from '../../domain/paperAsset.ts'
import type { ListeningAnalysisV1 } from '../../domain/listeningAnalysis.ts'
import type { QuestionGroupCard } from '../../domain/questionBank'
import { groupDisplayName, groupSlot, groupSlotName } from '../../domain/groupDisplayName'
import type { LectureFocus, PaperSurfaceFocusIntent } from '../../../../shared/papersurface/types'
import { writingPromptBlocksForDisplay } from '../../../../shared/paper-canonical/writingPresentation.mjs'
import {
  paperOpeningForConsumption,
  ownsCompletePaperOpening,
} from '../../../../shared/paper-canonical/listeningPresentation.mjs'
import { paperCoverName } from '../../../../shared/paper-canonical/paperCoverName.mjs'
import { PaperCoverTitle } from './PaperCoverTitle'
import { exportPaperAnswerSheet, exportPaperProductPdf, paperAnswerSheetUrl, paperProductPdfUrl } from '../../services/questionGroups.ts'
import { FROZEN_PAPER_PDF_PRODUCTS, type FrozenPaperPdfEdition } from '../../../../shared/paperPdfProducts.mjs'
import { buildAnswerSheetModel } from '../../../../shared/answer-sheet/answerSheetModel.mjs'
import { displayPaperRegion } from '../../../../shared/paperRegion.mjs'
import { usePaperPdfProducts } from './usePaperPdfProducts'
import { prepareFileSaveTarget, saveBlobToTarget } from '../../services/fileDownload.ts'
import { fetchSimilarPassages, fetchSimilarQuestions } from '../../services/similarQuestions.ts'
import type { SimilarRailRequestState, SimilarToast } from './SimilarQuestionsRailView'
import { applyPaperSurfaceFocusIntent } from './paperBrowseFocusIntent'
import { analysisCoversGroup, fetchLectureFile, LECTURE_UNRENDERABLE_TEXT, reportUnrenderableLecture } from './lectureAvailability.ts'
import { usePaperSelectionTranslation } from './selection/usePaperSelectionTranslation'
import { useReadingCards } from './reading-cards/useReadingCards'
import './paperBrowsePage.css'
import { prefersReducedMotion, readMotionRole } from '../../shared-ui/flip.ts'
import { composePaperSheet, numberPaperSheet, projectPaperSliceAsset, type PaperSheetItem,
  type PaperSheetSource } from './paperSheetComposite'

export type GroupModel =
  | {
      kind: 'reading'
      model: {
        surfaceData: PaperAssetSurfaceModel['surfaceData']
        overview: string
        teachingContent: PaperAssetSurfaceModel['teachingContent']
        analysisByQuestionId: PaperAssetSurfaceModel['analysisByQuestionId']
        evidenceKindById: PaperAssetSurfaceModel['evidenceKindById']
        canonicalReadingBlocks: ReadonlyArray<CanonicalReadingSurfaceBlock>
        canonicalReadingPassageLetter?: 'A' | 'B' | 'C' | 'D'
        canonicalReadingSemanticSignature: string
      }
    }
  | { kind: 'sevenChoices'; model: SevenChoicesSurfaceModel }
  | { kind: 'cloze'; model: ClozePaperViewModel }
  | { kind: 'grammarFill'; model: GrammarFillPaperViewModel }
  | {
      kind: 'listening'
      model: {
        surfaceData: ReturnType<typeof buildCanonicalConsumptionSurfaceData>['surfaceData']
      }
    }
  | {
      kind: 'writing'
      model: Pick<WritingPaperViewModel, 'surfaceData' | 'pageModel'> & {
        multipleApplicationNotices?: true
        canonicalPromptBlocks?: ReadonlyArray<CanonicalApplicationWritingPromptBlock>
        canonicalContinuationMaterialBlocks?: ReadonlyArray<{
          readonly nodeId: string
          readonly inlines: ReadonlyArray<{
            readonly nodeId: string
            readonly text: string
          }>
        }>
      }
    }
  | { kind: 'errorCorrection'; paragraphs: Array<{ paragraphId: string; nodes: Array<{ type: 'text'; text: string }> }> }
  | { kind: 'unsupported'; groupType: string }
  /** openHref (draft sheet only): where the placeholder sends the teacher to see the group. */
  | { kind: 'error'; message: string; openHref?: string }


// 「PDF 版本」下拉里答题卡的几项（不是冻结的 PDF 产品，见 downloadAnswerSheet）。
// 含不含听力按卷子自动判（广东卷不含），判的那项排前面当默认；判错了老师选另一项（规划线程 2026-12-10）。
// 配色默认墨色加灰；「红色版」是原卡红粉，给彩色打印用（Owner 2026-12-10）。
type AnswerSheetListeningChoice = 'with' | 'without'
type AnswerSheetColor = 'ink' | 'red'
type AnswerSheetChoice = { listening: AnswerSheetListeningChoice, color: AnswerSheetColor }
const answerSheetValue = ({ listening, color }: AnswerSheetChoice) => `answerSheet:${listening}:${color}`
const answerSheetChoiceOf = (value: string): AnswerSheetChoice | null => {
  const match = /^answerSheet:(with|without):(ink|red)$/.exec(value)
  return match ? { listening: match[1] as AnswerSheetListeningChoice, color: match[2] as AnswerSheetColor } : null
}
const answerSheetLabel = ({ listening, color }: AnswerSheetChoice) =>
  `答题卡 · ${listening === 'with' ? '含听力' : '不含听力'}${color === 'red' ? ' · 红色版' : ''}`

const SimilarQuestionsRailView = lazy(() => import('./SimilarQuestionsRailView')
  .then(module => ({ default: module.SimilarQuestionsRailView })))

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

async function fetchPaperBrowseSupplement<T>(base: string, relativePath: string, signal?: AbortSignal): Promise<T | null> {
  try {
    const response = await apiFetchKeepingNetworkErrors(`${base}/${relativePath}`, { signal })
    return response.ok ? await response.json() as T : null
  } catch {
    return null
  }
}

// Import agents use the existing reviewer-only endpoints rather than the
// human aggregation route. Their preview remains separately authorized.
async function loadAgentPaperBrowseScreen(paperId: string, reviewRevision: string | null | undefined, signal: AbortSignal) {
  // apiFetch：断网时是 status 0 的 ApiError（「暂时没连上」），不会被下面当成数据格式坏了。
  const consumed: string[] = []
  const canonicalConsumption = await loadScreenConsumption(paperId, (url, init) => {
    tracePaperOpen('request', { url: String(url), after: ['/api/auth/me'] })
    consumed.push(String(url))
    return apiFetch(url, { ...init, signal })
  }, reviewRevision)
  const publishedVersion = !reviewRevision && Number.isSafeInteger(canonicalConsumption.sourceAssetVersion)
    && Number(canonicalConsumption.sourceAssetVersion) > 0 ? canonicalConsumption.sourceAssetVersion : null
  let resolvedBase = reviewRevision
    ? `/api/import-review-preview/revisions/${encodeURIComponent(reviewRevision)}/asset`
    : publishedVersion ? `/paper-assets/${paperId}/versions/v${publishedVersion}` : `/paper-assets/${paperId}/latest`
  const assetUrl = `${resolvedBase}/paper-asset.json`
  tracePaperOpen('request', { url: assetUrl, after: consumed })
  let assetRes = await apiFetchKeepingNetworkErrors(assetUrl, { signal })
  let sourceUrl = assetUrl
  if (!assetRes.ok && !reviewRevision && !publishedVersion) {
    resolvedBase = `/paper-assets/${paperId}`
    sourceUrl = `${resolvedBase}/paper-asset.json`
    tracePaperOpen('request', { url: sourceUrl, after: [assetUrl] })
    assetRes = await apiFetchKeepingNetworkErrors(sourceUrl, { signal })
  }
  if (!assetRes.ok) {
    throw new Error(`没找到这份卷面（${paperId}），可能已被移除。回到找题页重新打开吧。`)
  }
  const evidence: string[] = []
  const sourceAsset = await resolveScreenPaperAsset(await assetRes.json(), resolvedBase, (url, init) => {
    tracePaperOpen('request', { url: String(url), after: [sourceUrl] })
    evidence.push(String(url))
    return apiFetchKeepingNetworkErrors(url, { ...init, signal })
  })
  const sourceDependencies = evidence.length ? evidence : [sourceUrl]
  const hasLegacyMode = (family: string) => canonicalConsumption.selections.some(
    selection => selection.familyContractId === family && selection.mode === 'legacy',
  )
  const analyses: string[] = []
  function loadLegacySupplement<T>(relative: string) {
    const url = `${resolvedBase}/${relative}`
    tracePaperOpen('request', { url, after: sourceDependencies })
    analyses.push(url)
    return fetchPaperBrowseSupplement<T>(resolvedBase, relative, signal)
  }
  const [readingAnalysis, sevenChoicesAnalysis] = await Promise.all([
    hasLegacyMode('reading') ? loadLegacySupplement<ReviewedReadingChoiceAnalysisV1>('analyses/reading-choice-analysis-v1.json') : null,
    hasLegacyMode('seven-choices') ? loadLegacySupplement<ReviewedSevenChoicesAnalysisV1>('analyses/seven-choices-analysis-v1.json') : null,
  ])

  // figure-render cut (fig-token P0): best-effort fetch — most papers
  // have no figures/manifest.json at all, a 404/parse failure just
  // means figures stays empty (matches "零图卷零断言" — no error, no
  // placeholder, the raw marker paragraph would only ever appear if
  // a paper HAS a manifest that doesn't cover it, which is exactly
  // the "no manifest hit" placeholder-card case the adapter handles).
  let loadedFigures: PaperFigureManifestEntry[] = []
  const figuresUrl = `${resolvedBase}/figures/manifest.json`
  try {
    tracePaperOpen('request', { url: figuresUrl, after: analyses.length ? analyses : sourceDependencies })
    const res = await apiFetchKeepingNetworkErrors(figuresUrl, { signal })
    if (res.ok) {
      const manifest = (await res.json()) as { figures?: PaperFigureManifestEntry[] }
      loadedFigures = Array.isArray(manifest.figures) ? manifest.figures : []
    }
  } catch {
    /* graceful degradation — figures stays [] */
  }

  return { sourceAsset, canonicalConsumption, resolvedBase, loadedFigures, readingAnalysis,
    sevenChoicesAnalysis, readyUrl: figuresUrl }
}

// 词汇报告里有的篇：四篇阅读、七选五、完形、语法填空、读后续写（同 server/paper-dictionary/vocabReport.mjs 的 reportFamilyOf）。
const VOCAB_REPORT_FAMILY = /:(?:reading[.-][a-d]|(?:reading\.)?seven-choices|(?:language\.)?(?:cloze|grammar-fill)|writing[.-]continuation)$/u
const reportFamily = (groupId: string) => groupId.split(':').at(-1)!.replace(/^(?:language\.|reading\.(?=seven-))/u, '').replace('.', '-')

/** 「标出超纲词」下面那行小字：颜色是什么意思，有几篇没核完不标。 */
function vocabMarksDescription(report: PaperVocabReport | null | undefined, failed: boolean): string {
  if (failed) return '没读到这份卷的词汇报告，再点一次重试'
  if (report === null || report?.paper.status === 'none') return '这份卷还没核过词汇'
  const waiting = report?.passages.filter(passage => passage.status === 'partial').length ?? 0
  return `红色实线：超纲；黄色点线：只在 3100${waiting ? `。有 ${waiting} 篇没核完，先不标` : ''}`
}

function paperBrowseFontRuns(
  asset: PaperAssetV1,
  consumption: WholePaperConsumption,
  models: Readonly<Record<string, GroupModel>>,
  sevenChoicesBankHeading?: string,
) {
  const text = paperSurfaceFontRuns()
  const groupIds = asset.content.blocks.flatMap(block => block.type === 'group' ? [block.groupId] : [])
  if (ownsCompletePaperOpening(consumption, groupIds)) {
    const opening = paperOpeningForConsumption(consumption)
    const cover = paperCoverName({ sourceType: consumption.paperSourceType, paperId: consumption.paperId, paperName: asset.paper.title })
    if (cover?.kind === 'line') text.add(cover.text, true)
    else if (cover) {
      text.add(cover.lead + cover.rest, true)
      text.add(cover.matrix.flat().join(''))
    } else text.add(opening.title, true)
    text.add('注意事项：', true)
    opening.notices.forEach((notice: string) => text.add(notice))
  }
  for (const block of asset.content.blocks) {
    if (block.type === 'partHeading') text.add(block.text, true)
    else if (block.type === 'sectionHeading' || block.type === 'instruction') {
      text.add(block.text, paperTypographyRuntime.visibleWeight[block.type] >= 600)
    }
  }
  for (const groupId of groupIds) {
    const entry = models[groupId]
    if (!entry || entry.kind === 'unsupported' || entry.kind === 'error') continue
    if (entry.kind === 'errorCorrection') {
      for (const paragraph of entry.paragraphs) text.inline(paragraph.nodes)
      continue
    }
    const model = entry.model
    if (entry.kind === 'reading') {
      text.surface(entry.model.surfaceData, entry.model.canonicalReadingBlocks.length > 0, entry.kind)
      text.richBlocks(entry.model.canonicalReadingBlocks)
      text.add(entry.model.canonicalReadingPassageLetter ?? undefined, true)
    } else if (entry.kind === 'writing') {
      const { canonicalPromptBlocks, canonicalContinuationMaterialBlocks, pageModel, surfaceData } = entry.model
      text.surface(surfaceData, Boolean(canonicalPromptBlocks || canonicalContinuationMaterialBlocks))
      text.writingPage(pageModel)
      text.writingPrompt(canonicalPromptBlocks ?? [], 'application', entry.model.multipleApplicationNotices)
      text.writingPrompt(canonicalContinuationMaterialBlocks ?? [], 'continuation')
    } else {
      text.surface(model.surfaceData, false, entry.kind)
      if (entry.kind === 'sevenChoices') {
        text.add(sevenChoicesBankHeading)
        for (const option of entry.model.options) {
          text.add(`${option.label}.`)
          text.add(option.text)
        }
      }
    }
  }
  return text.runs
}

// 讲评解析按需加载。'unavailable' 表示没有这组的解析，讲评栏显示「解析未发布」；
// 'unrenderable' 表示解析文件在、但这组显示不出来，讲评栏换一句说法并在控制台留错误（BUB-629）。
type LectureAnalysisEntry =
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

function writingTaskTypeForSurface({
  asset,
  consumption,
  groupId,
}: {
  asset: PaperAssetV1 | null
  consumption: WholePaperConsumption | null
  groupId: string
}): 'application' | 'continuation' | undefined {
  if (consumption) {
    const familyContractId = selectedFamilyContractIdForGroup({
      consumption,
      groupId,
    })
    if (familyContractId === 'application-writing') return 'application'
    if (familyContractId === 'continuation-writing') return 'continuation'
    return undefined
  }
  const group = asset?.content.groups[groupId]
  return group?.writingTaskId
    ? asset?.content.writingTasks?.[group.writingTaskId]?.taskType
    : undefined
}

function canonicalWritingNavigationChrome({
  consumption,
  groupId,
  renderedGroupIds,
}: {
  consumption: WholePaperConsumption
  groupId: string
  renderedGroupIds: ReadonlyArray<string>
}): ReturnType<typeof projectCanonicalWritingChrome> | null {
  const familyContractId = selectedFamilyContractIdForGroup({
    consumption,
    groupId,
  })
  if (
    familyContractId !== 'application-writing'
    && familyContractId !== 'continuation-writing'
  ) return null
  if (
    canonicalModeForGroup(
      consumption,
      familyContractId,
      groupId,
    ) !== 'canonical'
  ) return null
  return projectCanonicalWritingChrome({
    consumption,
    groupId,
    renderedGroupIds,
  })
}

// 讲评态下的显式点选——右边只显示这次点击对应的解析。questionId 为空是
// 写作组整框点选。null 选择表示右边还没有解析，不跟随滚动。
type LectureSelection = {
  groupId: string
  questionId: string | null
  evidenceId: string | null
  optionLabel: string | null
}

// similar-rail (E2/E6): a snapshot of the seed that a fetch was made for,
// captured at CTA-click time — kept separate from the live `lectureSelection`
// so the result view (and its retry button) stay put until the user returns
// or clicks another question.
//
// `mode` (E6): cloze/sevenChoices now seed POST /api/similar-passages by
// `groupId` (篇章相似); reading/grammarFill still seed POST
// /api/similar-questions by `questionId` (小题相似, unchanged).
type SimilarSeedSnapshot = {
  mode: 'questions' | 'passages'
  questionId: string
  groupId: string
  groupTitle: string
  questionNo: number | null
  groupTypeLabel: string
  recipeSummary: string
}

/** App.addGroupsToBasket 的结果。 */
export type AddGroupsOutcome =
  | { kind: 'added'; addedIds: string[] }
  | { kind: 'failed'; addedIds: string[]; failedIds: string[]; unknownIds?: string[]; message: string }
  | { kind: 'blocked'; reason: string }
  | { kind: 'opened' }
  | { kind: 'none' }

export type PaperBrowsePageProps = {
  paperId: string
  /** BUB-325 trial: draw these draft groups, from several source papers, on one sheet. */
  sheet?: { title: string; items: ReadonlyArray<PaperSheetItem> }
  version?: string | null
  invalidTarget?: boolean
  draftReadClock?: PaperBrowseDraftClock
  claimListPrefetch?: PaperBrowsePrefetch['claim']
  notePaperOpenFailure?: PaperBrowsePrefetch['noteFailure']
  onOpenData?: (url: string, data: PaperBrowseOpenData, read: PaperBrowseDraftRead) => void
  onSimilarCards?: (cards: QuestionGroupCard[], read: PaperBrowseDraftRead) => void
  /** Import review only: read the immutable Candidate revision through the
   * reviewer API while keeping this exact Screen renderer. */
  reviewRevision?: string | null
  embeddedReview?: boolean
  renderEmbeddedToolbar?: (lectureToggle?: ReactNode) => ReactNode
  onEmbeddedScreenReady?: (ready: boolean) => void
  suppressInitialFocusScroll?: boolean
  onReturnContentReady?: (state: 'pending' | 'ready' | 'unavailable') => void
  focusGroupId?: string | null
  focusParagraphId?: string | null
  /** flow-panel 刀 3: 入口带态——预选的题（asset 加载完成后走
   * selectLectureQuestion 同款路径），groupId 缺省时用来推导所属题组。 */
  questionId?: string | null
  /** flow-panel 刀 3: 入口带态——true 时讲评栏初始即开（URL 的
   * `lecture=1`）。挑题态入口（看整卷）不传/传 false，行为同刀 1/刀 2。 */
  lecture?: boolean
  /** similar-entrypoints (E3): 入口带态——true 时（连同 lecture+questionId）
   * 一旦入口预选的题真正落地讲评栏，自动走与 CTA 相同的路径打开配相似结果
   * （URL 的 `similar=1`）。不支持题型/查无此题时静默降级为普通讲评态深链，
   * 不报错。 */
  similar?: boolean
  /** Canonical QA/public-fixture companion for the optional A-G bank heading.
   * Production callers omit it; an absent node collapses without space. */
  sevenChoicesBankHeading?: string
  /** Canonical QA/public-fixture selection resolved before PaperBrowse
   * renders. Production callers omit it; verifier-side DOM mutation is
   * forbidden. */
  grammarFillGeometryVariantId?: string
  /** App's loaded questionGroups, keyed by id (== paper-asset groupId). */
  questionGroupById: Map<string, QuestionGroupCard>
  /** 加入草稿卷；结果交回来，由「配相似」栏用共用提示行说（成功、没加入的原话），不弹浏览器警告框。 */
  onAddGroupsToBasket: (groups: QuestionGroupCard[]) => Promise<AddGroupsOutcome>
  currentDraftPaperId: string | null
  currentDraftGroupCount: number | null
  onOpenDraftPaperWorkbench: (draftPaperId?: string | null) => void
  onBackToWorkbench: () => void
  shellNav: AppTopbarNav
  /** 「记错题」之后的「去听一遍」：到我的错题打开这一道。 */
  onOpenMistake?: (paperId: string, questionId: string) => void
  /** 课件台（BUB-474）：只 staff 给；阅读理解和语法填空的题组在题组操作条上出「做成课件」。 */
  onOpenDeck?: (paperId: string, groupId: string) => void
  /** 「⋯ 做成字帖」（字帖二期）：去字帖编辑器，左边选好这套卷。登录的老师才给。 */
  onMakeCopybook?: (paperId: string) => void
}

export function hasExplicitLectureIntent({
  lecture,
}: Pick<PaperBrowsePageProps, 'focusGroupId' | 'lecture'>): boolean {
  return lecture === true
}

// 投屏开关（K1，2026-12-10）：只在 ≥1024px 视口给；更窄的屏（手机、小平板）不出开关，URL 带了也不生效。
const PROJECTOR_MIN_WIDTH = 1024
// 投屏时卷面正文 14px × 1.7 ≈ 24px：Owner 12-10 嫌 2 倍时一行太短、段落碎成小句，折中到 1.7（一行约 60 个字母）。
// 讲评栏的放大写在 paperBrowsePage.css（zoom 1.6，正文 22.4px）。
const PROJECTOR_PAPER_ZOOM = 1.7
// 比它窄的屏，讲评栏放进底部停靠面板（和听力题本 MaterialPractice 的 WIDE 同一条线）。
const LECTURE_SHEET_MAX_WIDTH = 900

function readProjectorParam(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return new URL(window.location.href).searchParams.get('projector') === '1'
  } catch {
    return false
  }
}

/** 投屏切题键不抢这些地方的键：能打字的、下拉、滑杆（播放器进度条）、对话框和查词卡里。 */
function projectorKeyBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="slider"], [role="dialog"], audio, video')) return true
  return false
}

/** 空格 / Enter 落在按钮、链接、展开条上时交给它们自己（按下那个键），不当成「显示答案」。 */
function projectorKeyActivatesTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('button, a[href], summary, [role="button"], [role="menuitem"], [role="tab"]'))
}

function cssAttr(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, '\\$&')
}

function grammarFillScreenRulingFromSurfaceData(
  surfaceData: unknown,
): GrammarFillScreenRuling | undefined {
  if (
    !surfaceData
    || typeof surfaceData !== 'object'
    || !('grammarFillScreenRuling' in surfaceData)
  ) return undefined
  const ruling = surfaceData.grammarFillScreenRuling
  return ruling && typeof ruling === 'object'
    ? ruling as GrammarFillScreenRuling
    : undefined
}

// one-sheet-paper: single-sheet typography tokens, injected on
// `.paper-browse-content` (the shared ancestor of every block — headings,
// instructions, and every group card). CSS custom properties only cascade
// down the tree, so this is the one place they need to land for
// paperBrowsePage.css's heading/instruction rules AND the nested
// PaperSurface/WritingPaperPage mounts (which redeclare their own copies on
// their own roots already) to read the same `var(--ps-*)` names. Mirrors
// the identical injection pattern in PaperSurface.tsx / WritingPaperPage.tsx
// — a third read-only consumer of the same shared primitives, not a new
// source of truth.
type PaperBrowseContentStyle = CSSProperties & Record<`--${string}`, string | number>
const paperBrowseShellStyle: PaperBrowseContentStyle = {
  '--ps-font-stack': paperSurfaceTokens.paperFontStack,
}
const paperBrowseContentStyle: PaperBrowseContentStyle = {
  '--ps-font-stack-zh': paperSurfaceTokens.paperFontStackZh,
  '--ps-font-stack-heading': paperSurfaceTokens.paperFontStackHeading,
  '--ps-font-size': paperSurfaceTokens.paperFontSizePx,
  '--ps-line-height': paperSurfaceTokens.paperLineHeight,
  '--ps-section-heading-font-stack':
    sectionHeadingRuntime.screen.fontStack,
  '--ps-section-heading-font-size':
    `${sectionHeadingRuntime.screen.fontSizePx}px`,
  '--ps-section-heading-line-height':
    `${sectionHeadingRuntime.screen.lineHeightPx}px`,
  '--ps-section-heading-visible-weight':
    paperTypographyRuntime.visibleWeight.sectionHeading,
  '--ps-instruction-visible-weight':
    paperTypographyRuntime.visibleWeight.instruction,
  '--ps-part-heading-indent':
    `${sectionHeadingRuntime.screen.partHeadingIndentEm}em`,
  '--ps-section-heading-indent':
    `${sectionHeadingRuntime.screen.sectionHeadingIndentEm}em`,
  '--ps-section-heading-numeric-shift':
    `${sectionHeadingRuntime.screen.numericRunBaselineShiftEm}em`,
  '--ps-part-to-first-section-gap':
    `${Math.max(
      0,
      paperTypographyRuntime.partToFirstSectionGeometry
        .visibleGlyphBottomStepRatio
        * paperTypographyRuntime.partToFirstSectionGeometry
          .visibleGlyphHeightToFontSizeRatio.screen
        * sectionHeadingRuntime.screen.fontSizePx
      - sectionHeadingRuntime.screen.lineHeightPx,
    )}px`,
  '--ps-group-instruction-indent':
    `${sectionHeadingRuntime.screen.groupInstructionFirstLineIndentEm}em`,
  '--ps-seven-merged-instruction-margin-bottom':
    `${sevenChoicesRhythm.visibleGeometryAdjustments.screen.mergedInstructionMarginBottomPx}px`,
  // Ordinary part boundaries leave one empty line (two line-to-line steps).
  // The sheet, not the preceding question family or lecture mode, owns it.
  '--pb-part-boundary-gap':
    `${sectionHeadingRuntime.screen.lineHeightPx}px`,
  '--ps-seven-adjacent-chrome-margin-top-adjustment':
    `${sevenChoicesRhythm.visibleGeometryAdjustments.screen.adjacentChromeMarginTopAdjustmentPx}px`,
  '--ps-cloze-baseline-step':
    `${clozeRhythm.targets.screen.baselineStepPx}px`,
  '--ps-grammar-fill-baseline-step':
    `${grammarFillRhythm.rendererMapping.screen.baselineStepPx}px`,
  '--ps-grammar-fill-prompt-gap':
    `${grammarFillRhythm.promptGeometry.gapEm}em`,
  '--ps-grammar-fill-instruction-margin-bottom':
    `${grammarFillRhythm.rendererMapping.screen.instructionMarginBottomPx}px`,
  '--ps-grammar-fill-following-section-margin-top':
    `${grammarFillRhythm.rendererMapping.screen.followingSectionMarginTopPx}px`,
  '--ps-passage-indent':
    `${sectionHeadingRuntime.screen.passageFirstLineIndentEm}em`,
  '--ps-page-margin-x': paperSurfaceTokens.pageMarginX,
  '--ps-page-margin-top': paperSurfaceTokens.pageMarginTop,
}

// BUB-522（Owner 2026-12-16 选 410 栏 · 讲评字 15）：栏从 440 收到 410，卷面在 1470 宽从 1.15 到 1.20。
const LECTURE_PANEL_WIDTH = 410
const RAIL_WIDTH = 120
const GUTTER_WIDTH = 140
const PAPER_BASE_WIDTH = 794
// BUB-522（Owner 2026-12-16）：≥1440 宽目录改成弹出（不再占一栏），纸栏变宽、倍数跟着变大；纸的白边不动。
const GRID_GAP = 24
// 794px paper + 410px notes + one gap and shell padding must fit.
const DOCKED_LECTURE_MIN_WIDTH = 1440

/**
 * 整卷屏幕放大倍数。真卷面和首屏灰块（PaperBrowseOpeningSkeleton）共用，灰块的纸和真纸一样宽。
 * 合并 main（2026-11-15）：能不能停靠讲评照 CSS 的视口断点判（滚动条把 shell 挤窄时也一样），
 * 宽度用去掉 shell 左右内衬后的内宽。
 */
function paperScreenZoomForShell(shell: HTMLElement, projector = false): number {
  if (projector) return PROJECTOR_PAPER_ZOOM
  // Reserve the docked layout even while closed: toggling only moves the paper.
  // Match CSS's viewport breakpoint even when the scrollbar narrows the shell.
  const canDockLecture = window.matchMedia(`(min-width: ${DOCKED_LECTURE_MIN_WIDTH}px)`).matches
  // ≥1440：目录是弹出的，不占栏；只剩纸和讲评栏两栏。
  const railColumn = canDockLecture ? 0 : RAIL_WIDTH + GRID_GAP
  const lectureColumn = canDockLecture ? GRID_GAP + LECTURE_PANEL_WIDTH : 0
  const shellStyle = getComputedStyle(shell)
  const shellPadding = parseFloat(shellStyle.paddingLeft) + parseFloat(shellStyle.paddingRight)
  const contentColumnWidth = shell.clientWidth - shellPadding - railColumn - lectureColumn
  const gutterReserve = canDockLecture ? 0 : GUTTER_WIDTH
  const available = contentColumnWidth - gutterReserve
  const raw = Math.max(1, Math.min(1.35, available / PAPER_BASE_WIDTH))
  return Math.floor(raw / 0.05) * 0.05
}

// 首屏灰块的目录：照 paper-2026-i 的目录（阅读 5 项、语言运用 2 项、写作 2 项）画，每项一行 32 高（.paper-browse-rail-group）。
const OPENING_SKELETON_RAIL_PARTS = [5, 2, 2]

/**
 * 整卷页首屏灰块（等待第四轮，2026-11-15；原来是居中一行「正在打开整卷」）。
 * 顶栏照常（调用处画），内容区照真卷面的位置画：左边目录面板、中间一张纸（同宽、同放大倍数、同页边距），
 * 纸上是卷头（标题、注意事项几行）加两组卷面灰块。几何由 paperBrowsePage.css 里和真卷面同一条规则给。
 * 灰块走门槛（调用处 useDelayedBusy）：300ms 内只有读屏那一句；出了至少留 500ms。
 */
function PaperBrowseOpeningSkeleton({ showSkeleton }: { showSkeleton: boolean }) {
  // 放大倍数照灰块自己的 shell 量（和真卷面同一个算法，去掉内衬、照视口断点判停靠），
  // 量完直接写到内容区的 --paper-screen-zoom 上（paperBrowsePage.css 在 .paper-browse-skeleton-content 上给了默认 1，
  // 要写在它自己身上才盖得过），不经 state（不触发第二次渲染）。
  const shellRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const shell = shellRef.current
    const content = contentRef.current
    if (!shell || !content) return
    const apply = () => content.style.setProperty('--paper-screen-zoom', String(paperScreenZoomForShell(shell)))
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(shell)
    return () => observer.disconnect()
  }, [showSkeleton])
  return (
    <main ref={shellRef} className="paper-browse-skeleton-shell" role="status" aria-busy="true">
      <span className="visually-hidden">正在打开整卷</span>
      {showSkeleton ? <>
        <nav className="paper-browse-skeleton-rail" aria-hidden="true">
          <div className="paper-browse-skeleton-rail-panel">
            {OPENING_SKELETON_RAIL_PARTS.map((count, part) => (
              <div key={part} className="paper-browse-skeleton-rail-part">
                <span className="paper-browse-skeleton-rail-label"><Skeleton width={24} height={10} /></span>
                {Array.from({ length: count }, (_, item) => (
                  <span key={item} className="paper-browse-skeleton-rail-item"><Skeleton width={28} height={12} /></span>
                ))}
              </div>
            ))}
          </div>
        </nav>
        <div ref={contentRef} className="paper-browse-skeleton-content" aria-hidden="true">
          <div className="paper-browse-skeleton-sheet">
            <div className="paper-browse-skeleton-cover">
              <Skeleton className="paper-browse-skeleton-title" width={72} height={28} />
              <Skeleton width={72} height={14} />
              <Skeleton width="78%" height={12} />
              <Skeleton width="100%" height={12} />
              <Skeleton width="56%" height={12} />
              <Skeleton width={180} height={14} />
            </div>
            <PaperGroupSkeleton />
            <PaperGroupSkeleton />
          </div>
        </div>
      </> : null}
    </main>
  )
}

function railGroupLabel(title: string): string {
  const trimmed = title.trim()
  const readingLetter = trimmed.match(/^Reading\s+([A-D])$/i)
  if (readingLetter) return readingLetter[1].toUpperCase()
  return trimmed.replace(/\s*[（(]\s*满分\s*[\d.]+\s*分\s*[）)]\s*$/, '')
}

function readingLectureLabel(title: string): string {
  const label = railGroupLabel(title)
  if (/^[A-D]$/.test(label)) return `阅读 ${label}`
  const slotLetter = /^reading\.([a-d])$/i.exec(title.trim())?.[1]
  return slotLetter ? `阅读 ${slotLetter.toUpperCase()}` : title
}

// 左栏、讲评标题、浮条用全称，和首页、草稿卷同一套叫法（domain/groupDisplayName.ts；
// Owner 2026-12-02：「统一好全部中文」，听力叫「听力第一节／第二节」，左栏也用全称）。
// 这里自成一体、不调外部函数：校验脚本会把它单独取出来跑。
function canonicalRailLabel(
  consumption: WholePaperConsumption | null,
  groupId: string,
): string | null {
  const node = consumption?.visibleStructure?.find(
    (entry) => entry.kind === 'group' && entry.groupId === groupId,
  )
  if (node?.kind !== 'group') return null
  const labels: Record<string, string> = {
    'listening.short-dialogue': '听力第一节',
    'listening.long-form': '听力第二节',
    'reading.a': '阅读 A',
    'reading.b': '阅读 B',
    'reading.c': '阅读 C',
    'reading.d': '阅读 D',
    'reading.seven-choices': '七选五',
    'language.cloze': '完形填空',
    'language.grammar-fill': '语法填空',
    'writing.short-error-correction': '短文改错',
    'writing.application': consumption?.profileRef?.profileId === 'national-legacy'
      ? '书面表达'
      : '应用文写作',
    'writing.continuation': '读后续写',
  }
  return labels[node.slotId] ?? null
}

function paperBrowseDisplayTitle(
  asset: PaperAssetV1,
  paperId: string,
  questionGroupById: Map<string, QuestionGroupCard>,
): string {
  for (const block of asset.content.blocks) {
    if (block.type !== 'group') continue
    const card = questionGroupById.get(block.groupId)
    if (card?.canonicalPaperId === paperId && card.paperName.trim()) {
      return card.paperName.trim()
    }
  }
  return asset.paper.title
}

// 左栏、浮条用全称，和首页、草稿卷同一套（domain/groupDisplayName.ts，Owner 2026-12-02）。
// 老卷没有题位代号时，从标题和题库卡片上认。
// 左栏只有 88 像素宽，五个字的全称放不下（Owner 2026-12-02：「左栏不想加宽……还是不要全称」）。
// 只有左栏用简称，部分名小标题已经说明是哪一部分；悬停和读屏仍给全称。
const RAIL_SHORT_LABELS: Record<string, string> = {
  听力第一节: '第一节',
  听力第二节: '第二节',
  完形填空: '完形',
  语法填空: '语法',
  应用文写作: '应用文',
}

function railShortLabel(fullTitle: string): string {
  const readingLetter = /^阅读 ([A-D])$/.exec(fullTitle)?.[1]
  if (readingLetter) return `${readingLetter}篇`
  return RAIL_SHORT_LABELS[fullTitle] ?? fullTitle
}

function railFullLabel(title: string, card?: QuestionGroupCard): string {
  const input = card
    ? { groupType: card.groupType, title: card.title || title, passageTitle: card.passageTitle, section: card.section }
    : { title }
  const slot = groupSlot(input)
  if (slot) return groupSlotName(slot)
  const labeled = railGroupLabel(title)
  if (/^[A-D]$/.test(labeled)) return `阅读 ${labeled}`
  if (card && card.groupType !== 'other' && card.groupType !== 'reading') return groupDisplayName(card)
  return labeled
}

function renderSectionHeadingText(text: string): ReactNode {
  return sectionHeadingTextRuns(text).map((run, index) =>
    run.kind === 'numeric'
      ? (
          <span
            key={`${index}-${run.text}`}
            data-canonical-section-heading-numeric-run=""
          >
            {run.text}
          </span>
        )
      : run.text)
}

// 讲评栏里按需补拉解析的三种题组（完形、语法填空、写作）：只有它们在「解析加载中」时画灰块。
const LECTURE_FETCHED_GROUP_TYPES: readonly PaperContentGroup['groupType'][] = ['cloze', 'grammarFill', 'writing']
/** 讲评栏走「整篇 | 题号 答案」+ 单题讲解这一套的题型（Owner 2026-12-21：完形、七选五、语法填空跟阅读统一）。 */
const OBJECTIVE_LECTURE_GROUP_TYPES: ReadonlySet<PaperContentGroup['groupType']> = new Set(['reading', 'sevenChoices', 'cloze', 'grammarFill'])

// 讲解区的灰块（2026-11-15 第二轮，DESIGN.md §5 Waiting）：照解析面板的样子——上面一行折叠标题（「文章简介」那种，
// 12px 小字），下面一段 14px 正文（--pb-lecture-font-body）三行。行距和卷面灰块一样按 24 一行画。排法在 paperBrowsePage.css。
function LectureAnalysisSkeleton() {
  return (
    <div className="paper-browse-lecture-skeleton" aria-hidden="true">
      <Skeleton width={72} height={12} />
      <Skeleton width="100%" height={12} />
      <Skeleton width="100%" height={12} />
      <Skeleton width="58%" height={12} />
    </div>
  )
}

// 讲评栏 — 答案行. `null` means "don't render an answer row at all"
// (groupType === 'writing'); an empty-but-non-null case renders the
// 答案未入库 fallback below. Logic moved from the撤刀 flow-hover Chunk B
// (7c13124) — answerKey is already loaded on `asset`, zero new fetches.
/** 投屏时本题答案还藏着：讲评正文（正确项、依据、干扰项）换成这块，点一下或按空格显示。 */
function ProjectorAnswerCover({ onReveal }: { onReveal: () => void }) {
  return (
    <div className="paper-browse-projector-cover">
      <Button tone="primary" size="md" onClick={onReveal}>显示答案</Button>
      <span className="paper-browse-projector-cover-key" aria-hidden="true">空格</span>
    </div>
  )
}

function buildAnswerRowText(
  asset: PaperAssetV1,
  group: PaperContentGroup,
  answerHidden: (questionId: string) => boolean = () => false,
): string | null {
  if (group.groupType === 'writing') return null
  const entries = group.questionIds
    .map((qid) => asset.answerKey.answers[qid])
    .filter((entry): entry is AnswerKeyEntry => Boolean(entry))
    .sort((a, b) => a.questionNo - b.questionNo)
  if (entries.length === 0) return '答案未入库'
  // 投屏先藏后显：没显过的题只留题号，答案位置画一条空线。
  return entries.map((entry) => `${entry.questionNo}. ${answerHidden(entry.questionId) ? '＿' : entry.answer}`).join('　')
}

function buildGroupRangeLabel(asset: PaperAssetV1, group: PaperContentGroup): string {
  const questionNos = group.questionIds
    .map((qid) => asset.content.questions[qid]?.questionNo)
    .filter((no): no is number => typeof no === 'number')
    .sort((a, b) => a - b)
  if (questionNos.length === 0) return ''
  if (questionNos.length === 1) return `${questionNos[0]}`
  return `${questionNos[0]}-${questionNos[questionNos.length - 1]}`
}

// similar-rail (E2): the four groupTypes E1's engine supports (program.md
// Q5 — writing excluded, no facet). Keys are the paper-asset (camelCase)
// groupType — the value the CTA gate already has on hand, decoupling
// display text from the API response's DB-style (snake_case) groupType.
const SIMILAR_SUPPORTED_GROUP_TYPES = new Set(['reading', 'cloze', 'sevenChoices', 'grammarFill'])

const SIMILAR_GROUP_TYPE_LABEL: Record<string, string> = {
  reading: '阅读理解',
  cloze: '完形填空',
  sevenChoices: '七选五',
  grammarFill: '语法填空',
}

// similar-passages-entry (E6): program.md §配方 v2 表——one-line summary
// per groupType, purely presentational (real ordering/scoring lives
// server-side in similarQuestions.mjs). cloze/sevenChoices now describe the
// 篇章相似 recipe (their small-question recipe retired to passages-only,
// v2); reading/grammarFill describe the v2 小题相似 recipe (density scoring
// removed entirely).
const SIMILAR_RECIPE_SUMMARY: Record<string, string> = {
  reading: '同小题题型命中 → 同话题优先',
  cloze: '同话题硬门槛 → 真题优先 → 年份新优先',
  sevenChoices: '同话题硬门槛 → 真题优先 → 年份新优先',
  grammarFill: '同语法考点命中（谓语相似/非谓语角色/其它考点）→ 同话题优先',
}

// similar-passages-entry (E6): cloze/sevenChoices retired their
// small-question recipe entirely (program.md §配方 v2) — the讲评态「配相似」
// CTA now calls POST /api/similar-passages (seed = the whole group) for
// these two groupTypes instead of POST /api/similar-questions.
const SIMILAR_PASSAGES_MODE_GROUP_TYPES = new Set(['cloze', 'sevenChoices'])

// BUB-325: one paper's group models, built from its own consumption and asset.
// The paper page calls it once; a draft sheet calls it once per source paper.
export function buildPaperSheetModels({ sourceAsset, canonicalConsumption, resolvedBase, loadedFigures,
  readingAnalysis, sevenChoicesAnalysis }: Pick<Awaited<ReturnType<typeof loadPaperBrowseOpen>>,
  'sourceAsset' | 'canonicalConsumption' | 'resolvedBase' | 'loadedFigures' | 'readingAnalysis' | 'sevenChoicesAnalysis'>,
projectAsset: (asset: PaperAssetV1, consumption: WholePaperConsumption) => PaperAssetV1 = projectAssetBlocksToCanonicalConsumption) {
  const loadedAsset = projectAsset(sourceAsset, canonicalConsumption)
  const groupBlocks = loadedAsset.content.blocks.filter(
    (block): block is Extract<PaperContentBlock, { type: 'group' }> => block.type === 'group',
  )
  const renderedGroupIds = groupBlocks.map((block) => block.groupId)
  // Resolve each Consumer Contract-selected family mode before publishing
  // any group model. Canonical mode consumes only its projection; explicit
  // whole-family legacy mode may use the retained legacy renderer.
  const selectedModels = new Map<string, GroupModel>()
  for (const block of groupBlocks) {
    const group = loadedAsset.content.groups[block.groupId]
    const selectedFamilyContractId =
      selectedFamilyContractIdForGroup({
        consumption: canonicalConsumption,
        groupId: block.groupId,
      })
    if (group?.groupType === 'listening') {
      const listening = buildCanonicalConsumptionSurfaceData({
        consumption: canonicalConsumptionForGroup(
          canonicalConsumption,
          'listening',
          block.groupId,
        ),
        familyContractId: 'listening',
        groupId: block.groupId,
      })
      selectedModels.set(block.groupId, {
        kind: 'listening',
        model: { surfaceData: listening.surfaceData },
      })
    } else if (group?.groupType === 'cloze') {
      selectedModels.set(block.groupId, {
        kind: 'cloze',
        model: buildClozePaperView({
          asset: loadedAsset,
          groupId: block.groupId,
          canonicalConsumption: canonicalConsumptionForGroup(
            canonicalConsumption,
            'cloze',
            block.groupId,
          ),
        }),
      })
    } else if (group?.groupType === 'grammarFill') {
      selectedModels.set(block.groupId, {
        kind: 'grammarFill',
        model: buildGrammarFillPaperView({
          asset: loadedAsset,
          groupId: block.groupId,
          canonicalConsumption: canonicalConsumptionForGroup(
            canonicalConsumption,
            'grammar-fill',
            block.groupId,
          ),
        }),
      })
    } else if (group?.groupType === 'sevenChoices') {
      let sevenChoicesMode: 'canonical' | 'legacy'
      try {
        sevenChoicesMode = canonicalModeForGroup(
          canonicalConsumption,
          'seven-choices',
          block.groupId,
        )
      } catch {
        continue
      }
      if (sevenChoicesMode === 'legacy' && !sevenChoicesAnalysis) continue
      selectedModels.set(block.groupId, {
        kind: 'sevenChoices',
        model: buildSevenChoicesSurfaceModel({
          asset: loadedAsset,
          analysis: sevenChoicesAnalysis,
          groupId: block.groupId,
          ...(sevenChoicesMode === 'canonical'
            ? {
                canonicalConsumption: canonicalConsumptionForGroup(
                  canonicalConsumption,
                  'seven-choices',
                  block.groupId,
                ),
              }
            : {}),
        }),
      })
    } else if (group?.groupType === 'reading') {
      const readingMode = canonicalModeForGroup(
        canonicalConsumption,
        'reading',
        block.groupId,
      )
      if (readingMode === 'canonical') {
        const canonicalReading =
          buildCanonicalReadingConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'reading',
              block.groupId,
            ),
            groupId: block.groupId,
          })
        const analysisModel = readingAnalysis
          ? buildPaperAssetSurfaceModel({
              asset: loadedAsset,
              analysis: readingAnalysis,
              groupId: block.groupId,
              figures: loadedFigures,
              canonicalFigures: canonicalReading.richBlocks.filter(block => block.kind === 'figure'),
              canonicalParagraphs: canonicalReading.richBlocks.flatMap(block => block.kind === 'paragraph' ? [block] : []),
              assetBase: resolvedBase,
            })
          : null
        selectedModels.set(block.groupId, {
          kind: 'reading',
          model: {
            surfaceData: {
              ...canonicalReading.surfaceData,
              evidence: analysisModel?.surfaceData.evidence ?? [],
            },
            overview: analysisModel?.overview ?? '',
            teachingContent: analysisModel?.teachingContent ?? null,
            analysisByQuestionId:
              analysisModel?.analysisByQuestionId ?? {},
            evidenceKindById:
              analysisModel?.evidenceKindById ?? {},
            canonicalReadingBlocks: canonicalReading.richBlocks,
            canonicalReadingPassageLetter:
              canonicalReading.passageLetter,
            canonicalReadingSemanticSignature:
              canonicalReading.semanticDigest,
          },
        })
      } else {
        if (!readingAnalysis) continue
        selectedModels.set(block.groupId, {
          kind: 'reading',
          model: {
            ...buildPaperAssetSurfaceModel({
              asset: loadedAsset,
              analysis: readingAnalysis,
              groupId: block.groupId,
              figures: loadedFigures,
              assetBase: resolvedBase,
            }),
            canonicalReadingBlocks: [],
            canonicalReadingSemanticSignature: '',
          },
        })
      }
    } else if (
      group?.groupType === 'writing'
      && selectedFamilyContractId === 'application-writing'
    ) {
      const writingMode = canonicalModeForGroup(
        canonicalConsumption,
        'application-writing',
        block.groupId,
      )
      if (writingMode === 'canonical') {
        const canonicalWriting =
          buildCanonicalApplicationWritingConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'application-writing',
              block.groupId,
            ),
            groupId: block.groupId,
            renderedGroupIds,
          })
        selectedModels.set(block.groupId, {
          kind: 'writing',
          model: {
            surfaceData: canonicalWriting.surfaceData,
            pageModel: canonicalWriting.pageModel,
            canonicalPromptBlocks: canonicalWriting.promptBlocks,
            multipleApplicationNotices: canonicalWriting.multipleApplicationNotices,
          },
        })
      } else {
        selectedModels.set(block.groupId, {
          kind: 'writing',
          model: buildWritingPaperView({
            asset: loadedAsset,
            groupId: block.groupId,
          }),
        })
      }
    } else if (
      group?.groupType === 'writing'
      && selectedFamilyContractId === 'continuation-writing'
    ) {
      const writingMode = canonicalModeForGroup(
        canonicalConsumption,
        'continuation-writing',
        block.groupId,
      )
      if (writingMode === 'canonical') {
        const canonicalWriting =
          buildCanonicalContinuationWritingConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'continuation-writing',
              block.groupId,
            ),
            groupId: block.groupId,
            renderedGroupIds,
          })
        selectedModels.set(block.groupId, {
          kind: 'writing',
          model: {
            surfaceData: canonicalWriting.surfaceData,
            pageModel: canonicalWriting.pageModel,
            canonicalContinuationMaterialBlocks:
              canonicalWriting.materialBlocks,
          },
        })
      } else {
        selectedModels.set(block.groupId, {
          kind: 'writing',
          model: buildWritingPaperView({
            asset: loadedAsset,
            groupId: block.groupId,
          }),
        })
      }
    }
  }

  const models: Record<string, GroupModel> = {}
  for (const block of groupBlocks) {
    const group = loadedAsset.content.groups[block.groupId]
    if (!group) {
      models[block.groupId] = { kind: 'error', message: '题组数据缺失' }
      continue
    }
    try {
      if (selectedFamilyContractIdForGroup({ consumption: canonicalConsumption, groupId: block.groupId }) === 'error-correction') {
        const correction = projectCanonicalConsumerGroup({ consumption: canonicalConsumption,
          groupId: block.groupId, familyContractId: 'error-correction' }) as { paragraphs: Extract<GroupModel, { kind: 'errorCorrection' }>['paragraphs'] }
        models[block.groupId] = { kind: 'errorCorrection', paragraphs: correction.paragraphs }
      } else if (group.groupType === 'listening') {
        const selectedModel = selectedModels.get(block.groupId)
        if (!selectedModel) throw new Error('听力消费计划不完整')
        models[block.groupId] = selectedModel
      } else if (group.groupType === 'reading') {
        const selectedModel = selectedModels.get(block.groupId)
        if (!selectedModel) throw new Error('阅读消费计划不完整')
        models[block.groupId] = selectedModel
      } else if (group.groupType === 'sevenChoices') {
        const selectedModel = selectedModels.get(block.groupId)
        if (!selectedModel) {
          if (!sevenChoicesAnalysis) throw new Error('未找到已审阅七选五解析')
          throw new Error('七选五消费计划不完整')
        }
        models[block.groupId] = selectedModel
      } else if (group.groupType === 'cloze') {
        models[block.groupId] = selectedModels.get(block.groupId)!
      } else if (group.groupType === 'grammarFill') {
        models[block.groupId] = selectedModels.get(block.groupId)!
      } else if (group.groupType === 'writing') {
        const selectedModel = selectedModels.get(block.groupId)
        if (!selectedModel) throw new Error('写作消费计划不完整')
        models[block.groupId] = selectedModel
      } else {
        models[block.groupId] = { kind: 'unsupported', groupType: group.groupType }
      }
    } catch (e) {
      if (!(e instanceof Error && isChineseReason(e.message))) console.error('PaperBrowse group model failed:', block.groupId, e)
      models[block.groupId] = {
        kind: 'error',
        message: errorText(e),
      }
    }
  }
  return { loadedAsset, models }
}

// 滚动时 scrollspy 换高亮会让整页重渲；每张题卡原来都重新投影一遍、对整组算 sha256，
// 只为拿两个签名（Owner 2026-12-05「整卷页上下拉有阻尼感」）。按载入的 consumption 对象记住。
// The loaded consumption is not deep-frozen, so the projection module's own cache does not apply.
// Precondition: a consumption is replaced whole (reload, slice, renumber all make new objects), never
// mutated in place; an in-place edit would leave stale signatures here.
const groupSignatureCache = new WeakMap<object, Map<string, { semanticSignature?: string; occurrenceSignature?: string }>>()
function canonicalGroupSignatures(consumption: object, familyContractId: string, groupId: string) {
  let byGroup = groupSignatureCache.get(consumption)
  if (!byGroup) {
    byGroup = new Map()
    groupSignatureCache.set(consumption, byGroup)
  }
  const key = `${familyContractId}\u0000${groupId}`
  let signatures = byGroup.get(key)
  if (!signatures) {
    const projected = projectCanonicalConsumerGroup({
      consumption: consumption as Parameters<typeof projectCanonicalConsumerGroup>[0]['consumption'],
      familyContractId,
      groupId,
    }) as { semanticSignature?: string; occurrenceSignature?: string }
    signatures = { semanticSignature: projected.semanticSignature, occurrenceSignature: projected.occurrenceSignature }
    byGroup.set(key, signatures)
  }
  return signatures
}

/**
 * 整卷页（手机）讲评面板拉起后，点的那道题的题干要露在面板上面（Fable 12-12 11:15 PT）：
 * 题干底边不低于面板（拉起后的）顶边上方 12px；题干比可见区还高时，题干顶边贴顶栏下方 12px。本来就露着不动。
 * 需要的话把卷面滚过去，返回实际滚了多少（卷面往上走为正），调用处把它并进同一次走位。
 */
function revealLectureQuestion(page: HTMLElement, shell: HTMLElement, snap: DockedSheetSnap): number {
  const question = shell.querySelector<HTMLElement>('.paper-browse-content .ps-question--active')
  const sheet = shell.querySelector<HTMLElement>('.eqb-docked-sheet:not(.eqb-docked-sheet--ghost)')
  if (!question || !sheet) return 0
  const stem = question.querySelector<HTMLElement>('.ps-question-stem-button, .ps-question-stem') ?? question
  const box = stem.getBoundingClientRect()
  const sheetHeight = sheet.querySelector<HTMLElement>(`.eqb-docked-sheet-probe[data-probe='${snap}']`)?.offsetHeight ?? 0
  if (!sheetHeight) return 0
  const gap = 12
  const bottomLimit = window.innerHeight - sheetHeight - gap
  const topLimit = (page.querySelector(':scope > .topbar')?.getBoundingClientRect().bottom ?? 0) + gap
  let want = 0
  if (box.top < topLimit || box.height > bottomLimit - topLimit) want = box.top - topLimit
  else if (box.bottom > bottomLimit) want = box.bottom - bottomLimit
  if (Math.abs(want) < 1) return 0
  // 有题组条时滚的是卷面容器，没有时滚窗口（和 usePhoneChromeAutoHide 一样两处都看）。
  const scroller: { get: () => number, set: (value: number) => void } = shell.scrollHeight > shell.clientHeight + 1 && getComputedStyle(shell).overflowY !== 'visible'
    ? { get: () => shell.scrollTop, set: (value) => { shell.scrollTop = value } }
    : { get: () => window.scrollY, set: (value) => window.scrollTo(window.scrollX, value) }
  // 这一下是页面自己滚的，顶栏自动收起不要当成人在往下读。
  page.dataset.chromeSettleUntil = String(performance.now() + 400)
  const from = scroller.get()
  scroller.set(from + want)
  return scroller.get() - from
}

export function PaperBrowsePage(props: PaperBrowsePageProps): ReactNode {
  const isOwnerView = useIsOwnerView()
  const user = useCurrentUser()
  const authLease = useAuthLease()
  // 「检查这份卷」开放模式下不出（Owner 2026-11-16 定）：开放模式（还没有账号的新装、验证脚本的临时库）
  // 也算 isOwnerView，但服务器那头 product-review 要真的 Owner 会话，开放模式下一定 403，这块只会出错；
  // 而且开放模式部署给老师用时，老师不该看到这块。用 AuthGate 给的开放模式信号，不用「当前用户为空」——
  // 没走 AuthGate 的验收 harness 里当前用户也为空（第一版这样写，verify-universal-nck1-publish 就找不到这块）。
  const openMode = useIsOpenMode()
  const {
    paperId,
    version,
    invalidTarget,
    draftReadClock,
    claimListPrefetch,
    notePaperOpenFailure,
    onOpenData,
    onSimilarCards,
    reviewRevision,
    embeddedReview,
    renderEmbeddedToolbar,
    onEmbeddedScreenReady,
    suppressInitialFocusScroll,
    onReturnContentReady,
    focusGroupId,
    focusParagraphId,
    questionId,
    lecture,
    similar,
    sevenChoicesBankHeading,
    grammarFillGeometryVariantId,
    questionGroupById,
    onAddGroupsToBasket,
    currentDraftPaperId,
    currentDraftGroupCount,
    onOpenDraftPaperWorkbench,
    onBackToWorkbench,
    shellNav,
    sheet,
    onOpenMistake,
    onOpenDeck,
  } = props
  const sheetKey = sheet ? JSON.stringify(sheet) : ''
  const [loadedAsset, setAsset] = useState<PaperAssetV1 | null>(null)
  const [loadedAssetBase, setAssetBase] = useState<string | null>(null)
  const [unofficialEssays, setUnofficialEssays] = useState<Record<string, UnofficialReferenceEssay[]>>({})
  const [loadedConsumption, setCanonicalConsumption] =
    useState<WholePaperConsumption | null>(null)
  const productTargetKey = JSON.stringify([paperId, version, reviewRevision])
  const [settledTargetKey, setSettledTargetKey] = useState<string | null>(null)
  // A target change is pending on its first render, before effect cleanup.
  const targetPending = settledTargetKey !== productTargetKey
  const asset = targetPending ? null : loadedAsset
  const assetBase = targetPending ? null : loadedAssetBase
  const canonicalConsumption = targetPending ? null : loadedConsumption
  // BUB-325 trial: on a draft sheet each group answers to its own source
  // paper's consumption (authority, occurrences, chrome). On the paper page
  // this is the page's one consumption for every group.
  const [sheetConsumptionByGroup, setSheetConsumptionByGroup] = useState<ReadonlyMap<string, WholePaperConsumption> | null>(null)
  const consumptionForGroup = (groupId: string) => sheetConsumptionByGroup?.get(groupId) ?? canonicalConsumption
  // A draft sheet names a reading passage by its letter in the draft (A, B,
  // C... in draft order), not by its slot in the source paper.
  const sheetReadingLabel = (groupId: string) => {
    const entry = sheet ? groupModels[groupId] : undefined
    return entry?.kind === 'reading' && entry.model.canonicalReadingPassageLetter
      ? `阅读 ${entry.model.canonicalReadingPassageLetter}` : null
  }
  const [openProducts, setOpenProducts] = useState<{
    key: string
    pdfInventory: unknown
    productReview: unknown
  } | null>(null)
  const boundOpenProducts = openProducts?.key === productTargetKey ? openProducts : null
  const inventory = boundOpenProducts?.pdfInventory ?? (boundOpenProducts && onOpenData ? null : undefined)
  const reviewSummary = boundOpenProducts?.productReview ?? (boundOpenProducts && onOpenData ? null : undefined)
  const [notebookSelection, setNotebookSelection] = useState<(NotebookSelection & { sourceKey: string }) | null>(null)
  const [notebookReceipt, setNotebookReceipt] = useState<{ key: string; message: string; listen?: { paperId: string; questionId: string } } | null>(null)
  const [mistakeSelection, setMistakeSelection] = useState<(MistakeSelection & { sourceKey: string }) | null>(null)
  const notebookVersion = canonicalConsumption?.sourceAssetVersion
  const notebookDigest = canonicalConsumption?.publicationDigest
  const notebookSource = user && user.accountKind !== 'import_agent' && !embeddedReview && !reviewRevision
    && paperId === canonicalConsumption?.paperId && notebookVersion && notebookDigest
    && assetBase === `/paper-assets/${paperId}/versions/v${notebookVersion}`
    ? { paperId, sourceAssetVersion: notebookVersion, publicationDigest: notebookDigest }
    : null
  const notebookSourceKey = notebookSource ? JSON.stringify([user?.id, paperId, notebookVersion, notebookDigest]) : ''
  useEffect(() => {
    setNotebookSelection(null)
    setMistakeSelection(null)
    setNotebookReceipt(null)
  }, [notebookSourceKey])
  // URL 的 lecture=1 在首次渲染就展开讲评，避免先闪一下挑题态。
  const [lectureOpen, setLectureOpen] = useState(() => hasExplicitLectureIntent({ focusGroupId, lecture }))
  // 新版写作讲评（应用文 V4、续写 V3）每组一个「标准版 / 提高版」，答题框和右栏共用。
  const [essayVariantByGroupId, setEssayVariantByGroupId] = useState<Record<string, EssayVariant>>({})
  const activeAudioRef = useRef<HTMLAudioElement | null>(null)
  const playerIdByAudio = useRef(new WeakMap<HTMLAudioElement, string>())
  const [activePlayerId, setActivePlayerId] = useState<string | null>(null)
  const [followPlayback, setFollowPlayback] = useState(true)
  const [playingSegment, setPlayingSegment] = useState<{
    audio: HTMLAudioElement; segmentId: string; firstQuestionId: string
  } | null>(null)
  const [mountedAudio, setMountedAudio] = useState<Record<string, HTMLAudioElement | null>>({})
  const activeAudio = activePlayerId ? mountedAudio[activePlayerId] ?? null : null
  const registerPlayerAudio = useCallback((id: string, audio: HTMLAudioElement | null) => {
    if (audio) playerIdByAudio.current.set(audio, id)
    setMountedAudio((current) => current[id] === audio ? current : { ...current, [id]: audio })
  }, [])
  const activateAudio = useCallback((audio: HTMLAudioElement) => {
    const id = playerIdByAudio.current.get(audio)
    if (!id || !audio.isConnected) return
    if (activeAudioRef.current !== audio) {
      activeAudioRef.current?.dispatchEvent(new Event(listeningPlayerSwitchEvent))
      activeAudioRef.current?.pause()
    }
    activeAudioRef.current = audio
    setActivePlayerId(id)
    setFollowPlayback(true)
  }, [])
  const audioSegments = canonicalConsumption?.listeningAudio?.segments
  useEffect(() => {
    if (!activeAudio || !audioSegments) return
    const syncSegment = () => {
      const segment = audioSegments.find(({ startSeconds, endSeconds }) =>
        activeAudio.currentTime >= startSeconds && activeAudio.currentTime < endSeconds)
      setPlayingSegment((previous) => {
        if (!segment) return previous?.audio === activeAudio ? previous : null
        if (previous?.audio === activeAudio && previous.segmentId === segment.segmentId) return previous
        return { audio: activeAudio, segmentId: segment.segmentId, firstQuestionId: segment.firstQuestionId }
      })
    }
    const events = ['play', 'timeupdate', 'seeked'] as const
    events.forEach((event) => activeAudio.addEventListener(event, syncSegment))
    syncSegment()
    return () => events.forEach((event) => activeAudio.removeEventListener(event, syncSegment))
  }, [activeAudio, audioSegments])
  const [groupModels, setGroupModels] = useState<Record<string, GroupModel>>({})
  const [loadingAsset, setLoading] = useState(true)
  // 等待第四轮（2026-11-15）：首屏灰块走门槛。灰块出了要留够 500ms，这期间真卷面先不挂，
  // 所以 loading 在门槛的 'waiting' 段里也算「还在开」，下面跟着 loading 的副作用和真卷面一起晚这一点点。
  const openingPhase = useDelayedBusy(loadingAsset || targetPending, { pendingSince: pageNavigationStartedAt(), minVisibleFromMount: true })
  const loading = loadingAsset || targetPending || openingPhase === 'waiting'
  const [error, setError] = useState<string | null>(null)
  // 拒绝的原文（英文契约原因、接口原话）不给老师看，只挂在出错区的 data-error-reason 上，给控制台和校验脚本对照。
  const [errorReason, setErrorReason] = useState('')
  // 出错画哪一张、给哪个键：不在了的画空贝壳；一时没连上的给「重试」。
  const [errorState, setErrorState] = useState<Pick<ErrorCopy, 'kind' | 'retryable'>>({ kind: 'unknown', retryable: true })
  const [analysisPdfBusy, setAnalysisPdfBusy] = useState(false)
  const analysisPdfSlow = useSlowWait(analysisPdfBusy)
  const [analysisPdfError, setAnalysisPdfError] = useState('')
  const [analysisLoadError, setAnalysisLoadError] = useState('')
  const [lecturePaperFontError, setLecturePaperFontError] = useState('')
  const [lectureRailFontError, setLectureRailFontError] = useState('')
  const lecturePaperRef = useRef<HTMLDivElement | null>(null)
  // 社区「N 人用过」（规划 C1）：顶栏卷名旁一小段次要文字；审阅和内嵌预览不出。
  const usagePaperId = reviewRevision || embeddedReview ? null : paperId
  // 两维评价（规划 C2）满 5 人时接在后面：「12 人用过 · 6 人评 · 值得做 83% · 比高考略难」。
  const paperCommunity = useCommunityUsage([usagePaperId])
  const paperUsedBy = communityLine(paperCommunity.paper(usagePaperId), paperCommunity.paperRating(usagePaperId))
  // 手机顶栏放不下整句，只出「值得做 83% · 略难」（没有评价时「6 人用过」），整句放在 title 里。
  const paperUsedByShort = communityShortLine(paperCommunity.paper(usagePaperId), paperCommunity.paperRating(usagePaperId))
  const { editions: pdfEditions, edition: pdfEdition, setEdition: setPdfEdition, label: pdfEditionLabel,
    pending: pdfProductsPending, error: pdfProductsError, retry: retryPdfProducts } = usePaperPdfProducts({
    paperId,
    publicationDigest: !reviewRevision && canonicalConsumption?.paperId === paperId && (!onOpenData || boundOpenProducts)
      ? canonicalConsumption.publicationDigest : undefined,
    initial: inventory,
  })
  // 练习用答题卡（2026-12-10）：和四款 PDF 放在同一个「PDF 版本」下拉里，选它时「下载 PDF」下的是答题卡。
  // 答题卡不是发布时冻结的产品，服务器按卷子现排，所以库存读不到时也能选。
  const [answerSheetSelection, setAnswerSheetSelection] = useState<AnswerSheetChoice | null>(null)
  const answerSheetVersion = Number.isSafeInteger(canonicalConsumption?.sourceAssetVersion)
    ? Number(canonicalConsumption?.sourceAssetVersion) : null
  const answerSheetDefault = useMemo<AnswerSheetListeningChoice>(() => {
    if (!asset) return 'with'
    const region = displayPaperRegion([...questionGroupById.values()].find(card => card.region)?.region ?? '')
    return buildAnswerSheetModel(asset, { region }).listeningDefault
  }, [asset, questionGroupById])
  // 没有冻结 PDF 可选时（库存读不到或这份卷没有），下拉只剩答题卡，默认那项选中；库存还在读时不替老师选。
  const answerSheetSelected = answerSheetSelection
    ?? (pdfEdition || pdfProductsPending ? null : { listening: answerSheetDefault, color: 'ink' as const })
  const answerSheetOptions = (['ink', 'red'] as const).flatMap(color =>
    (answerSheetDefault === 'with' ? ['with', 'without'] as const : ['without', 'with'] as const)
      .map(listening => ({ value: answerSheetValue({ listening, color }), label: answerSheetLabel({ listening, color }) })))
  const grammarFillGeometryFixture =
    grammarFillGeometryVariantId == null
      || (loading && canonicalConsumption == null)
      ? null
      : resolveGrammarFillPublicGeometryFixture(
          grammarFillGeometryVariantId,
          'screen',
          canonicalConsumption,
        )
  const grammarFillGeometryFixtureCss =
    grammarFillGeometryFixture?.paragraphWidths.map(
      ({ paragraphId, usableWidthEm }) =>
        `[data-paper-browse-anchor="${grammarFillGeometryFixture.groupId}"] `
        + `[data-paper-paragraph-id="${paragraphId}"] {`
        + `width:${usableWidthEm}em!important;`
        + `max-width:${usableWidthEm}em!important;}`,
    ).join('\n') ?? ''
  const [activeAnchor, setActiveAnchor] = useState<string | null>(null)
  // 刀 2: 讲评态首次打开时按需补拉的 cloze/grammarFill/writing 解析。
  const [lectureAnalysisByGroupId, setLectureAnalysisByGroupId] = useState<
    Record<string, LectureAnalysisEntry>
  >({})
  const [lectureAnalysisFetched, setLectureAnalysisFetched] = useState(false)
  const [lectureAnalysisLoading, setLectureAnalysisLoading] = useState(false)
  // 讲评态下的显式点选；null = 右边不显示解析，等待左边点击。
  const [lectureSelection, setLectureSelection] = useState<LectureSelection | null>(null)
  // 成员纠错（社区共建 T3）：打开的报告对话框，和提交后演一次的致谢时刻。
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null)
  const [reportThanks, setReportThanks] = useState<{ token: string; label: string; keptInCove: boolean } | null>(null)
  // 两维评价（社区共建 C2）：评整卷（卷底「评价这份卷」）或评当前这篇（题组坞「⋯ → 评价这篇」）。
  const [rateTarget, setRateTarget] = useState<RateTarget | null>(null)
  const coveVisible = useIsOwnerView()
  // 投屏（K1，2026-12-10）：讲评态的放大并排模式，URL projector=1。显过答案的题记在本页会话里，切回来仍显着。
  const [projector, setProjector] = useState(() => readProjectorParam())
  const [revealedAnswerIds, setRevealedAnswerIds] = useState<ReadonlySet<string>>(() => new Set())
  // BUB-522（Owner 2026-12-17）：阅读讲评栏顶「整篇 | 24 A | 25 D …」分段条选在「整篇」的题组；选题就清掉。
  const [readingWholeGroupId, setReadingWholeGroupId] = useState<string | null>(null)
  const [readingEvidenceAnchorReadyId, setReadingEvidenceAnchorReadyId] =
    useState<string | null>(null)
  const [openSevenChoiceQuestionIds, setOpenSevenChoiceQuestionIds] = useState<string[]>([])
  // similar-rail (E2): 讲评栏 body 的视图态 — 'analysis'(解析)/'similar'
  // (配相似结果列表)。只在 selectLectureQuestion 换题或用户点「返回解析」
  // 时回落到 'analysis'。滚动不改这个态。
  const [similarView, setSimilarView] = useState<'analysis' | 'similar'>('analysis')
  const [similarSeed, setSimilarSeed] = useState<SimilarSeedSnapshot | null>(null)
  const [similarRequest, setSimilarRequest] = useState<SimilarRailRequestState>({ status: 'loading' })
  const similarAbortRef = useRef<AbortController | null>(null)
  useEffect(() => {
    if (similarView === 'analysis') similarAbortRef.current?.abort()
  }, [similarView])
  const [similarSelectedGroupIds, setSimilarSelectedGroupIds] = useState<Set<string>>(new Set())
  const [similarToast, setSimilarToast] = useState<SimilarToast | null>(null)
  const similarAddPendingRef = useRef(false)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const groupDockRef = useRef<HTMLDivElement | null>(null)
  // openReport 在下面卷子读好以后才有；查词浮条先拿这个引用。
  const reportOpenerRef = useRef<((groupId: string, trigger: HTMLElement | null, quote?: string) => void) | null>(null)
  // 词汇报告（BUB-634）：第一次出词卡或打开「标出超纲词」时才取；没登录、还没核就当没有；
  // 断网、服务器忙要说出来，并把开关退回去，免得打着勾却没有颜色。
  const [vocabReport, setVocabReport] = useState<{ key: string; data: PaperVocabReport | null } | null>(null)
  const [vocabReportFailed, setVocabReportFailed] = useState('')
  const [vocabMarksOn, setVocabMarksOn] = useState(false)
  const vocabReportKey = `${paperId}|${version ?? ''}`
  const vocabReportAskedRef = useRef('')
  const askVocabReport = useCallback(() => {
    if (reviewRevision || vocabReportAskedRef.current === vocabReportKey) return
    vocabReportAskedRef.current = vocabReportKey
    setVocabReportFailed('')
    // 换了卷以后才到的旧回包不要，不然会盖掉现在这份。
    const current = () => vocabReportAskedRef.current === vocabReportKey
    fetchPaperVocabReport(paperId, version ?? null).then(data => {
      if (current()) setVocabReport({ key: vocabReportKey, data })
    }).catch(() => {
      if (!current()) return
      vocabReportAskedRef.current = ''
      setVocabReportFailed(vocabReportKey)
      setVocabMarksOn(false)
    })
  }, [paperId, reviewRevision, version, vocabReportKey])
  const currentVocabReport = vocabReport?.key === vocabReportKey ? vocabReport.data : undefined
  // 开着开关换到另一份卷：接着取那一份。
  useEffect(() => { if (vocabMarksOn) askVocabReport() }, [askVocabReport, vocabMarksOn])
  const paperSelection = usePaperSelectionTranslation({
    vocabReport: currentVocabReport,
    vocabMarksOn,
    onLookup: askVocabReport,
    paperId,
    consumption: canonicalConsumption,
    hostRef: scrollerRef,
    onReport: reviewRevision ? undefined
      : ({ groupId, quote, trigger }) => reportOpenerRef.current?.(groupId, trigger, quote),
  })
  const dictionaryOpen = Boolean(paperSelection.dictionaryPanel)
  // 讲评栏和纸同步（全站过渡二期 BUB-500，方案 R5「一起动的同时动」，只在 ≥1440 停靠讲评的电脑上）：
  // 开：面板先按「还没来」的样子挂上（data-lecture-motion='before'，在右边 184px、透明），同一拍再换成 'shown'，
  // 纸的让位（.paper-browse-shell--lecture-open）也在这一拍，两个过渡同一帧起步、同曲线、同时长（大位移档 --motion-travel-large）。
  // 合：纸和面板一起回去（-exit，快一档），面板留到走完再卸（inert），卸之前画的是合上那一刻的内容。
  // 题组操作条开时 120ms 淡出，合时走到最后 120ms 再淡回来。减少动态效果、窄屏抽屉、手机面板都不演。
  const lectureMotionEnabled = (): boolean => typeof window !== 'undefined'
    && window.matchMedia(`(min-width: ${DOCKED_LECTURE_MIN_WIDTH}px)`).matches && !prefersReducedMotion()
  const [lectureShown, setLectureShown] = useState(lectureOpen)
  const [lectureLeaving, setLectureLeaving] = useState(false)
  const [seenLectureOpen, setSeenLectureOpen] = useState(lectureOpen)
  const [groupDockFading, setGroupDockFading] = useState(false)
  // 手机（<900，讲评在底部停靠面板里，全站过渡三期 BUB-505）：面板升起的同一帧题组条起步 120ms 淡出；
  // 面板收起（卸掉）后题组条 120ms 淡回来。只是淡入淡出，减少动态效果时也演。
  const [groupDockReturning, setGroupDockReturning] = useState(false)
  if (seenLectureOpen !== lectureOpen) {
    setSeenLectureOpen(lectureOpen)
    const animate = lectureMotionEnabled()
    const sheet = typeof window !== 'undefined' && !window.matchMedia(`(min-width: ${LECTURE_SHEET_MAX_WIDTH}px)`).matches
    if (lectureOpen) {
      // 合到一半又开：从现在的位置直接走回去，不再从「还没来」起。
      if (lectureLeaving || !animate) setLectureShown(true)
      setLectureLeaving(false)
      setGroupDockFading(animate || sheet)
      setGroupDockReturning(false)
    } else {
      setLectureShown(false)
      setLectureLeaving(animate)
      setGroupDockFading(false)
      setGroupDockReturning(sheet)
    }
  }
  const lecturePanelCacheRef = useRef<ReactNode>(null)
  useLayoutEffect(() => {
    if (!lectureOpen || lectureShown) return
    // 先让浏览器按「还没来」算一次面板的样式，再换成 'shown'，过渡才有起点；纸在同一拍让位。
    // 量完样式再改状态，必须在 layout effect 里同一拍做（放到下一帧会晚 16ms，过了「100ms 内有回应」）。
    if (rightPanelRef.current) void getComputedStyle(rightPanelRef.current).translate
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLectureShown(true)
  }, [lectureOpen, lectureShown])
  useEffect(() => {
    if (!lectureLeaving) return
    // 等面板退场的过渡演完再卸（跟着过渡走，不按定时器：动画被放慢或页面在后台时也对得上）。没有过渡就直接卸。
    let current = true
    const transitions = rightPanelRef.current?.getAnimations() ?? []
    if (transitions.length === 0) setLectureLeaving(false)
    else void Promise.all(transitions.map((transition) => transition.finished)).then(
      () => { if (current) setLectureLeaving(false) },
      // 过渡被取消（退场中缩窄窗口、换成词典面板）也要卸，不然 inert 的旧栏一直挂着（审查 Nit）。
      () => { if (current) setLectureLeaving(false) },
    )
    return () => { current = false }
  }, [lectureLeaving])
  useLayoutEffect(() => {
    const dock = groupDockRef.current
    if (!dock) {
      // 讲评打开时题组条还没挂上（卷面还在载）：没有可淡出的，直接算淡完，不然它挂上以后一直压在讲评面板上。
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setGroupDockFading(false)
      return
    }
    // 连点开合：新的一段从现在看得见的透明度接着走，不先跳回 1 或 0 再演（不闪）。取消前先读。
    const previous = dock.getAnimations().filter((animation) => animation.id === 'pb-lecture-dock')
    const from = previous.length > 0 ? Number.parseFloat(getComputedStyle(dock).opacity) : Number.NaN
    for (const animation of previous) animation.cancel()
    const fade = readMotionRole('--motion-dismiss')
    if (!fade) return
    if (groupDockFading) {
      // 手机上淡出的同时讲评面板从底边升起（升起时 z-index 19）：淡出这段把题组条压到 18，垫在面板后面，不盖住升上来的面板。
      const start = Number.isFinite(from) ? from : 1
      const animation = dock.animate([{ opacity: start, zIndex: 18 }, { opacity: 0, zIndex: 18 }], { duration: fade.duration, easing: fade.easing, fill: 'forwards', id: 'pb-lecture-dock' })
      animation.addEventListener('finish', () => setGroupDockFading(false), { once: true })
    } else if (groupDockReturning) {
      // 淡回来这段同样垫到 18：讲评面板正沉下去（替身 z 19），让它沉过去把题组条让出来，不叠在面板上。
      const start = Number.isFinite(from) ? from : 0
      const animation = dock.animate([{ opacity: start, zIndex: 18 }, { opacity: 1, zIndex: 18 }], { duration: fade.duration, easing: fade.easing, id: 'pb-lecture-dock' })
      animation.addEventListener('finish', () => setGroupDockReturning(false), { once: true })
    } else if (lectureLeaving && shellRef.current) {
      const exit = readMotionRole('--motion-travel-large-exit', shellRef.current)
      if (exit) dock.animate([{ opacity: 0 }, { opacity: 1 }], { duration: fade.duration, delay: Math.max(0, exit.duration - fade.duration), easing: fade.easing, fill: 'backwards', id: 'pb-lecture-dock' })
    }
  }, [groupDockFading, groupDockReturning, lectureLeaving])
  const pickingGroups = !reviewRevision && !lectureOpen && !dictionaryOpen
  const [projectorViewport, setProjectorViewport] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(`(min-width: ${PROJECTOR_MIN_WIDTH}px)`).matches,
  )
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${PROJECTOR_MIN_WIDTH}px)`)
    const sync = (): void => setProjectorViewport(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  const projectorActive = projector && lectureOpen && projectorViewport
  // 窄屏（<900，手机和竖着的小平板）讲评栏改放共享底部停靠面板（DockedSheet）：原来是 92vw 宽的抽屉，
  // 没选题时一整屏「选一道题看讲评」盖住卷面，点不到题（走查线程 12-10 线上自测报的）。
  // 没选题时停在收起档，只露一行提示；选了题自动拉到半屏，上半屏仍是卷面。
  const [lectureSheetViewport, setLectureSheetViewport] = useState(
    () => typeof window !== 'undefined' && !window.matchMedia(`(min-width: ${LECTURE_SHEET_MAX_WIDTH}px)`).matches,
  )
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${LECTURE_SHEET_MAX_WIDTH}px)`)
    const sync = (): void => setLectureSheetViewport(!mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  const lectureSheet = lectureOpen && lectureSheetViewport
  const [lectureSheetSnap, setLectureSheetSnap] = useState<DockedSheetSnap>('peek')
  const lectureSheetPanelRef = useRef<HTMLElement | null>(null)
  const lectureSheetSelectionKey = lectureSelection ? `${lectureSelection.groupId}|${lectureSelection.questionId ?? ''}` : ''
  const [lectureSheetSeenKey, setLectureSheetSeenKey] = useState('')
  if (lectureSheetSelectionKey !== lectureSheetSeenKey) {
    // 换了题：收着就拉到半屏（render 里比对上一次的题，照 React 文档「根据 props 调整 state」的写法，不用 effect）。
    setLectureSheetSeenKey(lectureSheetSelectionKey)
    if (lectureSheetSelectionKey && lectureSheetSnap === 'peek') setLectureSheetSnap('half')
  }
  /** 投屏时这道题的答案还藏着吗（写作没有单一答案，不藏）。 */
  const answerHidden = (questionId: string | null | undefined): boolean => {
    if (!projectorActive || !questionId) return false
    if (revealedAnswerIds.has(questionId)) return false
    const groupId = asset?.content.questions[questionId]?.groupId
    return asset?.content.groups[groupId ?? '']?.groupType !== 'writing'
  }
  function setAnswerRevealed(questionId: string, revealed: boolean): void {
    setRevealedAnswerIds((previous) => {
      if (previous.has(questionId) === revealed) return previous
      const next = new Set(previous)
      if (revealed) next.add(questionId)
      else next.delete(questionId)
      return next
    })
  }
  // 面板拉到半屏 / 全屏时顶栏第二行收起（.paper-browse-page--lecture-sheet-raised），卷面跟着上移一截；落回一行时又下移。
  // 原来这一截是一帧跳过去的（iPhone 13 上 128px）。全站过渡三期 BUB-505：
  // - 卷面和面板换档同一帧起步、同曲线同时长（--motion-reveal-drawer）走过去——量出类名换前换后卷面的位置差，先倒着挪回原处，再放它走到新位置；
  // - 顶栏第二行（和审核行）不一帧消失 / 出现：收起时原处留一个看得见、点不到的副本 120ms 淡出（真的那行已经不占位），回来时真的那行 120ms 淡入；
  // - 点的那道题要露在面板上面：拉起后题干会被面板压住（或在顶栏下面），就把卷面多滚这么一段，并进同一次走位。
  const lectureSheetRaised = lectureSheet && lectureSheetSnap !== 'peek'
  const seenLectureSheetRaisedRef = useRef(lectureSheetRaised)
  useLayoutEffect(() => {
    if (seenLectureSheetRaisedRef.current === lectureSheetRaised) return
    seenLectureSheetRaisedRef.current = lectureSheetRaised
    const page = pageRef.current
    const shell = shellRef.current
    if (!page || !shell || typeof shell.animate !== 'function') return
    const reduced = prefersReducedMotion()
    const travel = readMotionRole('--motion-reveal-drawer', shell)
    const fadeOut = readMotionRole('--motion-dismiss', shell)
    const fadeIn = readMotionRole('--motion-reveal', shell)
    const chromeSelector = ':scope > .topbar .topbar-actions:not(.pb-chrome-ghost), :scope > .paper-review-controls:not(.pb-chrome-ghost)'
    // 上一次的淡出副本还在：拿掉；真的那行上一段淡入：停掉（下面重新起）。
    page.querySelectorAll('.pb-chrome-ghost').forEach((ghost) => ghost.remove())
    page.querySelectorAll<HTMLElement>(chromeSelector).forEach((row) => row.getAnimations()
      .filter((animation) => animation.id === 'pb-lecture-chrome').forEach((animation) => animation.cancel()))
    // 挪的是卷面容器里的东西，不挪容器本身：底部面板挂在容器里，容器一带 translate 就成了固定定位的参照，面板会跟着飞走。
    const movers = [...shell.children].filter((child): child is HTMLElement => child instanceof HTMLElement
      && !child.classList.contains('eqb-docked-sheet') && getComputedStyle(child).position !== 'fixed')
    // 上一段还没走完又换档：从现在看得见的位置接着走（取消前先读出还差的那段）。
    const running = movers.flatMap((child) => child.getAnimations().filter((animation) => animation.id === 'pb-lecture-sheet-raise'))
    const moving = movers.find((child) => child.getAnimations().some((animation) => animation.id === 'pb-lecture-sheet-raise'))
    const carried = moving ? Number.parseFloat(getComputedStyle(moving).translate.split(/\s+/)[1] ?? '0') || 0 : 0
    for (const animation of running) animation.cancel()
    const raisedClass = 'paper-browse-page--lecture-sheet-raised'
    const after = shell.getBoundingClientRect().top
    page.classList.toggle(raisedClass, !lectureSheetRaised)
    const before = shell.getBoundingClientRect().top
    const leaving = lectureSheetRaised
      ? [...page.querySelectorAll<HTMLElement>(chromeSelector)].map((row) => ({ row, rect: row.getBoundingClientRect(), display: getComputedStyle(row).display }))
        .filter(({ rect, display }) => display !== 'none' && rect.height > 0)
      : []
    page.classList.toggle(raisedClass, lectureSheetRaised)
    const extra = lectureSheetRaised ? revealLectureQuestion(page, shell, lectureSheetSnap) : 0
    const delta = before - after + carried + extra
    if (!reduced && travel && Math.abs(delta) >= 1) {
      for (const child of movers) {
        child.animate([{ translate: `0 ${delta}px` }, { translate: '0 0' }], { duration: travel.duration, easing: travel.easing, id: 'pb-lecture-sheet-raise' })
      }
    }
    if (lectureSheetRaised && fadeOut) {
      // 卷面的字这时已经铺到让出来的这一条里，不挡住就会一帧盖掉副本（12-23 演示站逐帧看出）：先垫一块页面底色，和副本一起淡出，把卷面露出来。
      if (leaving.length > 0) {
        const top = Math.min(...leaving.map(({ rect }) => rect.top))
        const plate = document.createElement('div')
        plate.className = 'pb-chrome-ghost'
        plate.setAttribute('aria-hidden', 'true')
        Object.assign(plate.style, { position: 'fixed', left: '0', right: '0', top: `${top}px`, height: `${Math.max(0, before - top)}px`,
          zIndex: '1', pointerEvents: 'none', background: getComputedStyle(document.body).backgroundColor })
        shell.before(plate)
        const animation = plate.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fadeOut.duration, easing: fadeOut.easing, fill: 'forwards', id: 'pb-lecture-chrome' })
        animation.addEventListener('finish', () => plate.remove(), { once: true })
      }
      for (const { row, rect, display } of leaving) {
        // 副本插在原处旁边（还吃得到整卷页给这一行的样式），固定在它刚才的位置上，不占位、点不到、读屏不读。
        const ghost = row.cloneNode(true) as HTMLElement
        ghost.classList.add('pb-chrome-ghost')
        ghost.setAttribute('aria-hidden', 'true')
        ghost.inert = true
        for (const el of [ghost, ...ghost.querySelectorAll<HTMLElement>('[id], [name]')]) { el.removeAttribute('id'); el.removeAttribute('name') }
        Object.assign(ghost.style, { display, position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`,
          height: `${rect.height}px`, margin: '0', boxSizing: 'border-box', pointerEvents: 'none', zIndex: '2' })
        row.after(ghost)
        // 祖先上有 transform / backdrop-filter 时 fixed 不是相对窗口：量一次，差多少补多少。
        const placed = ghost.getBoundingClientRect()
        if (Math.abs(placed.left - rect.left) > 0.5 || Math.abs(placed.top - rect.top) > 0.5) {
          ghost.style.left = `${2 * rect.left - placed.left}px`
          ghost.style.top = `${2 * rect.top - placed.top}px`
        }
        const animation = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fadeOut.duration, easing: fadeOut.easing, fill: 'forwards', id: 'pb-lecture-chrome' })
        animation.addEventListener('finish', () => ghost.remove(), { once: true })
      }
    } else if (!lectureSheetRaised && fadeIn) {
      for (const row of page.querySelectorAll<HTMLElement>(chromeSelector)) {
        row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: fadeIn.duration, easing: fadeIn.easing, id: 'pb-lecture-chrome' })
      }
    }
  }, [lectureSheetRaised, lectureSheetSnap])
  // 阅读小卡（BUB-647）：正文里的标记和点开的卡。讲评没开、投屏里答案没显，都不露题目那句。
  const readingCards = useReadingCards({
    paperId,
    source: paperSelection.source,
    hostRef: scrollerRef,
    enabled: !reviewRevision,
    wordCardOpen: paperSelection.cardOpen,
    projector: projectorActive,
    questionIdOf: (groupId, questionNo) => asset?.content.groups[groupId]?.questionIds
      .find(id => asset.content.questions[id]?.questionNo === questionNo) ?? null,
    answerState: questionId => (!lectureOpen ? 'closed' : answerHidden(questionId) ? 'hidden' : 'shown'),
    onOpenLecture: (groupId, questionId) => {
      setLectureOpen(true)
      setActiveAnchor(groupId)
      selectLectureQuestion(groupId, questionId)
    },
    onOpen: paperSelection.closeDictionaryPanel,
  })
  // CR D-MF1：活跃沉降巡检的退场把手——scrollToAnchor 重入时先退旧循环
  // 再起新的（桌面端连点 rail 项不触发 wheel/touch/keydown，若无此把手
  // 两个循环并存互抢滚动打 ping-pong）。
  const scrollSettleCancelRef = useRef<(() => void) | null>(null)
  const focusAppliedRef = useRef(false)
  // An entry question is consumed once per target, including dismissal or invalid input.
  const lectureTargetRef = useRef(productTargetKey)
  const [deepLinkQuestionHandled, setDeepLinkQuestionHandled] = useState(false)
  // similar=1 waits for the entry question to become the live selection.
  const similarDeepLinkAppliedRef = useRef(false)
  const lectureToggleRef = useRef<HTMLButtonElement | null>(null)
  const [paperScreenZoom, setPaperScreenZoom] = useState(1)
  // BUB-522：深链定位要等第一次量完倍数再滚。原来在倍数 1 时就滚，倍数改成 1.35 后纸整体变长，
  // 落点会停在目标上面一大截（1.05 时只差 5%，看不出来）。
  const [paperZoomMeasured, setPaperZoomMeasured] = useState(false)
  // 程序化滚动（rail 点击/深链/证据滚动）沉降期标记——钢琴键高亮仍跟
  // scrollspy，这段窗口避免中间锚点把 activeAnchor 闪乱。
  const isProgrammaticScrollRef = useRef(false)
  const programmaticScrollTimeoutRef = useRef<number | null>(null)
  // 刀 2 修复轮 ③: 阅读跨栏证据动线的容器/左栏/右栏 refs —— shellRef 是
  // `.paper-browse-shell`（已是 position:relative，卷面+讲评栏共同的祖先，
  // 镜像 harness 的 shellRef/leftScrollerRef/rightPanelRef 三件套）。
  // scrollerRef 复用现有的卷面容器（同 harness 的 leftScrollerRef）。
  const shellRef = useRef<HTMLDivElement | null>(null)
  // 等待第四轮（2026-11-15）：卷面第一次挂上时，纸上的块（卷头、各组）从上到下依次淡入。
  // 只演第一次（once）：换卷、开关讲评、展开都不演。
  useRowReveal(shellRef, '.paper-browse-zoom > *', !loading && asset !== null, { once: true })
  const pageRef = useRef<HTMLDivElement | null>(null)
  usePhoneChromeAutoHide(pageRef, shellRef, !loading && asset !== null && !embeddedReview)
  const rightPanelRef = useRef<HTMLElement | null>(null)
  const [paperPositionVersion, setPaperPositionVersion] = useState(0)
  const railNavRef = useRef<HTMLElement | null>(null)
  const railPanelRef = useRef<HTMLDivElement | null>(null)
  const [railVerticallyCentered, setRailVerticallyCentered] = useState(true)
  // BUB-522：≥1440（非投屏）目录收成左边一个「目录」键，点开弹出同一份目录。
  const [tocOpen, setTocOpen] = useState(false)
  const tocTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [viewportDocked, setViewportDocked] = useState(
    () => typeof window !== 'undefined'
      && window.matchMedia(`(min-width: ${DOCKED_LECTURE_MIN_WIDTH}px)`).matches,
  )
  const [railClickedAnchor, setRailClickedAnchor] = useState<string | null>(null)
  const previousRailPlateAnchorRef = useRef<string | null>(null)
  const [railActivePlate, setRailActivePlate] = useState<{
    top: number
    left: number
    width: number
    height: number
    motion: 'none' | 'adjacent' | 'relocate'
    revision: number
  } | null>(null)
  // similar-rail (E2): 提示的停留计时 2026-11-15 起在共用 Toast 里（SimilarQuestionsRailView），这里原来的计时 ref 删了。

  // 标记程序化滚动即将发生，给钢琴键 scrollspy 一段沉降窗口。
  function suppressScrollspyClear(durationMs = 700): void {
    isProgrammaticScrollRef.current = true
    if (programmaticScrollTimeoutRef.current != null) {
      window.clearTimeout(programmaticScrollTimeoutRef.current)
    }
    programmaticScrollTimeoutRef.current = window.setTimeout(() => {
      isProgrammaticScrollRef.current = false
      programmaticScrollTimeoutRef.current = null
    }, durationMs)
  }

  useEffect(() => {
    return (): void => {
      if (programmaticScrollTimeoutRef.current != null) {
        window.clearTimeout(programmaticScrollTimeoutRef.current)
      }
    }
  }, [])

  // CR should-fix（同 my-space 先例）：讲评栏开着时文档级 Esc 关闭并还焦
  // 到把手，补齐窄屏抽屉的模态语义。
  useEffect(() => {
    // 小卡开着时这一下 Esc 先关小卡。
    if (!lectureOpen || dictionaryOpen || readingCards.cardOpen) return
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // 投屏时 Esc 先退投屏、讲评留着；再按一次才关讲评。
      if (projectorActive) {
        setProjector(false)
        return
      }
      closeLecturePanel()
      lectureToggleRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return (): void => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [lectureOpen, dictionaryOpen, projectorActive, readingCards.cardOpen])

  useEffect(() => {
    if (lectureTargetRef.current === productTargetKey) return
    lectureTargetRef.current = productTargetKey
    setDeepLinkQuestionHandled(false)
    similarDeepLinkAppliedRef.current = false
    setLectureOpen(lecture === true)
    setSimilarView('analysis')
  }, [productTargetKey, lecture])

  useEffect(() => {
    const controller = new AbortController()
    const signal = authLease ? AbortSignal.any([controller.signal, authLease.generation]) : controller.signal
    let bootClaim: ReturnType<typeof claimPaperBrowseBoot> = null
    let sheetBootClaim: ReturnType<typeof claimPaperSheetBoot> = null
    focusAppliedRef.current = false
    setRailClickedAnchor(null)
    setLoading(true)
    setError(null)
    setErrorReason('')
    setAnalysisLoadError('')
    setLecturePaperFontError('')
    setLectureRailFontError('')
    setAsset(null)
    setAssetBase(null)
    setUnofficialEssays({})
    setCanonicalConsumption(null)
    setOpenProducts(null)
    activeAudioRef.current?.pause()
    activeAudioRef.current = null
    setActivePlayerId(null)
    setPlayingSegment(null)
    setFollowPlayback(true)
    setGroupModels({})
    setLectureAnalysisByGroupId({})
    setLectureAnalysisFetched(false)
    setLectureAnalysisLoading(false)
    setLectureSelection(null)
    setReadingWholeGroupId(null)
    setOpenSevenChoiceQuestionIds([])

    async function load(allowPrefetch = true): Promise<void> {
      let claim: ReturnType<PaperBrowsePrefetch['claim']> = null
      try {
        await Promise.resolve()
        if (signal.aborted) return
        if (invalidTarget) throw new ApiError(400, 'The paper target is invalid', 'PAPER_BROWSE_TARGET_INVALID')
        if (!authLease) throw new ApiError(403, 'No confirmed Paper Browse session')
        preloadPaperFonts()
        if (sheet) {
          // BUB-325: read only the drafted groups of each source paper (one
          // slice per paper), build their models, then lay the draft's groups
          // out in draft order.
          const groupsByPaper = paperSheetGroupsByPaper(sheet.items)
          const paperIds = [...groupsByPaper.keys()]
          const urls = paperIds.map(id => paperSliceUrl(id, groupsByPaper.get(id)!))
          // The slices main.tsx started with the page, when they match this sheet and lease.
          sheetBootClaim = authLease.user?.accountKind === 'import_agent' ? null : claimPaperSheetBoot(urls, authLease)
          const opened = await Promise.allSettled(paperIds.map((id, index) => {
            const bootResponse = sheetBootClaim?.responses.get(urls[index])
            return loadPaperSlice(id, groupsByPaper.get(id)!, authLease, signal, bootResponse)
          }))
          if (signal.aborted) return
          sheetBootClaim?.finish()
          // DP2-SPEC-3: number the draft 1..N before any model is built, so
          // every family shows the draft numbers (numberPaperSheet).
          const slices = new Map(opened.flatMap((result, index) => result.status === 'fulfilled'
            ? [[paperIds[index], { consumption: result.value.canonicalConsumption, asset: result.value.sourceAsset }] as const] : []))
          const numbering = numberPaperSheet(sheet.items, slices)
          const sources = new Map<string, PaperSheetSource>()
          const unavailable = new Map<string, string>()
          opened.forEach((result, index) => {
            if (result.status === 'fulfilled') {
              const consumption = numbering.consumptions.get(paperIds[index])!
              try {
                sources.set(paperIds[index], { ...buildPaperSheetModels({ ...result.value, canonicalConsumption: consumption },
                  projectPaperSliceAsset), consumption })
              } catch (error) {
                console.error('Draft sheet source failed:', paperIds[index], error)
                unavailable.set(paperIds[index], errorText(error, { subject: '来源卷' }))
              }
            } else unavailable.set(paperIds[index], errorText(result.reason, { subject: '来源卷' }))
          })
          const composed = composePaperSheet({ title: sheet.title, items: sheet.items, sources, unavailable,
            numberById: numbering.numberById })
          if (numbering.numbersUncertainAfter) {
            const entry = composed.models[numbering.numbersUncertainAfter]
            if (entry?.kind === 'error') composed.models[numbering.numbersUncertainAfter] = { ...entry,
              message: `${entry.message}；这组的题数不知道，后面的题号可能和打印版对不上` }
          }
          ;(window as unknown as { __paperSheet?: unknown }).__paperSheet = {
            missing: composed.missing, sources: paperIds.length, numbersUncertainAfter: numbering.numbersUncertainAfter,
            bytes: opened.map(result => result.status === 'fulfilled' ? result.value.byteLength : 0) }
          await ensurePaperFontRuns(paperBrowseFontRuns(composed.asset, composed.consumption, composed.models, sevenChoicesBankHeading))
          if (signal.aborted) return
          const firstOpen = opened.find(result => result.status === 'fulfilled')
          setAsset(composed.asset)
          setAssetBase(firstOpen?.status === 'fulfilled' ? firstOpen.value.resolvedBase : null)
          setCanonicalConsumption(composed.consumption)
          setSheetConsumptionByGroup(new Map(sheet.items.flatMap(item => {
            const source = sources.get(item.sourcePaperId)
            return source ? [[item.groupId, source.consumption] as const] : []
          })))
          setGroupModels(composed.models)
          setSettledTargetKey(productTargetKey)
          setError(null)
          setErrorReason('')
          setLoading(false)
          return
        }
        const target = { paperId, version: version ?? null, reviewRevision: reviewRevision ?? null }
        const isAgent = authLease.user?.accountKind === 'import_agent'
        if (isAgent && version) throw new ApiError(403, 'The import agent cannot open a historical publication here')
        bootClaim = isAgent ? null : claimPaperBrowseBoot(target, authLease)
        if (allowPrefetch && !isAgent && !bootClaim) claim = claimListPrefetch?.(target, authLease, signal) ?? null
        let open: Awaited<ReturnType<typeof loadPaperBrowseOpen>> | null = null
        if (claim) {
          try {
            open = await claim.result
            claim.signal.throwIfAborted()
          } catch {
            claim.release()
            claim = null
            open = null
          }
        }
        if (signal.aborted) return
        const draftRead = claim?.draftRead ?? bootClaim?.draftRead ?? (draftReadClock && capturePaperBrowseDraftRead(draftReadClock))
        if (!open && !isAgent) open = await loadPaperBrowseOpen(target, authLease, signal, bootClaim?.response)
        const loaded = open ?? await loadAgentPaperBrowseScreen(paperId, reviewRevision, signal)
        if (signal.aborted) return
        bootClaim?.finish()
        if (!claim && open && draftRead) onOpenData?.(open.readyUrl, open.openData, draftRead)
        const { sourceAsset, canonicalConsumption, resolvedBase, loadedFigures, readingAnalysis,
          sevenChoicesAnalysis, readyUrl } = loaded
        const { loadedAsset, models } = buildPaperSheetModels({ sourceAsset, canonicalConsumption, resolvedBase,
          loadedFigures, readingAnalysis, sevenChoicesAnalysis })

        if (signal.aborted) return
        await ensurePaperFontRuns(paperBrowseFontRuns(
          loadedAsset, canonicalConsumption, models, sevenChoicesBankHeading,
        ), fonts => {
          if (!('__bench' in window)) return
          const authDependencies = open?.usedBootResponse ? ['/api/auth/me'] : []
          tracePaperOpen('ready-dependencies', { after: [...authDependencies, readyUrl, ...fonts.map(font => font.path)] })
        }, ({ path }) => {
          tracePaperOpen('request', { url: path, after: ['/api/auth/me', readyUrl], afterBootstrap: true })
        })
        if (signal.aborted) return
        claim?.signal.throwIfAborted()
        if (claim && open && draftRead) onOpenData?.(open.readyUrl, open.openData, draftRead)
        setAsset(loadedAsset)
        setAssetBase(resolvedBase)
        setCanonicalConsumption(canonicalConsumption)
        setSheetConsumptionByGroup(null)
        if (open) setOpenProducts({ key: productTargetKey, pdfInventory: open.pdfInventory, productReview: open.productReview })
        setGroupModels(models)
        setSettledTargetKey(productTargetKey)
        setLoading(false)
      } catch (e) {
        if (signal.aborted) return
        if (claim?.signal.aborted) return load(false)
        bootClaim?.finish()
        if (authLease) notePaperOpenFailure?.(authLease, paperId, e)
        if (e instanceof ApiError && (e.status === 401 || e.code === 'PAPER_BROWSE_SCOPE_MISMATCH')) recheckSession()
        // 出错行不登代码异常（UI 体检 2026-11-16 第 2 条）：有意拒绝的中文原因（卷面和消费计划对不上等）照登，
        // 接口报错（卷不在了、暂时没连上）由 errorCopy 换成中文；代码自己摔的（TypeError 之类）不给老师看，原文留在控制台。
        // 断网时卷面文件那几次 fetch 抛的也是 TypeError（Failed to fetch），先认出来，别说成数据格式变了。
        const crashed = !isBrowserNetworkFailure(e)
          && (e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError || e instanceof SyntaxError)
        console.error('PaperBrowse load failed:', e)
        const copy = errorCopy(e, { subject: '这份卷' })
        setError(crashed ? '卷面文件没读出来，可能是这份卷的数据格式变了' : copy.text)
        // 只记错误码和服务器的短原因（前端有意拒绝时是那句原因），不记整段异常和代码崩溃原文。
        setErrorState(crashed ? { kind: 'rejected', retryable: false } : copy)
        setErrorReason(e instanceof ApiError ? [e.code, e.serverMessage].filter(Boolean).join(' ')
          : crashed || !(e instanceof Error) ? '' : e.message)
        setSettledTargetKey(productTargetKey)
        setLoading(false)
      } finally {
        claim?.release()
      }
    }

    void load()
    return (): void => {
      bootClaim?.release()
      sheetBootClaim?.release()
      controller.abort()
      similarAbortRef.current?.abort()
    }
  }, [paperId, version, invalidTarget, reviewRevision, authLease, draftReadClock, claimListPrefetch, notePaperOpenFailure, onOpenData, productTargetKey, sheetKey])

  useLayoutEffect(() => {
    if (!embeddedReview || !onEmbeddedScreenReady || loading || error || !asset || !canonicalConsumption) return
    onEmbeddedScreenReady(true)
    return () => onEmbeddedScreenReady(false)
  }, [embeddedReview, onEmbeddedScreenReady, loading, error, asset, canonicalConsumption, groupModels])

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
          ? // ?sentences=4：服务端读出时合印刷折行（BUB-478）、去掉印着的题号（BUB-638、BUB-665），换个地址避开旧的一年缓存。
          fetchLectureFile<ListeningAnalysisV1>(`${assetBase}/analyses/listening-analysis-v1.json?sentences=4`)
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
      if (!cancelled) setLectureAnalysisLoading(false)
    })
    return (): void => {
      cancelled = true
      setLectureAnalysisLoading(false)
    }
  }, [lectureOpen, lectureAnalysisFetched, asset, assetBase, canonicalConsumption, groupModels])

  // A product error can insert a notice above the Screen. Report when
  // that already-started layout change is settled, without delaying Screen.
  const hasPendingProductLayout = !embeddedReview && !reviewRevision && pdfProductsPending
  useEffect(() => {
    onReturnContentReady?.(loading || hasPendingProductLayout ? 'pending' : error || !asset ? 'unavailable' : 'ready')
  }, [asset, error, hasPendingProductLayout, loading, onReturnContentReady])

  // Scroll to the requested group once the page has finished loading.
  // 刀 3: focus target falls back to the group derived from `questionId`
  // when `focusGroupId` isn't given (e.g. an old-form href that only carried
  // groupId gets the group either way; this covers the case where only
  // questionId is present).
  useEffect(() => {
    if (focusAppliedRef.current || suppressInitialFocusScroll) return
    if (loading || !asset || !paperZoomMeasured) return
    const targetGroupId = focusGroupId || (questionId ? asset.content.questions[questionId]?.groupId ?? null : null)
    if (!targetGroupId) return
    const scroller = scrollerRef.current
    if (!scroller) return
    const target = scroller.querySelector<HTMLElement>(
      `[data-paper-browse-anchor="${cssAttr(targetGroupId)}"]`,
    )
    if (!target) return
    const paragraph = focusParagraphId && target.querySelector<HTMLElement>(
      `[data-paper-paragraph-id="${cssAttr(focusParagraphId)}"],[data-canonical-block-id="${cssAttr(focusParagraphId)}"]`,
    )
    focusAppliedRef.current = true
    suppressScrollspyClear()
    // A group explicitly opened from detail owns the dock until the user scrolls.
    if (pickingGroups) setRailClickedAnchor(targetGroupId)
    const destination = paragraph || target
    destination.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'auto' })
  }, [focusGroupId, focusParagraphId, questionId, loading, asset, pickingGroups, suppressInitialFocusScroll, paperZoomMeasured])

  // 讲评深链的预选和 URL 写回共用同一就绪条件。解析未到时保留入口，
  // 选中后由下一次提交的 lectureSelection 接管 URL。
  useEffect(() => {
    if (loading || settledTargetKey !== productTargetKey) return
    if (lectureOpen && questionId && !deepLinkQuestionHandled) {
      const question = asset?.content.questions[questionId]
      const groupId = focusGroupId || question?.groupId
      const group = groupId ? asset?.content.groups[groupId] : undefined
      if (groupId && question?.groupId === groupId && group?.questionIds.includes(questionId)) {
        if (group.groupType !== 'listening' && !lectureAnalysisFetched && !analysisLoadError) return
        suppressScrollspyClear()
        selectLectureQuestion(groupId, questionId)
        return
      }
      setDeepLinkQuestionHandled(true)
    }
    if (embeddedReview) return
    if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') {
      return
    }
    try {
      const url = new URL(window.location.href)
      if (!lectureOpen) {
        if (!url.searchParams.has('lecture') && !url.searchParams.has('projector')) return
        url.searchParams.delete('lecture')
        url.searchParams.delete('questionId')
        url.searchParams.delete('similar')
        url.searchParams.delete('projector')
      } else {
        url.searchParams.set('lecture', '1')
        if (projector) url.searchParams.set('projector', '1')
        else url.searchParams.delete('projector')
        if (lectureSelection) {
          url.searchParams.set('focusGroupId', lectureSelection.groupId)
          if (lectureSelection.questionId) {
            url.searchParams.set('questionId', lectureSelection.questionId)
          } else {
            url.searchParams.delete('questionId')
          }
        } else {
          url.searchParams.delete('questionId')
        }
        // similar-entrypoints (E3): similarView === 'similar' 且有 seed 时写
        // similar=1（questionId 与 seed 对齐——换题会先把 similarView 落回
        // 'analysis'，见 selectLectureQuestion，所以对齐检查这里只是双重
        // 保险）；回到解析态/关讲评时删掉。
        if (similarView === 'similar' && similarSeed && lectureSelection?.questionId === similarSeed.questionId) {
          url.searchParams.set('similar', '1')
        } else {
          url.searchParams.delete('similar')
        }
      }
      const nextSearch = url.searchParams.toString()
      const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash || ''}`
      if (nextUrl !== `${location.pathname}${location.search}${location.hash}`) {
        window.history.replaceState(window.history.state, '', nextUrl)
      }
    } catch {
      /* URL sync is best-effort — state above is the authoritative UI change. */
    }
  }, [
    loading, settledTargetKey, productTargetKey, questionId, focusGroupId, asset, deepLinkQuestionHandled,
    lectureAnalysisFetched, analysisLoadError, embeddedReview, lectureOpen,
    lectureSelection, similarView, similarSeed, projector,
  ])

  // similar-entrypoints (E3) / similar-passages-entry (E6): 入口带态
  // `similar=1` 自动打开配相似——一次性（ref guard），且必须等上面那条
  // effect 把 lectureSelection 真正落到入口预选的题上才触发（种子快照需要
  // lectureSelection.groupId 对应的 group 才能构造，与「换题时讲评栏 body
  // 回落到解析态」的既有联动天然对齐）。走与 CTA 完全相同的路径
  // （handleSimilarCtaClick 本身），不另写一份种子构造。不支持题型 /
  // questionId 查无此题：静默降级——标记一次性已处理但不触发，讲评态照常
  // 打开，URL 的 `similar` 参数会在上面的 replaceState effect 同步时被
  // 清掉（不写 similar=1，因为 similarView 从未变成 'similar'）。
  //
  // legacy 自愈 (E6 verify ⑤): cloze/sevenChoices 的旧 `similar=1` 深链
  // （E3 时代由详情页/搜索卡生成，那两处入口已退役自身的深链生成，但已经
  // 分享/收藏出去的旧链接仍然存在）现在走 passages 模式，而不是命中服务端
  // 已下线的小题相似 400——CTA 本身已经按 groupType 分流，这里复用同一条
  // 分流，深链因此天然自愈，不需要专门判断"这是旧链接"。
  useEffect(() => {
    if (similarDeepLinkAppliedRef.current) return
    if (!similar || !lecture || !lectureOpen || !questionId) return
    if (loading || settledTargetKey !== productTargetKey || !asset) return
    const questionMeta = asset.content.questions[questionId]
    if (!questionMeta) {
      similarDeepLinkAppliedRef.current = true // 查无此题 — 静默降级
      return
    }
    const targetGroupId = focusGroupId || questionMeta.groupId
    const group = targetGroupId ? asset.content.groups[targetGroupId] : undefined
    if (!group || !SIMILAR_SUPPORTED_GROUP_TYPES.has(group.groupType)) {
      similarDeepLinkAppliedRef.current = true // 不支持题型 — 静默降级
      return
    }
    // 等选中真正落到这道题（上面的预选 effect 落地）。
    if (!lectureSelection || lectureSelection.groupId !== targetGroupId || lectureSelection.questionId !== questionId) {
      return
    }
    similarDeepLinkAppliedRef.current = true
    const deepLinkMode = SIMILAR_PASSAGES_MODE_GROUP_TYPES.has(group.groupType) ? 'passages' : 'questions'
    handleSimilarCtaClick({
      mode: deepLinkMode,
      questionId,
      groupId: targetGroupId,
      groupTitle: group.title,
      // 篇章模式种子=整个题组，不带题号（CR SW-2）
      questionNo: deepLinkMode === 'passages' ? null : questionMeta.questionNo ?? null,
      groupTypeLabel: SIMILAR_GROUP_TYPE_LABEL[group.groupType] ?? group.groupType,
      recipeSummary: SIMILAR_RECIPE_SUMMARY[group.groupType] ?? '',
    })
  }, [similar, lecture, lectureOpen, questionId, focusGroupId, loading, settledTargetKey, productTargetKey, asset, lectureSelection])

  // Block indices already consumed by a writing group's own pageModel (part/
  // section heading, prompt instruction, 注意 instruction, answerBox — the
  // full run WritingPaperPage renders around the passage) — the top-level
  // loop below must not render them a second time. The group's own block
  // index is excluded from the skip set: that one still renders via
  // renderGroupCard (the card that mounts WritingPaperPage in the first
  // place).
  const writingSkipIndices = useMemo(() => {
    const skip = new Set<number>()
    if (!asset) return skip
    for (const block of asset.content.blocks) {
      if (block.type !== 'group') continue
      if (groupModels[block.groupId]?.kind !== 'writing') continue
      const group = asset.content.groups[block.groupId]
      if (!group) continue
      const range = findWritingBlockRange(asset, group)
      if (!range) continue
      for (let i = range.startIdx; i <= range.endIdx; i += 1) {
        if (i !== range.groupIdx) skip.add(i)
      }
    }
    return skip
  }, [asset, groupModels])

  // dashed-line-unify QA round 2（owner 拍板方案A 2026-07-10，原型
  // prototype-writing-cut.html）：写作卡的选中罩上缘=提示起始线（pi-writing
  // 老语义，即 `.pi-writing-section` 下一个兄弟的顶），标题（第X部分/
  // 第X节）留在素纸上不入选区。标题区高度不定（窄屏换行、字体加载），
  // 纯 CSS 定不了这个 top（one-sheet 已知取舍的根因）——这里量出偏移写进
  // 卡上的 CSS 变量 `--pb-writing-cut-top`，`::after` 用它画上缘（见
  // paperBrowsePage.css）。ResizeObserver 盯卡的尺寸变化重量。
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const measure = () => {
      const cards = scroller.querySelectorAll<HTMLElement>('.paper-browse-group-card--writing')
      for (const card of cards) {
        const section = card.querySelector<HTMLElement>('.pi-writing-section')
        const target = section?.nextElementSibling
        if (!(target instanceof HTMLElement)) continue
        const offset = target.getBoundingClientRect().top - card.getBoundingClientRect().top
        card.style.setProperty('--pb-writing-cut-top', `${offset}px`)
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    for (const card of scroller.querySelectorAll('.paper-browse-group-card--writing')) {
      observer.observe(card)
    }
    return () => observer.disconnect()
  }, [asset, groupModels])

  // one-sheet-paper: 剪刀线判定——虚线=题组可搬走内容的起点，见
  // docs/cuts/one-sheet-paper/plan.md「剪刀线语义」。判定规则纯粹按「节下
  // 有几个题组」（不 hardcode groupType，天然覆盖阅读的 4-题组节 vs 其余
  // 单题组节）：
  //   - 节下多个题组（阅读第一节）：每个题组卡自己前面一条线——每张卡本来
  //     就精确等于该题组的剪走范围（字母+文章+题目，节标题/节指导语都是
  //     节层的独立 sibling，不在卡内），不需要合并任何东西。
  //   - 节下仅一个题组：线在节标题之后、指导语之前——若该题组紧邻的上一个
  //     block 恰好是 instruction，把这条 instruction 并入题组卡（同一个
  //     hover/剪走单元，「指导语跟题走」），题组卡自身的顶层 index 位置就
  //     不再单独渲染（改在 instruction 的 index 位置一次性连着渲染）；没有
  //     紧邻 instruction 的单题组节（目前没有这种数据，留通用兜底）则直接
  //     在题组卡自己位置前插线。
  //   - writing 题组（应用文/续写）整段排除在外：它们的节标题/指导语已经
  //     被 findWritingBlockRange 圈进 WritingPaperPage 自己的 pageModel
  //     （forbidden，paper-intelligence/**，不可改），线/hover 范围改用纯
  //     CSS 兄弟选择器在 paperBrowsePage.css 里对 .pi-writing-section 之后
  //     的内容画（见该文件注释）。
  const scissorPlan = useMemo(() => {
    const scissorGroupIndices = new Set<number>()
    const mergedGroupByInstructionIndex = new Map<number, { groupId: string; instructionText: string }>()
    const skipIndices = new Set<number>()
    // dashed-line-unify (owner 拍板 2026-07-10，原型入档 prototype.html):
    // 不变量「静息线集合 == 选中线集合」——节末题组（下一块不是可剪题组
    // 单元）的选中罩下缘在静息时必须有对应淡线，否则选中线凭空出现。
    const bottomLineGroupIndices = new Set<number>()
    // 卷末（owner 2026-09-15）：最后一个剪走单元之后再没有卷面内容，纸的
    // 下边就是它的底界——不画静息底线，选中罩也不画下缘（见 CSS
    // `--paper-end`），不变量两边同时少一条，仍然相等。
    const paperEndGroupIndices = new Set<number>()
    if (!asset) {
      return { scissorGroupIndices, mergedGroupByInstructionIndex, skipIndices, bottomLineGroupIndices, paperEndGroupIndices }
    }
    const blocks = asset.content.blocks

    const sectionGroupCounts = new Map<string, number>()
    let sectionId: string | null = null
    for (const block of blocks) {
      if (block.type === 'sectionHeading') {
        sectionId = block.sectionId
        if (!sectionGroupCounts.has(sectionId)) sectionGroupCounts.set(sectionId, 0)
      } else if (block.type === 'group' && sectionId) {
        sectionGroupCounts.set(sectionId, (sectionGroupCounts.get(sectionId) ?? 0) + 1)
      }
    }

    sectionId = null
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i]
      if (block.type === 'sectionHeading') {
        sectionId = block.sectionId
        continue
      }
      if (block.type !== 'group') continue
      const group = asset.content.groups[block.groupId]
      if (!group || group.groupType === 'writing') continue
      const count = sectionId ? sectionGroupCounts.get(sectionId) ?? 0 : 0
      if (count > 1) {
        scissorGroupIndices.add(i)
        continue
      }
      if (count === 1) {
        const prev = blocks[i - 1]
        if (prev && prev.type === 'instruction') {
          mergedGroupByInstructionIndex.set(i - 1, { groupId: block.groupId, instructionText: prev.text })
          skipIndices.add(i)
        } else {
          scissorGroupIndices.add(i)
        }
      }
    }

    // 节末判定：题组的下一块若是「instruction」（并入下一组的卡，顶线在）
    // 或「非写作 group」（其顶线即本组底界），底界有静息线可循；其余
    // （标题/分页/卷末/写作——写作的静息顶线在其内部提示起始线，不在卡的
    // 上边界）算节末，补底线。QA round 2（owner 拍板方案A 2026-07-10，
    // 原型 prototype-writing-cut.html）：写作卡的选中罩上缘随之下移到
    // 提示起始线（见 paperBrowsePage.css），标题上方的底线不再有歧义——
    // 就是上一组的底界；35cd609 的写作例外撤销。写作组自身同为剪走单元，
    // 底界一并记账（下一块按 findWritingBlockRange 圈完的 range 之后算，
    // 卡内尾随的 instruction/answerBox 不是别人的顶线）。
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i]
      if (block.type !== 'group') continue
      const group = asset.content.groups[block.groupId]
      const isWriting = group?.groupType === 'writing'
      const isCutUnit = scissorGroupIndices.has(i) || skipIndices.has(i) || isWriting
      if (!isCutUnit) continue
      let afterIdx = i + 1
      if (isWriting && group) {
        const range = findWritingBlockRange(asset, group)
        if (range) afterIdx = range.endIdx + 1
      }
      const next = blocks[afterIdx]
      const isPaperEnd = !blocks
        .slice(afterIdx)
        .some((b) => b.type === 'group' || b.type === 'sectionHeading' || b.type === 'instruction')
      if (isPaperEnd) {
        paperEndGroupIndices.add(i)
        continue
      }
      const nextHasRestingTopLine =
        next != null &&
        (next.type === 'instruction' ||
          (next.type === 'group' && asset.content.groups[next.groupId]?.groupType !== 'writing'))
      if (!nextHasRestingTopLine) bottomLineGroupIndices.add(i)
    }
    return { scissorGroupIndices, mergedGroupByInstructionIndex, skipIndices, bottomLineGroupIndices, paperEndGroupIndices }
  }, [asset])

  // rail scrollspy — highlight the topmost anchor currently visible in the
  // scroll container. Simple ordering-based arbitration (no pixel-level
  // tie-breaking): among all anchors the observer currently reports as
  // intersecting, pick the first one in document order.
  //
  // root is the browser viewport (null), not the scroller ref: the page
  // scrolls at the document level (.paper-browse-content itself has no
  // overflow/height constraint — it grows to full content height), so a
  // percentage rootMargin must be computed against the viewport, not
  // against the ~9000px-tall content element (which would make the
  // margin thousands of pixels and break the "topmost visible" signal).
  useEffect(() => {
    if (loading || !asset) return
    const scroller = scrollerRef.current
    if (!scroller) return
    const anchorEls = Array.from(
      scroller.querySelectorAll<HTMLElement>('[data-paper-browse-anchor]'),
    )
    if (anchorEls.length === 0) return
    const order = anchorEls.map((el) => el.getAttribute('data-paper-browse-anchor') || '')
    const visible = new Set<string>()
    // 刀 3 小尾巴 ②: 慢滚跨组临界处，entries 会在相邻两个 anchor 之间连续
    // 抖动几帧——去抖到 120ms 稳定窗口再提交 setActiveAnchor，activeAnchor
    // 不来回横跳。窗口足够短，不影响正常滚动下的响应感。
    let debounceTimer: number | null = null
    const updateVisibleAnchors: IntersectionObserverCallback = (entries) => {
      for (const entry of entries) {
        const anchor = (entry.target as HTMLElement).getAttribute('data-paper-browse-anchor')
        if (!anchor) continue
        if (entry.isIntersecting) visible.add(anchor)
        else visible.delete(anchor)
      }
      const current = order.find((anchor) => visible.has(anchor))
      if (!current) return
      if (debounceTimer != null) window.clearTimeout(debounceTimer)
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null
        setActiveAnchor(current)
      }, 120)
    }
    const observer = new IntersectionObserver(updateVisibleAnchors, { rootMargin: '0px 0px -70% 0px' })
    // The tail of the previous listening section above the reading area
    // should not win over the next section already at the top of the paper.
    const listeningObserver = lectureOpen
      ? new IntersectionObserver(updateVisibleAnchors, { rootMargin: '-72px 0px -70% 0px' })
      : observer
    for (const [index, el] of anchorEls.entries()) {
      const group = asset.content.groups[order[index]]
      if (group?.groupType === 'listening') listeningObserver.observe(el)
      else observer.observe(el)
    }
    return (): void => {
      observer.disconnect()
      if (listeningObserver !== observer) listeningObserver.disconnect()
      if (debounceTimer != null) window.clearTimeout(debounceTimer)
    }
  }, [asset, loading, lectureOpen])

  // 刀 2 修复轮 ①: 阅读 parity — 点题/点证据后把命中的原文证据句滚入视野，
  // 镜像 PaperIntelligencePaperSurfaceHarness.tsx 的 "Auto-scroll active
  // evidence into the PaperSurface scroller" effect（activeEvidenceId 变化
  // 即滚动 `[data-paper-evidence-id]` 锚点入视野）。只对阅读组做这个动线：
  // 完形/语法填空是"原位型"，空即位置，只给证据高亮不做滚动（见 plan
  // 「卷面显影原则」）；七选五"混血"用衔接句高亮（下方另一处修复），同样
  // 不做阅读式动线。
  const lastScrolledSelectionRef = useRef<typeof lectureSelection>(null)
  // 电脑上单击题目立刻换讲评（immediate），可那一下也可能是双击查词的第一下：卷面往依据滚要等双击窗口过了再滚，
  // 第二下来了（题干里选中了词）就不滚，不然第二下点到的已经是滚过之后的别处（BUB-522 跟进审查）。
  const pointerFocusAtRef = useRef(0)
  const doubleClickWaitMs = paperSelection.lectureFocusGate.doubleClickWaitMs
  const selectionAnswerHidden = answerHidden(lectureSelection?.questionId)
  useEffect(() => {
    if (!lectureOpen) return
    if (!lectureSelection?.evidenceId) return
    if (groupModels[lectureSelection.groupId]?.kind !== 'reading') return
    // 投屏时答案没显：依据不画、也不往依据滚（显出来时这条 effect 再跑一次，滚过去）。
    if (selectionAnswerHidden) return
    // Reopening notes is not a new selection: keep the teacher's reading position.
    if (lastScrolledSelectionRef.current === lectureSelection) return
    const scroller = scrollerRef.current
    if (!scroller) return
    const selector = `[data-paper-evidence-id="${cssAttr(lectureSelection.evidenceId)}"]`
    if (!scroller.querySelector(selector)) return
    const selection = lectureSelection
    const scroll = (afterDoubleClickWindow: boolean): void => {
      // 等过双击窗口的：卷面重画可能换了节点，重新找；这期间在卷面里选中了词（双击查词）就不滚，留在原处。
      const target = scroller.querySelector<HTMLElement>(selector)
      lastScrolledSelectionRef.current = selection
      if (!target) return
      if (afterDoubleClickWindow) {
        const picked = window.getSelection()
        if (picked && !picked.isCollapsed && picked.anchorNode && scroller.contains(picked.anchorNode)) return
      }
      suppressScrollspyClear()
      target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' })
    }
    const wait = doubleClickWaitMs - (performance.now() - pointerFocusAtRef.current)
    if (wait <= 0) {
      scroll(false)
      return
    }
    const timer = window.setTimeout(() => scroll(true), wait)
    return () => window.clearTimeout(timer)
  }, [lectureOpen, lectureSelection, groupModels, selectionAnswerHidden, doubleClickWaitMs])

  // rail-panel（owner 拍板 2026-07-15，原型 B「分段面板」胜出——四变体实拍
  // 对比后选定）：目录 rail 两级化，节层并入部分。sectionHeading 不再进
  // rail（「第二节 (共5小题；每小题2.5分，满分12.5分)」整串换行是原版的
  // 病根），部分行只留洗出来的部分名 + 右侧「满分N分」小字；题组行 = 题组
  // 名 + 题号胶囊章。卷面里的节标题块照渲染不受影响——只是导航不再逐节。
  const railParts = useMemo(() => {
    if (!asset) return []
    type RailGroup = { anchor: string; title: string; range: string }
    const parts: Array<{ anchor: string; name: string; score: string | null; groups: RailGroup[] }> = []
    const renderedGroupIds = asset.content.blocks.flatMap((block) =>
      block.type === 'group' ? [block.groupId] : [],
    )
    let canonicalWritingPart:
      | { anchor: string; name: string; score: string | null; groups: RailGroup[] }
      | null = null
    // 部分标题原文形如「第三部分 语言运用(共两节，满分30分)」：括号段只留
    // 满分数字，前缀「第X部分」剥掉——分值/序数是卷面措辞，不是导航信息。
    const stripParens = (s: string) => s.replace(/[（(][^（()）]*[）)]/g, '').trim()
    const partNameOf = (text: string) => {
      const m = stripParens(text).match(/^第[一二三四五六七八九十百]+部分\s*(.*)$/)
      return m && m[1] ? m[1] : stripParens(text)
    }
    const scoreOf = (text: string) => {
      const m = text.match(/满分\s*([\d.]+)\s*分/)
      return m ? `满分${m[1]}分` : null
    }
    for (const [index, block] of asset.content.blocks.entries()) {
      if (writingSkipIndices.has(index)) continue
      if (block.type === 'partHeading') {
        canonicalWritingPart = null
        parts.push({
          anchor: block.partId,
          name: partNameOf(block.text),
          score: scoreOf(block.text),
          groups: [],
        })
      } else if (block.type === 'group') {
        const group = asset.content.groups[block.groupId]
        if (!group) continue
        const chrome = consumptionForGroup(block.groupId)
          ? canonicalWritingNavigationChrome({
              consumption: consumptionForGroup(block.groupId)!,
              groupId: block.groupId,
              renderedGroupIds,
            })
          : null
        if (chrome) {
          if (chrome.part) {
            canonicalWritingPart = {
              anchor: chrome.part.partId,
              name: partNameOf(chrome.part.text),
              score: scoreOf(chrome.part.text),
              groups: [],
            }
            parts.push(canonicalWritingPart)
          }
          if (!chrome.section) continue
          if (!canonicalWritingPart) {
            canonicalWritingPart = {
              anchor: chrome.section.sectionId,
              name: '',
              score: null,
              groups: [],
            }
            parts.push(canonicalWritingPart)
          }
          canonicalWritingPart.groups.push({
            anchor: block.groupId,
            title: chrome.section.text,
            range: '',
          })
          continue
        }
        canonicalWritingPart = consumptionForGroup(block.groupId) && selectedFamilyContractIdForGroup({
          consumption: consumptionForGroup(block.groupId)!, groupId: block.groupId,
        }) === 'error-correction' ? parts.at(-1) ?? null : null
        const questionNos = group.questionIds
          .map((qid) => asset.content.questions[qid]?.questionNo)
          .filter((no): no is number => typeof no === 'number')
          .sort((a, b) => a - b)
        const range = questionNos.length
          ? questionNos.length === 1
            ? `${questionNos[0]}`
            : `${questionNos[0]}-${questionNos[questionNos.length - 1]}`
          : ''
        let part = parts[parts.length - 1]
        if (!part) {
          // 数据以题组开头（无部分标题）的防御桶：无名部分，不渲染头行
          part = { anchor: block.groupId, name: '', score: null, groups: [] }
          parts.push(part)
        }
        part.groups.push({ anchor: block.groupId, title: group.title, range })
      }
      // sectionHeading: 不进 rail（见上方拍板注释）
    }
    return parts
  }, [asset, canonicalConsumption, writingSkipIndices])

  const dockedLecture = lectureOpen && (viewportDocked || projectorActive)
  const tocPopover = viewportDocked && !projectorActive
  // BUB-522：≥1440 停靠（非投屏）时讲评栏底一条固定条放「配相似」和「草稿卷」，右下角浮着的草稿丸不再压栏里的字。
  const lectureActionBar = viewportDocked && !projectorActive && !reviewRevision
  // 窗口变窄或进投屏时目录回到常驻栏，弹出层跟着不显示。
  const tocShown = tocPopover && tocOpen

  const railGroupAnchors = useMemo(() => {
    const anchors = new Set<string>()
    for (const part of railParts) {
      for (const group of part.groups) anchors.add(group.anchor)
    }
    return anchors
  }, [railParts])

  const effectiveActiveAnchor = useMemo(() => {
    const firstGroupAnchor = railParts[0]?.groups[0]?.anchor ?? null
    if (railClickedAnchor && railGroupAnchors.has(railClickedAnchor)) {
      return railClickedAnchor
    }
    if (activeAnchor && railGroupAnchors.has(activeAnchor)) return activeAnchor
    return firstGroupAnchor
  }, [activeAnchor, railClickedAnchor, railGroupAnchors, railParts])
  const effectiveRailAnchorRef = useRef(effectiveActiveAnchor)
  effectiveRailAnchorRef.current = effectiveActiveAnchor

  useEffect(() => {
    function releaseRailClickLock(event: Event): void {
      if (isProgrammaticScrollRef.current) return
      // Tapping a dock action must keep its group selected through the click.
      if (event.type === 'touchstart' && event.target instanceof Node && groupDockRef.current?.contains(event.target)) return
      setRailClickedAnchor(null)
    }
    window.addEventListener('wheel', releaseRailClickLock, { passive: true })
    window.addEventListener('touchstart', releaseRailClickLock, { passive: true })
    return (): void => {
      window.removeEventListener('wheel', releaseRailClickLock)
      window.removeEventListener('touchstart', releaseRailClickLock)
    }
  }, [])

  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${DOCKED_LECTURE_MIN_WIDTH}px)`)
    const syncViewportDocked = (): void => {
      setViewportDocked(mq.matches)
    }
    syncViewportDocked()
    mq.addEventListener('change', syncViewportDocked)
    return (): void => {
      mq.removeEventListener('change', syncViewportDocked)
    }
  }, [])

  const updateRailActivePlate = useCallback((animate = false): void => {
    const panel = railPanelRef.current
    const anchor = effectiveRailAnchorRef.current
    if (!panel || !anchor) {
      setRailActivePlate(null)
      return
    }
    const activeButton = panel.querySelector<HTMLButtonElement>(
      `[data-paper-browse-rail-anchor="${cssAttr(anchor)}"]`,
    )
    if (!activeButton) {
      setRailActivePlate(null)
      return
    }
    const panelRect = panel.getBoundingClientRect()
    const buttonRect = activeButton.getBoundingClientRect()
    const anchors = railParts.flatMap((part) => part.groups.map((group) => group.anchor))
    const previousIndex = previousRailPlateAnchorRef.current
      ? anchors.indexOf(previousRailPlateAnchorRef.current)
      : -1
    const nextIndex = anchors.indexOf(anchor)
    const previousButton = previousIndex >= 0
      ? panel.querySelector<HTMLButtonElement>(
          `[data-paper-browse-rail-anchor="${cssAttr(anchors[previousIndex])}"]`,
        )
      : null
    // Wrapped sections are separate columns: consecutive groups there are
    // not visual neighbours, so do not sweep the plate diagonally across them.
    const sameColumn = previousButton !== null
      && Math.abs(previousButton.getBoundingClientRect().left - buttonRect.left) < 1
    const motion = animate && previousIndex >= 0 && nextIndex >= 0
      ? Math.abs(previousIndex - nextIndex) === 1 && sameColumn ? 'adjacent' : 'relocate'
      : 'none'
    previousRailPlateAnchorRef.current = anchor
    setRailActivePlate((previous) => ({
      top: buttonRect.top - panelRect.top + panel.scrollTop,
      left: buttonRect.left - panelRect.left + panel.scrollLeft,
      width: buttonRect.width,
      height: buttonRect.height,
      motion,
      revision: motion === 'relocate' ? (previous?.revision ?? 0) + 1 : previous?.revision ?? 0,
    }))
  }, [railParts])

  useLayoutEffect(() => {
    if (loading || !asset) return
    updateRailActivePlate(true)
  }, [effectiveActiveAnchor, asset, loading, updateRailActivePlate, tocShown])

  useLayoutEffect(() => {
    if (loading || !asset) return
    const panel = railPanelRef.current
    const rail = railNavRef.current
    if (!panel) return

    const syncGeometry = (): void => updateRailActivePlate(false)
    const observer = new ResizeObserver(syncGeometry)
    observer.observe(panel)
    if (rail) observer.observe(rail)

    window.addEventListener('resize', syncGeometry)
    panel.addEventListener('scroll', syncGeometry, { passive: true })

    return (): void => {
      observer.disconnect()
      window.removeEventListener('resize', syncGeometry)
      panel.removeEventListener('scroll', syncGeometry)
    }
  }, [asset, dockedLecture, loading, railParts, updateRailActivePlate, tocShown])

  useLayoutEffect(() => {
    const rail = railNavRef.current
    if (!rail) return

    const syncRailVerticalCenter = (): void => {
      const maxHeight = window.innerHeight - 48
      setRailVerticallyCentered(rail.scrollHeight <= maxHeight)
    }

    syncRailVerticalCenter()
    const observer = new ResizeObserver(syncRailVerticalCenter)
    observer.observe(rail)
    window.addEventListener('resize', syncRailVerticalCenter)

    return (): void => {
      observer.disconnect()
      window.removeEventListener('resize', syncRailVerticalCenter)
    }
  }, [asset, dockedLecture, railParts])

  useLayoutEffect(() => {
    if (loading || !asset) return
    const shell = shellRef.current
    if (!shell) return

    function computeZoom(): void {
      const node = shellRef.current
      if (!node) return
      setPaperScreenZoom(paperScreenZoomForShell(node, projectorActive))
      setPaperZoomMeasured(true)
    }

    computeZoom()
    const observer = new ResizeObserver(computeZoom)
    observer.observe(shell)
    return (): void => {
      observer.disconnect()
    }
  }, [loading, asset, projectorActive])

  const paperBrowseContentMergedStyle = useMemo((): PaperBrowseContentStyle => ({
    ...paperBrowseContentStyle,
    '--paper-screen-zoom': paperScreenZoom,
  }), [paperScreenZoom])

  useLayoutEffect(() => {
    const dock = groupDockRef.current
    const content = scrollerRef.current
    const sheet = content?.querySelector<HTMLElement>('.paper-browse-zoom')
    if (!pickingGroups || !dock || !content || !sheet || CSS.supports('left', 'anchor(--paper-browse-sheet right)')) return

    const syncPaperEdge = () => {
      dock.style.setProperty('--paper-browse-sheet-right', `${sheet.getBoundingClientRect().right}px`)
    }
    let frame = 0
    const followPaperEdge = () => {
      syncPaperEdge()
      frame = window.requestAnimationFrame(followPaperEdge)
    }
    const syncPaperTransition = (event: TransitionEvent) => {
      if (event.target !== content || event.propertyName !== 'transform') return
      window.cancelAnimationFrame(frame)
      if (event.type === 'transitionrun') followPaperEdge()
      else syncPaperEdge()
    }

    syncPaperEdge()
    const observer = new ResizeObserver(syncPaperEdge)
    observer.observe(content)
    observer.observe(sheet)
    window.addEventListener('resize', syncPaperEdge)
    const events = ['transitionrun', 'transitionend', 'transitioncancel'] as const
    for (const event of events) content.addEventListener(event, syncPaperTransition)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', syncPaperEdge)
      for (const event of events) content.removeEventListener(event, syncPaperTransition)
    }
  }, [asset, loading, pickingGroups, paperScreenZoom])

  // CSS translation does not trigger ResizeObserver. Remount the evidence
  // connector at rest so it measures the final, rather than starting, position.
  useEffect(() => {
    const content = scrollerRef.current
    if (!content) return
    const syncMotion = (event: TransitionEvent) => {
      if (event.target === content && event.propertyName === 'transform') {
        // Keep the transition start off React's whole-paper render path.
        content.toggleAttribute('data-moving', event.type === 'transitionrun')
        if (event.type !== 'transitionrun') setPaperPositionVersion((version) => version + 1)
      }
    }
    const events = ['transitionrun', 'transitionend', 'transitioncancel'] as const
    for (const event of events) content.addEventListener(event, syncMotion)
    return () => {
      for (const event of events) content.removeEventListener(event, syncMotion)
    }
  }, [loading, asset])

  const playbackGroup = playingSegment?.audio === activeAudio && playingSegment
    ? Object.values(asset?.content.groups ?? {}).find((group) =>
      group.groupType === 'listening' && group.questionIds.includes(playingSegment.firstQuestionId))
    : null
  const panelGroupId = (followPlayback ? playbackGroup?.groupId : null) ?? lectureSelection?.groupId ?? null

  // BUB-522 第 4 条：阅读换了一道题（点卷面题号或栏顶分段条），讲评栏要是已经往下滚过了分段条，
  // 就一下子回到分段条（下面紧跟新题题干），不留在上一题讲解的半中间。只看换题，换选项、点依据不动；
  // 本来就在栏顶附近的不动。
  const lectureQuestionKey = lectureSelection ? `${lectureSelection.groupId}:${lectureSelection.questionId}` : null
  // 换题时讲解区走 ContentSwap，回滚放在它换上去的那一帧（onSwap），旧内容的替身按滚动差补回去，屏上看不出滚了；
  // 这个 layout effect 兜不走 ContentSwap 的路（第一次挂上等），重复调用无副作用。
  const scrollLectureBackToSwitch = useCallback((): void => {
    const panel = rightPanelRef.current
    const bar = panel?.querySelector<HTMLElement>('.paper-browse-reading-switch')
    if (!panel || !bar) return
    // ≥1440 停靠时讲评栏整栏 zoom 15/14：getBoundingClientRect 是放大后的像素，scrollTop 是栏自己的像素，先除回去。
    const zoom = (panel as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
    const target = panel.scrollTop + (bar.getBoundingClientRect().top - panel.getBoundingClientRect().top) / zoom - 8
    if (panel.scrollTop > target + 1) panel.scrollTop = Math.max(0, target)
  }, [])
  const lectureQuestionKeyRef = useRef(lectureQuestionKey)
  useLayoutEffect(() => {
    if (!lectureQuestionKey) return
    scrollLectureBackToSwitch()
    lectureQuestionKeyRef.current = lectureQuestionKey
  }, [lectureQuestionKey, scrollLectureBackToSwitch])

  // 刀 2: 当前显式选中题的 lectureFocus —— 只喂给 panelGroupId 对应那组的
  // PaperSurface 挂载，其余题组永远拿 null（讲评开着也不跨组高亮）。
  const lectureFocusForSelection: LectureFocus | null = useMemo(() => {
    if (!lectureSelection?.questionId) return null
    return lectureSelection.evidenceId && !selectionAnswerHidden
      ? {
          kind: 'question',
          questionId: lectureSelection.questionId,
          activeEvidenceId: lectureSelection.evidenceId,
        }
      : { kind: 'question', questionId: lectureSelection.questionId }
  }, [lectureSelection, selectionAnswerHidden])

  // 七选五覆盖层与测量参照都在 .paper-browse-content 下。
  // 覆盖层放在 .paper-browse-zoom 外，避免已缩放的 DOM Range 坐标再次缩放。
  const panelGroupModel = panelGroupId ? groupModels[panelGroupId] : undefined
  const sevenChoiceOverlay = useSevenChoicesPaperHighlights({
    enabled: lectureOpen && panelGroupModel?.kind === 'sevenChoices',
    leftScrollerRef: scrollerRef,
    openQuestionIds: openSevenChoiceQuestionIds,
    chains: panelGroupModel?.kind === 'sevenChoices' ? panelGroupModel.model.chains : [],
    layoutKey: readingCards.marks,
  })

  // 刀 2 修复轮 ③: 阅读跨栏证据动线的选中态 —— 只在讲评开+当前讲评栏目标
  // 题组是阅读题组时给非空值；activeEvidenceKind 镜像 harness「Derive
  // activeEvidenceKind」的 paper-asset 分支（evidenceKindById 查表），支撑
  // /干扰两色分档在浏览器侧与解析页一致。其余题型（完形/语法填空/七选五/
  // 写作）永远拿 questionId=null，PaperIntelligenceEvidenceLine 内部的硬门
  // 控（activeQuestionId && activeEvidenceId 双非空）自然不画线——不需要额外
  // 判断 groupType 来阻止它们，双重保险。
  const readingEvidenceLineContext = useMemo((): {
    groupId: string | null
    questionId: string | null
    evidenceId: string | null
    kind: 'support' | 'trap' | null
    quote: string | null
    paragraphId: string | null
    figureRegion?: { figureId?: string; mediaId?: string; regionId: string; quote?: string } | null
  } => {
    const empty = {
      groupId: null,
      questionId: null,
      evidenceId: null,
      kind: null,
      quote: null,
      paragraphId: null,
    } as const
    if (!lectureOpen) return empty
    if (!lectureSelection?.questionId) return empty
    if (selectionAnswerHidden) return empty
    if (panelGroupId !== lectureSelection.groupId) return empty
    if (readingWholeGroupId === lectureSelection.groupId) return empty
    if (panelGroupModel?.kind !== 'reading') return empty
    const evidenceId = lectureSelection.evidenceId
    const kind = evidenceId ? panelGroupModel.model.evidenceKindById[evidenceId] ?? null : null
    const analysis = panelGroupModel.model.analysisByQuestionId[lectureSelection.questionId]
    const evidenceRows = analysis
      ? [
          ...analysis.supportEvidenceRows,
          ...analysis.options.flatMap((option) => option.trapEvidenceRows),
        ]
      : []
    const row = evidenceRows.find((row) => row.evidenceId === evidenceId)
    const quote = row?.quote ?? null
    return {
      groupId: lectureSelection.groupId,
      questionId: lectureSelection.questionId,
      evidenceId,
      kind,
      quote,
      paragraphId: row?.paragraphId ?? null,
      figureRegion: row?.figureRegion ?? null,
    }
  }, [lectureOpen, lectureSelection, panelGroupId, panelGroupModel, readingWholeGroupId, selectionAnswerHidden])

  // Canonical Reading renders its semantic blocks directly and therefore
  // does not mount the legacy textMap evidence spans that the shared dotted
  // connector targets. Add one page-local, display-only anchor to the exact
  // canonical inline (or its smallest owning block when a quote spans
  // inlines), then mount the connector on the following commit. This keeps
  // the shared PaperSurface contract and renderer untouched.
  useLayoutEffect(() => {
    const {
      groupId,
      evidenceId,
      quote,
    } = readingEvidenceLineContext
    setReadingEvidenceAnchorReadyId(null)
    if (!groupId || !evidenceId || !quote) return
    const scroller = scrollerRef.current
    if (!scroller) return
    const card = [...scroller.querySelectorAll<HTMLElement>(
      '.paper-browse-group-card[data-paper-browse-anchor]',
    )].find((candidate) => candidate.dataset.paperBrowseAnchor === groupId)
    if (!card) return
    const releaseAnchor = mountCanonicalReadingEvidenceAnchor(card, {
      evidenceId,
      kind: readingEvidenceLineContext.kind,
      quote,
      paragraphId: readingEvidenceLineContext.paragraphId,
      figureRegion: readingEvidenceLineContext.figureRegion,
    })
    if (!releaseAnchor) return
    setReadingEvidenceAnchorReadyId(evidenceId)
    if (!readingEvidenceLineContext.figureRegion) return releaseAnchor
    const target = [...card.querySelectorAll<HTMLElement>('[data-paper-evidence-id]')]
      .find(node => node.dataset.paperEvidenceId === evidenceId)
    if (!target) return releaseAnchor
    const syncRegionGeometry = () => {
      const rect = target.getBoundingClientRect()
      setReadingEvidenceAnchorReadyId(rect.width && rect.height ? evidenceId : null)
      setPaperPositionVersion(version => version + 1)
    }
    syncRegionGeometry()
    const resize = new ResizeObserver(syncRegionGeometry)
    resize.observe(target)
    if (target.parentElement) resize.observe(target.parentElement)
    const mutation = new MutationObserver(syncRegionGeometry)
    mutation.observe(target, { attributes: true, attributeFilter: ['style', 'hidden'] })
    return () => { resize.disconnect(); mutation.disconnect(); releaseAnchor() }
  }, [readingEvidenceLineContext])

  function scrollToAnchor(anchor: string): void {
    const scroller = scrollerRef.current
    if (!scroller) return
    if (railGroupAnchors.has(anchor)) {
      setRailClickedAnchor(anchor)
    }
    setActiveAnchor(anchor)
    // BUB-522：从弹出的目录选了一项就收起（焦点不还给「目录」键）。
    setTocOpen(false)
    // 每次都从 ref 取活节点：冷加载沉降期 scroller 容器本身也可能被
    // 替换，闭包捕获的旧节点 detached 后 querySelector 永远查空。
    const queryTarget = () =>
      scrollerRef.current?.querySelector<HTMLElement>(
        `[data-paper-browse-anchor="${cssAttr(anchor)}"]`,
      ) ?? null
    // CR D-MF1：retire-then-replace——先退掉仍在跑的上一轮巡检。
    scrollSettleCancelRef.current?.()
    const target = queryTarget()
    suppressScrollspyClear()
    // 冷加载沉降期题组模型可能异步落地，scrollIntoView 只按当下位置算
    // 一次，目标会被后续布局推走。高频目录导航直接定位；沉降循环继续用
    // setTimeout（遮挡态照跑）每 150ms 巡检 5s：位置静止 ≥3 拍仍明显
    // 偏离才再次用 behavior:'auto' 校准；
    // 用户 wheel/touchstart/keydown 立即让位；每拍重查询锚点（沉降期
    // 节点可能尚未挂载或被替换，捕获引用会拿到 detached 节点）。
    const deadline = performance.now() + 5000
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const cancel = () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
      window.removeEventListener('wheel', cancel)
      window.removeEventListener('touchstart', cancel)
      window.removeEventListener('keydown', cancel)
      if (scrollSettleCancelRef.current === cancel) scrollSettleCancelRef.current = null
    }
    scrollSettleCancelRef.current = cancel
    window.addEventListener('wheel', cancel, { passive: true })
    window.addEventListener('touchstart', cancel, { passive: true })
    window.addEventListener('keydown', cancel)

    target?.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'auto' })

    let lastTop = Number.NaN
    let stillChecks = 0
    const settle = () => {
      if (cancelled) return
      if (performance.now() > deadline) {
        cancel()
        return
      }
      const el = queryTarget()
      if (!el) {
        lastTop = Number.NaN
        stillChecks = 0
      } else {
        const top = el.getBoundingClientRect().top
        stillChecks = Math.abs(top - lastTop) < 1 ? stillChecks + 1 : 0
        lastTop = top
        if (stillChecks >= 3 && Math.abs(top) > 4) {
          el.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'auto' })
          stillChecks = 0
        }
      }
      timer = setTimeout(settle, 150)
    }
    timer = setTimeout(settle, 150)
  }

  // 刀 2: 点题选中 —— 种下的 evidenceId/optionLabel 逻辑镜像
  // PaperIntelligencePaperSurfaceHarness 的 request-lecture-focus 分支
  // （cloze/grammarFill 取首条证据行，reading 取 supportEvidenceId+answer，
  // 其余(sevenChoices/writing/未发布解析)不种子，面板自行走空态）。
  /** 选中一道题时默认标哪条依据、展开哪个选项。解析还没到时都是空，到了由下面补上。 */
  function lectureDefaults(groupId: string, questionId: string): Pick<LectureSelection, 'evidenceId' | 'optionLabel'> {
    const lectureEntry = lectureAnalysisByGroupId[groupId]
    const plainEntry = groupModels[groupId]
    if (plainEntry?.kind === 'sevenChoices') {
      const chain = plainEntry.model.chains.find((item) => item.questionId === questionId)
      return { evidenceId: null, optionLabel: chain?.correctOptionLabel ?? null }
    }
    if (lectureEntry?.kind === 'cloze') {
      const blankView = lectureEntry.model.analysisByQuestionId[questionId] ?? null
      const firstPassageEvidence = blankView?.evidenceRows.find((row) => !row.isOptionSide) ?? null
      // 和阅读一样，一换题就展开正确项。
      return { evidenceId: firstPassageEvidence?.evidenceId ?? null, optionLabel: blankView?.correctFit.optionLabel ?? null }
    }
    if (lectureEntry?.kind === 'grammarFill') {
      const blankView = lectureEntry.model.analysisByQuestionId[questionId] ?? null
      return { evidenceId: blankView?.evidenceRows[0]?.evidenceId ?? null, optionLabel: null }
    }
    if (plainEntry?.kind === 'reading') {
      const analysis = plainEntry.model.analysisByQuestionId[questionId] ?? null
      return { evidenceId: analysis?.supportEvidenceId ?? null, optionLabel: analysis?.answer ?? null }
    }
    return { evidenceId: null, optionLabel: null }
  }

  // 题先选好、解析后到（从小卡打开讲评，或刚开讲评就点题）：解析一到就补上依据和正确项，和晚点再点这道题一样。
  const [lectureDefaultsReady, setLectureDefaultsReady] = useState(lectureAnalysisFetched)
  if (lectureDefaultsReady !== lectureAnalysisFetched) {
    setLectureDefaultsReady(lectureAnalysisFetched)
    if (lectureAnalysisFetched && lectureSelection?.questionId && lectureSelection.evidenceId === null && lectureSelection.optionLabel === null) {
      setLectureSelection({ ...lectureSelection, ...lectureDefaults(lectureSelection.groupId, lectureSelection.questionId) })
    }
  }

  function selectLectureQuestion(groupId: string, questionId: string): void {
    setDeepLinkQuestionHandled(true)
    setFollowPlayback(false)
    setReadingWholeGroupId(null)
    // similar-rail (E2): 换到新题时讲评栏 body 回落到解析态——「配相似」
    // 结果列表只在同一道题上跨滚动/跨面板持续，换题就该重新走 CTA。不清
    // similarRequest/selection 本身，只切视图态：这样若用户误点又点回原题
    // （极少见）也不会丢已经取到的结果。
    setSimilarView('analysis')
    // 七选五讲评栏一次只讲一题（2026-12-21 跟阅读统一），卷面线索高亮也只留这一题的。
    if (asset?.content.groups[groupId]?.groupType === 'sevenChoices') setOpenSevenChoiceQuestionIds([questionId])
    setLectureSelection({ groupId, questionId, ...lectureDefaults(groupId, questionId) })
  }

  function selectLectureGroup(groupId: string): void {
    setDeepLinkQuestionHandled(true)
    setFollowPlayback(false)
    setSimilarView('analysis')
    setLectureSelection({
      groupId,
      questionId: null,
      evidenceId: null,
      optionLabel: null,
    })
  }

  function closeLecturePanel(): void {
    setDeepLinkQuestionHandled(true)
    similarDeepLinkAppliedRef.current = true
    setLectureOpen(false)
    setLectureSelection(null)
    setSimilarView('analysis')
  }

  function toggleLecturePanel(): void {
    if (dictionaryOpen) {
      paperSelection.closeDictionaryPanel()
      setLectureOpen(true)
      return
    }
    if (lectureOpen) closeLecturePanel()
    else setLectureOpen(true)
  }

  function handleGroupFocusIntent(groupId: string, intent: PaperSurfaceFocusIntent): void {
    applyPaperSurfaceFocusIntent({
      groupId,
      intent,
      suppressScrollspyClear,
      activateGroup: setActiveAnchor,
      selectLectureQuestion,
      arbitrateLectureFocus: () => {
        const source = paperSelection.lastInputSource()
        pointerFocusAtRef.current = source === 'keyboard' ? 0 : performance.now()
        // 电脑上（停靠栏或抽屉）单击立刻换讲评，不再空等 500ms 双击窗口（Owner 2026-12-17「点题比较跳」）；
        // 卷面往依据滚留到双击窗口之后（见上面阅读依据滚动那条 effect）。
        return paperSelection.lectureFocusGate.arbitrateLectureFocus({ source, immediate: !lectureSheetViewport })
      },
      scheduleDeferredLectureFocus: (_waitMs, apply) => {
        paperSelection.lectureFocusGate.scheduleDeferred(apply)
      },
    })
  }

  function handleLectureSelectEvidence(evidenceId: string): void {
    setLectureSelection((prev) => (prev ? { ...prev, evidenceId } : prev))
  }

  function handleLectureSelectOption(optionLabel: string, evidenceId: string | null): void {
    setLectureSelection((prev) => (prev ? { ...prev, optionLabel, evidenceId } : prev))
  }

  // similar-rail (E2/E6): loads once per CTA click / retry — 请求纪律 (plan
  // point 6): never on selection, never prefetched. `seed.mode` picks the
  // endpoint: cloze/sevenChoices seed POST /api/similar-passages by groupId
  // (小题相似已下线), reading/grammarFill still seed POST
  // /api/similar-questions by questionId (unchanged v2 recipe).
  async function loadSimilar(seed: SimilarSeedSnapshot): Promise<void> {
    similarAbortRef.current?.abort()
    const controller = new AbortController()
    similarAbortRef.current = controller
    const signal = authLease ? AbortSignal.any([controller.signal, authLease.generation]) : controller.signal
    const read = draftReadClock && capturePaperBrowseDraftRead(draftReadClock)
    setSimilarRequest({ status: 'loading' })
    try {
      const data = seed.mode === 'passages'
        ? { kind: 'passages' as const, response: await fetchSimilarPassages(seed.groupId, undefined, signal) }
        : { kind: 'questions' as const, response: await fetchSimilarQuestions(seed.questionId, undefined, signal) }
      if (signal.aborted) return
      if (read) onSimilarCards?.(data.response.groupCards ?? [], read)
      setSimilarRequest({ status: 'ready', data })
    } catch (error) {
      if (signal.aborted) return
      setSimilarRequest({
        status: 'error',
        message: `${seed.mode === 'passages' ? '相似篇章' : '相似题'}没加载出来：${errorText(error)}`,
      })
    }
  }

  function handleSimilarCtaClick(seed: SimilarSeedSnapshot): void {
    setSimilarSeed(seed)
    setSimilarView('similar')
    setSimilarSelectedGroupIds(new Set())
    void loadSimilar(seed)
  }

  function handleSimilarRetry(): void {
    if (!similarSeed) return
    void loadSimilar(similarSeed)
  }

  function handleSimilarToggleGroup(groupId: string): void {
    setSimilarSelectedGroupIds((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }

  // 原来不等加入结果就说「已把 N 篇加入草稿卷」，加入失败时另弹一个浏览器警告框（两句互相打架）。
  // 现在等结果：成功说加入了几篇（2.2 秒后收起）；没加入的照登原话、留着勾选、给「重试」，不自动收起。
  async function handleSimilarAddToDraft(ids: Iterable<string>, retry = false): Promise<void> {
    if (similarAddPendingRef.current) return
    const cards = Array.from(ids, groupId => questionGroupById.get(groupId))
      .filter((card): card is QuestionGroupCard => Boolean(card))
      .filter(card => !retry || (card.draftPaperButtonState === 'add' && card.canAddToDraftPaper))
    if (cards.length === 0) {
      if (retry) setSimilarToast(null)
      return
    }
    similarAddPendingRef.current = true
    setSimilarToast(null)
    let outcome
    try {
      outcome = await onAddGroupsToBasket(cards)
    } finally {
      similarAddPendingRef.current = false
    }
    if (outcome.kind === 'failed') {
      setSimilarSelectedGroupIds(new Set(outcome.failedIds))
      setSimilarToast({
        kind: 'error',
        text: outcome.unknownIds?.length
          ? [outcome.addedIds.length && `已加入 ${outcome.addedIds.length} 篇`,
            outcome.failedIds.length && `${outcome.failedIds.length} 篇没加入`,
            `${outcome.unknownIds.length} 篇待核实`].filter(Boolean).join('，')
          : outcome.addedIds.length > 0
            ? `加入了 ${outcome.addedIds.length} 篇，${outcome.failedIds.length} 篇没加入，还勾着`
            : `${outcome.failedIds.length} 篇没加入草稿卷，还勾着`,
        detail: outcome.message,
        retryIds: outcome.failedIds,
      })
      return
    }
    if (outcome.kind === 'blocked') {
      setSimilarToast({ kind: 'error', text: '没加入草稿卷', detail: outcome.reason })
      return
    }
    setSimilarSelectedGroupIds(new Set())
    if (outcome.kind !== 'added') return
    setSimilarToast({ kind: 'success', text: `已把 ${outcome.addedIds.length} 篇加入草稿卷，题目一并带上` })
  }

  function renderGroupBody(
    groupId: string,
    entry: GroupModel | undefined,
    readingSuccessorGroupId?: string,
  ): ReactNode {
    // 还没来：灰块由调用处的 SkeletonGate 画（2026-11-15 第二轮，原来是一行「加载中…」）。
    if (!entry) return null
    if (entry.kind === 'error') {
      if (entry.openHref) return (
        // BUB-325: a draft group the sheet cannot draw keeps its place.
        <div className="paper-browse-placeholder" data-paper-sheet-placeholder={groupId}>
          这组暂时不能在卷面上显示：{entry.message}。<a href={entry.openHref}>在原卷里看这组</a>
        </div>
      )
      return <div className="paper-browse-placeholder">该题组暂不可预览：{entry.message}</div>
    }
    if (entry.kind === 'errorCorrection') return (
      <div className="canonical-error-correction" data-canonical-group-id={groupId}>
        {writingPromptBlocksForDisplay(entry.paragraphs).map(paragraph => <p key={paragraph.paragraphId} data-canonical-paragraph-id={paragraph.paragraphId}>
          {paragraph.nodes.map(node => node.text).join('')}
        </p>)}
      </div>
    )
    if (entry.kind === 'unsupported') {
      return (
        <div className="paper-browse-placeholder">
          该题型（{entry.groupType}）本页暂不支持预览。
        </div>
      )
    }
    if (entry.kind === 'listening') {
      const isPanelGroup = lectureOpen && panelGroupId === groupId
      const useLecturePlayer = lectureOpen && Boolean(audioSegments?.length) && !(similarView === 'similar' && similarSeed)
      const audio = canonicalConsumption?.listeningAudio
      const questionNumbers = entry.model.surfaceData.questions.map((question) => Number(question.questionNo)).sort((a, b) => a - b)
      const firstSection = firstListeningSectionRange(audioSegments, questionNumbers)
      const longSegments = audioSegments?.filter((segment) => segment.questionNumbers.every((number) => questionNumbers.includes(number)))
      const secondSection = lectureOpen && questionNumbers[0] === 6 && longSegments?.length
        && longSegments.flatMap((segment) => segment.questionNumbers).join(',') === questionNumbers.join(',')
        ? { startSeconds: longSegments[0].startSeconds, endSeconds: longSegments.at(-1)!.endSeconds, segments: longSegments }
        : null
      const section = firstSection || secondSection
      const wholePaper = wholeListeningPaperRange(audioSegments)
      // 省流量（F2）：能用 Opus 就用 Opus，放不了退回 MP3（audio.url）。
      const listeningPlayers = audio && audioSegments ? Object.fromEntries(audioSegments.map((segment) => [
        segment.firstQuestionId,
        <ListeningSegmentPlayer key={`${audio.sha256}:${segment.segmentId}`} source={audio}
          label={segment.questionNumbers.length === 1 ? `第 ${segment.questionNumbers[0]} 题`
            : `第 ${Math.min(...segment.questionNumbers)}–${Math.max(...segment.questionNumbers)} 题`}
          startSeconds={segment.startSeconds} endSeconds={segment.endSeconds} onActivate={activateAudio}
          playerId={segment.segmentId} onPlayerAudio={registerPlayerAudio} lecture={useLecturePlayer} />,
      ])) : undefined
      return (
        <div className="paper-browse-listening canonical-listening-surface">
          <PaperSurface
            {...entry.model.surfaceData}
            listeningPlayers={listeningPlayers}
            listeningSectionPlayer={audio && section && (
              <ListeningSegmentPlayer key={`${audio.sha256}:${groupId}:section`} source={audio}
                label={firstSection ? '第一节第 1–5 题' : `第二节第 6–${questionNumbers.at(-1)} 题`}
                startSeconds={section.startSeconds} endSeconds={section.endSeconds}
                onActivate={activateAudio} size="full" lecture={useLecturePlayer}
                playerId={`section:${groupId}`} onPlayerAudio={registerPlayerAudio}
                marks={section.segments.map((segment) => ({
                  startSeconds: segment.startSeconds, endSeconds: segment.endSeconds,
                  label: segment.questionNumbers.length === 1 ? String(segment.questionNumbers[0])
                    : `${segment.questionNumbers[0]}–${segment.questionNumbers.at(-1)}`,
                }))} />
            )}
            listeningPartPlayer={audio && (
              <ListeningSegmentPlayer key={`${audio.sha256}:full`} source={audio} label="整卷听力"
                dataSaver
                startSeconds={wholePaper?.startSeconds ?? 0} endSeconds={wholePaper?.endSeconds ?? audio.durationSeconds} onActivate={activateAudio} size="full" lecture={useLecturePlayer}
                playerId="whole-paper" onPlayerAudio={registerPlayerAudio}
                marks={audioSegments?.map((segment) => ({
                  startSeconds: segment.startSeconds,
                  endSeconds: segment.endSeconds,
                  label: segment.questionNumbers.length === 1 ? String(segment.questionNumbers[0])
                    : `${Math.min(...segment.questionNumbers)}–${Math.max(...segment.questionNumbers)}`,
                }))} />
            )}
            annotations={[]}
            mode="lecture"
            lectureFocus={
              isPanelGroup && lectureSelection?.questionId
                ? { kind: 'question', questionId: lectureSelection.questionId }
                : null
            }
            readingFocusBySection={{}}
            onFocusIntent={lectureOpen
              ? (intent) => handleGroupFocusIntent(groupId, intent)
              : () => {}}
          />
        </div>
      )
    }

    // 刀 2: 讲评态里，cloze/grammarFill 若已成功拉到解析，卷面挂载切到
    // analysis-based surfaceData（证据/高亮数据源），镜像 harness 的
    // clozeAnalysisModel/grammarFillAnalysisModel 覆盖 plain 模型的做法。
    // 挑题态(!lectureOpen)永远用 plain surfaceData —— 零解析噪音不变量。
    const lectureEntry = lectureAnalysisByGroupId[groupId]
    let surfaceData = entry.model.surfaceData
    let blankFocusMode: 'rail' | 'in-passage' | 'paper-blank' | undefined
    if (lectureOpen && entry.kind === 'cloze' && lectureEntry?.kind === 'cloze') {
      surfaceData = lectureEntry.model.surfaceData
    } else if (lectureOpen && entry.kind === 'grammarFill' && lectureEntry?.kind === 'grammarFill') {
      surfaceData = lectureEntry.model.surfaceData
      blankFocusMode = 'in-passage'
    }
    // lecture-rail-scroll-fix: cloze / 七选五 blanks become clickable
    // focus buttons in lecture mode — independent of whether
    // lectureEntry has resolved (点空即联动右栏, the panel's own
    // analysis fetch is a separate concern). 挑题态(!lectureOpen) never
    // sets this — blanks stay non-interactive, zero click-noise
    // invariant unchanged.
    if (lectureOpen && (entry.kind === 'cloze' || entry.kind === 'sevenChoices')) {
      blankFocusMode = 'paper-blank'
    }
    // 七选五 A-G remains one shared optionBank. Its canonical Question
    // identities carry zero Options and therefore collapse as visual rows,
    // while still supplying the five blank → question joins used for focus.
    let blankQuestionIdByNo: Record<string, string> | undefined
    if (blankFocusMode === 'paper-blank' && entry.kind === 'sevenChoices') {
      blankQuestionIdByNo = {}
      for (const question of surfaceData.questions) {
        blankQuestionIdByNo[String(question.questionNo)] = question.id
      }
    }

    const isPanelGroup = lectureOpen && panelGroupId === groupId
    const showSelectedEvidence = entry.kind !== 'sevenChoices'
      || (lectureSelection?.questionId != null && openSevenChoiceQuestionIds.includes(lectureSelection.questionId))
    const selectedTeachingEvidenceId = isPanelGroup && showSelectedEvidence && lectureSelection?.questionId
      && !selectionAnswerHidden
      ? surfaceData.evidence.find((item) =>
          item.questionId === lectureSelection.questionId && item.id.includes(':source:'))?.id
      : undefined
    const surfaceLectureFocus = isPanelGroup && lectureFocusForSelection
      ? {
          ...lectureFocusForSelection,
          activeEvidenceId: showSelectedEvidence && !selectionAnswerHidden
            ? selectedTeachingEvidenceId ?? lectureFocusForSelection.activeEvidenceId
            : undefined,
        }
      : null
    const sourceTaskType = writingTaskTypeForSurface({
      asset,
      consumption: consumptionForGroup(groupId),
      groupId,
    })
    const writingLectureEntry = lectureAnalysisByGroupId[groupId]
    const retainedLecture = getRetainedWritingLecture({
      lectureOpen,
      panelGroupId,
      groupId,
      sourceTaskType,
      analysis: writingLectureEntry?.kind === 'writing' ? writingLectureEntry.analysis : undefined,
    })
    const writingLectureV4 = getWritingLectureV4({
      lectureOpen,
      panelGroupId,
      groupId,
      sourceTaskType,
      analysis: writingLectureEntry?.kind === 'writing' ? writingLectureEntry.analysis : undefined,
    })
    const essayVariant = essayVariantByGroupId[groupId] ?? 'standard'

    const surfaceEl = (
      <PaperSurface
        roleLayout={'roleLayout' in surfaceData && surfaceData.roleLayout === 'golden_reference_v1'
          ? surfaceData.roleLayout : undefined}
        textMap={surfaceData.textMap}
        semanticParagraphs={surfaceData.semanticParagraphs}
        canonicalGrammarFillScreenRuling={grammarFillScreenRulingFromSurfaceData(surfaceData)}
        annotations={surfaceData.annotations ?? []}
        evidence={surfaceData.evidence}
        questions={surfaceData.questions}
        canonicalReadingBlocks={
          entry.kind === 'reading'
            && entry.model.canonicalReadingBlocks.length > 0
            ? entry.model.canonicalReadingBlocks
            : undefined
        }
        canonicalReadingPassageLetter={
          entry.kind === 'reading'
            ? entry.model.canonicalReadingPassageLetter
            : undefined
        }
        canonicalReadingSemanticSignature={
          entry.kind === 'reading'
            && entry.model.canonicalReadingBlocks.length > 0
            ? entry.model.canonicalReadingSemanticSignature
            : undefined
        }
        canonicalReadingSuccessorGroupId={
          entry.kind === 'reading'
            ? readingSuccessorGroupId
            : undefined
        }
        canonicalReadingFollowingSectionId={
          entry.kind === 'reading'
            && groupId
              === canonicalReadingGroupIds[canonicalReadingGroupIds.length - 1]
            && nextSectionAfterReading?.type === 'sectionHeading'
            ? nextSectionAfterReading.sectionId
            : undefined
        }
        sevenChoicesRhythmEnabled={
          entry.kind === 'sevenChoices'
          && canonicalSevenChoicesGroupIds.includes(groupId)
        }
        sevenChoicesFollowingSectionId={
          entry.kind === 'sevenChoices'
          && groupId
            === canonicalSevenChoicesGroupIds[
              canonicalSevenChoicesGroupIds.length - 1
            ]
            ? nextHeadingAfterSevenChoices?.id
            : undefined
        }
        clozeRhythmEnabled={
          entry.kind === 'cloze'
          && canonicalClozeGroupIds.includes(groupId)
        }
        clozeConsumerRef={consumptionForGroup(groupId)?.consumerContractRef}
        clozeFollowingSectionId={
          entry.kind === 'cloze'
          && groupId
            === canonicalClozeGroupIds[
              canonicalClozeGroupIds.length - 1
            ]
            ? nextHeadingAfterCloze?.id
            : undefined
        }
        multipleApplicationNotices={entry.kind === 'writing' ? entry.model.multipleApplicationNotices : undefined}
        canonicalApplicationPromptBlocks={
          entry.kind === 'writing'
            ? entry.model.canonicalPromptBlocks
            : undefined
        }
        canonicalContinuationMaterialBlocks={
          entry.kind === 'writing'
            ? entry.model.canonicalContinuationMaterialBlocks
            : undefined
        }
        // seven-options-on-paper: the 七选五 A-G pool, display-only.
        // `entry.model.options` (SevenChoicesOptionView[]) is structurally
        // compatible with PaperQuestionOption ({label, text, translation?}
        // vs {label, text, chain}) — no adapter change needed.
        optionBank={entry.kind === 'sevenChoices' ? entry.model.options : undefined}
        optionBankIdentity={entry.kind === 'sevenChoices' ? entry.model.bankIdentity : undefined}
        optionBankHeading={
          entry.kind === 'sevenChoices'
            ? sevenChoicesBankHeading
            : undefined
        }
        mode="lecture"
        lectureFocus={isPanelGroup ? surfaceLectureFocus : null}
        readingFocusBySection={{}}
        onFocusIntent={lectureOpen ? (intent) => handleGroupFocusIntent(groupId, intent) : () => {}}
        blankFocusMode={blankFocusMode}
        blankQuestionIdByNo={blankQuestionIdByNo}
      />
    )
    if (entry.kind === 'writing') {
      // Historical analysis keeps its original answer display; source essays
      // supply lectures that omit a generated/retained official essay.
      const referenceEssays = unofficialEssays[groupId]?.filter(essay =>
        essay.provenance === 'unofficial'
        || !(writingLectureEntry?.kind === 'writing'
          && (writingLectureEntry.analysis.modelAnswer !== undefined
            || writingLectureEntry.analysis.officialModelAnswer !== undefined)))
      return (
        <WritingPaperPage
          pageModel={entry.model.pageModel}
          lectureSourceEssay={(writingLectureV4 ?? retainedLecture)?.officialModelAnswer}
          lectureEssay={writingLectureV4
            ? {
                essay: essayOf(writingLectureV4, essayVariant),
                otherEssay: essayOf(writingLectureV4, essayVariant === 'standard' ? 'advanced' : 'standard'),
                bar: (
                  <EssayVariantBar
                    value={essayVariant}
                    onChange={(value) => setEssayVariantByGroupId(current => ({ ...current, [groupId]: value }))}
                  />
                ),
              }
            : retainedLecture?.modelAnswer
              ? { essay: retainedLecture.modelAnswer, bar: <EssayVariantBar /> }
              : undefined}
          unofficialReferenceEssays={isPanelGroup ? referenceEssays : undefined}
          onAnswerBoxActivate={() => {
            selectLectureGroup(groupId)
            setActiveAnchor(groupId)
            setLectureOpen(true)
          }}
          grammarFillPredecessorGroupId={
            groupId === followingGrammarFillGroupId
              ? canonicalGrammarFillGroupIds[
                  canonicalGrammarFillGroupIds.length - 1
                ]
              : undefined
          }
          applicationWritingPredecessorGroupId={
            groupId === followingApplicationWritingGroupId
              ? canonicalApplicationWritingGroupIds[
                  canonicalApplicationWritingGroupIds.length - 1
                ]
              : undefined
          }
        >
          {surfaceEl}
        </WritingPaperPage>
      )
    }
    return surfaceEl
  }

  const canonicalReadingGroupIds =
    canonicalConsumption?.selections.find(
      (selection) =>
        selection.familyContractId === 'reading'
        && selection.mode === 'canonical',
    )?.groupIds ?? []
  const nextReadingGroupIdByPredecessorGroupId = new Map(
    canonicalReadingGroupIds.slice(0, -1).map((groupId, index) => [
      groupId,
      canonicalReadingGroupIds[index + 1],
    ]),
  )
  const firstReadingGroupBlockIndex = asset
    ? asset.content.blocks.findIndex(
        (block) =>
          block.type === 'group'
          && block.groupId === canonicalReadingGroupIds[0],
      )
    : -1
  const lastReadingGroupBlockIndex = asset
    ? asset.content.blocks.findLastIndex(
        (block) =>
          block.type === 'group'
          && block.groupId
            === canonicalReadingGroupIds[canonicalReadingGroupIds.length - 1],
      )
    : -1
  const nextSectionAfterReading =
    asset && lastReadingGroupBlockIndex >= 0
      ? asset.content.blocks
          .slice(lastReadingGroupBlockIndex + 1)
          .find((block) => block.type === 'sectionHeading')
      : undefined
  let firstReadingPredecessorBlockIndex = -1
  let readingChromeStartBlockIndex = firstReadingGroupBlockIndex
  if (asset && firstReadingGroupBlockIndex >= 0) {
    for (let index = firstReadingGroupBlockIndex - 1; index >= 0; index -= 1) {
      const block = asset.content.blocks[index]
      if (
        block.type === 'instruction'
        || block.type === 'sectionHeading'
        || block.type === 'partHeading'
      ) {
        if (firstReadingPredecessorBlockIndex < 0) {
          firstReadingPredecessorBlockIndex = index
        }
        readingChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'pageBreakHint') continue
      if (block.type === 'group') break
      break
    }
  }
  const isReadingChromeBlock = (index: number) =>
    index >= readingChromeStartBlockIndex
    && index < firstReadingGroupBlockIndex
  const canonicalSevenChoicesGroupIds =
    canonicalConsumption?.selections.find(
      (selection) =>
        selection.familyContractId === 'seven-choices'
        && selection.mode === 'canonical',
    )?.groupIds ?? []
  const firstSevenChoicesGroupBlockIndex = asset
    ? asset.content.blocks.findIndex(
        (block) =>
          block.type === 'group'
          && block.groupId === canonicalSevenChoicesGroupIds[0],
      )
    : -1
  const lastSevenChoicesGroupBlockIndex = asset
    ? asset.content.blocks.findLastIndex(
        (block) =>
          block.type === 'group'
          && block.groupId
            === canonicalSevenChoicesGroupIds[
              canonicalSevenChoicesGroupIds.length - 1
            ],
      )
    : -1
  const nextHeadingAfterSevenChoices = (() => {
    if (!asset || lastSevenChoicesGroupBlockIndex < 0) return undefined
    const block = asset.content.blocks
      .slice(lastSevenChoicesGroupBlockIndex + 1)
      .find(
        (candidate) =>
          candidate.type === 'partHeading'
          || candidate.type === 'sectionHeading',
      )
    if (!block) return undefined
    return block.type === 'partHeading'
      ? { id: block.partId, block }
      : { id: block.sectionId, block }
  })()
  const canonicalClozeGroupIds =
    canonicalConsumption?.selections.find(
      (selection) =>
        selection.familyContractId === 'cloze'
        && selection.mode === 'canonical',
    )?.groupIds ?? []
  const firstClozeGroupBlockIndex = asset
    ? asset.content.blocks.findIndex(
        (block) =>
          block.type === 'group'
          && block.groupId === canonicalClozeGroupIds[0],
      )
    : -1
  const lastClozeGroupBlockIndex = asset
    ? asset.content.blocks.findLastIndex(
        (block) =>
          block.type === 'group'
          && block.groupId
            === canonicalClozeGroupIds[
              canonicalClozeGroupIds.length - 1
            ],
      )
    : -1
  const nextHeadingAfterCloze = (() => {
    if (!asset || lastClozeGroupBlockIndex < 0) return undefined
    const block = asset.content.blocks
      .slice(lastClozeGroupBlockIndex + 1)
      .find(
        (candidate) =>
          candidate.type === 'partHeading'
          || candidate.type === 'sectionHeading',
      )
    if (!block) return undefined
    return block.type === 'partHeading'
      ? { id: block.partId, block }
      : { id: block.sectionId, block }
  })()
  let firstClozePredecessorBlockIndex = -1
  let clozeChromeStartBlockIndex = firstClozeGroupBlockIndex
  if (asset && firstClozeGroupBlockIndex >= 0) {
    for (
      let index = firstClozeGroupBlockIndex - 1;
      index >= 0;
      index -= 1
    ) {
      const block = asset.content.blocks[index]
      if (
        block.type === 'instruction'
        || block.type === 'sectionHeading'
        || block.type === 'partHeading'
      ) {
        if (firstClozePredecessorBlockIndex < 0) {
          firstClozePredecessorBlockIndex = index
        }
        clozeChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'pageBreakHint') continue
      if (block.type === 'group') break
      break
    }
  }
  const isClozeChromeBlock = (index: number) =>
    index >= clozeChromeStartBlockIndex
    && index < firstClozeGroupBlockIndex
  const canonicalGrammarFillGroupIds =
    canonicalConsumption?.selections.find(
      (selection) =>
        selection.familyContractId === 'grammar-fill'
        && selection.mode === 'canonical',
    )?.groupIds ?? []
  const canonicalApplicationWritingGroupIds =
    canonicalConsumption?.selections.find(
      (selection) =>
        selection.familyContractId === 'application-writing'
        && selection.mode === 'canonical',
    )?.groupIds ?? []
  const lastApplicationWritingGroupBlockIndex = asset
    ? asset.content.blocks.findLastIndex(
        (block) =>
          block.type === 'group'
          && block.groupId
            === canonicalApplicationWritingGroupIds[
              canonicalApplicationWritingGroupIds.length - 1
            ],
      )
    : -1
  const followingApplicationWritingGroupId = (() => {
    if (!asset || lastApplicationWritingGroupBlockIndex < 0) return undefined
    const block = asset.content.blocks
      .slice(lastApplicationWritingGroupBlockIndex + 1)
      .find((candidate) => candidate.type === 'group')
    return block?.type === 'group' ? block.groupId : undefined
  })()
  const firstGrammarFillGroupBlockIndex = asset
    ? asset.content.blocks.findIndex(
        (block) =>
          block.type === 'group'
          && block.groupId === canonicalGrammarFillGroupIds[0],
      )
    : -1
  const lastGrammarFillGroupBlockIndex = asset
    ? asset.content.blocks.findLastIndex(
        (block) =>
          block.type === 'group'
          && block.groupId
            === canonicalGrammarFillGroupIds[
              canonicalGrammarFillGroupIds.length - 1
            ],
      )
    : -1
  const nextHeadingAfterGrammarFill = (() => {
    if (!asset || lastGrammarFillGroupBlockIndex < 0) return undefined
    const block = asset.content.blocks
      .slice(lastGrammarFillGroupBlockIndex + 1)
      .find(
        (candidate) =>
          candidate.type === 'partHeading'
          || candidate.type === 'sectionHeading',
      )
    if (!block) return undefined
    return block.type === 'partHeading'
      ? { id: block.partId, block }
      : { id: block.sectionId, block }
  })()
  const followingGrammarFillGroupId = (() => {
    if (!asset || lastGrammarFillGroupBlockIndex < 0) return undefined
    const block = asset.content.blocks
      .slice(lastGrammarFillGroupBlockIndex + 1)
      .find((candidate) => candidate.type === 'group')
    return block?.type === 'group' ? block.groupId : undefined
  })()
  let firstGrammarFillPredecessorBlockIndex = -1
  let grammarFillChromeStartBlockIndex = firstGrammarFillGroupBlockIndex
  if (asset && firstGrammarFillGroupBlockIndex >= 0) {
    for (
      let index = firstGrammarFillGroupBlockIndex - 1;
      index >= 0;
      index -= 1
    ) {
      const block = asset.content.blocks[index]
      if (
        block.type === 'instruction'
        || block.type === 'sectionHeading'
      ) {
        if (firstGrammarFillPredecessorBlockIndex < 0) {
          firstGrammarFillPredecessorBlockIndex = index
        }
        grammarFillChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'pageBreakHint') continue
      if (block.type === 'group') break
      break
    }
  }
  const isGrammarFillChromeBlock = (index: number) =>
    index >= grammarFillChromeStartBlockIndex
    && index < firstGrammarFillGroupBlockIndex
  const grammarFillPartContext = (
    asset
    && grammarFillChromeStartBlockIndex >= 0
  )
    ? asset.content.blocks
      .slice(0, grammarFillChromeStartBlockIndex)
      .findLast(
        (block): block is Extract<PaperContentBlock, { type: 'partHeading' }> =>
          block.type === 'partHeading',
      )
    : undefined
  let firstSevenChoicesPredecessorBlockIndex = -1
  let sevenChoicesChromeStartBlockIndex = firstSevenChoicesGroupBlockIndex
  if (asset && firstSevenChoicesGroupBlockIndex >= 0) {
    for (
      let index = firstSevenChoicesGroupBlockIndex - 1;
      index >= 0;
      index -= 1
    ) {
      const block = asset.content.blocks[index]
      if (
        block.type === 'instruction'
        || block.type === 'sectionHeading'
        || block.type === 'partHeading'
      ) {
        if (firstSevenChoicesPredecessorBlockIndex < 0) {
          firstSevenChoicesPredecessorBlockIndex = index
        }
        sevenChoicesChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'pageBreakHint') continue
      break
    }
  }
  const isSevenChoicesChromeBlock = (index: number) =>
    index >= sevenChoicesChromeStartBlockIndex
    && index < firstSevenChoicesGroupBlockIndex

  // one-sheet-paper: `mergedInstructionText` folds a single-group section's
  // leading 指导语 into this same hover/剪走 unit (owner-ratified rule:
  // 「指导语跟题走」) — rendered inside the card, in the same hover-highlight
  // boundary as the group's surface.
  //
  // scissor-select-feel: `showScissorLine` no longer renders a flow sibling
  // before the card — the dashed 剪刀线 is a zero-footprint overlay
  // (`.paper-browse-scissor-line`, `position: absolute`) rendered as the
  // card's own child, painted at the block-gap midpoint above the card (see
  // paperBrowsePage.css). Every non-writing group still gets exactly one
  // (either here, standalone, or via the merged-instruction render path
  // below which passes it too) — only *where it paints* changed, not *which
  // groups get one* (that's still scissorPlan, untouched). The hover
  // selection band + boundary rules live purely in CSS on
  // `.paper-browse-group-card::after` and apply to every card uniformly
  // (including writing groups, whose own internal cutline stays a separate
  // CSS-only sibling-selector rule — see paperBrowsePage.css).
  function renderGroupCard(
    groupId: string,
    index: number,
    options?: {
      mergedInstructionText?: string
      showScissorLine?: boolean
      showBottomScissorLine?: boolean
      paperEnd?: boolean
    },
  ): ReactNode {
    const group = asset?.content.groups[groupId]
    const entry = groupModels[groupId]
    const activateGroup = () => {
      if (!railGroupAnchors.has(groupId)) return
      setRailClickedAnchor(groupId)
      setActiveAnchor(groupId)
    }
    const groupConsumption = consumptionForGroup(groupId)
    const selectedFamilyContractId = groupConsumption
      ? selectedFamilyContractIdForGroup({
          consumption: groupConsumption,
          groupId,
        })
      : null
    const canonicalGroupIdentity =
      groupConsumption
      && selectedFamilyContractId
      && selectConsumerGroupMode({
        consumption: groupConsumption,
        familyContractId: selectedFamilyContractId,
        groupId,
      }).mode === 'canonical'
        ? canonicalGroupSignatures(groupConsumption, selectedFamilyContractId, groupId)
        : null
    // 写作卡的选中罩上缘另行定位（--pb-writing-cut-top，见上方量高 effect
    // 与 paperBrowsePage.css），用 modifier class 圈出来。
    const cardClassName = [
      'paper-browse-group-card',
      entry?.kind === 'writing' ? 'paper-browse-group-card--writing' : '',
      options?.paperEnd ? 'paper-browse-group-card--paper-end' : '',
    ]
      .filter(Boolean)
      .join(' ')
    const readingSuccessorGroupId =
      nextReadingGroupIdByPredecessorGroupId.get(groupId)

    return (
      <Fragment key={`group-${index}`}>
        <section
          className={cardClassName}
          data-paper-browse-anchor={groupId}
          data-paper-group-status={entry?.kind === 'unsupported' ? 'unsupported' : !entry || entry.kind === 'error' ? 'failed' : 'rendered'}
          data-canonical-group-type={group?.groupType}
          data-canonical-semantic-signature={
            canonicalGroupIdentity?.semanticSignature
          }
          data-canonical-occurrence-signature={
            canonicalGroupIdentity?.occurrenceSignature
          }
          data-canonical-seven-choices-reading-boundary-group-id={
            groupId === canonicalSevenChoicesGroupIds[0]
            && firstSevenChoicesPredecessorBlockIndex < 0
            && canonicalReadingGroupIds.length > 0
              ? canonicalReadingGroupIds[
                  canonicalReadingGroupIds.length - 1
                ]
              : undefined
          }
          data-canonical-cloze-previous-family-group-id={
            groupId === canonicalClozeGroupIds[0]
            && firstClozePredecessorBlockIndex < 0
              ? canonicalSevenChoicesGroupIds[
                  canonicalSevenChoicesGroupIds.length - 1
                ]
              : undefined
          }
          data-canonical-grammar-fill-previous-family-group-id={
            groupId === canonicalGrammarFillGroupIds[0]
            && firstGrammarFillPredecessorBlockIndex < 0
              ? canonicalClozeGroupIds[
                  canonicalClozeGroupIds.length - 1
                ]
              : undefined
          }
          aria-label={group?.title || groupId}
          data-dock-active={pickingGroups && groupId === effectiveActiveAnchor ? 'true' : undefined}
          tabIndex={pickingGroups ? -1 : undefined}
          onClick={pickingGroups ? (event) => {
            if ((event.target as Element).closest('button, a, input, select, textarea')) return
            if (window.getSelection()?.isCollapsed === false) return
            activateGroup()
          } : undefined}
          onFocus={pickingGroups ? activateGroup : undefined}
        >
          {options?.showScissorLine && (
            <div className="paper-browse-scissor-line" aria-hidden="true" />
          )}
          {options?.showBottomScissorLine && (
            <div className="paper-browse-scissor-line paper-browse-scissor-line--bottom" aria-hidden="true" />
          )}
          {/* Canonical listening already renders its section instruction in PaperSurface. */}
          {options?.mergedInstructionText && entry?.kind !== 'listening' && (
            <p
              className="paper-browse-instruction paper-browse-instruction--merged"
              data-canonical-reading-rhythm-role={
                isReadingChromeBlock(index)
                  ? 'meta_instruction'
                  : undefined
              }
              data-canonical-reading-chrome={
                isReadingChromeBlock(index) ? '' : undefined
              }
              data-canonical-seven-choices-rhythm-role={
                isSevenChoicesChromeBlock(index)
                  ? 'meta_instruction'
                  : undefined
              }
              data-canonical-seven-choices-chrome={
                isSevenChoicesChromeBlock(index) ? '' : undefined
              }
              data-canonical-seven-choices-preceding-for={
                index === firstSevenChoicesPredecessorBlockIndex
                  ? canonicalSevenChoicesGroupIds[0]
                  : undefined
              }
              data-canonical-cloze-rhythm-role={
                isClozeChromeBlock(index)
                  ? 'meta_instruction'
                  : undefined
              }
              data-canonical-cloze-chrome={
                isClozeChromeBlock(index) ? '' : undefined
              }
              data-canonical-cloze-preceding-for={
                index === firstClozePredecessorBlockIndex
                  ? canonicalClozeGroupIds[0]
                  : undefined
              }
              data-canonical-cloze-previous-family-group-id={
                index === firstClozePredecessorBlockIndex
                  ? canonicalSevenChoicesGroupIds[
                      canonicalSevenChoicesGroupIds.length - 1
                    ]
                  : undefined
              }
              data-canonical-grammar-fill-rhythm-role={
                isGrammarFillChromeBlock(index)
                  ? 'meta_instruction'
                  : undefined
              }
              data-canonical-grammar-fill-chrome={
                isGrammarFillChromeBlock(index) ? '' : undefined
              }
              data-canonical-grammar-fill-preceding-for={
                index === firstGrammarFillPredecessorBlockIndex
                  ? canonicalGrammarFillGroupIds[0]
                  : undefined
              }
              data-canonical-grammar-fill-previous-family-group-id={
                index === firstGrammarFillPredecessorBlockIndex
                  ? canonicalClozeGroupIds[
                      canonicalClozeGroupIds.length - 1
                    ]
                  : undefined
              }
            >
              {options.mergedInstructionText}
            </p>
          )}
          {/* 整块在等：照一组卷面（文章 + 题）画灰块，走门槛；读屏念「题组加载中」（DESIGN.md §5 Waiting，2026-11-15 第二轮）。 */}
          <SkeletonGate pending={!entry} label="题组加载中" skeleton={<PaperGroupSkeleton />}>
            {renderGroupBody(groupId, entry, readingSuccessorGroupId)}
          </SkeletonGate>
        </section>
      </Fragment>
    )
  }

  // 刀 2: 讲评栏身体 —— 当前题组 groupType 对应的解析面板，复用解析页
  // harness 同款五面板 + adapter。旧的"跳解析页"深读链接已退役（入口带态
  // 迁移是刀 3），身体不再只是速览+跳转，而是完整解析内容。
  function renderLectureAnalysisPanel(ctx: {
    groupId: string
    group: PaperContentGroup
    hasActiveQuestion: boolean
    activeQuestionId: string | null
    activeEvidenceId: string | null
    activeOptionLabel: string | null
  }): ReactNode {
    const { groupId, group, hasActiveQuestion, activeQuestionId, activeEvidenceId, activeOptionLabel } = ctx
    const entry = groupModels[groupId]
    const lectureEntry = lectureAnalysisByGroupId[groupId]

    if (analysisLoadError && !lectureEntry
      && ['listening', 'writing', 'cloze', 'grammarFill'].includes(group.groupType)) {
      return <p className="paper-browse-lecture-empty" role="alert">{analysisLoadError}</p>
    }

    if (lectureEntry?.kind === 'unrenderable') return renderUnrenderableLecture()

    if (group.groupType === 'sevenChoices' && entry?.kind === 'sevenChoices') {
      const chains = entry.model.chains
      if (chains.length === 0) {
        return <p className="paper-browse-lecture-empty">解析未发布</p>
      }
      return (
        <SevenChoicesAnalysisPanel
          options={entry.model.options}
          chain={activeQuestionId ? chains.find((chain) => chain.questionId === activeQuestionId) ?? null : null}
          hasActiveQuestion={hasActiveQuestion}
          activeOptionLabel={activeOptionLabel}
          onSelectOption={(label) => handleLectureSelectOption(label, null)}
          answerHidden={answerHidden}
        />
      )
    }

    if (group.groupType === 'reading' && entry?.kind === 'reading') {
      const analysis = activeQuestionId ? entry.model.analysisByQuestionId[activeQuestionId] ?? null : null
      return (
        <PaperAssetAnalysisPanel
          // BUB-522：整篇材料挪到「整篇」视图，单题视图只讲这道题。
          teachingContent={null}
          analysis={analysis}
          hasActiveQuestion={hasActiveQuestion}
          activeOptionLabel={activeOptionLabel}
          activeEvidenceId={activeEvidenceId}
          onSelectOption={handleLectureSelectOption}
          onSelectEvidence={handleLectureSelectEvidence}
        />
      )
    }

    if (group.groupType === 'cloze') {
      if (lectureEntry?.kind === 'cloze') {
        const analysis = activeQuestionId
          ? lectureEntry.model.analysisByQuestionId[activeQuestionId] ?? null
          : null
        return (
          <ClozeAnalysisPanel
            analysis={analysis}
            hasActiveQuestion={hasActiveQuestion}
            activeOptionLabel={activeOptionLabel}
            activeEvidenceId={activeEvidenceId}
            onSelectOption={handleLectureSelectOption}
            onSelectEvidence={handleLectureSelectEvidence}
          />
        )
      }
      return (
        // 加载中由调用处的 SkeletonGate 画灰块（2026-11-15 第二轮，原来这里写「解析加载中…」）。
        <p className="paper-browse-lecture-empty">解析未发布</p>
      )
    }

    if (group.groupType === 'grammarFill') {
      if (lectureEntry?.kind === 'grammarFill') {
        const analysis = activeQuestionId
          ? lectureEntry.model.analysisByQuestionId[activeQuestionId] ?? null
          : null
        return (
          <GrammarFillAnalysisPanel
            analysis={analysis}
            hasActiveQuestion={hasActiveQuestion}
            activeEvidenceId={activeEvidenceId}
            onSelectEvidence={handleLectureSelectEvidence}
          />
        )
      }
      return (
        // 加载中由调用处的 SkeletonGate 画灰块（2026-11-15 第二轮，原来这里写「解析加载中…」）。
        <p className="paper-browse-lecture-empty">解析未发布</p>
      )
    }

    if (group.groupType === 'writing') {
      if (lectureEntry?.kind === 'writing') {
        const sourceTaskType = writingTaskTypeForSurface({
          asset,
          consumption: consumptionForGroup(groupId),
          groupId,
        })
        const retainedLecture = getRetainedWritingLecture({
          lectureOpen,
          panelGroupId,
          groupId,
          sourceTaskType,
          analysis: lectureEntry.analysis,
        })
        const writingLectureV4 = getWritingLectureV4({
          lectureOpen,
          panelGroupId,
          groupId,
          sourceTaskType,
          analysis: lectureEntry.analysis,
        })
        if (writingLectureV4) {
          return (
            <WritingLectureV4Rail
              lecture={writingLectureV4}
              variant={essayVariantByGroupId[groupId] ?? 'standard'}
            />
          )
        }
        if (retainedLecture?.reviewCard) {
          return <RetainedReviewCard reviewCard={retainedLecture.reviewCard} />
        }
        if (sourceTaskType === 'application' || lectureEntry.analysis.taskType === 'application') {
          return <p className="paper-browse-lecture-empty">解析未发布</p>
        }
        return <ContinuationAnalysisPanel analysis={lectureEntry.analysis} />
      }
      return (
        // 加载中由调用处的 SkeletonGate 画灰块（2026-11-15 第二轮，原来这里写「解析加载中…」）。
        <p className="paper-browse-lecture-empty">解析未发布</p>
      )
    }

    return <p className="paper-browse-lecture-empty">解析未发布</p>
  }

  /** 解析在、但这组显示不出来（BUB-629）。data-lecture-state 给走查认。 */
  function renderUnrenderableLecture(): ReactNode {
    return <p className="paper-browse-lecture-empty" role="alert" data-lecture-state="unrenderable">{LECTURE_UNRENDERABLE_TEXT}</p>
  }

  /** 「整篇」视图的材料：简介、（完形）情感线、篇章结构 / 全文译文 / 长难句。完形和语法填空的解析按需补拉，没到时为空。 */
  function objectiveWholeMaterial(groupId: string, group: PaperContentGroup): {
    overview: string
    arc: string
    teachingContent: ObjectiveTeachingView | null
  } | null {
    const entry = groupModels[groupId]
    if (group.groupType === 'reading' && entry?.kind === 'reading') {
      return { overview: entry.model.overview ?? '', arc: '', teachingContent: entry.model.teachingContent ?? null }
    }
    if (group.groupType === 'sevenChoices' && entry?.kind === 'sevenChoices') {
      return { overview: entry.model.overview ?? '', arc: '', teachingContent: entry.model.teachingContent ?? null }
    }
    const lectureEntry = lectureAnalysisByGroupId[groupId]
    if (group.groupType === 'cloze' && lectureEntry?.kind === 'cloze') {
      const view = lectureEntry.model.groupView
      return view ? { overview: view.overview, arc: view.affectiveArc, teachingContent: view.teachingContent } : null
    }
    if (group.groupType === 'grammarFill' && lectureEntry?.kind === 'grammarFill') {
      const view = lectureEntry.model.groupView
      return view ? { overview: view.overview, arc: '', teachingContent: view.teachingContent } : null
    }
    return null
  }

  // 讲评栏内容只跟左边的显式点选；没有点选时走空态。
  function renderLecturePanel(): ReactNode {
    if (!asset) return null
    // similar-rail (E2): once a fetch has been made, the result view stays
    // until the user returns or clicks another question.
    if (similarView === 'similar' && similarSeed) {
      return (
        <Suspense fallback={null}>
          <SimilarQuestionsRailView
            seed={{
              mode: similarSeed.mode,
              groupTitle: similarSeed.groupTitle,
              questionNo: similarSeed.questionNo,
              groupTypeLabel: similarSeed.groupTypeLabel,
              recipeSummary: similarSeed.recipeSummary,
            }}
            request={similarRequest}
            questionGroupById={questionGroupById}
            selectedGroupIds={similarSelectedGroupIds}
            onToggleGroup={handleSimilarToggleGroup}
            onBack={() => setSimilarView('analysis')}
            onRetry={handleSimilarRetry}
            onAddToDraft={() => void handleSimilarAddToDraft(similarSelectedGroupIds)}
            onRetryAdd={ids => void handleSimilarAddToDraft(ids, true)}
            toastMessage={similarToast}
            onToastClose={() => setSimilarToast(null)}
          />
        </Suspense>
      )
    }
    const groupId = panelGroupId
    const group = groupId ? asset.content.groups[groupId] : undefined
    if (!groupId || !group) {
      return <p className="paper-browse-lecture-empty">选一道题看讲评</p>
    }
    const range = buildGroupRangeLabel(asset, group)
    const answerRow = buildAnswerRowText(asset, group, answerHidden)
    // 阅读、七选五、完形、语法填空同一套讲评栏（Owner 2026-12-21「跟阅读统一」）：栏顶「整篇 | 题号 答案 …」，
    // 「整篇」= 简介 + 篇章结构 / 全文译文 / 长难句卡片，单题只讲这一题。
    const objectiveGroup = OBJECTIVE_LECTURE_GROUP_TYPES.has(group.groupType)
    const wholeMaterial = objectiveGroup ? objectiveWholeMaterial(groupId, group) : null
    const readingQuestions = objectiveGroup
      ? group.questionIds
          .map((questionId) => ({
            questionId,
            question: asset.content.questions[questionId],
            answer: asset.answerKey.answers[questionId]?.answer ?? null,
          }))
          .filter((item) => item.question)
          .sort((a, b) => a.question.questionNo - b.question.questionNo)
      : []
    let lectureTitle: string | null = group.title
    if (group.groupType === 'reading') lectureTitle = readingLectureLabel(group.title)
    if (group.groupType !== 'writing') {
      const canonicalTitle = sheetReadingLabel(groupId) ?? canonicalRailLabel(consumptionForGroup(groupId), groupId)
      if (canonicalTitle) {
        lectureTitle = canonicalTitle
      }
    }
    if (group.groupType === 'writing' && consumptionForGroup(groupId)) {
      lectureTitle = canonicalWritingNavigationChrome({
        consumption: consumptionForGroup(groupId)!,
        groupId,
        renderedGroupIds: asset.content.blocks.flatMap((block) =>
          block.type === 'group' ? [block.groupId] : [],
        ),
      })?.section?.text ?? null
    }
    const selectedQuestionId = lectureSelection?.groupId === groupId ? lectureSelection.questionId : null
    const visibleListening = lectureAnalysisByGroupId[groupId]
    const selectedMaterial = visibleListening?.kind === 'listening' && selectedQuestionId
      ? Object.values(visibleListening.analysis.materials).find(({ questionIds }) => questionIds.includes(selectedQuestionId))
      : null
    const playbackQuestion = followPlayback && playbackGroup?.groupId === groupId && playingSegment
      && selectedMaterial?.segmentId !== playingSegment.segmentId ? playingSegment.firstQuestionId : null
    const activeQuestionId = playbackQuestion ?? selectedQuestionId
    if (group.groupType === 'listening') {
      const lectureEntry = lectureAnalysisByGroupId[groupId]
      return <ListeningAnalysisPanel
        title={lectureTitle ?? group.title}
        answers={answerRow}
        analysis={lectureEntry?.kind === 'listening' ? lectureEntry.analysis : undefined}
        groupQuestionIds={group.questionIds}
        activeQuestionId={activeQuestionId}
        segments={audioSegments ?? []}
        segmentAudio={mountedAudio}
        playback={audioSegments?.length && activeAudio && (playingSegment?.audio === activeAudio || followPlayback)
          ? { audio: activeAudio, segmentId: playingSegment?.audio === activeAudio ? playingSegment.segmentId : null }
          : null}
        onActivate={activateAudio}
        onReturnToPlayback={!followPlayback && playbackGroup ? () => setFollowPlayback(true) : undefined}
        fontError={analysisLoadError}
        unavailable={lectureAnalysisLoading ? '解析加载中…'
          : lectureEntry?.kind === 'unrenderable' ? LECTURE_UNRENDERABLE_TEXT : '解析未发布'}
        answerHidden={projectorActive ? answerHidden : undefined}
        onRevealAnswer={(questionId) => setAnswerRevealed(questionId, true)}
      />
    }
    const hasActiveQuestion = Boolean(activeQuestionId)
    const activeEvidenceId = hasActiveQuestion ? lectureSelection?.evidenceId ?? null : null
    const activeOptionLabel = hasActiveQuestion ? lectureSelection?.optionLabel ?? null : null
    // 阅读「整篇」：没选题，或在分段条上点了「整篇」。这时下面是简介 + 篇章结构 / 全文译文 / 长难句卡片，不出单题讲解。
    const readingWhole = objectiveGroup && (readingWholeGroupId === groupId || !activeQuestionId)
    return (
      <div className="paper-browse-lecture-body">
        {objectiveGroup ? (
          <>
            <div className="paper-browse-reading-header">
              {lectureTitle && <h4 className="paper-browse-lecture-title">{lectureTitle}</h4>}
            </div>
            {readingQuestions.length > 0 && (
              <SegmentedField
                className={readingQuestions.length > 5 ? 'paper-browse-reading-switch paper-browse-reading-switch--wrap' : 'paper-browse-reading-switch'}
                label={`${lectureTitle ?? group.title}：整篇或题目`}
                hideLabel
                wrap={readingQuestions.length > 5}
                value={readingWhole ? 'whole' : activeQuestionId ?? 'whole'}
                options={[
                  { value: 'whole', label: '整篇' },
                  ...readingQuestions.map(({ questionId, question, answer: officialAnswer }) => {
                    // 投屏先藏后显：没显过的题只露题号。
                    const answer = answerHidden(questionId) ? null : officialAnswer
                    return { value: questionId, label: answer ? `${question.questionNo} ${answer}` : String(question.questionNo) }
                  }),
                ]}
                onChange={(value) => {
                  if (value === 'whole') {
                    setReadingWholeGroupId(groupId)
                    // 和阅读「整篇」收掉跨栏连线一样，七选五「整篇」收掉卷面那一题的线索高亮。
                    if (group.groupType === 'sevenChoices') setOpenSevenChoiceQuestionIds([])
                  } else selectLectureQuestion(groupId, value)
                }}
              />
            )}
          </>
        ) : (
          <>
            {lectureTitle && (
              <h4 className="paper-browse-lecture-title">
                {lectureTitle}
                {range && <span className="paper-browse-lecture-range"> · {range}</span>}
              </h4>
            )}
            {answerRow && <p className="paper-browse-answer-row">{answerRow}</p>}
          </>
        )}
        <ContentSwap
          className="paper-browse-lecture-analysis"
          swapKey={`${groupId}:${readingWhole ? 'whole' : activeQuestionId ?? 'none'}`}
          onSwap={() => {
            // 只有换题才回滚（换「整篇」不动），和原来 lectureQuestionKey 的口径一样。
            if (lectureQuestionKeyRef.current !== lectureQuestionKey) {
              lectureQuestionKeyRef.current = lectureQuestionKey
              scrollLectureBackToSwitch()
            }
          }}
        >
          {/* 讲解区整块在等（完形 / 语法填空 / 写作的解析按需补拉）：照解析面板画灰块，走门槛；读屏念「解析加载中」
              （DESIGN.md §5 Waiting，2026-11-15 第二轮，原来是一行「解析加载中…」）。 */}
          <SkeletonGate
            pending={lectureAnalysisLoading && !lectureAnalysisByGroupId[groupId]
              && (LECTURE_FETCHED_GROUP_TYPES.includes(group.groupType)
                // 阅读、七选五也等这一批；已经选好题时先画灰块，不写「解析未发布」（从小卡进讲评时题和讲评同时开）。
                || (hasActiveQuestion && ['reading', 'sevenChoices'].includes(group.groupType)))}
            label="解析加载中"
            skeleton={<LectureAnalysisSkeleton />}
          >
            {activeQuestionId && answerHidden(activeQuestionId) ? (
              <ProjectorAnswerCover onReveal={() => setAnswerRevealed(activeQuestionId, true)} />
            ) : (
              <>
                {projectorActive && activeQuestionId && group.groupType !== 'writing' && (
                  <Button tone="quiet" size="sm" className="paper-browse-projector-hide"
                    onClick={() => setAnswerRevealed(activeQuestionId, false)}>
                    收起答案
                  </Button>
                )}
                {readingWhole ? (
                  <div className="paper-browse-reading-whole">
                    {lectureAnalysisByGroupId[groupId]?.kind === 'unrenderable' && renderUnrenderableLecture()}
                    {wholeMaterial?.overview && <p className="paper-browse-reading-overview">{wholeMaterial.overview}</p>}
                    {wholeMaterial?.arc && <p className="paper-browse-reading-overview paper-browse-reading-arc">{wholeMaterial.arc}</p>}
                    {wholeMaterial?.teachingContent
                      ? <ObjectiveTeachingContent content={wholeMaterial.teachingContent} discourseOpen />
                      : !wholeMaterial?.overview && lectureAnalysisByGroupId[groupId]?.kind !== 'unrenderable' && (analysisLoadError && LECTURE_FETCHED_GROUP_TYPES.includes(group.groupType)
                        ? <p className="paper-browse-lecture-empty" role="alert">{analysisLoadError}</p>
                        : <p className="paper-browse-lecture-empty">选一道题看讲评</p>)}
                  </div>
                ) : renderLectureAnalysisPanel({
                  groupId,
                  group,
                  hasActiveQuestion,
                  activeQuestionId,
                  activeEvidenceId,
                  activeOptionLabel,
                })}
                {!readingWhole && readingCards.lectureEntries(groupId, activeQuestionId)}
              </>
            )}
          </SkeletonGate>
        </ContentSwap>
        {/* similar-rail (E2/E6), 已拍板设计 1: 当前选中题的解析下方「配相似」
            /「相似篇章」CTA——无选中题不渲染；只对 v2 引擎支持的四个题型
            (program.md Q5) 渲染，写作/听力题组即便被选中也不出现这个按钮。
            E6: cloze/sevenChoices 的小题相似已下线——CTA 保留原位，文案改
            「相似篇章」，点击改调 /api/similar-passages（种子=当前题组）。 */}
        {!lectureActionBar && renderSimilarCta(groupId, group, hasActiveQuestion, activeQuestionId)}
      </div>
    )
  }

  /** 「配相似 / 相似篇章」键：≥1440 停靠时放进讲评栏底的固定条（BUB-522），其余宽度和投屏照旧跟在解析下面。 */
  function renderSimilarButton(groupId: string, group: PaperContentGroup, hasActiveQuestion: boolean, activeQuestionId: string | null): ReactNode {
    if (!asset || reviewRevision || !hasActiveQuestion || !activeQuestionId || !SIMILAR_SUPPORTED_GROUP_TYPES.has(group.groupType) || projectorActive) return null
    return (
            <Button
              tone="primary"
              size="sm"
              className="similar-btn"
              icon={<RefreshCw aria-hidden="true" size={16} />}
              onClick={() => {
                const mode = SIMILAR_PASSAGES_MODE_GROUP_TYPES.has(group.groupType) ? 'passages' : 'questions'
                // 篇章模式种子=整个题组，不带题号（CR SW-2）
                const questionNo = mode === 'passages' ? null : asset.content.questions[activeQuestionId]?.questionNo ?? null
                handleSimilarCtaClick({
                  mode,
                  questionId: activeQuestionId,
                  groupId,
                  groupTitle: group.title,
                  questionNo,
                  groupTypeLabel: SIMILAR_GROUP_TYPE_LABEL[group.groupType] ?? group.groupType,
                  recipeSummary: SIMILAR_RECIPE_SUMMARY[group.groupType] ?? '',
                })
              }}
            >
              {SIMILAR_PASSAGES_MODE_GROUP_TYPES.has(group.groupType) ? '相似篇章' : '配相似'}
            </Button>
    )
  }

  function renderSimilarCta(groupId: string, group: PaperContentGroup, hasActiveQuestion: boolean, activeQuestionId: string | null): ReactNode {
    const button = renderSimilarButton(groupId, group, hasActiveQuestion, activeQuestionId)
    if (!button) return null
    // owner 拍板 2026-07-10：按钮在最左，说明文字跟在右边
    return <div className="similar-cta">{button}</div>
  }

  function renderDraftButton(className: string): ReactNode {
    return (
      <Button
        tone="strong"
        size="sm"
        className={className}
        onClick={() => onOpenDraftPaperWorkbench(currentDraftPaperId)}
        aria-label={currentDraftGroupCount === null ? '草稿卷' : `草稿卷（${currentDraftGroupCount} 组）：打开草稿卷`}
        disabled={!currentDraftPaperId || !currentDraftGroupCount}
        icon={<BoardList size={16} />}
      >
        {currentDraftGroupCount === null ? '草稿卷' : `草稿卷（${currentDraftGroupCount} 组）`}
      </Button>
    )
  }

  /** 讲评栏底固定条（BUB-522）：左「配相似 / 相似篇章」（看解析且选了题才有），右「草稿卷（N 组）」。 */
  function renderLectureActionBar(): ReactNode {
    if (!asset || !lectureActionBar) return null
    const groupId = panelGroupId
    const group = groupId ? asset.content.groups[groupId] : undefined
    const selectedQuestionId = group && lectureSelection?.groupId === groupId ? lectureSelection.questionId : null
    const similarButton = similarView === 'similar' || !groupId || !group
      ? null
      : renderSimilarButton(groupId, group, Boolean(selectedQuestionId), selectedQuestionId)
    return (
      <StickyActionBar surface="paper" liftToasts={false} className="paper-browse-lecture-actions">
        {similarButton}
        {!showGroupDock && renderDraftButton('paper-browse-lecture-draft')}
      </StickyActionBar>
    )
  }

  function renderBlock(block: PaperContentBlock, index: number): ReactNode {
    switch (block.type) {
      case 'partHeading':
        return (
          <h2
            key={`part-${index}`}
            className="paper-browse-part-heading"
            data-paper-browse-anchor={block.partId}
            data-canonical-reading-rhythm-role={
              isReadingChromeBlock(index) ? 'part_title' : undefined
            }
            data-canonical-reading-chrome={
              isReadingChromeBlock(index) ? '' : undefined
            }
            data-canonical-reading-preceding-for={
              index === firstReadingPredecessorBlockIndex
                ? canonicalReadingGroupIds[0]
                : undefined
            }
            data-canonical-reading-preceding-kind={
              index === firstReadingPredecessorBlockIndex
                ? 'reading_heading'
                : undefined
            }
            data-canonical-seven-choices-rhythm-role={
              isSevenChoicesChromeBlock(index) ? 'part_title' : (
                block.partId === nextHeadingAfterSevenChoices?.id
                  ? 'next_section'
                  : undefined
              )
            }
            data-canonical-seven-choices-chrome={
              isSevenChoicesChromeBlock(index) ? '' : undefined
            }
            data-canonical-seven-choices-preceding-for={
              index === firstSevenChoicesPredecessorBlockIndex
                ? canonicalSevenChoicesGroupIds[0]
                : undefined
            }
            data-canonical-seven-choices-following-for={
              block.partId === nextHeadingAfterSevenChoices?.id
                ? canonicalSevenChoicesGroupIds[
                    canonicalSevenChoicesGroupIds.length - 1
                  ]
                : undefined
            }
            data-canonical-cloze-rhythm-role={
              isClozeChromeBlock(index) ? 'part_title' : (
                block.partId === nextHeadingAfterCloze?.id
                  ? 'next_section'
                  : undefined
              )
            }
            data-canonical-cloze-chrome={
              isClozeChromeBlock(index) ? '' : undefined
            }
            data-canonical-cloze-preceding-for={
              index === firstClozePredecessorBlockIndex
                ? canonicalClozeGroupIds[0]
                : undefined
            }
            data-canonical-cloze-previous-family-group-id={
              index === firstClozePredecessorBlockIndex
                ? canonicalSevenChoicesGroupIds[
                    canonicalSevenChoicesGroupIds.length - 1
                  ]
                : undefined
            }
            data-canonical-cloze-following-for={
              block.partId === nextHeadingAfterCloze?.id
                ? canonicalClozeGroupIds[
                    canonicalClozeGroupIds.length - 1
                  ]
                : undefined
            }
            data-canonical-grammar-fill-rhythm-role={
              block.partId === grammarFillPartContext?.partId
                ? 'part_context'
                : isGrammarFillChromeBlock(index) ? 'part_context' : (
                block.partId === nextHeadingAfterGrammarFill?.id
                  ? 'next_section'
                  : undefined
              )
            }
            data-canonical-grammar-fill-chrome={
              isGrammarFillChromeBlock(index) ? '' : undefined
            }
            data-canonical-grammar-fill-following-for={
              block.partId === nextHeadingAfterGrammarFill?.id
                ? canonicalGrammarFillGroupIds[
                    canonicalGrammarFillGroupIds.length - 1
                  ]
                : undefined
            }
          >
            {renderSectionHeadingText(block.text)}
          </h2>
        )
      case 'sectionHeading': {
        const followsReading =
          block.sectionId === nextSectionAfterReading?.sectionId
        return (
          <h3
            key={`section-${index}`}
            className="paper-browse-section-heading"
            data-paper-browse-anchor={block.sectionId}
            data-canonical-reading-rhythm-role={
              isReadingChromeBlock(index)
                ? 'subsection'
                : followsReading ? 'next_section' : undefined
            }
            data-canonical-reading-chrome={
              isReadingChromeBlock(index) ? '' : undefined
            }
            data-canonical-reading-following-for={
              followsReading
                ? canonicalReadingGroupIds[
                    canonicalReadingGroupIds.length - 1
                  ]
                : undefined
            }
            data-canonical-reading-preceding-for={
              index === firstReadingPredecessorBlockIndex
                ? canonicalReadingGroupIds[0]
                : undefined
            }
            data-canonical-reading-preceding-kind={
              index === firstReadingPredecessorBlockIndex
                ? 'reading_heading'
                : undefined
            }
            data-canonical-seven-choices-rhythm-role={
              isSevenChoicesChromeBlock(index) ? 'subsection' : (
                block.sectionId === nextHeadingAfterSevenChoices?.id
                  ? 'next_section'
                  : undefined
              )
            }
            data-canonical-seven-choices-chrome={
              isSevenChoicesChromeBlock(index) ? '' : undefined
            }
            data-canonical-seven-choices-preceding-for={
              index === firstSevenChoicesPredecessorBlockIndex
                ? canonicalSevenChoicesGroupIds[0]
                : undefined
            }
            data-canonical-seven-choices-reading-boundary-group-id={
              block.sectionId === nextSectionAfterReading?.sectionId
                ? canonicalReadingGroupIds[
                    canonicalReadingGroupIds.length - 1
                  ]
                : undefined
            }
            data-canonical-seven-choices-following-for={
              block.sectionId === nextHeadingAfterSevenChoices?.id
                ? canonicalSevenChoicesGroupIds[
                    canonicalSevenChoicesGroupIds.length - 1
                  ]
                : undefined
            }
            data-canonical-cloze-rhythm-role={
              isClozeChromeBlock(index) ? 'subsection' : (
                block.sectionId === nextHeadingAfterCloze?.id
                  ? 'next_section'
                  : undefined
              )
            }
            data-canonical-cloze-chrome={
              isClozeChromeBlock(index) ? '' : undefined
            }
            data-canonical-cloze-preceding-for={
              index === firstClozePredecessorBlockIndex
                ? canonicalClozeGroupIds[0]
                : undefined
            }
            data-canonical-cloze-previous-family-group-id={
              index === firstClozePredecessorBlockIndex
                ? canonicalSevenChoicesGroupIds[
                    canonicalSevenChoicesGroupIds.length - 1
                  ]
                : undefined
            }
            data-canonical-cloze-following-for={
              block.sectionId === nextHeadingAfterCloze?.id
                ? canonicalClozeGroupIds[
                    canonicalClozeGroupIds.length - 1
                  ]
                : undefined
            }
            data-canonical-grammar-fill-rhythm-role={
              isGrammarFillChromeBlock(index) ? 'subsection' : (
                block.sectionId === nextHeadingAfterGrammarFill?.id
                  ? 'next_section'
                  : undefined
              )
            }
            data-canonical-grammar-fill-chrome={
              isGrammarFillChromeBlock(index) ? '' : undefined
            }
            data-canonical-grammar-fill-preceding-for={
              index === firstGrammarFillPredecessorBlockIndex
                ? canonicalGrammarFillGroupIds[0]
                : undefined
            }
            data-canonical-grammar-fill-previous-family-group-id={
              index === firstGrammarFillPredecessorBlockIndex
                ? canonicalClozeGroupIds[
                    canonicalClozeGroupIds.length - 1
                  ]
                : undefined
            }
            data-canonical-grammar-fill-following-for={
              block.sectionId === nextHeadingAfterGrammarFill?.id
                ? canonicalGrammarFillGroupIds[
                    canonicalGrammarFillGroupIds.length - 1
                  ]
                : undefined
            }
          >
            {renderSectionHeadingText(block.text)}
          </h3>
        )
      }
      case 'instruction': {
        // one-sheet-paper: a single-group section's leading 指导语 gets
        // folded into that group's own hover/剪走 unit (scissorPlan,
        // computed above) instead of rendering standalone here — the
        // scissor line renders as part of that merged unit, not as a
        // separate sibling before this paragraph.
        const merged = scissorPlan.mergedGroupByInstructionIndex.get(index)
        if (merged) {
          return renderGroupCard(merged.groupId, index, {
            mergedInstructionText: merged.instructionText,
            showScissorLine: true,
            // 并组卡渲染在 instruction 的 index 上，节末集合按 group 块
            // 自己的 index（本卡的下一块）记账。
            showBottomScissorLine: scissorPlan.bottomLineGroupIndices.has(index + 1),
            paperEnd: scissorPlan.paperEndGroupIndices.has(index + 1),
          })
        }
        return (
          <p
            key={`instruction-${index}`}
            className="paper-browse-instruction"
            data-paper-browse-anchor={block.instructionId}
            data-canonical-reading-rhythm-role={
              isReadingChromeBlock(index)
                ? 'meta_instruction'
                : undefined
            }
            data-canonical-reading-chrome={
              isReadingChromeBlock(index) ? '' : undefined
            }
            data-canonical-reading-preceding-for={
              index === firstReadingPredecessorBlockIndex
                ? canonicalReadingGroupIds[0]
                : undefined
            }
            data-canonical-reading-preceding-kind={
              index === firstReadingPredecessorBlockIndex
                ? 'reading_heading'
                : undefined
            }
            data-canonical-seven-choices-rhythm-role={
              isSevenChoicesChromeBlock(index)
                ? 'meta_instruction'
                : undefined
            }
            data-canonical-seven-choices-chrome={
              isSevenChoicesChromeBlock(index) ? '' : undefined
            }
            data-canonical-seven-choices-preceding-for={
              index === firstSevenChoicesPredecessorBlockIndex
                ? canonicalSevenChoicesGroupIds[0]
                : undefined
            }
            data-canonical-cloze-rhythm-role={
              isClozeChromeBlock(index)
                ? 'meta_instruction'
                : undefined
            }
            data-canonical-cloze-chrome={
              isClozeChromeBlock(index) ? '' : undefined
            }
            data-canonical-cloze-preceding-for={
              index === firstClozePredecessorBlockIndex
                ? canonicalClozeGroupIds[0]
                : undefined
            }
            data-canonical-cloze-previous-family-group-id={
              index === firstClozePredecessorBlockIndex
                ? canonicalSevenChoicesGroupIds[
                    canonicalSevenChoicesGroupIds.length - 1
                  ]
                : undefined
            }
            data-canonical-grammar-fill-rhythm-role={
              isGrammarFillChromeBlock(index)
                ? 'meta_instruction'
                : undefined
            }
            data-canonical-grammar-fill-chrome={
              isGrammarFillChromeBlock(index) ? '' : undefined
            }
            data-canonical-grammar-fill-preceding-for={
              index === firstGrammarFillPredecessorBlockIndex
                ? canonicalGrammarFillGroupIds[0]
                : undefined
            }
            data-canonical-grammar-fill-previous-family-group-id={
              index === firstGrammarFillPredecessorBlockIndex
                ? canonicalClozeGroupIds[
                    canonicalClozeGroupIds.length - 1
                  ]
                : undefined
            }
          >
            {block.text}
          </p>
        )
      }
      case 'group':
        return renderGroupCard(block.groupId, index, {
          showScissorLine: scissorPlan.scissorGroupIndices.has(index),
          showBottomScissorLine: scissorPlan.bottomLineGroupIndices.has(index),
          paperEnd: scissorPlan.paperEndGroupIndices.has(index),
        })
      case 'pageBreakHint':
        return <div key={`pagebreak-${index}`} className="paper-browse-pagebreak" aria-hidden="true" />
      default:
        // notice / exampleQuestion / questionRange / answerBox and any
        // future block type: render a placeholder row, never crash.
        return (
          <div key={`placeholder-${index}`} className="paper-browse-placeholder">
            该内容类型（{block.type}）本页暂不支持预览。
          </div>
        )
    }
  }

  function renderQuietRail(compact: boolean): ReactNode {
    return (
      <div
        ref={railPanelRef}
        className={`paper-browse-rail-panel${
          compact ? ' paper-browse-rail-panel--compact' : ''
        }`}
      >
        {railActivePlate && (
          <span
            key={railActivePlate.revision}
            className={`paper-browse-rail-current paper-browse-rail-current--${railActivePlate.motion}`}
            aria-hidden="true"
            style={{
              width: `${railActivePlate.width}px`,
              height: `${railActivePlate.height}px`,
              transform: `translate(${railActivePlate.left}px, ${railActivePlate.top}px)`,
            }}
          />
        )}
        {railParts.map((part, partIndex) => (
          <div
            // A draft sheet can hold two writing parts from different
            // source papers with the same part id (BUB-325).
            key={`${part.anchor}:${partIndex}`}
            className={`paper-browse-rail-part${
              partIndex === 0 ? ' paper-browse-rail-part--first' : ''
            }`}
          >
            {part.name && (
              <button
                type="button"
                className="paper-browse-rail-part-head"
                aria-label={`${part.name}，前往本部分第一个题组`}
                onClick={() => scrollToAnchor(part.anchor)}
              >
                <span className="paper-browse-rail-part-name">{part.name}</span>
              </button>
            )}
            <FluidHoverList
              as="div"
              axis="y"
              itemSelector=".paper-browse-rail-group"
              className="paper-browse-rail-group-list"
              gapClick={false}
            >
              {part.groups.map((g) => {
                const isActive = g.anchor === effectiveActiveAnchor
                const card = questionGroupById.get(g.anchor)
                // Use the same task name in both rail widths, with
                // 「书面表达」 for the national-legacy application slot.
                const canonicalTitle = sheetReadingLabel(g.anchor) ?? canonicalRailLabel(consumptionForGroup(g.anchor), g.anchor)
                const fullTitle = canonicalTitle ?? railFullLabel(g.title, card)
                const displayTitle = railShortLabel(fullTitle)
                const inCurrentDraft = card?.draftPaperButtonState === 'in_current_draft'
                const ariaLabel = inCurrentDraft
                  ? `${fullTitle}，已在草稿卷`
                  : fullTitle
                return (
                  <button
                    key={g.anchor}
                    type="button"
                    data-paper-browse-rail-anchor={g.anchor}
                    className={`paper-browse-rail-group${
                      isActive ? ' paper-browse-rail-group--active' : ''
                    }`}
                    aria-current={isActive ? 'true' : undefined}
                    aria-label={ariaLabel}
                    title={fullTitle}
                    onClick={() => scrollToAnchor(g.anchor)}
                  >
                    <span className="paper-browse-rail-group-label">
                      <span className="paper-browse-rail-group-title">{displayTitle}</span>
                      {inCurrentDraft && (
                        <span
                          className="paper-browse-rail-scissors"
                          title="已在草稿卷"
                          aria-label="已在草稿卷"
                        >
                          <Scissors size={14} />
                        </span>
                      )}
                    </span>
                  </button>
                )
              })}
            </FluidHoverList>
          </div>
        ))}
      </div>
    )
  }

  // 投屏切题顺序：照卷面从上到下，每道小题一站（写作每篇一站）。
  const projectorStops = useMemo(() => {
    if (!asset) return []
    const stops: { groupId: string; questionId: string }[] = []
    const seen = new Set<string>()
    for (const block of asset.content.blocks) {
      if (block.type !== 'group' || seen.has(block.groupId)) continue
      seen.add(block.groupId)
      const group = asset.content.groups[block.groupId]
      if (!group) continue
      const questionIds = group.questionIds
        .filter((questionId) => asset.content.questions[questionId])
        .sort((a, b) => asset.content.questions[a].questionNo - asset.content.questions[b].questionNo)
      for (const questionId of group.groupType === 'writing' ? questionIds.slice(0, 1) : questionIds) {
        stops.push({ groupId: block.groupId, questionId })
      }
    }
    return stops
  }, [asset])

  function scrollProjectorQuestionIntoView(groupId: string, questionId: string | null): void {
    const scroller = scrollerRef.current
    // 完形、七选五、语法填空先找文中的空（blank:…，和题号同尾），其次题干，都没有就到题组开头。
    const blankId = questionId?.replace(/^question:/, 'blank:')
    const target = (blankId ? scroller?.querySelector<HTMLElement>(`[data-paper-blank-id="${cssAttr(blankId)}"]`) : null)
      ?? (questionId ? scroller?.querySelector<HTMLElement>(`[data-paper-question-id="${cssAttr(questionId)}"]`) : null)
    // 不做平滑滚动：投屏上一跳到位最清楚，也照顾 prefers-reduced-motion。
    if (target) target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' })
    else scroller?.querySelector<HTMLElement>(`[data-paper-browse-anchor="${cssAttr(groupId)}"]`)
      ?.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'auto' })
  }

  // 开关投屏会把卷面放大一倍，原来看的那道题被挤走；放大量好以后滚回当前题（深链带 projector=1 进来也走这里）。
  const projectorScrollRef = useRef({ projectorActive, selectionKey: '' })
  useLayoutEffect(() => {
    const previous = projectorScrollRef.current
    const selectionKey = lectureSelection ? `${lectureSelection.groupId}|${lectureSelection.questionId ?? ''}` : ''
    projectorScrollRef.current = { projectorActive, selectionKey }
    if (!lectureSelection) return
    const toggled = previous.projectorActive !== projectorActive
    const firstSelection = projectorActive && previous.selectionKey === '' && selectionKey !== ''
    if (!toggled && !firstSelection) return
    const { groupId, questionId } = lectureSelection
    // 等这一轮里新的放大倍数提交（放大倍数的 layout effect 在同一次提交里 setState）再量位置。
    window.requestAnimationFrame(() => {
      suppressScrollspyClear()
      scrollProjectorQuestionIntoView(groupId, questionId)
    })
  }, [projectorActive, lectureSelection])

  function goToProjectorStop(step: 1 | -1): void {
    if (projectorStops.length === 0) return
    const current = lectureSelection?.questionId
      ? projectorStops.findIndex((stop) => stop.questionId === lectureSelection.questionId)
      : -1
    let index: number
    if (current >= 0) index = current + step
    else if (lectureSelection?.groupId) {
      // 只选了题组（没选小题）：→ 到这组第一题，← 到上一组最后一题。
      const first = projectorStops.findIndex((stop) => stop.groupId === lectureSelection.groupId)
      index = first < 0 ? 0 : step === 1 ? first : first - 1
    } else index = step === 1 ? 0 : projectorStops.length - 1
    const stop = projectorStops[index]
    if (!stop) return
    suppressScrollspyClear()
    selectLectureQuestion(stop.groupId, stop.questionId)
    setActiveAnchor(stop.groupId)
    scrollProjectorQuestionIntoView(stop.groupId, stop.questionId)
  }

  // 投屏键位（调研见 projector-lecture/plan.md）：← → 换题；空格 / Enter 显示或收起本题答案；
  // 翻页笔只有 PageUp / PageDown 两个键，所以 PageDown 先显答案、再按才到下一题，PageUp 反过来先收答案、再回上一题。
  const projectorKeyRef = useRef<(event: KeyboardEvent) => void>(() => {})
  projectorKeyRef.current = (event: KeyboardEvent) => {
    if (!projectorActive || dictionaryOpen || event.defaultPrevented) return
    if (event.ctrlKey || event.altKey || event.metaKey) return
    if (projectorKeyBlockedTarget(event.target)) return
    const questionId = lectureSelection?.questionId ?? null
    const canHide = Boolean(questionId) && asset?.content.groups[lectureSelection?.groupId ?? '']?.groupType !== 'writing'
    const hidden = answerHidden(questionId)
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault()
        goToProjectorStop(1)
        return
      case 'ArrowLeft':
        event.preventDefault()
        goToProjectorStop(-1)
        return
      case 'PageDown':
        event.preventDefault()
        if (questionId && hidden) setAnswerRevealed(questionId, true)
        else goToProjectorStop(1)
        return
      case 'PageUp':
        event.preventDefault()
        if (questionId && canHide && !hidden) setAnswerRevealed(questionId, false)
        else goToProjectorStop(-1)
        return
      case ' ':
      case 'Enter':
        if (event.shiftKey || projectorKeyActivatesTarget(event.target)) return
        if (!questionId || !canHide) return
        event.preventDefault()
        setAnswerRevealed(questionId, hidden)
        return
      default:
    }
  }
  useEffect(() => {
    if (!projectorActive) return
    const onKeyDown = (event: KeyboardEvent): void => projectorKeyRef.current(event)
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [projectorActive])

  const projectorToggle = lectureOpen && projectorViewport ? (
    <Button
      className="paper-browse-projector-toggle"
      tone={projectorActive ? 'solid' : 'quiet'}
      size="sm"
      icon={<Maximize size={16} aria-hidden="true" />}
      onClick={(event) => {
        // 打开后把焦点从键上拿走：不然紧接着按的空格会再按一次这个键，把投屏又关掉。
        if (!projectorActive) event.currentTarget.blur()
        setProjector((value) => !value)
      }}
      aria-pressed={projectorActive}
      title="投屏：卷面和讲评放大并排，答案先藏。← → 换题，空格显示答案，Esc 退出"
    >
      投屏
    </Button>
  ) : null

  const lectureToggle = (
    <Button
      ref={lectureToggleRef}
      className="paper-browse-lecture-toggle"
      tone={lectureOpen ? 'solid' : 'quiet'}
      size="sm"
      icon={<Presentation size={16} aria-hidden="true" />}
      onClick={toggleLecturePanel}
      aria-pressed={lectureOpen}
      aria-expanded={lectureOpen}
    >
      讲评
    </Button>
  )
  // 手机宽（≤700）把「PDF 版本 / PDF Screen / 下载 PDF」三个控件收进一个共享菜单「PDF」，顶栏的动作只占一行
  // （Owner 2026-12-10 选「三处都做」）。点一个版本就下载那一版；最后一项在新标签页打开当前版。
  // 桌面照旧三个控件，菜单用 CSS 只在手机宽显示（paperBrowsePage.css 手机断点）。
  const pdfPublicationDigest = canonicalConsumption?.publicationDigest
  // 答题卡每份已发布卷都有，几项（含/不含听力、红色版）也收进这个菜单；当前选答题卡时最后一项打开答题卡。
  const phoneAnswerSheet: AnswerSheetChoice | null = answerSheetSelected
    ?? ((pdfEdition && pdfPublicationDigest) || pdfProductsPending ? null : { listening: answerSheetDefault, color: 'ink' })
  const currentPdfScreenHref = phoneAnswerSheet || !pdfEdition || !pdfPublicationDigest
    ? paperAnswerSheetUrl(paperId, answerSheetVersion, (phoneAnswerSheet?.listening ?? answerSheetDefault), (phoneAnswerSheet?.color ?? 'ink'))
    : paperProductPdfUrl(paperId, pdfEdition, pdfPublicationDigest)
  const phonePdfMenuItems: MenuEntry[] = [
    ...(pdfPublicationDigest ? pdfEditions.map((edition): MenuEntry => ({
      key: edition,
      label: `下载${pdfEditionLabel(edition)}`,
      checked: !phoneAnswerSheet && edition === pdfEdition,
      disabled: analysisPdfBusy,
      onSelect: () => {
        setPdfEdition(edition)
        setAnswerSheetSelection(null)
        setAnalysisPdfError('')
        void downloadPaperProduct(edition)
      },
    })) : []),
    ...answerSheetOptions.map(({ value, label }): MenuEntry => ({
      key: value,
      label: `下载${label}`,
      checked: phoneAnswerSheet != null && answerSheetValue(phoneAnswerSheet) === value,
      disabled: analysisPdfBusy,
      onSelect: () => {
        const choice = answerSheetChoiceOf(value)
        if (!choice) return
        setAnswerSheetSelection(choice)
        setAnalysisPdfError('')
        void downloadAnswerSheet(choice)
      },
    })),
    { key: 'pdf-screen-separator', separator: true },
    {
      key: 'pdf-screen',
      label: `在新标签页打开${phoneAnswerSheet || !pdfEdition ? '答题卡' : pdfEditionLabel(pdfEdition)}`,
      icon: <ExternalLink size={16} aria-hidden="true" />,
      href: currentPdfScreenHref,
      onSelect: (event) => {
        event.preventDefault()
        window.open(currentPdfScreenHref, '_blank', 'noopener,noreferrer')
      },
    },
  ]
  // 「⋯ 做成字帖」（字帖二期）：这套卷的阅读原文、填好答案的全文、听力原文、范文在编辑器左边等着挑。
  const onMakeCopybook = props.onMakeCopybook
  const copybookMenu = onMakeCopybook && !sheet ? (
    <Menu
      label="更多"
      triggerSize="sm"
      items={[{
        key: 'copybook',
        label: '做成字帖',
        icon: <PaperLined size={16} aria-hidden="true" />,
        href: copybookFromSourceHref(paperId),
        onSelect: (event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          onMakeCopybook(paperId)
        },
      }]}
    />
  ) : null
  // 本卷词汇（獭獭第五期第一档）：考点词、熟词生义、短语等，能生成听写单、打印。
  const vocabularyHref = `?${new URLSearchParams({ view: 'paper-vocabulary', paperId, ...(version && { version }) })}`
  const topbarActionsSlot = !reviewRevision ? (
    <>
      {lectureToggle}
      {projectorToggle}
      <Menu
        triggerClassName="paper-browse-vocabulary-link"
        label="本卷词汇"
        triggerText="本卷词汇"
        triggerSize="sm"
        triggerTone="quiet"
        triggerIcon={<BookOpen size={16} aria-hidden="true" />}
        align="end"
        items={[
          { key: 'words', label: '词表', href: vocabularyHref, description: '考点词、短语、熟词生义，可听写、打印' },
          { key: 'report', label: '词汇报告', href: `${vocabularyHref}&tab=report`, description: '每篇的超纲、派生词占比和句长' },
          { key: 'marks', label: '标出超纲词', checked: vocabMarksOn,
            disabled: currentVocabReport === null || currentVocabReport?.paper.status === 'none',
            description: vocabMarksDescription(currentVocabReport, vocabReportFailed === vocabReportKey),
            onSelect: () => setVocabMarksOn(on => !on) },
        ]}
      />
      {phonePdfMenuItems.length > 0 && <Menu
        triggerClassName="paper-browse-pdf-menu"
        label="PDF"
        triggerText="PDF"
        triggerSize="sm"
        triggerTone="quiet"
        triggerIcon={<DownloadFeedbackIcon size={16} icon="paper" working={analysisPdfBusy} />}
        align="end"
        items={phonePdfMenuItems}
      />}
      {copybookMenu}
      {/* 字段构件第二轮（2026-11-15）：原来是套了 .ghost-button 的原生下拉，换成 shared-ui/SelectField 小号（28，和旁边的小号键同高），
          标签「PDF 版本」只给读屏（原来是 aria-label，看得见的字没有）。用不了的版本服务器不列出来（usePaperPdfProducts 只拿到能用的），
          没有「为什么用不了」可写，所以用原生下拉，不用 OptionSelectField。 */}
      {/* PDF 版本还没读到（出错或在读）时不放下拉，和 PaperReviewControls 一样：原来是一个空框带箭头，点开什么都没有（UI 体检 2026-11-20）。 */}
      {(pdfEditions.length > 0 || !pdfProductsPending) && <SelectField
        className="paper-browse-pdf-edition"
        label="PDF 版本"
        hideLabel
        size="sm"
        value={answerSheetSelected ? answerSheetValue(answerSheetSelected) : pdfEdition ?? ''}
        disabled={analysisPdfBusy}
        onChange={(event) => {
          const choice = answerSheetChoiceOf(event.target.value)
          setAnswerSheetSelection(choice)
          if (!choice) setPdfEdition(event.target.value as FrozenPaperPdfEdition)
          setAnalysisPdfError('')
        }}
        options={[...pdfEditions.map((edition) => ({ value: edition, label: pdfEditionLabel(edition) })),
          ...answerSheetOptions]}
      />}
      {/* 构件厂第 4 步第九页（2026-11-14，提案 · 单一来源）：「PDF Screen」换成 ButtonLink（淡墨小号，和旁边「下载 PDF」一样）。
          仍是 <a>，中键开新标签、复制地址都还在。原来 .ghost-button 没去掉链接的下划线，换了以后没有下划线。
          Owner 2026-11-14 决定 #13：会开新标签，前面加图标库的外链图标（对读屏隐藏），不恢复下划线；
          读屏名字靠只给读屏看的一句补上「在新标签页打开」，看得见的字不变。 */}
      {answerSheetSelected
        ? <ButtonLink className="paper-browse-pdf-screen" size="sm" icon={<ExternalLink size={16} aria-hidden="true" />} href={paperAnswerSheetUrl(paperId, answerSheetVersion, answerSheetSelected.listening, answerSheetSelected.color)} target="_blank" rel="noopener noreferrer">PDF Screen<span className="visually-hidden">（在新标签页打开）</span></ButtonLink>
        : pdfEdition && canonicalConsumption?.publicationDigest && <ButtonLink className="paper-browse-pdf-screen" size="sm" icon={<ExternalLink size={16} aria-hidden="true" />} href={paperProductPdfUrl(paperId, pdfEdition, canonicalConsumption.publicationDigest)} target="_blank" rel="noopener noreferrer">PDF Screen<span className="visually-hidden">（在新标签页打开）</span></ButtonLink>}
      {/* 生成中用 Button 的 busy（保持原样、点了不触发、读屏念「忙」），不再整键变淡。
          没有可下的版本就不放这个键，和 PaperReviewControls 的「查看 PDF」一样（原来是一个按不动的灰键，UI 体检 2026-11-20）。 */}
      {(answerSheetSelected || pdfEdition) && <Button
        className="paper-browse-pdf-download"
        size="sm"
        busy={analysisPdfBusy}
        // 图标自己演「正在做」（下载图标的箭头往复），不换成所以点（DESIGN.md §5 Waiting「图标自己演」）。
        iconShowsBusy
        icon={<DownloadFeedbackIcon size={16} icon="paper" working={analysisPdfBusy} />}
        onClick={() => void downloadPaperProduct()}
      >
        {/* 2026-11-15 第二轮：生成中字不换（原来换成「生成 PDF 中…」，键会变宽），图标自己演，读屏靠 busy 念「忙」。 */}
        下载 PDF
      </Button>}
      {/* 「PDF 版本加载失败」不再挤在顶栏里（原来是 16px 墨字加一个键，比卷名还响），挪到顶栏下面那一行共用 Notice，见下方 pdfProductsError。 */}
    </>
  ) : <>{lectureToggle}{projectorToggle}</>

  // 不带参数：按下拉当前选的（答题卡或冻结版本）；手机菜单点某一版时带上那一版。
  async function downloadPaperProduct(chosen?: FrozenPaperPdfEdition): Promise<void> {
    if (!chosen && answerSheetSelected) {
      await downloadAnswerSheet(answerSheetSelected)
      return
    }
    const edition = chosen ?? pdfEdition
    if (!asset || !canonicalConsumption?.publicationDigest || !edition || reviewRevision || analysisPdfBusy) return
    setAnalysisPdfError('')
    try {
      const target = await prepareFileSaveTarget({
        mode: 'download',
        suggestedName: `${asset.paper.title}-${FROZEN_PAPER_PDF_PRODUCTS[edition]}.pdf`,
        mimeType: 'application/pdf',
      })
      if (!target) return
      setAnalysisPdfBusy(true)
      const result = await exportPaperProductPdf(paperId, edition, canonicalConsumption.publicationDigest)
      await saveBlobToTarget(result.blob, result.fileName, target)
    } catch (downloadError) {
      setAnalysisPdfError(`PDF 没下载下来：${errorText(downloadError, { subject: '这份卷' })}`)
    } finally {
      setAnalysisPdfBusy(false)
    }
  }

  async function downloadAnswerSheet({ listening, color }: AnswerSheetChoice): Promise<void> {
    if (!asset || reviewRevision || analysisPdfBusy) return
    setAnalysisPdfError('')
    try {
      const target = await prepareFileSaveTarget({
        mode: 'download',
        suggestedName: `${asset.paper.title}-英语答题卡${color === 'red' ? '-红色版' : ''}.pdf`,
        mimeType: 'application/pdf',
      })
      if (!target) return
      setAnalysisPdfBusy(true)
      const result = await exportPaperAnswerSheet(paperId, answerSheetVersion, listening, color)
      await saveBlobToTarget(result.blob, result.fileName, target)
    } catch (downloadError) {
      setAnalysisPdfError(`答题卡没下载下来：${errorText(downloadError, { subject: '这份卷' })}`)
    } finally {
      setAnalysisPdfBusy(false)
    }
  }

  const fontScope = `${paperId}:${reviewRevision ?? ''}`
  const gateLectureFonts = lectureOpen && !loading && !error && Boolean(asset)
  useLecturePaperFonts(lecturePaperRef, gateLectureFonts, fontScope, setLecturePaperFontError)
  useLecturePaperFonts(rightPanelRef, gateLectureFonts && !paperSelection.dictionaryPanel && !lectureSheet, fontScope, setLectureRailFontError)
  useLecturePaperFonts(lectureSheetPanelRef, gateLectureFonts && !paperSelection.dictionaryPanel && lectureSheet, fontScope, setLectureRailFontError)

  if (loading) {
    return (
      <div className="paper-browse-page">
        {embeddedReview ? renderEmbeddedToolbar?.()
          : <AppTopbar {...shellNav} pageTitle="整卷预览" onBack={onBackToWorkbench} />}
        <PaperBrowseOpeningSkeleton showSkeleton={openingPhase === 'waiting'} />
      </div>
    )
  }

  if (error || !asset) {
    const ErrorSurface = embeddedReview ? 'div' : 'main'
    return (
      <div className="paper-browse-page">
        {embeddedReview ? renderEmbeddedToolbar?.()
          : <AppTopbar {...shellNav} pageTitle="整卷预览" onBack={onBackToWorkbench} />}
        <ErrorSurface className="paper-browse-error" data-error-reason={errorReason || undefined}>
          {/* 哪里没成功、东西还在不在（自己的话），中间是 errorCopy 换好的中文（卷已经不在了、暂时没连上…），
              不登服务器英文原话和状态码（2026-12-02）。再试有用的给「重试」，没用的给「返回找题」；审阅里嵌的预览不整页刷新。 */}
          <EmptyState scene={errorState.kind === 'not-found' ? 'gone' : 'offline'} role="alert" action={errorState.retryable && !embeddedReview
            ? { label: '重试', onClick: () => window.location.reload() }
            : { label: embeddedReview ? '返回列表' : '返回找题', onClick: onBackToWorkbench }}>
            {errorState.kind === 'not-found' ? `${error}。` : `整卷预览没打开${error ? `：${error}` : ''}。题库和草稿卷都没动。`}
          </EmptyState>
        </ErrorSurface>
      </div>
    )
  }

  const openingGroupIds = asset.content.blocks.flatMap((block) =>
    block.type === 'group' ? [block.groupId] : [])
  const listeningOpening = paperOpeningForConsumption(canonicalConsumption)
  const showListeningOpening = ownsCompletePaperOpening(
    canonicalConsumption,
    openingGroupIds,
  )
  const displayTitle = reviewRevision
    ? asset.paper.title
    : paperBrowseDisplayTitle(asset, paperId, questionGroupById)
  // Canonical listening already owns its part/section headings inside the
  // listening group card via CanonicalListeningChrome (PaperSurface.tsx).
  // Mirror the print-path guard (print-renderer.mjs): when the listening
  // chrome owns the opening, skip standalone partHeading/sectionHeading
  // blocks at or before the last listening group block so they are not
  // rendered twice. The instruction half is already handled by the
  // c0eb77a4 mergedInstructionText guard + scissorPlan merge, so only the
  // heading cases need this skip. -1 means no listening group exists, so
  // 9-group papers (the published corpus) are unaffected.
  const listeningChromeEndBlockIndex = asset.content.blocks.findLastIndex(
    (block) => block.type === 'group'
      && asset.content.groups[block.groupId]?.groupType === 'listening',
  )
  const dockGroups = railParts.flatMap((part) => part.groups.map((group) => {
    const card = questionGroupById.get(group.anchor)
    const entry = groupModels[group.anchor]
    const canonicalTitle = canonicalRailLabel(consumptionForGroup(group.anchor), group.anchor)
    const title = canonicalTitle ?? railFullLabel(group.title, card)
    return {
      groupId: group.anchor,
      partLabel: part.name !== title ? part.name : '',
      title,
      card,
      listeningQuestions: entry?.kind === 'listening' ? entry.model.surfaceData.questions : [],
      deckable: Boolean(onOpenDeck && !sheet && !reviewRevision && asset
        && deckGroupKind(asset as unknown as Parameters<typeof deckGroupKind>[0], group.anchor)),
    }
  }))
  const activeDockGroup = dockGroups.find(({ groupId }) => groupId === effectiveActiveAnchor)
  // 报告问题（社区共建 T3）：当前题组坞的「⋯」和查词浮条的「报告这里有错」都从这里开。
  // 默认选讲评里选中的那题；录音问题时读播放器当前位置。
  const openReport = (groupId: string, trigger: HTMLElement | null, quote?: string) => {
    const group = asset.content.groups[groupId]
    if (!group) return
    const questions = group.questionIds.flatMap((questionId) => {
      const question = asset.content.questions[questionId]
      return question ? [{
        questionId,
        questionNo: question.questionNo,
        options: question.options?.map(({ label }) => label),
      }] : []
    })
    setReportTarget({
      paperId,
      groupId,
      paperTitle: reportPaperTitle(displayTitle),
      groupTitle: dockGroups.find(entry => entry.groupId === groupId)?.title ?? group.title ?? '',
      questions,
      questionId: lectureSelection?.groupId === groupId ? lectureSelection.questionId : null,
      quote,
      listening: group.groupType === 'listening',
      audioSeconds: () => (activeAudio && activeAudio.currentTime > 0 ? activeAudio.currentTime : null),
      view: 'paper',
      trigger,
    })
  }
  reportOpenerRef.current = openReport
  const openRate = (groupId: string | null, trigger: HTMLElement | null) => {
    const group = groupId ? asset.content.groups[groupId] : null
    if (groupId && !group) return
    setRateTarget({
      kind: groupId ? 'group' : 'paper',
      id: groupId ?? paperId,
      paperId,
      paperTitle: reportPaperTitle(displayTitle),
      label: groupId ? dockGroups.find(entry => entry.groupId === groupId)?.title ?? group?.title ?? '' : '',
      listening: group ? group.groupType === 'listening' : undefined,
      trigger,
    })
  }
  const hasGroupDock = !reviewRevision && Boolean(activeDockGroup)
  const shellLectureOpen = (lectureOpen && lectureShown) || Boolean(paperSelection.dictionaryPanel)
  const showGroupDock = pickingGroups && Boolean(activeDockGroup)
  // 讲评栏开时题组操作条淡出的那 120ms 还画着（不再响应）。
  const groupDockStillFading = groupDockFading && !reviewRevision && !dictionaryOpen && Boolean(activeDockGroup)
  return (
    <div ref={pageRef} className={`paper-browse-page${reviewRevision || isOwnerView ? ' paper-browse-page--review' : ''}${hasGroupDock ? ' paper-browse-page--group-dock' : ''}${projectorActive ? ' paper-browse-page--projector' : ''}${lectureSheet ? ' paper-browse-page--lecture-sheet' : ''}${lectureSheet && lectureSheetSnap !== 'peek' ? ' paper-browse-page--lecture-sheet-raised' : ''}`}>
      {notebookSelection?.sourceKey === notebookSourceKey
        && <AddNotebookDialog key={notebookSourceKey} selection={notebookSelection} onClose={() => setNotebookSelection(null)}
          onAdded={message => setNotebookReceipt({ key: notebookSourceKey, message })} />}
      {mistakeSelection?.sourceKey === notebookSourceKey
        && <MarkMistakesDialog key={notebookSourceKey} selection={mistakeSelection} onClose={() => setMistakeSelection(null)}
          onSaved={(message, recorded) => setNotebookReceipt({ key: notebookSourceKey, message,
            listen: recorded[0] && { paperId: mistakeSelection.paperId, questionId: recorded[0].questionId } })} />}
      {reportTarget && <ReportProblemDialog key={`${reportTarget.paperId}:${reportTarget.groupId}`} target={reportTarget}
        onClose={() => setReportTarget(null)}
        onSubmitted={({ id, label, keepsake }) => {
          setReportTarget(null)
          // 小海湾入口放开前（K2 画面挂上之前）只有 owner 看得到小海湾，别的成员不提「收进小海湾了」。
          setReportThanks({ token: `${id}:${Date.now()}`, label, keptInCove: Boolean(keepsake) && coveVisible })
        }} />}
      <ThanksMoment kind="report" token={reportThanks?.token} detail={reportThanks?.label} keptInCove={reportThanks?.keptInCove}
        onClose={() => setReportThanks(null)} />
      {rateTarget && <RateDialog key={`${rateTarget.kind}:${rateTarget.id}`} target={rateTarget} keptInCoveVisible={coveVisible}
        onClose={() => setRateTarget(null)} />}
      {notebookSourceKey && <Toast message={notebookReceipt?.key === notebookSourceKey ? notebookReceipt.message : null}
        kind="success" token={notebookReceipt} duration={notebookReceipt?.listen ? 8000 : 5000} onClose={() => setNotebookReceipt(null)}
        action={notebookReceipt?.listen && onOpenMistake ? { label: '去听一遍', onClick: () => {
          const { paperId: target, questionId } = notebookReceipt.listen!
          onOpenMistake(target, questionId)
        } } : undefined} />}
      {embeddedReview && (renderEmbeddedToolbar ? renderEmbeddedToolbar(lectureToggle) : lectureToggle)}
      {!embeddedReview && <AppTopbar
        {...shellNav}
        pageTitle={displayTitle}
        pageStatus={paperUsedBy ? <span className="topbar-page-title-hint paper-browse-usedby" title={paperUsedBy}>
          <span className="paper-browse-usedby-full">{paperUsedBy}</span>
          <span className="paper-browse-usedby-short" aria-hidden="true">{paperUsedByShort}</span>
        </span> : undefined}
        onBack={onBackToWorkbench}
        actionsSlot={topbarActionsSlot}
      />}
      {!embeddedReview && !openMode && (reviewRevision || (isOwnerView && canonicalConsumption?.publicationDigest && canonicalConsumption.sourceAssetVersion)) && <PaperReviewControls
        key={`${paperId}:${reviewRevision || canonicalConsumption?.publicationDigest}`}
        paperId={paperId}
        paperName={displayTitle}
        revisionId={reviewRevision || undefined}
        initialReview={reviewSummary}
        initialInventory={inventory}
        publication={!reviewRevision && canonicalConsumption?.publicationDigest && canonicalConsumption.sourceAssetVersion
          ? { publicationDigest: canonicalConsumption.publicationDigest, sourceAssetVersion: canonicalConsumption.sourceAssetVersion }
          : undefined}
      />}
      {/* 等待第四轮（2026-11-15）：下载 PDF 等过 10 秒，在报错那一行的位置多说一句（键上的图标照旧自己演）。
          10 秒内什么都不加；这一行出来会把卷面往下推一行，见 migrate-waiting-4/README.md。 */}
      {analysisPdfSlow && <Notice kind="waiting" className="paper-browse-export-wait">正在生成 PDF，比平时慢，可以先去做别的</Notice>}
      {analysisPdfError && <Notice kind="error" className="paper-browse-export-error">{analysisPdfError}</Notice>}
      {/* PDF 版本没读到：和 PaperReviewControls 一样用共用 Notice（出错图标 + 出错色小字，role=alert 由 Notice 给），
          「刷新 PDF 版本」是 Notice 自带的小号键；放在导出出错那一行的位置，不进顶栏。只在顶栏有 PDF 控件时出（非审阅、非内嵌）。 */}
      {!embeddedReview && !reviewRevision && pdfProductsError && <Notice kind="error" className="paper-browse-export-error"
        action={{ label: '刷新 PDF 版本', onClick: retryPdfProducts }}>{pdfProductsError}</Notice>}
      {(lecturePaperFontError || (!lectureOpen && (lectureRailFontError || analysisLoadError))) && (
        <Notice kind="error" className="paper-browse-export-error">{lecturePaperFontError || lectureRailFontError || analysisLoadError}</Notice>
      )}
      <div
        className={`paper-browse-shell${shellLectureOpen ? ' paper-browse-shell--lecture-open' : ''}`}
        ref={shellRef}
        style={paperBrowseShellStyle}
        data-paper-id={asset.paper.paperId}
        data-source-asset-version={canonicalConsumption?.sourceAssetVersion ?? asset.paper.assetVersion}
        data-publication-digest={canonicalConsumption?.publicationDigest}
        role={embeddedReview ? 'region' : 'main'}
        aria-labelledby="paper-browse-title"
      >
        <h1 id="paper-browse-title" className="visually-hidden">{displayTitle}</h1>
        <nav
          className={`paper-browse-rail${
            railVerticallyCentered && !reviewRevision ? ' paper-browse-rail--centered' : ''
          }`}
          ref={railNavRef}
          aria-label="目录"
        >
          {tocPopover ? (
            <>
              <button
                ref={tocTriggerRef}
                type="button"
                className="paper-browse-toc-trigger"
                aria-expanded={tocShown}
                aria-haspopup="dialog"
                onClick={() => setTocOpen((open) => !open)}
              >
                <List size={16} aria-hidden="true" />
                <span className="paper-browse-toc-trigger-label">目录</span>
              </button>
              <Popover
                open={tocShown}
                onClose={() => setTocOpen(false)}
                anchorRef={tocTriggerRef}
                label="目录"
                placement="right"
                className="paper-browse-toc-popover"
              >
                {renderQuietRail(false)}
              </Popover>
            </>
          ) : renderQuietRail(dockedLecture)}
        </nav>
        {paperSelection.overlay}
        {readingCards.overlay}
        <div className="paper-browse-content" ref={scrollerRef} style={paperBrowseContentMergedStyle}>
          <VerifiedPaperFontScope>
          <div className="paper-browse-zoom" ref={lecturePaperRef}>
            {showListeningOpening && (
              // 卷头是 div 不是 <header>：它在 main 地标里面，用 <header> 会多出一个放错地方的 banner（axe landmark-banner-is-top-level）。
              // 样子只靠 class，Print 那边的卷头（print-renderer）不归这里管。
              <div className="canonical-paper-opening" data-canonical-paper-opening="">
                <PaperCoverTitle
                  cover={paperCoverName({ sourceType: canonicalConsumption?.paperSourceType, paperId: canonicalConsumption?.paperId, paperName: asset.paper.title })}
                  subjectTitle={listeningOpening.title}
                />
                <div className="canonical-paper-cover-notices" data-canonical-cover-notices="">
                  <strong>注意事项：</strong>
                  <ol>{listeningOpening.notices.map((notice) => <li key={notice}>{notice}</li>)}</ol>
                </div>
              </div>
            )}
            {grammarFillGeometryFixture && (
              <style data-canonical-grammar-fill-geometry-fixture={grammarFillGeometryVariantId}>
                {grammarFillGeometryFixtureCss}
              </style>
            )}
            {asset.content.blocks.map((block, index) =>
              writingSkipIndices.has(index)
              || scissorPlan.skipIndices.has(index)
              || (showListeningOpening
                && listeningChromeEndBlockIndex >= 0
                && index <= listeningChromeEndBlockIndex
                && (block.type === 'partHeading'
                  || block.type === 'sectionHeading'))
              ? null
              : renderBlock(block, index),
            )}
          </div>
          </VerifiedPaperFontScope>
          {/* 卷底致谢（社区共建 C3）：修好且已上线的成员纠错，按人数，不点名。 */}
          {!reviewRevision && <PaperThanksLine paperId={paperId} />}
          {/* 卷底「评价这份卷」（社区共建 C2）：做完一份卷正好在这里。用过才能评，面板里会说怎么算用过。 */}
          {!reviewRevision && !embeddedReview && <div className="paper-browse-rate-paper">
            <Button tone="subtle" size="md" icon={<Star size={16} aria-hidden="true" />} aria-haspopup="dialog"
              onClick={event => openRate(null, event.currentTarget)}>评价这份卷</Button>
          </div>}
            {/*
              刀 2 修复轮 ②: 七选五衔接句高亮覆盖层。渲染条件与 hook 的
              `enabled` 同款门控（panelGroupModel?.kind === 'sevenChoices'）
              而不只看 marks.length —— 讲评栏切到别的题组时 hook 内部不会
              主动清空 marks（只在 enabled 时才 setOverlay），若只看
              marks.length 会露出上一个七选五题组的残影。
            */}
            {lectureOpen && panelGroupModel?.kind === 'sevenChoices' && sevenChoiceOverlay.marks.length > 0 && !selectionAnswerHidden && (
              <div className="paper-browse-seven-blank-overlay" aria-hidden="true">
                {sevenChoiceOverlay.marks
                  .filter((mark) => openSevenChoiceQuestionIds.includes(mark.questionId))
                  .map((mark) => (
                    <span
                      key={mark.id}
                      className={`paper-browse-seven-clue-mark paper-browse-seven-clue-mark--${mark.kind}`}
                      data-seven-color={mark.colorIndex}
                      style={{
                        transform: `translate(${mark.left}px, ${mark.top}px)`,
                        width: `${mark.width}px`,
                        height: `${mark.height}px`,
                      }}
                    />
                  ))}
              </div>
            )}
        </div>
        {paperSelection.dictionaryPanel ?? ((lectureOpen || lectureLeaving) && (
          <aside className="paper-browse-lecture-panel" aria-label="讲评" ref={rightPanelRef}
            data-lecture-motion={lectureOpen ? (lectureShown ? 'shown' : 'before') : 'leaving'} inert={!lectureOpen || undefined}>
            {lectureSheet ? null : lectureOpen ? (lecturePanelCacheRef.current = renderLecturePanel()) : lecturePanelCacheRef.current}
            {lectureRailFontError && <p className="paper-browse-lecture-empty" role="alert" data-paper-ui="">{lectureRailFontError}</p>}
            {!lectureSheet && renderLectureActionBar()}
          </aside>
        ))}
        {!paperSelection.dictionaryPanel && lectureSheet && (
          <DockedSheet label="讲评" snap={lectureSheetSnap} onSnapChange={setLectureSheetSnap} className={readingCards.sheetOpen ? 'paper-browse-lecture-sheet paper-browse-lecture-sheet--covered' : 'paper-browse-lecture-sheet'}
            hints={{ peek: lectureSelection ? '上拉看讲评' : '点卷面上的题看讲评' }}>
            <section className="paper-browse-lecture-panel paper-browse-lecture-panel--sheet" ref={lectureSheetPanelRef}>{renderLecturePanel()}</section>
          </DockedSheet>
        )}
        {/*
          刀 2 修复轮 ③: 阅读跨栏证据动线 —— import-only 复用解析页 harness
          同款 `PaperIntelligenceEvidenceLine`（geometry 只 import 不改）。
          只在讲评开+当前讲评栏目标题组是阅读题组时挂载（卷面显影原则：
          完形/语法填空原位型只给证据高亮不做动线，七选五混血用衔接句高亮，
          写作无证据概念——均不接线）。containerRef 用 `.paper-browse-shell`
          （本就是 position:relative，卷面+讲评栏共同祖先），
          leftScrollerRef 复用卷面容器 scrollerRef，rightPanelRef 指向讲评栏
          aside，与 harness 的 shellRef/leftScrollerRef/rightPanelRef 三件套
          一一对应。抽屉态（<1200px）几何意义不大——讲评栏离开文档流叠在
          卷面上，见 paperBrowsePage.css 里同断点的 display:none 收紧。
        */}
        {lectureOpen && !paperSelection.dictionaryPanel
          && panelGroupModel?.kind === 'reading'
          && readingEvidenceAnchorReadyId === readingEvidenceLineContext.evidenceId
          && (
          <PaperIntelligenceEvidenceLine
            key={paperPositionVersion}
            containerRef={shellRef}
            leftScrollerRef={scrollerRef}
            rightPanelRef={rightPanelRef}
            activeQuestionId={readingEvidenceLineContext.questionId}
            activeEvidenceId={readingEvidenceLineContext.evidenceId}
            activeEvidenceKind={readingEvidenceLineContext.kind}
            leftSelectorPreset="paper-surface"
            showOffscreenHint
          />
        )}
      </div>
      {/*
        刀 2: 窄屏抽屉的背景蒙层只做视觉暗化，不再拦截点击 —— 刀 1 时
        PaperSurface 全程只读，"点蒙层关闭"和"点卷面"从不冲突；刀 2 卷面
        题目在讲评态下真的可点了，蒙层若继续吞掉点击，窄屏用户就永远点不到
        题（讲评栏只能停在滚动带出的组级概览）。关闭抽屉改由把手（z-index
        更高，讲评态下常驻可点）和文档级 Esc（见上方 effect）兜底，两条
        路径都不受蒙层影响。
      */}
      {lectureOpen && !paperSelection.dictionaryPanel && <div className="paper-browse-lecture-backdrop" aria-hidden="true" />}
      {!reviewRevision && activeDockGroup && (
        <div ref={groupDockRef} className="paper-browse-group-dock" role="region" aria-label="当前题组操作" hidden={!showGroupDock && !groupDockStillFading}
          inert={!showGroupDock || undefined}>
          <div className="paper-browse-group-dock-context" title={activeDockGroup.title}>
            {activeDockGroup.partLabel && (
              <>
                <span className="paper-browse-group-dock-part">{activeDockGroup.partLabel}</span>
                <span className="paper-browse-group-dock-sep" aria-hidden="true">·</span>
              </>
            )}
            <span className="paper-browse-group-dock-title">{activeDockGroup.title}</span>
          </div>
          {/* Keep each group's pending request and undo receipt across group and mode changes. */}
          {dockGroups.map(({ groupId, card, listeningQuestions, deckable }) => (
            <div
              key={groupId}
              className="paper-browse-group-dock-slot"
              hidden={groupId !== activeDockGroup.groupId || (!card && !deckable && !(notebookSource && listeningQuestions.length))}
            >
              {card && <DraftAddButton target={card} tone="primary" size="md" />}
              {deckable && onOpenDeck && (
                <Button tone="subtle" size="md" icon={<Presentation size={16} />} onClick={() => onOpenDeck(paperId, groupId)} data-deck-entry="paper">
                  做成课件
                </Button>
              )}
              {notebookSource && listeningQuestions.length > 0 && (
                <Button
                  tone="subtle"
                  size="md"
                  aria-haspopup="dialog"
                  onClick={(event) => setNotebookSelection({
                    ...notebookSource,
                    sourceKey: notebookSourceKey,
                    groupId,
                    trigger: event.currentTarget,
                    questions: listeningQuestions.map(({ id, questionNo, stem }) => ({
                      questionId: id, questionNo, stem,
                    })),
                  })}
                >
                  加入题本
                </Button>
              )}
              {notebookSource && listeningQuestions.length > 0 && (
                <Button
                  tone="subtle"
                  size="md"
                  aria-haspopup="dialog"
                  onClick={(event) => setMistakeSelection({
                    ...notebookSource,
                    sourceKey: notebookSourceKey,
                    groupId,
                    trigger: event.currentTarget,
                    questions: listeningQuestions.map(({ id, questionNo, stem, options }) => ({
                      questionId: id, questionNo, stem, options: options.map(({ label, text }) => ({ label, text })),
                    })),
                  })}
                >
                  记错题
                </Button>
              )}
            </div>
          ))}
          <Menu
            label="更多"
            triggerClassName="paper-browse-group-dock-more"
            items={[...(VOCAB_REPORT_FAMILY.test(activeDockGroup.groupId) ? [{
              key: 'vocabulary',
              label: '本篇词汇',
              icon: <BookOpen size={16} aria-hidden="true" />,
              href: `${vocabularyHref}&tab=report&passage=${reportFamily(activeDockGroup.groupId)}`,
            }] : []), {
              key: 'rate',
              label: '评价这篇',
              icon: <Star size={16} aria-hidden="true" />,
              restoreFocus: false,
              onSelect: (_event, trigger) => openRate(activeDockGroup.groupId, trigger),
            }, {
              key: 'report',
              label: '报告问题',
              icon: <AlertTriangle size={16} aria-hidden="true" />,
              restoreFocus: false,
              onSelect: (_event, trigger) => openReport(activeDockGroup.groupId, trigger),
            }]}
          />
          <span className="paper-browse-group-dock-divider" aria-hidden="true" />
          <Button
            tone="strong"
            size="md"
            className="paper-browse-group-dock-draft"
            onClick={() => onOpenDraftPaperWorkbench(currentDraftPaperId)}
            aria-label={currentDraftGroupCount === null ? '草稿卷' : `草稿卷（${currentDraftGroupCount} 组）：打开草稿卷`}
            disabled={!currentDraftPaperId || !currentDraftGroupCount}
            icon={<>
              <BoardList size={16} />
              {currentDraftGroupCount !== null && currentDraftGroupCount > 0 && (
                <span key={currentDraftGroupCount} className="basket-chip-dot" aria-hidden="true" />
              )}
            </>}
          >
            <span className="paper-browse-group-dock-draft-full">{currentDraftGroupCount === null ? '草稿卷' : `草稿卷（${currentDraftGroupCount} 组）`}</span>
            <span className="paper-browse-group-dock-draft-short" aria-hidden="true">{currentDraftGroupCount === null ? '草稿' : `草稿 · ${currentDraftGroupCount}`}</span>
          </Button>
        </div>
      )}
      {/* 草稿丸用共用 Button（小号 28，墨字）；浮件的样子在 components/basketChip.css .eqb-button.basket-chip。
          读屏名以看得见的字开头（Owner 2026-11-14 第 3 条），冒号后补上点了会怎样。 */}
      {!reviewRevision && !showGroupDock && !(lectureActionBar && lectureOpen) && (
        <Button
          tone="strong"
          size="sm"
          className="basket-chip"
          onClick={() => onOpenDraftPaperWorkbench(currentDraftPaperId)}
          aria-label={currentDraftGroupCount === null ? '草稿卷' : `草稿卷（${currentDraftGroupCount} 组）：打开草稿卷`}
          disabled={!currentDraftPaperId || !currentDraftGroupCount}
          icon={<BoardList size={16} />}
        >
          {currentDraftGroupCount === null ? '草稿卷' : `草稿卷（${currentDraftGroupCount} 组）`}
        </Button>
      )}
    </div>
  )
}
