/**
 * QuestionGroupDetailView — 「这题值不值得进我的卷」判断台。
 *
 * detail-page-redesign (2026-07-15, spec docs/specs/2026-07-15-detail-page-
 * redesign-design.md, owner approved via 原型 `?detailVariant=paper-peek`
 * 实点通过): full rewrite off the old「详情长页」(hero + passage + 逐题
 * 题干答案 + AnalysisDisclosure 折叠解析) into 速览头 + 一张纸露一角:
 *
 *   返回找题
 *   ┌ 速览头（meta 行 / 标题 / 大意 / chips / 话题丸 / 动作行）───┐
 *   ├ 一张纸（该题组 PaperSurface 只读挂载，默认露一角 ~340px，
 *   │ 底部白→白渐隐 + 展开丸；展开=完整卷面原貌，可收起）──────┤
 *
 * 负空间（结构性保证，非自律）：
 *   - 解析不放 — 卷面挂载只读（lectureFocus=null / onFocusIntent noop /
 *     无 answers·evidence），AnalysisDisclosure 在本页整体退役。
 *   - 生产不放 — ADR-0015 既有结论，维持。
 *   - 管理不放 — 编辑/删除 owner-only 保留但收次位（低频纠错兜底）。
 *
 * Internal state (4 useState, all narrow/deliberate — this component stays
 * otherwise props-driven):
 *   1-2. `load` / `expanded` — 一张纸 mount: confirmed Canonical Consumption
 *        projection + 展开/收起 toggle.
 *   3-4. `similarPassagesOpen` / `similarPassagesRequest` — 相似篇章 fetch-
 *        on-expand panel (carried over verbatim from similar-passages-entry
 *        E6 — App.tsx has no host fetch to piggyback on for either group).
 */
import { inAppLinkClick } from '../../shared-ui/linkClick.ts'
import { PageName } from '../../components/PageName.tsx'
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { ratingLabel, useCommunityUsage } from '../community/communityUsage.ts'
import { RateDialog, type RateTarget } from '../community/RateDialog.tsx'
import type { PaperBrowseDraftRead } from '../../auth/paperBrowseBoot.ts'
import type { WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import {
  AlertTriangle,
  Star,
  ArrowLeft,
  ReadingAnalysis,
  Eye,
  Papers,
  Pencil,
  Presentation,
  Trash,
  PaperLined,
} from '../../icons'
import { copybookFromSourceHref } from '../copybook/copybookLinks.ts'
import { DraftAddButton } from '../../shared-ui/DraftAddButton.tsx'
import type { QuestionGroupCard, QuestionGroupDetail, ReadingParseQuestionGroupResult, TopicLabel } from '../../domain/questionBank'
import { sourceTypeLabel } from '../../domain/questionBank'
import { compactGroupMeta } from './detailHelpers'
import { VocabBandChip } from '../dictionary/VocabBandChip'
import { paperSourceName } from '../../domain/paperSourceName'
import { groupDisplayName, groupSlot } from '../../domain/groupDisplayName'
import { buildPaperBrowseLectureHref, paperBrowseHref } from '../../concierge/paperSurfaceHref'
import { Button, ButtonLink } from '../../shared-ui/Button.tsx'
import { Menu } from '../../shared-ui/Menu.tsx'
import { ThanksMoment } from '../../shared-ui/ThanksMoment.tsx'
import { ReportProblemDialog, type ReportTarget } from '../member-reports/ReportProblemDialog.tsx'
import { reportPaperTitle } from '../member-reports/memberReportsApi.ts'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { PaperGroupSkeleton, Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { fetchSimilarPassages } from '../../services/similarQuestions.ts'
import {
  SimilarPassagesPanel,
  similarPassagesRecipeSummary,
  type SimilarPassagesRequestState,
} from '../similar-passages/SimilarPassagesPanel'
import { PaperSurface } from '../../shared-ui/papersurface/PaperSurface'
import { paperSurfaceTokens } from '../../../../shared/papersurface/tokens.mjs'
import { WritingPaperPage } from '../paper-intelligence/WritingPaperPage'
import {
  buildCanonicalApplicationWritingConsumptionSurfaceData,
  buildCanonicalConsumptionSurfaceData,
  buildCanonicalContinuationWritingConsumptionSurfaceData,
  buildCanonicalReadingConsumptionSurfaceData,
} from '../../../../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import {
  selectedFamilyContractIdForGroup,
} from '../../../../shared/paper-canonical/consumerProjection.mjs'
import {
  canonicalConsumptionForGroup,
  loadScreenConsumption,
} from '../paper-intelligence/canonicalConsumptionClient.ts'
import type { GrammarFillScreenRuling } from '../../../../shared/papersurface/blankRuling.mjs'
import { errorText } from '../shared/errorCopy'
import { usePaperSelectionTranslation } from '../paper-browse/selection/usePaperSelectionTranslation'
import './QuestionGroupDetailView.css'
import { displayGroupSummary } from '../../../../shared/groupSummaryPlaceholder.mjs'
import { useIsOwnerView } from '../../auth/AuthGate'

// similar-passages-entry (E6, was similar-entrypoints E3): the four
// groupTypes the v2 passages recipe supports (program.md Q5 — writing
// excluded, no facet). `GroupType`'s DB-style values (domain/questionBank.ts)
// — this file is not the domain schema, just a display-gate reading the
// type's existing string values.
const SIMILAR_SUPPORTED_GROUP_TYPES = new Set(['reading', 'cloze', 'seven_choices', 'grammar_cloze'])

function topicLabelPath(topicLabel: TopicLabel): string | undefined {
  if (topicLabel.label.includes('-')) return topicLabel.label
  const parts = [topicLabel.theme, topicLabel.themeGroup, topicLabel.subtopic].filter(Boolean)
  return parts.length > 0 ? parts.join('-') : undefined
}

function topicLabelLeaf(topicLabel: TopicLabel): string {
  return (topicLabel.subtopic || topicLabel.label.split('-').pop() || topicLabel.label).trim()
}

export type QuestionGroupDetailViewProps = {
  isOwnerView: boolean
  /** 「⋯ 做成字帖」：登录的老师（非导题账号）才给；站内跳到字帖编辑器（链接本身也能中键开新标签）。 */
  onMakeCopybook?: (paperId: string, groupId: string) => void

  detail: {
    selectedDetail: QuestionGroupDetail | null
    detailStatus: 'idle' | 'loading' | 'loaded' | 'error'
    detailError: { text: string; gone: boolean } | null
    retryDetail: () => void
  }

  /** chips 数据契约（阅读）：已存 reading parse 的 per-question questionType
   * 计数。缺失（尚未解析）时 chips 为空——不发明"未解析"占位文案。 */
  readingParse: {
    result: ReadingParseQuestionGroupResult | null
  }

  onBack: () => void
  onEdit: (detail: QuestionGroupDetail) => void
  onDelete: (detail: QuestionGroupDetail) => void
  /** opens the whole-paper preview page (paper-browse), scrolled to this
   * group — 挑题态, no lecture. Only rendered when the group has a
   * paperSurfaceHref (its paper has a paper-asset). */
  onOpenPaperBrowse: (detail: QuestionGroupDetail) => void
  /** opens the whole-paper preview page in 讲评态, anchored to this group
   * with its first analyzed question预选 — the SPA fast-path for「讲评」
   * (plain left-click). The `<a href>` fallback (buildPaperBrowseLectureHref)
   * still lands on the same state via a full navigation, so 中键/新标签
   * stays correct even without this handler. */
  onOpenPaperBrowseLecture: (detail: QuestionGroupDetail) => void
  /** 课件台（BUB-474）：只 staff 给；阅读理解和语法填空、且有已发布整卷的题组才出「做成课件」。 */
  onOpenDeck?: (detail: QuestionGroupDetail) => void
  /** similar-passages-entry (E6): full corpus lookup, used to resolve a
   * 相似篇章 candidate's groupId to a full QuestionGroupCard (for 加入草稿卷
   * and the SW-3 thin-candidate disabled state) — same map App.tsx already
   * builds for PaperBrowsePage. */
  questionGroupById: Map<string, QuestionGroupCard>
  captureSimilarDraftRead?: () => PaperBrowseDraftRead
  onSimilarCards?: (detailId: string, cards: QuestionGroupCard[], read: PaperBrowseDraftRead) => void
  /** 点相似篇章卡片，打开那一篇的详情（站内跳转；卡片本身是 <a href>，中键、新标签照浏览器的来）。 */
  onOpenSimilarDetail?: (groupId: string) => void
}

// ── 一张纸：题组模型（按 groupType 走五个现有 adapter 之一） ────────────

type Chip = { label: string; count?: number }

type PeekModel =
  | {
      kind: 'reading'
      model: {
        surfaceData: ReturnType<typeof buildCanonicalReadingConsumptionSurfaceData>['surfaceData']
        canonicalReadingBlocks: ReturnType<typeof buildCanonicalReadingConsumptionSurfaceData>['richBlocks']
        canonicalReadingPassageLetter: ReturnType<typeof buildCanonicalReadingConsumptionSurfaceData>['passageLetter']
        canonicalReadingSemanticSignature: string
      }
    }
  | {
      kind: 'sevenChoices'
      model: {
        surfaceData: ReturnType<typeof buildCanonicalConsumptionSurfaceData>['surfaceData']
        options: NonNullable<ReturnType<typeof buildCanonicalConsumptionSurfaceData>['optionBank']>['options']
        bankIdentity: {
          bankId: string
          semanticSignature: string
          occurrenceSignature: string
        }
      }
    }
  | {
      kind: 'cloze' | 'listening'
      model: {
        surfaceData: ReturnType<typeof buildCanonicalConsumptionSurfaceData>['surfaceData']
      }
    }
  | {
      kind: 'grammarFill'
      model: {
        surfaceData: ReturnType<typeof buildCanonicalConsumptionSurfaceData>['surfaceData']
      }
      chips: Chip[]
    }
  | {
      kind: 'writing'
      model: {
        surfaceData:
          | ReturnType<typeof buildCanonicalApplicationWritingConsumptionSurfaceData>['surfaceData']
          | ReturnType<typeof buildCanonicalContinuationWritingConsumptionSurfaceData>['surfaceData']
        pageModel:
          | ReturnType<typeof buildCanonicalApplicationWritingConsumptionSurfaceData>['pageModel']
          | ReturnType<typeof buildCanonicalContinuationWritingConsumptionSurfaceData>['pageModel']
        multipleApplicationNotices?: true
        canonicalPromptBlocks?: ReturnType<typeof buildCanonicalApplicationWritingConsumptionSurfaceData>['promptBlocks']
        canonicalContinuationMaterialBlocks?: ReturnType<typeof buildCanonicalContinuationWritingConsumptionSurfaceData>['materialBlocks']
      }
    }

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; model: PeekModel; consumption: WholePaperConsumption }

export function QuestionGroupPaperSurface({ entry }: { entry: PeekModel }) {
  const surfaceData = entry.model.surfaceData
  const grammarFillScreenRuling = (
    'grammarFillScreenRuling' in surfaceData
    && surfaceData.grammarFillScreenRuling
    && typeof surfaceData.grammarFillScreenRuling === 'object'
  )
    ? surfaceData.grammarFillScreenRuling as GrammarFillScreenRuling
    : undefined
  const surfaceEl = (
    <PaperSurface
      roleLayout={surfaceData.roleLayout}
      textMap={surfaceData.textMap}
      mode="lecture"
      lectureFocus={null}
      onFocusIntent={() => {}}
      semanticParagraphs={
        'semanticParagraphs' in surfaceData
          ? surfaceData.semanticParagraphs
          : undefined
      }
      canonicalGrammarFillScreenRuling={grammarFillScreenRuling}
      annotations={[]}
      evidence={surfaceData.evidence}
      questions={surfaceData.questions}
      canonicalReadingBlocks={
        entry.kind === 'reading'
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
          ? entry.model.canonicalReadingSemanticSignature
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
      optionBank={entry.kind === 'sevenChoices' ? entry.model.options : undefined}
      optionBankIdentity={entry.kind === 'sevenChoices' ? entry.model.bankIdentity : undefined}
      readingFocusBySection={{}}
    />
  )
  return entry.kind === 'writing'
    ? <WritingPaperPage pageModel={entry.model.pageModel}>{surfaceEl}</WritingPaperPage>
    : entry.kind === 'listening'
      ? <div className="canonical-listening-surface">{surfaceEl}</div>
      : surfaceEl
}

// chips 数据契约（阅读）：questionType 覆盖率——缺失显示「未标注」不造假
// （原型实测该字段部分组缺失）。完形/七选五一期只显示题数（无对应成熟
// 考点维度，不占位不造假）。语法填空不以未确认 analysis 另造 paper content。
function buildTypeChips(
  detail: QuestionGroupDetail,
  readingParse: ReadingParseQuestionGroupResult | null,
  grammarChips: Chip[] | null,
): Chip[] {
  if (detail.groupType === 'reading') {
    if (!readingParse?.questions?.length) return []
    const counts = new Map<string, number>()
    for (const q of readingParse.questions) {
      const type = (q.questionType || '').trim() || '未标注'
      counts.set(type, (counts.get(type) ?? 0) + 1)
    }
    return [...counts.entries()].map(([label, count]) => ({ label, count }))
  }
  if (detail.groupType === 'grammar_cloze') {
    return grammarChips ?? []
  }
  if (detail.groupType === 'cloze' || detail.groupType === 'seven_choices') {
    return [{ label: `${detail.questionCount} 题` }]
  }
  return []
}

const psTokenStyle: CSSProperties & Record<`--${string}`, string | number> = {
  '--ps-font-stack': paperSurfaceTokens.paperFontStack,
  '--ps-font-stack-heading': paperSurfaceTokens.paperFontStackHeading,
  '--ps-font-size': paperSurfaceTokens.paperFontSizePx,
  '--ps-line-height': paperSurfaceTokens.paperLineHeight,
  '--ps-passage-indent': paperSurfaceTokens.passageIndent,
  '--ps-page-margin-x': paperSurfaceTokens.pageMarginX,
  '--ps-page-margin-top': paperSurfaceTokens.pageMarginTop,
}

/**
 * 整页在等题组详情时的灰块（等待第五轮，2026-11-15；原来是「返回找题」下面一行「正在读取题组详情」）。
 * 用真页面同一套 class 排：速览头（题型一行、标题、摘要一行、一排键），下面一张纸露一角（同卷面在等时的灰块）。
 * 字的位置放灰块，行高由真规则的字号、行高给。showSkeleton 是外面接成一段的门槛（读详情 → 读卷面）。
 * 等待第七轮（2026-11-15，Owner 同意协调人的建议）：摘要从两行改成一行、小签不画。原来按两行摘要加一排小签画，
 * 没摘要、没小签的题组数据到了纸往上挪约 76px；现在有一行摘要的几乎不动，没摘要的往上挪约 31px（实量见
 * design/components-2026-11-13/migrate-waiting-7/README.md）。
 */
function DetailOpeningSkeleton({ showSkeleton }: { showSkeleton: boolean }) {
  return (
    <section className="peek-root detail-opening-skeleton" role="status" aria-busy="true">
      <span className="visually-hidden">正在读取题组详情</span>
      {showSkeleton && <>
        <aside className="peek-rail" aria-hidden="true">
          <div className="peek-hero">
            <h3 className="peek-title"><Skeleton width={160} height={20} /></h3>
            <dl className="peek-props">
              {[140, 100, 80, 180].map((width, index) => (
                <div className="peek-prop" key={index}><dt><Skeleton width={28} height={10} /></dt><dd><Skeleton width={width} height={10} /></dd></div>
              ))}
            </dl>
            <div className="peek-actions">
              <Skeleton width="100%" height={40} />
            </div>
          </div>
        </aside>
        <div className="peek-paper" aria-hidden="true">
          <div className="peek-paper-skeleton"><PaperGroupSkeleton /></div>
        </div>
      </>}
    </section>
  )
}

export function QuestionGroupDetailView(props: QuestionGroupDetailViewProps) {
  const {
    isOwnerView,
    onMakeCopybook,
    detail: { selectedDetail, detailStatus, detailError, retryDetail },
    readingParse: { result: readingParseResult },
    onBack,
    onEdit,
    onDelete,
    onOpenPaperBrowse,
    onOpenPaperBrowseLecture,
    onOpenDeck,
    questionGroupById,
    captureSimilarDraftRead,
    onSimilarCards,
    onOpenSimilarDetail,
  } = props

  // 报告问题（社区共建 T3）：打开的对话框，和提交后演一次的致谢时刻。
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null)
  const [reportThanks, setReportThanks] = useState<{ token: string; label: string; keptInCove: boolean } | null>(null)
  const coveVisible = useIsOwnerView()

  // ── 一张纸：async 挂载（confirmed Canonical Consumption only） ───────
  const paperId = selectedDetail?.canonicalPaperId
  const [load, setLoad] = useState<LoadState>({ status: 'loading' })
  // 等待第五轮（2026-11-15）：读题组详情、读卷面两段接成一段等，走一个门槛：整页灰块换成真速览头时，纸上的灰块不断、不重新数 300ms。
  const paperPhase = useDelayedBusy(selectedDetail ? load.status === 'loading' : detailStatus === 'loading')
  useEffect(() => {
    if (!selectedDetail) return
    const detail = selectedDetail
    if (!paperId) {
      // 卷面预览要等整卷上线；题组本身能不能加入草稿卷由服务器另算（draftPaperButtonState）。
      // 能加入时别再叫老师「换一份」，和旁边亮着的「加入草稿卷」打架。
      setLoad({
        status: 'error',
        message: detail.draftPaperButtonState === 'disabled'
          ? '这份卷还没上线，回到题库换一份看看。'
          : '这份卷的卷面预览还没上线，这里先看不到题；加入草稿卷不受影响。',
      })
      return
    }
    const resolvedPaperId = paperId
    let cancelled = false
    async function loadModel(): Promise<void> {
      try {
        const canonicalConsumption = await loadScreenConsumption(resolvedPaperId)
        const familyContractId = selectedFamilyContractIdForGroup({
          consumption: canonicalConsumption,
          groupId: detail.id,
        })
        if (!familyContractId) {
          throw new Error('该题组不在已确认的 Canonical Paper 内。')
        }
        let model: PeekModel
        if (familyContractId === 'reading') {
          const canonicalReading = buildCanonicalReadingConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'reading',
              detail.id,
            ),
            groupId: detail.id,
          })
          model = {
            kind: 'reading',
            model: {
              surfaceData: canonicalReading.surfaceData,
              canonicalReadingBlocks: canonicalReading.richBlocks,
              canonicalReadingPassageLetter: canonicalReading.passageLetter,
              canonicalReadingSemanticSignature: canonicalReading.semanticDigest,
            },
          }
        } else if (familyContractId === 'seven-choices') {
          const canonicalSevenChoices = buildCanonicalConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'seven-choices',
              detail.id,
            ),
            familyContractId: 'seven-choices',
            groupId: detail.id,
          })
          if (!canonicalSevenChoices.optionBank) {
            throw new Error('Canonical 七选五选项组不完整。')
          }
          model = {
            kind: 'sevenChoices',
            model: {
              surfaceData: canonicalSevenChoices.surfaceData,
              options: canonicalSevenChoices.optionBank.options,
              bankIdentity: {
                bankId: canonicalSevenChoices.optionBank.bankId,
                semanticSignature: canonicalSevenChoices.semanticDigest,
                occurrenceSignature:
                  canonicalSevenChoices.occurrenceSignature
                  ?? canonicalSevenChoices.semanticDigest,
              },
            },
          }
        } else if (familyContractId === 'cloze' || familyContractId === 'listening') {
          const canonicalQuestions = buildCanonicalConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              familyContractId,
              detail.id,
            ),
            familyContractId,
            groupId: detail.id,
          })
          model = {
            kind: familyContractId,
            model: { surfaceData: canonicalQuestions.surfaceData },
          }
        } else if (familyContractId === 'grammar-fill') {
          const canonicalGrammarFill = buildCanonicalConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'grammar-fill',
              detail.id,
            ),
            familyContractId: 'grammar-fill',
            groupId: detail.id,
          })
          model = {
            kind: 'grammarFill',
            model: { surfaceData: canonicalGrammarFill.surfaceData },
            chips: [],
          }
        } else if (familyContractId === 'application-writing') {
          const canonicalWriting = buildCanonicalApplicationWritingConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'application-writing',
              detail.id,
            ),
            groupId: detail.id,
            renderedGroupIds: [detail.id],
          })
          model = {
            kind: 'writing',
            model: {
              surfaceData: canonicalWriting.surfaceData,
              pageModel: canonicalWriting.pageModel,
              canonicalPromptBlocks: canonicalWriting.promptBlocks,
              multipleApplicationNotices: canonicalWriting.multipleApplicationNotices,
            },
          }
        } else if (familyContractId === 'continuation-writing') {
          const canonicalWriting = buildCanonicalContinuationWritingConsumptionSurfaceData({
            consumption: canonicalConsumptionForGroup(
              canonicalConsumption,
              'continuation-writing',
              detail.id,
            ),
            groupId: detail.id,
            renderedGroupIds: [detail.id],
          })
          model = {
            kind: 'writing',
            model: {
              surfaceData: canonicalWriting.surfaceData,
              pageModel: canonicalWriting.pageModel,
              canonicalContinuationMaterialBlocks:
                canonicalWriting.materialBlocks,
            },
          }
        } else {
          throw new Error('这类题型暂不支持卷面预览。', { cause: familyContractId })
        }
        if (!cancelled) setLoad({ status: 'ready', model, consumption: canonicalConsumption })
      } catch (e) {
        if (!cancelled) setLoad({ status: 'error', message: `卷面没打开：${errorText(e, { subject: '这份卷' })}` })
      }
    }
    setLoad({ status: 'loading' })
    void loadModel()
    return (): void => {
      cancelled = true
    }
  }, [paperId, selectedDetail?.id])

  // ── 选中即查（獭獭词典第 3 期）：和整卷页同一套选词、词条卡、手机底部抽屉；完整词条换到侧栏位置。 ──
  const paperHostRef = useRef<HTMLDivElement | null>(null)
  const paperSelection = usePaperSelectionTranslation({
    paperId: paperId ?? '',
    consumption: load.status === 'ready' ? load.consumption : null,
    hostRef: paperHostRef,
    // 本页不放讲评：右边有讲评键的，小卡那句点了也去整卷页开这一篇的讲评；没有的就不指过去（BUB-765）。
    blankAnswers: () => selectedDetail?.hasPaperSurfaceAnalysis && selectedDetail.paperSurfaceHref ? 'closed' : 'none',
    onShowBlankAnswer: () => { if (selectedDetail) onOpenPaperBrowseLecture(selectedDetail) },
  })

  // ── 相似篇章：fetch-on-expand 原地展开面板（similar-passages-entry E6） ──
  // 社区「N 人用过」（规划 C1）：这个题组被几位成员组进卷、收进题本；满 3 人才有。
  const groupCommunity = useCommunityUsage([], [selectedDetail?.id])
  const groupUsedBy = groupCommunity.group(selectedDetail?.id)?.usedBy ?? null
  // 两维评价（规划 C2）：满 5 人才有「6 人评 · 值得做 83% · 比高考略难」。
  const groupRated = ratingLabel(groupCommunity.groupRating(selectedDetail?.id))
  const [rateTarget, setRateTarget] = useState<RateTarget | null>(null)
  const [similarPassagesOpen, setSimilarPassagesOpen] = useState(false)
  const [similarPassagesRequest, setSimilarPassagesRequest] = useState<SimilarPassagesRequestState | null>(null)
  const similarAbortRef = useRef<AbortController | null>(null)
  // 2026-12-07 改版：相似篇章不再等点，打开详情就在侧栏里列出来（Owner 选「跟随侧栏 + 相似篇章」）；「相似篇章」键改成收起 / 展开这一块。
  const similarSupported = Boolean(
    selectedDetail && SIMILAR_SUPPORTED_GROUP_TYPES.has(selectedDetail.groupType) && selectedDetail.paperSurfaceHref,
  )
  useEffect(() => {
    setSimilarPassagesOpen(false)
    setSimilarPassagesRequest(null)
    if (selectedDetail && similarSupported) {
      setSimilarPassagesOpen(true)
      void loadSimilarPassages(selectedDetail.id)
    }
    return () => similarAbortRef.current?.abort()
    // loadSimilarPassages 每次渲染都是新函数；这里只在换题组时跑一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDetail?.id, similarSupported])

  async function loadSimilarPassages(groupId: string): Promise<void> {
    similarAbortRef.current?.abort()
    const controller = new AbortController()
    similarAbortRef.current = controller
    const read = captureSimilarDraftRead?.()
    setSimilarPassagesRequest({ status: 'loading' })
    try {
      const data = await fetchSimilarPassages(groupId, undefined, controller.signal)
      if (controller.signal.aborted) return
      if (read) onSimilarCards?.(groupId, data.groupCards ?? [], read)
      setSimilarPassagesRequest({ status: 'ready', data })
    } catch (error) {
      if (controller.signal.aborted) return
      setSimilarPassagesRequest({
        status: 'error',
        message: `相似篇章没加载出来：${errorText(error)}`,
      })
    }
  }

  function handleToggleSimilarPassages(): void {
    if (!selectedDetail) return
    if (similarPassagesOpen) {
      setSimilarPassagesOpen(false)
      return
    }
    setSimilarPassagesOpen(true)
    if (!similarPassagesRequest) void loadSimilarPassages(selectedDetail.id)
  }

  if (!selectedDetail) {
    return (
      <div className="detail-view">
        <Button className="detail-back" tone="subtle" size="sm" icon={<ArrowLeft size={16} aria-hidden="true" />} onClick={onBack}>
          返回找题
        </Button>
        {(detailStatus === 'loading' || paperPhase === 'waiting') && detailStatus !== 'error' && <DetailOpeningSkeleton showSkeleton={paperPhase === 'waiting'} />}
        {/* 前半句是自己的话，后半句是 errorCopy 换好的中文（题组已经不在了、暂时没连上…），不登服务器英文原话。 */}
        {detailStatus === 'error' && (
          <EmptyState className="detail-message" scene={detailError?.gone ? 'gone' : 'offline'} role="alert"
            action={detailError?.gone ? { label: '返回找题', onClick: onBack } : { label: '重试', onClick: retryDetail }}>
            {detailError?.gone ? `${detailError.text}。` : `题组没打开${detailError ? `：${detailError.text}` : ''}。`}
          </EmptyState>
        )}
      </div>
    )
  }

  const grammarChips = load.status === 'ready' && load.model.kind === 'grammarFill' ? load.model.chips : null
  const chips = buildTypeChips(selectedDetail, readingParseResult, grammarChips)

  // 卷面整块在等：照一组卷面（文章 + 题）画灰块，走门槛；读屏念「卷面加载中」（DESIGN.md §5 Waiting，2026-11-15 第二轮，
  // 原来是居中一行「卷面加载中…」）。真卷面作为 children 传进去，灰块没留够 500ms 时先不换上。
  const paperBody: ReactNode = load.status === 'error'
    ? <div className="peek-paper-placeholder">{load.message}</div>
    : (
      <SkeletonGate pending={load.status === 'loading'} phase={paperPhase} label="卷面加载中" className="peek-paper-skeleton" skeleton={<PaperGroupSkeleton />}>
        {load.status === 'ready' ? <QuestionGroupPaperSurface entry={load.model} /> : null}
      </SkeletonGate>
    )

  // 出处：这篇出自哪张卷子（2026-12-07 改版前标题区看不出来），后面跟真题 / 模拟。
  const sourceName = paperSourceName(selectedDetail.paperName)
  const sourceLine = [sourceName, sourceTypeLabel[selectedDetail.sourceType]].filter(Boolean).join(' · ')
  // 篇幅：库里算好的词数，取整到十（老师挑题看长短，不看个位）。没有就不写这一行。
  const wordCount = selectedDetail.passage?.wordCount
  const lengthLine = wordCount && wordCount > 0 ? `约 ${Math.max(10, Math.round(wordCount / 10) * 10)} 词` : ''
  const topicLabels = selectedDetail.topicLabels ?? []
  const showSimilar = SIMILAR_SUPPORTED_GROUP_TYPES.has(selectedDetail.groupType) && Boolean(selectedDetail.paperSurfaceHref)

  return (
    <div className="detail-view">
      <PageName name={[groupSlot(selectedDetail) ? groupDisplayName(selectedDetail) : selectedDetail.title, sourceName].filter(Boolean).join(' · ')} />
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
      <Button className="detail-back" tone="subtle" size="sm" icon={<ArrowLeft size={16} aria-hidden="true" />} onClick={onBack}>
        返回找题
      </Button>

      {/* 题组详情改版（Owner 2026-12-07 选「跟随侧栏 + 相似篇章」）：左边一张原大 A4 纸（和整卷页同一张纸），
          右边一条侧栏：标题、属性表、动作、相似篇章。侧栏往下滚时停在窗口顶上。窄屏按「侧栏头 → 纸 → 相似篇章」排成一列。 */}
      <section className="peek-root" aria-label="题组速览">
        <aside className={paperSelection.dictionaryPanel ? 'peek-rail peek-rail--away' : 'peek-rail'} aria-label="题组信息和操作">
          <header className="peek-hero">
            <h3 className="peek-title">{groupSlot(selectedDetail) ? groupDisplayName(selectedDetail) : selectedDetail.title}</h3>
            {/* 属性表（借鉴 Outline 文档属性、Zotero 条目信息区）：左列灰字字段名，右列墨字值。话题、考法从胶囊改成一行字（Owner 2026-12-07）。 */}
            <dl className="peek-props">
              {sourceLine && (
                <div className="peek-prop">
                  <dt>出处</dt>
                  <dd title={selectedDetail.paperName || undefined}>{sourceLine}</dd>
                </div>
              )}
              <div className="peek-prop">
                <dt>题型</dt>
                <dd>{compactGroupMeta(selectedDetail.groupType, selectedDetail.questionCount)} <VocabBandChip groupId={selectedDetail.id} /></dd>
              </div>
              {lengthLine && (
                <div className="peek-prop">
                  <dt>篇幅</dt>
                  <dd>{lengthLine}</dd>
                </div>
              )}
              {groupUsedBy && (
                <div className="peek-prop">
                  <dt>用过</dt>
                  <dd>{groupUsedBy} 人</dd>
                </div>
              )}
              {groupRated && (
                <div className="peek-prop">
                  <dt>评价</dt>
                  <dd>{groupRated}</dd>
                </div>
              )}
              {chips.length > 0 && (
                <div className="peek-prop peek-chips" aria-label="题型/考点分布">
                  <dt>考法</dt>
                  <dd>
                    {chips.map((chip, index) => (
                      <span key={chip.label} className="peek-chip">
                        {index > 0 && <span className="peek-sep" aria-hidden="true"> · </span>}
                        {chip.label}
                        {chip.count !== undefined && <b> ×{chip.count}</b>}
                      </span>
                    ))}
                  </dd>
                </div>
              )}
              {topicLabels.length > 0 && (
                <div className="peek-prop peek-topics" aria-label="话题标签">
                  <dt>话题</dt>
                  <dd>
                    {topicLabels.map((topicLabel, index) => (
                      <span key={topicLabel.label} className="peek-topic" title={topicLabelPath(topicLabel)}>
                        {index > 0 && <span className="peek-sep" aria-hidden="true"> · </span>}
                        {topicLabelLeaf(topicLabel)}
                      </span>
                    ))}
                  </dd>
                </div>
              )}
              {displayGroupSummary(selectedDetail.summary) && (
                <div className="peek-prop peek-summary">
                  <dt>大意</dt>
                  <dd>{displayGroupSummary(selectedDetail.summary)}</dd>
                </div>
              )}
            </dl>

            <div className="peek-actions">
              {/* 加入前仍是这一页唯一的雾薄荷主键（侧栏里拉满一行）；加入后是「已加入 · 撤回」那块纸。 */}
              <DraftAddButton className="peek-add" target={selectedDetail} tone="primary" />
              {selectedDetail.draftPaperButtonState === 'disabled' && (
                <span className="peek-unavailable-note">还在整理，暂时不能加入</span>
              )}
              {selectedDetail.canonicalPaperId && (
                <ButtonLink tone="strong" icon={<Eye size={16} />} href={paperBrowseHref(selectedDetail.canonicalPaperId, selectedDetail.id)}
                  onClick={inAppLinkClick(() => onOpenPaperBrowse(selectedDetail))}>
                  看整卷
                </ButtonLink>
              )}
              {selectedDetail.hasPaperSurfaceAnalysis &&
                selectedDetail.paperSurfaceHref &&
                selectedDetail.paperSurfaceLabel && (
                <ButtonLink
                  tone="strong"
                  icon={<ReadingAnalysis size={16} />}
                  href={buildPaperBrowseLectureHref(selectedDetail.paperSurfaceHref) || selectedDetail.paperSurfaceHref}
                  data-ra-entry="detail-view"
                  data-ra-group-id={selectedDetail.id}
                  onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                    if (event.defaultPrevented || event.button !== 0) return
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                    event.preventDefault()
                    onOpenPaperBrowseLecture(selectedDetail)
                  }}
                >
                  {selectedDetail.paperSurfaceLabel}
                </ButtonLink>
              )}
              {showSimilar && (
                <Button
                  tone="strong"
                  icon={<Papers size={16} variant={similarPassagesOpen ? 'fill' : 'line'} />}
                  selected={similarPassagesOpen}
                  data-ra-entry="detail-view-similar"
                  data-ra-group-id={selectedDetail.id}
                  aria-expanded={similarPassagesOpen}
                  onClick={handleToggleSimilarPassages}
                >
                  相似篇章
                </Button>
              )}
              {onOpenDeck && selectedDetail.canonicalPaperId
                && (selectedDetail.groupType === 'reading' || selectedDetail.groupType === 'grammar_cloze') && (
                <Button tone="strong" icon={<Presentation size={16} />} onClick={() => onOpenDeck(selectedDetail)} data-deck-entry="detail">
                  做成课件
                </Button>
              )}
              {/* 「⋯」：登录成员都有「报告问题」（社区共建 T3，只对已上线的卷）；编辑、删除仍只给 Owner，服务器照旧检查权限。 */}
              {(selectedDetail.canonicalPaperId || (isOwnerView && selectedDetail.canEdit)) && (
                <div className="peek-actions-menu">
                  <Menu
                    label="更多操作"
                    items={[
                      ...(selectedDetail.canonicalPaperId ? [{
                        key: 'rate',
                        label: '评价这篇',
                        icon: <Star size={16} aria-hidden="true" />,
                        restoreFocus: false,
                        onSelect: (_event: unknown, trigger: HTMLButtonElement | null) => setRateTarget({
                          kind: 'group',
                          id: selectedDetail.id,
                          paperId: selectedDetail.canonicalPaperId!,
                          paperTitle: reportPaperTitle(selectedDetail.paperName),
                          label: selectedDetail.section || selectedDetail.passageTitle || '',
                          listening: selectedDetail.groupType === 'listening',
                          trigger,
                        }),
                      }, {
                        key: 'report',
                        label: '报告问题',
                        icon: <AlertTriangle size={16} aria-hidden="true" />,
                        restoreFocus: false,
                        onSelect: (_event: unknown, trigger: HTMLButtonElement | null) => setReportTarget({
                          paperId: selectedDetail.canonicalPaperId!,
                          groupId: selectedDetail.id,
                          paperTitle: reportPaperTitle(selectedDetail.paperName),
                          groupTitle: selectedDetail.section || selectedDetail.passageTitle,
                          questions: selectedDetail.questions.map(question => ({
                            questionId: question.id,
                            questionNo: question.questionNo,
                            options: question.options.map(option => option.label),
                          })),
                          listening: selectedDetail.groupType === 'listening',
                          view: 'detail',
                          trigger,
                        }),
                      }] : []),
                      // 字帖二期：这一组的主素材直接上纸（完形、语法填空、七选五是填好答案的全文）。
                      ...(onMakeCopybook && selectedDetail.canonicalPaperId ? [{
                        key: 'copybook',
                        label: '做成字帖',
                        icon: <PaperLined size={16} aria-hidden="true" />,
                        href: copybookFromSourceHref(selectedDetail.canonicalPaperId, selectedDetail.id),
                        onSelect: (event: MouseEvent<HTMLElement>) => {
                          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                          event.preventDefault()
                          onMakeCopybook(selectedDetail.canonicalPaperId as string, selectedDetail.id)
                        },
                      }] : []),
                      ...(isOwnerView && selectedDetail.canEdit ? [
                        {
                          key: 'edit',
                          label: '编辑',
                          icon: <Pencil size={16} aria-hidden="true" />,
                          onSelect: () => onEdit(selectedDetail),
                        },
                        {
                          key: 'delete',
                          label: '删除',
                          icon: <Trash size={16} aria-hidden="true" />,
                          tone: 'danger' as const,
                          onSelect: () => onDelete(selectedDetail),
                        },
                      ] : []),
                    ]}
                  />
                </div>
              )}
            </div>
          </header>

          {similarPassagesOpen && similarPassagesRequest && (
            <SimilarPassagesPanel
              variant="rail"
              limit={3}
              recipeSummary={similarPassagesRecipeSummary(selectedDetail.groupType)}
              request={similarPassagesRequest}
              questionGroupById={onSimilarCards || similarPassagesRequest.status !== 'ready'
                ? questionGroupById
                : new Map([
                    ...(similarPassagesRequest.data.groupCards ?? []).map(card => [card.id, card] as const),
                    ...questionGroupById,
                  ])}
              onCollapse={() => setSimilarPassagesOpen(false)}
              onRetry={() => selectedDetail && void loadSimilarPassages(selectedDetail.id)}
              seedGroupId={selectedDetail.id}
              onOpenDetail={onOpenSimilarDetail ? (card) => onOpenSimilarDetail(card.id) : undefined}
            />
          )}
        </aside>

        {paperSelection.dictionaryPanel ? <div className="peek-rail peek-rail--dictionary">{paperSelection.dictionaryPanel}</div> : null}
        <div ref={paperHostRef} className={`peek-paper${load.status === 'ready' ? ' peek-paper--ready' : ''}`} style={psTokenStyle}>
          {paperBody}
        </div>
        {paperSelection.overlay}
      </section>
    </div>
  )
}
