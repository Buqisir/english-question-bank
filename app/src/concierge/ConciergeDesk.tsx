/**
 * ConciergeDesk — V1.1 AI 取题台 (源-卷优先).
 *
 * Stateless wrapper over state owned by useConciergeDesk. Receives the
 * Retrieval Module surface as `retrieval` (view) + `actions` (commands), so
 * App.tsx no longer needs to know about paperResults / expandedPaperKey /
 * etc. (similar-entrypoints E3 retired the old「找类似」text-search-fill
 * hack — 配相似 is now a plain deep-link, same family as 看解析, owned by
 * ConciergeGroupCard itself.)
 *
 * The primary list maps over retrieval.paperResults (one row per source paper),
 * and clicking expands the paper to show its matching question groups.
 *
 * Cards carry server draft membership. DraftAddContext provides add/undo.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { BookOpen, ChevronDown, QuestionBank, RotateCcw, Sliders } from '../icons'
import type { QuestionGroupCard } from '../domain/questionBank.ts'
import { aggregatePaperResults, type PaperResult } from './aggregatePaperResults.ts'
import { ConciergePaperRow } from './ConciergePaperRow.tsx'
import { SeriesIcon } from './SeriesIcon.tsx'
import { armFlip } from '../shared-ui/flip.ts'
import { topicLeaf } from './passageText.ts'
import { PAPER_SERIES, isPaperSeriesKey, paperInSeries, paperSeriesLabel } from '../../../shared/paper-series/paperSeries.mjs'
import { SOURCE_TYPE_LABEL } from './sourceTypeLabel.ts'
import { pickClarificationLine, pickResultsNoticeLine } from './clarificationCopy.ts'
import { buildDefaultFeed, buildRecentFeed } from './defaultFeed.ts'
import { useGrammarBankOpen } from '../features/grammar-points/useGrammarBankOpen.ts'
import { HomeContinueSection, HomeDailyPassage, HomeRecentPapers } from './ConciergeHomeSections.tsx'
import { FluidHoverList } from '../components/FluidHoverList.tsx'
import { Button, ButtonLink } from '../shared-ui/Button.tsx'
import { ChipToggle } from '../shared-ui/Chip.tsx'
import { Menu } from '../shared-ui/Menu.tsx'
import { Notice } from '../shared-ui/Notice.tsx'
import { EmptyState } from '../shared-ui/EmptyState.tsx'
import { passageLocateSummary } from './passageLocateHits.ts'
import { SearchField } from '../shared-ui/SearchField.tsx'
import { RowList } from '../shared-ui/Row.tsx'
import { Skeleton } from '../shared-ui/Skeleton.tsx'
import { useDelayedBusy, useSlowWait } from '../shared-ui/useDelayedBusy.ts'
import { useSlashToSearch } from './useSlashToSearch.ts'
import { useRowReveal } from '../shared-ui/useRowReveal.ts'
import { useScrollFade } from '../shared-ui/useScrollFade.ts'

/** Fluid hover: an expanded paper row's open body still belongs to its head,
 *  so the highlight stays on that head instead of jumping to the next paper. */
const paperRowHitArea = (head: HTMLElement): HTMLElement => head.closest<HTMLElement>('.concierge-paper-row') ?? head
import type { RecentlyOpenedEntry } from './recentlyOpened.ts'
import {
  applyConciergeFilters,
  buildFacetedFilterOptions,
  isUsedGroup,
  settleSeriesFilter,
  type ConciergeFilters,
  type VocabBands,
} from './filters.ts'
import { useGroupDifficulty } from '../services/groupDifficulty.ts'
import { useUsedGroups } from '../services/usedGroups.ts'
import type {
  ConciergeRetrievalActions,
  ConciergeRetrievalView,
} from './useConciergeDesk.ts'
import { fetchSimilarPassages, sendSimilarPassageFeedback } from '../services/similarQuestions.ts'
import { usePresence } from '../features/shared/useToastPresence.ts'
import type { SimilarPassagesRequestState } from '../features/similar-passages/SimilarPassagesPanel'
import { ConciergeGroupCard } from './ConciergeGroupCard.tsx'
import { homePaperOrigin } from './homePaperName.ts'
import { SERVER_REASON } from './reason.ts'
import { defaultResultsView, PASSAGE_PAGE_SIZE, type ResultsView } from './resultsView.ts'
import { sortHits, type ResultsSort } from './resultsSort.ts'
import { relaxedHintLine, unsupportedHintLine } from './serverHints.ts'
import { errorText } from '../features/shared/errorCopy'

export type ConciergeDeskProps = {
  retrieval: ConciergeRetrievalView
  actions: ConciergeRetrievalActions
  /** classic-retire-2-detail-view — opens the read-only detail view for a group. */
  onOpenDetail?: (group: QuestionGroupCard) => void
  /** paper-row-browse-entry — opens the whole-paper preview page (paper-browse) for a paperId, from the row's own "看整卷" button. */
  onOpenPaperBrowse?: (paperId: string) => void
  onPaperBrowseIntent?: (paperId: string, owner: string, active: boolean) => void

  /**
   * Full corpus (all question groups currently loaded), used to build the
   * default browse feed shown before the teacher searches (cut ⑥). Not used
   * for anything else here — search itself still flows entirely through
   * `retrieval` / `actions`.
   */
  questionGroups: QuestionGroupCard[]

  /**
   * App-level data connection status. While 'loading', the local question bank
   * is still being fetched; 'error' means it never loaded (走查第四节第 7 条，Owner 2026-11-14：
   * 不再悄悄换成仓库里的样例题，直说「题库没连上」并给「重试」）。两种情况下手里都没有真题，
   * 搜索、浏览都先关着。
   */
  dataStatus?: 'loading' | 'sqlite' | 'error'
  /** dataStatus 为 'error' 时服务器（或浏览器）的原话，照登在「题库没连上」后面。 */
  dataError?: string | null
  /** 「题库没连上」那一行的「重试」。 */
  onRetryData?: () => void

  /**
   * home-blank — whether `?view=browse` is active (owned by App.tsx, same
   * boot-read-URL-once + popstate pattern as its sibling routes). Feeds the
   * `showListSurface` invariant below; App.tsx is the only writer.
   */
  browseActive?: boolean
  /** home-blank — whisper click: pushes `?view=browse`. */
  onEnterBrowse?: () => void
  /** 教材单元入口（只对 staff 给；不给就不出这个键）。 */
  onOpenTextbook?: () => void
  /** home-blank — wordmark click (logo=home semantics): clears the browse param. */
  onExitBrowse?: () => void

  /**
   * 首页是归来 — the teacher's own trail for the home「接着做」section.
   * `recentlyOpened` is the localStorage list App.tsx records in openDetail;
   * the draft fields are the same values the draft pill already derives.
   */
  recentlyOpened?: RecentlyOpenedEntry[]
  currentDraftPaperId?: string | null
  currentDraftGroupCount?: number
  onOpenDraftPaper?: (draftPaperId: string) => void
}

/**
 * home-blank — rotating placeholder examples for the pure-blank static
 * stage only (硬契约: 仅静止态 + 未聚焦 + 非 dataLoading 时轮换). Every entry
 * must start with "比如：" — golden-path's locator regex
 * (smoke-golden-path.mjs `/找一道|正在连接|比如/`) and the clarification-state
 * placeholder both already rely on that substring being present.
 */
const ROTATING_PLACEHOLDERS = [
  '比如：找一道讲生态恢复的阅读 C，主旨概括',
  '比如：2024 新课标Ⅰ 的七选五',
  '比如：2025 新课标Ⅰ 阅读 C',
] as const

/** Default feed shows this many papers before the "显示全部" expander. */
const DEFAULT_FEED_PAGE_SIZE = 4

/** UI 门面刀 F2 — muted dimension labels in front of each chip row. */
const FILTER_DIM_LABEL: Record<'groupType' | 'year' | 'month' | 'region' | 'sourceType' | 'topicGroup' | 'vocabBand' | 'series' | 'unused', string> = {
  groupType: '题型',
  year: '年份',
  month: '月份',
  region: '地区',
  sourceType: '来源',
  topicGroup: '主题',
  vocabBand: '词汇难度',
  series: '特色分类',
  unused: '用过的',
}

/** 「不看用过的」（BUB-807）是开关，没有「哪一项」，名字就是它自己；别的是「题型：阅读理解」。 */
const UNUSED_LABEL = '不看用过的'
const filterEntryText = (entry: { key: keyof typeof FILTER_DIM_LABEL, text: string }) =>
  entry.key === 'unused' ? UNUSED_LABEL : `${FILTER_DIM_LABEL[entry.key]}：${entry.text}`

/**
 * Chip-wall progressive disclosure — 题型/年份/主题 (I16d PO 拍板: 主题默认露)
 * stay visible; 地区 (the 12-option wall) and 来源 collapse behind "更多筛选" so
 * the filter row reads as a quiet refinement, not a form wall (PRODUCT.md:
 * content is the star, don't 堆筛选控件). An active region/source filter pins
 * the full set open so a selection is never hidden.
 */
// 词汇难度（易/中/难）紧跟题型：老师按题型挑完最常接着看难度。没有难度数据时这一行没有选项，自动不出。
const DEFAULT_FILTER_DIMS = ['groupType', 'vocabBand', 'year', 'month', 'topicGroup'] as const
const ALL_FILTER_DIMS = ['groupType', 'vocabBand', 'year', 'month', 'topicGroup', 'region', 'sourceType'] as const

/**
 * Restart cut ⑤ — a non-empty result set is "all weak" when every hit only
 * cleared the noise floor, not the confidence floor (see `conciergeSearch.ts`
 * `isConfidentCandidate` / `WEAK_NOISE_FLOOR`). Feeds `pickResultsNoticeLine`
 * so the notice can say so plainly instead of implying a confident match.
 */
// 灰块（shared-ui/Skeleton，2026-11-15 换掉原来的扫光，DESIGN.md §5 Waiting：所有灰块一起慢慢深浅）。
// 尺寸照原来 ConciergeDesk.css 里 .concierge-skeleton-chip / -feed-title / -feed-row 的数：芯片高 24、六个宽度错开；
// 每组一行标题 220 × 14，两行正文 85% 和 60% × 12。外面的板和组的间距仍是 ConciergeDesk.css 的 .concierge-skeleton-feed / -feed-group。
const SKELETON_CHIP_WIDTHS = [76, 96, 64, 108, 84, 70]

function SkeletonFeed() {
  return (
    <div className="concierge-skeleton-feed" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <div key={index} className="concierge-skeleton-feed-group">
          <Skeleton width={220} height={14} />
          <Skeleton width="85%" height={12} />
          <Skeleton width="60%" height={12} />
        </div>
      ))}
    </div>
  )
}

function isAllWeakResultsState(
  state: ConciergeRetrievalView['state'],
): state is Extract<ConciergeRetrievalView['state'], { kind: 'results' }> {
  return state.kind === 'results' && state.hits.length > 0 && state.hits.every((hit) => hit.weak === true)
}


/**
 * home-editorial round 2 (方向 C) — 年份分组（feed 态 only）.
 *
 * `buildDefaultFeed` already returns papers sorted year DESC with null-year
 * papers sorted last (see defaultFeed.ts). Grouping here is therefore just
 * "start a new bucket whenever the year changes from the previous row" —
 * no re-sorting, no re-bucketing of papers within a year. A null year
 * becomes the tail "其他" bucket, which falls out naturally from the sort.
 */
type FeedYearGroup = {
  year: number | null
  label: string
  papers: PaperResult[]
}

function groupFeedByYear(papers: PaperResult[]): FeedYearGroup[] {
  const groups: FeedYearGroup[] = []
  for (const paper of papers) {
    const year = typeof paper.year === 'number' ? paper.year : null
    const last = groups[groups.length - 1]
    if (last && last.year === year) {
      last.papers.push(paper)
    } else {
      groups.push({ year, label: year !== null ? String(year) : '其他', papers: [paper] })
    }
  }
  return groups
}

const RESULTS_SORT_LABEL: Record<ResultsSort, string> = { relevance: '按相关度', newest: '按最新' }

/** 浏览页那排胶囊自己就显示着的筛选（见 summaryFilterEntries）。 */
const BROWSE_CHIP_FILTERS: ReadonlySet<string> = new Set(['sourceType', 'year', 'yearBefore', 'month', 'series', 'unused'])

const MAX_URL_QUERY = 200

/** 地址里的筛选、排序和搜索词（`f.*`）。太长的词（贴来找原卷的整段英文）不进地址。 */
function readDeskUrl(): { filters: ConciergeFilters; sort: ResultsSort; query: string } {
  if (typeof window === 'undefined') return { filters: {}, sort: 'relevance', query: '' }
  const params = new URLSearchParams(window.location.search)
  const next: ConciergeFilters = {}
  const groupType = params.get('f.groupType')
  if (groupType) next.groupType = groupType
  const yearRaw = params.get('f.year')
  if (yearRaw !== null) {
    const year = Number(yearRaw)
    if (Number.isFinite(year)) next.year = year
  }
  const yearBefore = params.get('f.yearBefore')
  if (next.year === undefined && yearBefore !== null && /^\d{4}$/.test(yearBefore)) next.yearBefore = Number(yearBefore)
  const monthRaw = params.get('f.month')
  if (monthRaw !== null && /^(?:[1-9]|1[0-2])$/.test(monthRaw)) next.month = Number(monthRaw)
  const region = params.get('f.region')
  if (region) next.region = region
  const sourceType = params.get('f.sourceType')
  if (sourceType) next.sourceType = sourceType
  const series = params.get('f.series')
  if (series && isPaperSeriesKey(series)) {
    next.series = series
    // 只带 f.series 的链接按「模拟」打开，第二排才看得见。
    next.sourceType ??= 'mock_exam'
  }
  const topicGroup = params.get('f.topicGroup')
  if (topicGroup) next.topicGroup = topicGroup
  const vocabBand = params.get('f.vocabBand')
  if (vocabBand && /^(?:easy|medium|hard)$/.test(vocabBand)) next.vocabBand = vocabBand
  if (params.get('f.unused') === '1') next.unused = true
  const query = (params.get('f.q') ?? '').trim()
  return {
    filters: settleSeriesFilter(next),
    sort: params.get('f.sort') === 'newest' ? 'newest' : 'relevance',
    query: query.length <= MAX_URL_QUERY ? query : '',
  }
}

export function ConciergeDesk(props: ConciergeDeskProps): ReactNode {
  const {
    retrieval,
    actions,
    onOpenDetail,
    onOpenPaperBrowse,
    onPaperBrowseIntent,
    questionGroups,
    dataStatus,
    dataError = null,
    onRetryData,
    browseActive,
    onEnterBrowse,
    onOpenTextbook,
    recentlyOpened = [],
    currentDraftPaperId = null,
    currentDraftGroupCount = 0,
    onOpenDraftPaper,
  } = props
  const { intent, state, liveHits, paperResults, expandedPaperKey, pickedView, passageLimit } = retrieval
  const { setIntent, submit, togglePaper: toggleExpandedPaper } = actions
  const { noteOpened, notePaperOpened } = actions
  // 展开 / 收起卷行（全站过渡二期 BUB-500）：改之前记下位置，被点的行不动（上面另一行同时收起时同一帧补滚动），
  // 下面的行走过去，内容由折叠块（shared-ui/Fold）跟着露出来。键盘按的不走位。
  // 卷行是 memo 的：展开一行只重画变了的两行（250 行的长列表上，点击到第一帧少重画 248 行）。传给卷行的回调都要稳定，
  // 用到的当前值从 ref 里读。
  const expandedPaperKeyRef = useRef(expandedPaperKey)
  expandedPaperKeyRef.current = expandedPaperKey
  const togglePaper = useCallback((paperKey: string, input?: { keyboard: boolean }) => {
    const expandedPaperKey = expandedPaperKeyRef.current
    const clicked = document.querySelector(`[data-paper-row-key="${CSS.escape(paperKey)}"]`)
    const open = expandedPaperKey ? document.querySelector(`[data-paper-row-key="${CSS.escape(expandedPaperKey)}"]`) : null
    if (clicked) {
      armFlip({
        origins: open && open !== clicked ? [clicked, open] : [clicked],
        anchor: clicked,
        instant: input?.keyboard ?? false,
        exit: expandedPaperKey === paperKey,
      })
    }
    toggleExpandedPaper(paperKey)
  }, [toggleExpandedPaper])
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  // dataLoading：手里还没有真题（在连，或没连上），搜索、浏览、默认列表都先关着。
  const dataLoading = dataStatus === 'loading' || dataStatus === 'error'
  const dataConnecting = dataStatus === 'loading'
  const dataDown = dataStatus === 'error'

  // similar-passages-entry (E6): full corpus lookup for resolving a「相似
  // 篇章」candidate's groupId to a full QuestionGroupCard — same map App.tsx
  // builds for PaperBrowsePage, recomputed here from the `questionGroups`
  // prop this component already receives (defaultFeed's data source).
  // 词汇难度（獭獭词典第二档）：groupId → 档位，另取一张表；取不到是 null，「词汇」这行不出。
  const groupDifficulty = useGroupDifficulty()
  const vocabBands = useMemo<VocabBands>(
    () => groupDifficulty ? new Map([...groupDifficulty].map(([id, item]) => [id, item.band])) : null,
    [groupDifficulty],
  )
  // 本人用过的题（BUB-807）。一道都没用过时不出「不看用过的」（点了什么也不会变）。
  const { used, status: usedStatus, reload: reloadUsed } = useUsedGroups()
  const hasUsedGroups = Boolean(used && (used.groupIds.size > 0 || used.paperIds.size > 0))
  const questionGroupById = useMemo(
    () => new Map(questionGroups.map((group) => [group.id, group])),
    [questionGroups],
  )
  // 卷行主题挑「少见的」：全库每个子主题出现在几个篇章里（首页找题第二轮，2026-12-07）。
  const topicFrequency = useMemo(() => {
    const counts = new Map<string, number>()
    for (const group of questionGroups) {
      const leaves = new Set((group.topicLabels ?? []).map(topicLeaf).filter(Boolean))
      for (const leaf of leaves) counts.set(leaf, (counts.get(leaf) ?? 0) + 1)
    }
    return counts
  }, [questionGroups])
  // 库里有没有模拟卷：没有就不出「模拟」胶囊（点了只会筛空）。
  const hasMockPapers = useMemo(() => questionGroups.some((group) => group.sourceType === 'mock_exam'), [questionGroups])
  // similar-passages-entry (E6): only one search-card's候选面板 open at a
  // time across the whole desk（"切卡自动收起"）— a single expanded-groupId
  // + single request slot (mirrors PaperBrowsePage's similarSeed/similarRequest
  // single-slot pattern) is sufficient since only one panel is ever visible.
  const [expandedSimilarGroupId, setExpandedSimilarGroupId] = useState<string | null>(null)
  const [similarPassagesRequest, setSimilarPassagesRequest] = useState<SimilarPassagesRequestState | null>(null)

  async function loadSimilarPassages(groupId: string, exclude?: string[]): Promise<void> {
    setSimilarPassagesRequest({ status: 'loading' })
    try {
      const data = await fetchSimilarPassages(groupId, undefined, undefined, exclude)
      setSimilarPassagesRequest({ status: 'ready', data })
    } catch (error) {
      setSimilarPassagesRequest({
        status: 'error',
        message: `相似篇章没加载出来：${errorText(error)}`,
      })
    }
  }

  // 相似篇章 v3「换一批」：把已经看过的这批也排除掉，再要一批。
  const similarSeenRef = useRef<{ groupId: string; ids: string[] }>({ groupId: '', ids: [] })
  function handleRefreshSimilar(): void {
    if (!expandedSimilarGroupId || similarPassagesRequest?.status !== 'ready') return
    const seen = similarSeenRef.current.groupId === expandedSimilarGroupId ? similarSeenRef.current.ids : []
    // 服务器最多收 200 个排除项；超出时丢掉最早看过的。
    const ids = [...new Set([...seen, ...similarPassagesRequest.data.results.map(row => row.groupId)])].slice(-200)
    similarSeenRef.current = { groupId: expandedSimilarGroupId, ids }
    sendSimilarPassageFeedback({ event: 'refresh', seedGroupId: expandedSimilarGroupId, engine: similarPassagesRequest.data.engine ?? 'rules' })
    void loadSimilarPassages(expandedSimilarGroupId, ids)
  }

  // 重试重发上一次的请求：换一批失败后重试，仍然排除已经看过的，不会回到第一批。
  function handleRetrySimilar(): void {
    if (!expandedSimilarGroupId) return
    const seen = similarSeenRef.current.groupId === expandedSimilarGroupId ? similarSeenRef.current.ids : []
    void loadSimilarPassages(expandedSimilarGroupId, seen.length ? seen : undefined)
  }

  function handleToggleSimilar(groupId: string): void {
    if (expandedSimilarGroupId === groupId) {
      setExpandedSimilarGroupId(null)
      return
    }
    setExpandedSimilarGroupId(groupId)
    similarSeenRef.current = { groupId: '', ids: [] }
    void loadSimilarPassages(groupId)
  }
  const rowCallbacksRef = useRef({ handleToggleSimilar, handleRetrySimilar, handleRefreshSimilar, onOpenDetail })
  rowCallbacksRef.current = { handleToggleSimilar, handleRetrySimilar, handleRefreshSimilar, onOpenDetail }
  // App 每次重画都传一个新的 onOpenDetail：换成稳定的（有没有照旧跟着外面）。
  const hasOpenDetail = Boolean(onOpenDetail)
  const stableOpenDetail = useMemo(
    () => (hasOpenDetail ? (group: QuestionGroupCard) => {
      noteOpened(group.id, group.canonicalPaperId)
      rowCallbacksRef.current.onOpenDetail?.(group)
    } : undefined),
    [hasOpenDetail, noteOpened],
  )
  const openResultPaper = useMemo(
    () => (onOpenPaperBrowse ? (paperId: string) => {
      notePaperOpened(paperId)
      onOpenPaperBrowse(paperId)
    } : undefined),
    [notePaperOpened, onOpenPaperBrowse],
  )
  const rowCallbacks = useMemo(() => ({
    onToggleSimilar: (groupId: string) => rowCallbacksRef.current.handleToggleSimilar(groupId),
    onRetrySimilar: () => rowCallbacksRef.current.handleRetrySimilar(),
    onRefreshSimilar: () => rowCallbacksRef.current.handleRefreshSimilar(),
  }), [])
  // home-blank — rotation gating state: the input's own focus, so typing (or
  // just focusing) stops the placeholder from changing under the caret.
  const chipFade = useScrollFade()
  const monthFade = useScrollFade()
  const seriesFade = useScrollFade()
  const [inputFocused, setInputFocused] = useState(false)
  const [placeholderIndex, setPlaceholderIndex] = useState(0)

  // Cut ai-mode-filter-chips (C1/C2): structured chip filters — a pure
  // client-side AND layer on top of whatever the search/feed already
  // produced. Lives at this component's local state, same layer as
  // `feedExpanded` (participants agreed a hook migration isn't needed —
  // see plan.md 参考实现).
  //
  // C4 (trust-cracks) — 筛选进 URL: read `f.groupType` / `f.year` /
  // `f.region` / `f.sourceType` / `f.topicGroup` once at mount (same
  // boot-read-URL-once initializer pattern App.tsx already uses for its own
  // routes). An illegal `f.year` (non-finite after Number()) is ignored for
  // that one dimension rather than crashing or defaulting the whole filter
  // set. Re-mounting this component (e.g. after returning from the detail
  // view) re-reads the URL, so filters survive that round-trip too.
  const [booted] = useState(readDeskUrl)
  const [filters, setFilters] = useState<ConciergeFilters>(booted.filters)
  const [resultsSort, setResultsSort] = useState<ResultsSort>(booted.sort)
  // 搜索词也在地址里（`f.q`）：只留筛选的话，刷新或发给别人看到的就不是刚才那批结果。
  const searchedQuery = state.kind === 'empty' ? '' : state.kind === 'clarification' ? state.pendingQuery : state.query
  const urlQuery = searchedQuery.length <= MAX_URL_QUERY ? searchedQuery : ''
  // 打开时地址里有词、手上却不是这次搜索（刷新、别人发来的链接、后退）：题库到了就照着搜一次。搜之前地址里的词先别动。
  const queryToRestoreRef = useRef(booted.query && booted.query !== urlQuery ? booted.query : null)

  // C4 — write filters back to the URL on every change via replaceState (a
  // refinement, not a new navigation — no history entry). Only the `f.*`
  // keys are touched; every other param already in the URL (view, groupId,
  // search intent, …) survives untouched.
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (typeof window.history?.replaceState !== 'function') return
    try {
      const url = new URL(window.location.href)
      const FILTER_PARAM_BY_DIM = {
        groupType: 'f.groupType',
        year: 'f.year',
        yearBefore: 'f.yearBefore',
        month: 'f.month',
        region: 'f.region',
        sourceType: 'f.sourceType',
        topicGroup: 'f.topicGroup',
        vocabBand: 'f.vocabBand',
        series: 'f.series',
        unused: 'f.unused',
      } as const
      for (const [dim, param] of Object.entries(FILTER_PARAM_BY_DIM)) {
        const value = filters[dim as keyof ConciergeFilters]
        if (value === undefined) {
          url.searchParams.delete(param)
        } else {
          url.searchParams.set(param, value === true ? '1' : String(value))
        }
      }
      if (resultsSort === 'newest') url.searchParams.set('f.sort', 'newest')
      else url.searchParams.delete('f.sort')
      if (queryToRestoreRef.current === null) {
        if (urlQuery) url.searchParams.set('f.q', urlQuery)
        else url.searchParams.delete('f.q')
      }
      const nextSearch = url.searchParams.toString()
      const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash || ''}`
      window.history.replaceState(window.history.state, '', nextUrl)
    } catch {
      // URL rewrite is best-effort; filter state itself is unaffected.
    }
  }, [filters, resultsSort, urlQuery])
  useEffect(() => {
    const query = queryToRestoreRef.current
    if (query === null) return
    if (dataLoading) {
      setIntent(query)
      return
    }
    queryToRestoreRef.current = null
    void submit(query)
  }, [dataLoading, setIntent, submit])
  // 首页和浏览页共用这一个组件，在两页之间后退、前进时它不重新挂载：照新地址换筛选、排序和搜索词。
  useEffect(() => {
    const onPopState = () => {
      const view = new URLSearchParams(window.location.search).get('view')
      if (view !== null && view !== 'browse') return
      const next = readDeskUrl()
      setFilters(next.filters)
      setResultsSort(next.sort)
      // 题库还没到、词还等着搜的，拿等着的词比。手上这次搜索的词太长、本来就没进地址：留着，别当成「没搜」清掉。
      if (next.query === (queryToRestoreRef.current ?? urlQuery)) return
      if (next.query === '') {
        queryToRestoreRef.current = null
        actions.reset()
      } else if (dataLoading) {
        queryToRestoreRef.current = next.query
        setIntent(next.query)
      } else {
        queryToRestoreRef.current = null
        void submit(next.query)
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [actions, dataLoading, setIntent, submit, urlQuery])
  // Chip counts: in search mode (a search found hits) count within those hits,
  // so a chip's number is what clicking it leaves in the results; otherwise
  // (home, browse, a search that found nothing and shows the catalog) count
  // the whole bank. The chip set stays the whole-bank set either way.
  const searchHitGroups = useMemo(() => {
    if (liveHits.length === 0) return null
    const byId = new Map<string, QuestionGroupCard>()
    for (const hit of liveHits) byId.set(hit.group.id, hit.group)
    return Array.from(byId.values())
  }, [liveHits])
  const filterOptions = useMemo(
    () => buildFacetedFilterOptions(questionGroups, filters, searchHitGroups ?? questionGroups, vocabBands, used),
    [questionGroups, filters, searchHitGroups, vocabBands, used],
  )
  const hasActiveFilters =
    filters.groupType !== undefined ||
    filters.year !== undefined ||
    filters.month !== undefined ||
    filters.yearBefore !== undefined ||
    filters.region !== undefined ||
    filters.sourceType !== undefined ||
    filters.topicGroup !== undefined ||
    filters.vocabBand !== undefined ||
    filters.series !== undefined ||
    filters.unused !== undefined
  // home-blank 硬契约 — showListSurface invariant:
  //   showListSurface = browseActive || anyFilterActive || state.kind !== 'empty'
  // !showListSurface ⇔ the pure-blank static stage (no feed, no chips, no
  // results DOM at all — not just visually hidden). A `f.*` deep link sets
  // hasActiveFilters at mount, which alone flips this true without App.tsx
  // needing to also know about filters — "带 f.* ... 深链落浏览态" falls out
  // of this formula for free.
  const browseSurfaceActive = Boolean(browseActive) || hasActiveFilters
  const showListSurface = browseSurfaceActive || state.kind !== 'empty'
  // Progressive disclosure: collapse 地区/来源 by default. A hidden-dim filter
  // being active pins the full set open (never hide a live selection); the
  // toggle is suppressed in that case since 清除筛选 is the way back.
  const [filtersExpanded, setFiltersExpanded] = useState(false)
  const hasHiddenActiveFilter =
    filters.region !== undefined || filters.sourceType !== undefined
  const showAllFilterDims = filtersExpanded || hasHiddenActiveFilter
  const visibleFilterDims = showAllFilterDims ? ALL_FILTER_DIMS : DEFAULT_FILTER_DIMS
  // 「更多筛选」只在地区、来源里真有可选的（去掉 0 条后至少两项）时才出。
  const hiddenDimsHaveChoices = (['region', 'sourceType'] as const).some(
    (dimension) => filterOptions[dimension].filter((option) => option.count > 0).length > 1,
  )
  const canToggleFilters = !hasHiddenActiveFilter && hiddenDimsHaveChoices
  const clearFilters = () => setFilters({})
  // 筛选面板（首页找题第二轮，2026-12-07）：0 条的选项不再列出（原来变淡但还能点，点了就筛空）；
  // 已选的那一项即使变成 0 也留着，好取消。地区、来源去掉 0 以后不到两项（只有「真题」的来源、空的地区）整行不显示；
  // 题型、年份、月份、主题只要有一项就显示（审查 2026-12-07：结果很少时四行全藏，「筛选」点开会是一块空板）。
  // 参照 Algolia RefinementList / Typesense facet：只列当前结果里真有的值。
  function panelOptions(dimension: (typeof ALL_FILTER_DIMS)[number]) {
    return filterOptions[dimension].filter(
      (option) => option.count > 0 || String(filters[dimension] ?? '') === option.value,
    )
  }
  function showFilterDim(dimension: (typeof ALL_FILTER_DIMS)[number]) {
    if (filters[dimension] !== undefined) return true
    const minimum = dimension === 'region' || dimension === 'sourceType' ? 2 : 1
    return panelOptions(dimension).length >= minimum
  }
  // The dimension the teacher last switched on from the filter panel: when the
  // results filter down to nothing, that is the one the zero line offers to drop.
  const [lastPickedFilter, setLastPickedFilter] = useState<keyof ConciergeFilters | null>(null)
  function toggleFilter<K extends keyof ConciergeFilters>(key: K, value: ConciergeFilters[K]) {
    if (filters[key] !== value) setLastPickedFilter(key)
    setFilters((prev) => {
      const next = { ...prev }
      if (prev[key] === value) {
        delete next[key]
      } else {
        next[key] = value
      }
      return settleSeriesFilter(next)
    })
  }
  function removeFilter(key: keyof ConciergeFilters) {
    setFilters((prev) => {
      const next = { ...prev }
      delete next[key]
      return settleSeriesFilter(next)
    })
  }

  // home-editorial round 2 (方向 C) — 好默认: the whole structured filter
  // panel starts collapsed. This is a separate toggle from `filtersExpanded`
  // above (which only governs the nested 地区/来源 progressive disclosure
  // once the panel itself is open).
  const [filterPanelExpanded, setFilterPanelExpanded] = useState(false)
  // 复评工艺账（2026-07-17 C 路）：面板入场有 keyframe、关闭裸卸载。
  // usePresence 延迟卸载补退场。收起走动效角色「离开」（--motion-dismiss = 120ms），
  // 比出来（「出现 · 自己占一块的」160ms）快一档（shared-ui/motion.css；2026-11-20 从 80 跟着改）。
  const filterPanelPresence = usePresence(filterPanelExpanded, 120)
  const filterPanelId = useId()
  const activeFilterCount = [
    filters.groupType,
    filters.year,
    filters.month,
    filters.yearBefore,
    filters.region,
    filters.sourceType,
    filters.topicGroup,
    filters.vocabBand,
    filters.series,
    filters.unused,
  ].filter((value) => value !== undefined).length
  // Collapsed-state active chip summary — reuses the same faceted option
  // labels the open filter panel already computes, just picked out for the
  // currently-active dimensions.
  const activeFilterEntries = useMemo(() => {
    const dims = ['groupType', 'vocabBand', 'year', 'month', 'region', 'sourceType', 'topicGroup'] as const
    const entries: { key: keyof typeof FILTER_DIM_LABEL, text: string }[] = dims
      .filter((dim) => filters[dim] !== undefined)
      .map((dim) => {
        const option = filterOptions[dim].find((candidate) => candidate.value === String(filters[dim]))
        // 浏览页「真题 / 模拟」胶囊设的来源不一定在当前结果的分面里（比如还没有模拟卷），
        // 这时退回中文名，不把 mock_exam 这样的原始值露给老师。
        const fallback = dim === 'sourceType' ? SOURCE_TYPE_LABEL[String(filters[dim])] : undefined
        return { key: dim, text: option?.label ?? fallback ?? String(filters[dim]) }
      })
    if (filters.series !== undefined) entries.push({ key: 'series', text: paperSeriesLabel(filters.series) })
    if (filters.unused) entries.push({ key: 'unused', text: UNUSED_LABEL })
    return entries
  }, [filters, filterOptions])

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (dataLoading) return
    void submit()
  }

  // home-blank 硬契约 — 回落条件: query 空 && state.kind==='empty' && 无激活
  // f.* && 非 browse 态 ⇔ 纯空白. Clicking the centered wordmark is the
  // explicit "logo=home" reset: clear the query, clear filters, and exit
  // browse — the showListSurface formula above then lands on blank on its
  // own, no separate "force blank" flag needed.
  const handleEnterBrowse = () => {
    onEnterBrowse?.()
  }

  function selectBrowseSource(sourceType: 'real_exam' | 'mock_exam' | undefined) {
    setFilters((prev) => {
      const next = { ...prev }
      if (sourceType === undefined) delete next.sourceType
      else next.sourceType = sourceType
      return settleSeriesFilter(next)
    })
    if (!browseActive) onEnterBrowse?.()
  }

  function selectBrowseYear(year: number) {
    setFilters((prev) => {
      const next = { ...prev }
      delete next.yearBefore
      delete next.month
      if (prev.year === year) delete next.year
      else next.year = year
      return next
    })
    if (!browseActive) onEnterBrowse?.()
  }

  function selectBrowseMonth(month: number | undefined) {
    setFilters((prev) => {
      const next = { ...prev }
      if (month === undefined || prev.month === month) delete next.month
      else next.month = month
      return next
    })
  }

  // 特色分类（BUB-570）。换系列时月份清掉：第二排右半段从月份换成了下一层，留着看不见的月份会把卷悄悄筛掉。
  function selectBrowseSeries(series: string | undefined) {
    setFilters((prev) => {
      const next = { ...prev }
      delete next.month
      if (series === undefined) delete next.series
      else next.series = series
      return next
    })
  }

  function selectBrowseOlder(cutoff: number) {
    setFilters((prev) => {
      const next = { ...prev }
      delete next.year
      delete next.month
      if (prev.yearBefore === cutoff) delete next.yearBefore
      else next.yearBefore = cutoff
      return next
    })
    if (!browseActive) onEnterBrowse?.()
  }

  // home-blank 硬契约 — esc 只清 query（不清筛选/不退浏览态）. Named handlers
  // (not inline arrows) keep the SearchField element short — a verify-
  // concierge-desk.mjs regex windows the span between the SearchField tag
  // and its `disabled={dataLoading}` prop.
  const handleInputKeyDown = (event: { key: string }) => {
    if (event.key === 'Escape') actions.reset()
  }
  useSlashToSearch(inputRef)
  const handleInputFocus = () => setInputFocused(true)
  const handleInputBlur = () => setInputFocused(false)

  // Default feed — home-blank 硬契约: 只在没发起搜索时显示（浏览态里发起搜索后结果列表取代 feed）。
  // 首页找题改版第 7 条（2026-12-07）：搜了没找到时只留「没找到」卡片和它的退路，不再把首页（接着做、最近上新）
  // 整套接在下面，搜索页只放搜索的结果；回首页靠 logo 或卡片上的键。
  const showFeed = !dataLoading && state.kind === 'empty'
  // Filters only make the browse screen while no search is running. Once the
  // teacher has searched, a chip narrows the results in place: same heading,
  // same hero search box, nothing above the filter panel moves. (Before
  // 2026-12-02 any active filter flipped search to browse, the box collapsed
  // and the panel jumped ~66px under the cursor.) `?view=browse` stays browse.
  const isBrowseScreen = Boolean(browseActive) || (hasActiveFilters && state.kind === 'empty')
  // The catalog feed below (a search that found nothing) still honours active
  // filters, as it did when filters alone meant browse.
  const feedShowsCatalog = isBrowseScreen || hasActiveFilters
  const isHomeScreen = !isBrowseScreen && state.kind === 'empty'
  // 浏览页上面那排胶囊（全部 / 真题 / 模拟 / 年份 / 月份）已经按下了，就不在列表上方再列一遍「来源：真题 ×」：
  // 原来点一下胶囊，列表上方多出这一行，整张列表一帧下移 48px（全站过渡一期 BUB-499，「列表顶边不动」）。
  // 别的筛选（题型、地区……，从搜索的「筛选」面板设的）照旧列出来。
  const browseChipsShown = isBrowseScreen && !dataLoading && state.kind === 'empty'
  // C2: filters narrow the corpus BEFORE it goes into buildDefaultFeed, so
  // paper-bucketing/sorting rules stay exactly as buildDefaultFeed already
  // defines them — this cut only narrows the input set.
  const filteredQuestionGroups = useMemo(
    () => applyConciergeFilters(questionGroups, filters, vocabBands, used),
    [questionGroups, filters, vocabBands, used],
  )
  const defaultFeed = useMemo(
    () => (showFeed ? buildDefaultFeed(filteredQuestionGroups) : []),
    [showFeed, filteredQuestionGroups],
  )
  const feedPaperCount = defaultFeed.length
  // Browse retains the full year-grouped catalog and truthful year totals.
  // Only the home additions list below is capped.
  const feedByYear = useMemo(() => groupFeedByYear(defaultFeed), [defaultFeed])
  // 浏览卷行的篇章数：和大多数卷一样时不显示（首页找题改版第 4 条），只在不一样的卷上露出来。
  const usualGroupCount = useMemo(() => {
    const counts = new Map<number, number>()
    for (const paper of defaultFeed) counts.set(paper.hitCount, (counts.get(paper.hitCount) ?? 0) + 1)
    let best: number | null = null
    for (const [count, times] of counts) if (best === null || times > (counts.get(best) ?? 0)) best = count
    return best
  }, [defaultFeed])
  const homeRecentFeed = useMemo(
    () => (showFeed && !feedShowsCatalog ? buildRecentFeed(questionGroups, DEFAULT_FEED_PAGE_SIZE) : []),
    [showFeed, feedShowsCatalog, questionGroups],
  )
  const browseYears = useMemo(
    () => buildFacetedFilterOptions(questionGroups, {}).year.map((option) => Number(option.value)),
    [questionGroups],
  )
  const browseRecentYears = browseYears.slice(0, 4)
  const browseOlderCutoff = browseRecentYears[browseRecentYears.length - 1]
  const browseMonths = filterOptions.month.filter(option => option.count > 0 || Number(option.value) === filters.month)
  // 题库里有没有带月份的卷：有才给月份那一排留位置（BUB-499）。没有的话这一排永远不会长出来，不必空着。
  const catalogHasMonths = useMemo(
    () => questionGroups.some(group => Number.isInteger(group.month) && group.month! >= 1 && group.month! <= 12),
    [questionGroups],
  )

  // 特色分类：只列现在看得到卷的系列（没公开的系列对学生不出现）。
  const browseSeries = useMemo(() => {
    const has = (key: string) => questionGroups.some(group => paperInSeries(group.canonicalPaperId, key))
    return PAPER_SERIES.filter(series => has(series.id)).map(series => ({
      ...series,
      children: (series.children ?? []).filter(child => has(`${series.id}.${child.id}`)),
    }))
  }, [questionGroups])
  const seriesRowShown = filters.sourceType === 'mock_exam' && browseSeries.length > 0
  const activeSeries = browseSeries.find(series => series.id === filters.series?.split('.')[0])
  const seriesChildren = activeSeries && activeSeries.children.length > 1 ? activeSeries.children : []
  const seriesMonthsShown = seriesChildren.length === 0 && filters.year !== undefined &&
    (filters.month === undefined ? browseMonths.length > 1 : browseMonths.some(option => Number(option.value) === filters.month))
  // 选着月份又停在有下一层的系列时（搜索里选的月份、直接打开的链接），上面没有月份胶囊，就在列表上方列出来，点得掉。
  const monthHidden = seriesRowShown && !seriesMonthsShown
  const summaryFilterEntries = browseChipsShown
    ? activeFilterEntries.filter((entry) => !BROWSE_CHIP_FILTERS.has(entry.key) || (entry.key === 'month' && monthHidden))
    : activeFilterEntries

  // Browse-all and search recovery refer to the full, unfiltered catalog.
  const catalogFeed = useMemo(() => buildDefaultFeed(questionGroups), [questionGroups])
  const catalogPaperCount = catalogFeed.length

  // Filter the same live hits used by the unfiltered view, then regroup them
  // by paper. Clearing filters restores the full results without a search.
  // 找原卷（F1）只看哪套对得上，不换排序。
  const locating = state.kind === 'results' && state.mode === 'locate'
  const sort = locating ? 'relevance' : resultsSort
  const shownHits = useMemo(
    () => sortHits(
      hasActiveFilters ? liveHits.filter((hit) => applyConciergeFilters([hit.group], filters, vocabBands, used).length > 0) : liveHits,
      sort,
    ),
    [filters, hasActiveFilters, liveHits, sort, vocabBands, used],
  )
  const filteredPaperResults = useMemo(
    () => (shownHits === liveHits ? paperResults : aggregatePaperResults(shownHits)),
    [shownHits, liveHits, paperResults],
  )
  // 只因为用过才没列出来的有几篇：结果栏里说一声，免得老师以为没搜到；全被它筛空时也靠这个数说清原因。
  const usedHiddenCount = useMemo(() => {
    if (!filters.unused || !used) return 0
    const groups = state.kind === 'results' ? liveHits.map((hit) => hit.group) : questionGroups
    return applyConciergeFilters(groups, { ...filters, unused: undefined }, vocabBands, used).filter((group) => isUsedGroup(group, used)).length
  }, [filters, used, state.kind, liveHits, questionGroups, vocabBands])

  // 搜索结果篇章在前（BUB-523）：老师要拿走的是一篇。搜的就是某套卷时按卷排（resultsView.ts）；
  // 找原卷（F1）找的也是卷，照旧按卷。猜得不对，结果栏右边一按就换；换一次搜索又按默认来。
  // 选了哪种看法、摊开多少篇放在 useConciergeDesk：加入草稿卷、进详情再回来都不变。
  const autoResultsView = useMemo(
    () => (paperResults.length ? defaultResultsView(paperResults, questionGroups) : 'passages'),
    [paperResults, questionGroups],
  )
  const resultsView: ResultsView = locating ? 'papers' : pickedView ?? autoResultsView
  const passageHits = shownHits
  // 「再看」按下去以后焦点落到新添的第一行：最后一批时按钮会消失，不能把焦点丢掉。
  const passageListRef = useRef<HTMLDivElement>(null)
  const focusPassageRef = useRef<number | null>(null)
  useEffect(() => {
    const index = focusPassageRef.current
    if (index === null) return
    focusPassageRef.current = null
    passageListRef.current?.querySelectorAll<HTMLElement>('.concierge-group-row-line > .eqb-row-hit')[index]?.focus({ preventScroll: true })
  }, [passageLimit])

  // home-blank 硬契约 — placeholder 轮换: only in the pure-blank static stage
  // (!showListSurface), only while the input isn't focused, only outside
  // dataLoading, and stopped entirely under prefers-reduced-motion. List
  // surface (typing/browsing/results) keeps the first rotating string as a
  // static default — rotation would be a distraction once the teacher is
  // already mid-flow.
  useEffect(() => {
    if (showListSurface || dataLoading || inputFocused) return
    if (typeof window === 'undefined') return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const timer = window.setInterval(() => {
      setPlaceholderIndex((index) => (index + 1) % ROTATING_PLACEHOLDERS.length)
    }, 4000)
    return () => window.clearInterval(timer)
  }, [showListSurface, dataLoading, inputFocused])

  const placeholder = useMemo(() => {
    if (dataDown) return '题库没连上，暂时搜不了'
    if (dataLoading) return '正在连接本地题库…'
    if (state.kind === 'clarification') return '换个说法，比如：偏说明文 / 主旨概括'
    if (!showListSurface) return ROTATING_PLACEHOLDERS[placeholderIndex]
    return ROTATING_PLACEHOLDERS[0]
  }, [dataLoading, dataDown, state, showListSurface, placeholderIndex])

  const submitDisabled = dataLoading || state.kind === 'loading' || intent.trim().length === 0

  // 找题结果区的灰块走等待门槛（DESIGN.md §5「Waiting 等待」，2026-11-15 第二轮）：找题不到 300ms 就回来，灰块不出；
  // 出了至少留 500ms。提示行「正在为…找题」的字不等门槛，一挂上就在（读屏要及时），只有灰块等。
  // 灰块还没留够 500ms 结果就到了：灰块接着留着，结果等灰块走了再出（免得灰块和真行同时在、页面跳）。
  // 出错不等：错误那一行在结果区外面，灰块直接收掉。
  const searchWaitPhase = useDelayedBusy(state.kind === 'loading')
  // 连库时的灰块也走门槛（Owner 2026-11-15 定）：连库不到 300ms 就好，灰块不出。冷启动 ?view=browse 或带筛选的深链时会走到这里。
  // 连上了就收：库一连上，下面换成真内容，不再留满 500ms（和卡片里只在加载时挂上的灰块同一条，DESIGN §5 Waiting）。
  const connectingWaitPhase = useDelayedBusy(dataConnecting)
  const connectingSkeletonShown = dataConnecting && connectingWaitPhase !== 'idle'
  const searchSkeletonShown = searchWaitPhase === 'waiting' && (state.kind === 'loading' || state.kind === 'results')
  const searchResultsShown = state.kind === 'results' && !searchSkeletonShown
  // The search found something but the chips filtered all of it out. Then the
  // zero line below is the only status: the search's own notice (「已按本地题库
  // 精确信息匹配。」) or AI paragraph would read as a match next to it.
  const filtersEmptiedResults =
    searchResultsShown && paperResults.length > 0 && filteredPaperResults.length === 0
  // 结果栏一句话（首页找题改版第 6 条）：几套卷、几个篇章；全是勉强相关时直说「没有完全对上的」。
  const resultGroupCount = filteredPaperResults.reduce((sum, paper) => sum + paper.hitContext.hitGroupIds.length, 0)
  // 服务器只回最相关的 200 个时照实说（BUB-502 验收 F）。
  const serverTruncated = state.kind === 'results' && Boolean(state.hints?.truncated)
  const resultsCountText =
    state.kind !== 'results' || filteredPaperResults.length === 0
      ? ''
      : state.mode === 'locate'
        ? passageLocateSummary(liveHits, filteredPaperResults.length)
      : isAllWeakResultsState(state)
        ? resultsView === 'passages'
          ? `没有完全对上的，相近 ${resultGroupCount} 篇`
          : `没有完全对上的，相近 ${filteredPaperResults.length} 套卷`
        : resultsView === 'passages'
          ? `找到 ${resultGroupCount} 个篇章${serverTruncated ? '（只看最相关的 200 个）' : ''}`
        : `找到 ${filteredPaperResults.length} 套卷里的 ${resultGroupCount} 个篇章${serverTruncated ? '（只看最相关的 200 个）' : ''}`
  const usedHiddenText = resultsCountText && usedHiddenCount > 0 ? `用过的 ${usedHiddenCount} 篇没列` : ''
  const resultsSummaryText = usedHiddenText ? `${resultsCountText}，${usedHiddenText}` : resultsCountText
  // 命中摘要里加底色的词：只标老师原样打进去的整词（按空格分开的每一段），不标拆出来的二字碎片，
  // 免得「说明文」里的「说明」把摘要里不相干的「说明」也标出来。
  // 命中的全是同一种非阅读题型（比如都是完形）时，每行写一遍「完形填空」是噪音，篇章名省掉。
  const hideHitName = useMemo(() => {
    // 找原卷（F1）的行显示英文原句，篇章名（「语法填空」）要留着说明是哪一篇。
    if (state.kind === 'results' && state.mode === 'locate') return false
    const types = new Set(liveHits.map((hit) => hit.group.groupType))
    return types.size === 1 && !types.has('reading')
  }, [liveHits, state])
  const highlightTerms = useMemo(
    // 服务器检索：只标去掉题型、年份这些条件后剩下的内容词（BUB-502）。
    // 找原卷（F1）每行自带逐字对上的片段，不按空格拆查询去标。
    () => (state.kind === 'results' && state.mode !== 'locate' ? (state.hints?.parsed.text ?? state.query).split(/\s+/).filter((part) => part.length >= 2) : []),
    [state],
  )
  // 去掉「不看用过的」就有结果时，先让老师去掉它。
  const zeroLineEntry =
    activeFilterEntries.find((entry) => entry.key === (usedHiddenCount > 0 ? 'unused' : lastPickedFilter)) ?? activeFilterEntries.at(-1)
  // 数据到了，真行从上到下依次淡入（DESIGN §5；shared-ui/useRowReveal.ts）。
  const resultsRef = useRef<HTMLDivElement>(null)
  useRowReveal(resultsRef, '.concierge-paper-list > li', searchResultsShown && filteredPaperResults.length > 0)
  // 等待第四轮（2026-11-15）：冷启动（挂上时题库还没连上，?view=browse 深链、刷新）时，库连上后列表第一次出来，
  // 年份行和卷行依次淡入。挂上时库已经在手（从别处切回来）不演；之后筛选、展开、翻年份都不演（once）。
  const [feedColdStart] = useState(() => dataLoading)
  const feedRef = useRef<HTMLDivElement>(null)
  useRowReveal(feedRef, '.concierge-feed-year-head, .concierge-paper-list > li, .home-section', feedColdStart && showFeed, { once: true })
  const grammarBankOpen = useGrammarBankOpen(filters.groupType === 'grammar_cloze')
  // AI 找题等过 10 秒，提示行多说一句（DESIGN §5「放在哪」：要等好几秒的事）。
  const searchSlow = useSlowWait(state.kind === 'loading')

  const seriesChildChip = (child: { id: string, label: string }) => {
    const key = `${activeSeries!.id}.${child.id}`
    return (
      <ChipToggle key={key} className="concierge-browse-chip" pressed={filters.series === key}
        onClick={() => selectBrowseSeries(filters.series === key ? activeSeries!.id : key)}>
        <span className="concierge-series-label"><SeriesIcon series={key} />{child.label}</span>
      </ChipToggle>
    )
  }

  return (
    <section
      className="concierge-desk"
      aria-label="题库取题流"
      data-surface={isBrowseScreen ? 'browse' : state.kind === 'empty' ? 'home' : 'list'}
      data-screen={isBrowseScreen ? 'browse' : 'home'}
    >
      {/* 每页一个 h1，给读屏和标题导航用（看得见的段标题是 h2）；Impeccable audit 2026-11-20 量到首页、浏览页没有 h1。 */}
      <h1 className="visually-hidden">{isBrowseScreen ? '浏览题库' : '题库'}</h1>
      <div className="concierge-stage">
        <div className="concierge-stage-inner concierge-stage-inner--risen">
          <div className="concierge-command-bar">
            {/* 搜索框构件（shared-ui/SearchField，构件厂 2026-11-15）：首页 hero、浏览页 compact，换前换后逐像素一样。
                concierge-intent-* 类名留作钩子：宽度和摆法在 ConciergeDesk.css，测试脚本也按它们认。
                清除键：Owner 2026-11-14 决定 #14，清完把焦点放回输入框。不放的话清除键跟着空字一起卸掉，焦点掉到 body，
                键盘用户要从页首重新 Tab，鼠标用户也得再点一次输入框才能接着打字。 */}
            <SearchField
              tier="hero"
              label="自然语言搜索"
              hooks={{
                form: 'concierge-intent-bar',
                input: 'concierge-intent-input',
                clear: 'concierge-intent-clear',
                submit: 'concierge-intent-submit',
              }}
              inputRef={inputRef}
              id={inputId}
              value={intent}
              onValueChange={setIntent}
              onFocus={handleInputFocus}
              onBlur={handleInputBlur}
              onKeyDown={handleInputKeyDown}
              placeholder={placeholder}
              autoFocus={isHomeScreen}
              disabled={dataLoading}
              aria-busy={dataLoading || undefined}
              onSubmit={handleSubmit}
              submitLabel="搜索"
              submitDisabled={submitDisabled}
              submitBusy={state.kind === 'loading' || dataConnecting}
              loading={state.kind === 'loading'}
              onClear={() => {
                actions.reset()
                inputRef.current?.focus()
              }}
              clearLabel="清除搜索"
            />
            {/* 题库还没拿到（在连或没连上）时不出这个键：原来会写成「浏览全部 0 套卷」，像是题库空了。 */}
            {isHomeScreen && !dataLoading && (onEnterBrowse || onOpenTextbook) && (
              // 教材单元入口（BUB-385，Owner 2026-12-10 19:28 PT 定方案 A）：和「浏览全部 N 套卷」同级的次要键，只对 staff 给。
              <div className="concierge-home-entries">
                {onEnterBrowse && (
                  // 构件厂第 4 步第八页：换成 shared-ui/Button 次要灰中号带图标（高 32，原来也是 32）。
                  <Button
                    className="concierge-browse-entry"
                    tone="subtle"
                    icon={<QuestionBank size={16} aria-hidden="true" />}
                    onClick={handleEnterBrowse}
                    disabled={dataLoading}
                  >
                    浏览全部 {catalogPaperCount} 套卷
                  </Button>
                )}
                {onOpenTextbook && (
                  <ButtonLink
                    className="concierge-textbook-entry"
                    tone="subtle"
                    icon={<BookOpen size={16} aria-hidden="true" />}
                    href="?view=textbook"
                    onClick={event => {
                      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                      event.preventDefault()
                      onOpenTextbook()
                    }}
                  >
                    教材单元
                  </ButtonLink>
                )}
              </div>
            )}
            {isBrowseScreen && !dataLoading && state.kind === 'empty' && (
              <FluidHoverList as="div" axis="xy" ref={chipFade} className="concierge-browse-chips" itemSelector=".concierge-browse-chip" gapClick={false} role="group" aria-label="筛选">
                {/* 胶囊构件（shared-ui/Chip.tsx 的 ChipToggle，aria-pressed）。类名 concierge-browse-chip 只当
                    FluidHoverList 的 itemSelector 和检查脚本的钩子，样子全在 chip.css。 */}
                <ChipToggle
                  className="concierge-browse-chip"
                  pressed={!hasActiveFilters}
                  onClick={() => {
                    clearFilters()
                    if (!browseActive) onEnterBrowse?.()
                  }}
                >
                  全部
                </ChipToggle>
                <ChipToggle
                  className="concierge-browse-chip"
                  pressed={filters.sourceType === 'real_exam'}
                  onClick={() => selectBrowseSource(filters.sourceType === 'real_exam' ? undefined : 'real_exam')}
                >
                  真题
                </ChipToggle>
                {(hasMockPapers || filters.sourceType === 'mock_exam') && (
                  <ChipToggle
                    className="concierge-browse-chip"
                    pressed={filters.sourceType === 'mock_exam'}
                    onClick={() => selectBrowseSource(filters.sourceType === 'mock_exam' ? undefined : 'mock_exam')}
                  >
                    模拟
                  </ChipToggle>
                )}
                {(hasUsedGroups || filters.unused) && (
                  <>
                    <span className="concierge-browse-chip-divider" aria-hidden="true" />
                    <ChipToggle className="concierge-browse-chip" pressed={filters.unused === true} onClick={() => toggleFilter('unused', true)}>
                      {UNUSED_LABEL}
                    </ChipToggle>
                  </>
                )}
                {/* 来源和年份是两组：中间一道细竖线隔开（首页找题第二轮）。 */}
                <span className="concierge-browse-chip-divider" aria-hidden="true" />
                {browseYears.map((year) => (
                  <ChipToggle
                    key={year}
                    className="concierge-browse-chip"
                    pressed={filters.year === year}
                    onClick={() => selectBrowseYear(year)}
                  >
                    {year}
                  </ChipToggle>
                ))}
                {filters.yearBefore !== undefined && browseOlderCutoff !== undefined && (
                  <ChipToggle
                    className="concierge-browse-chip"
                    pressed={filters.yearBefore === browseOlderCutoff}
                    onClick={() => selectBrowseOlder(browseOlderCutoff)}
                  >
                    更早
                  </ChipToggle>
                )}
              </FluidHoverList>
            )}
            {/* 月份这一排的位置一直留着（全站过渡一期 BUB-499「筛选行预留位置」）：原来点了年份才长出来，列表一帧下移。
                题库里有带月份的卷时，没选年份、或这一年没有月份，就垫一个看不见的同高胶囊占住这一排。 */}
            {browseChipsShown && catalogHasMonths && !seriesRowShown && !(filters.year !== undefined && browseMonths.length > 0) && (
              <div className="concierge-browse-chips concierge-browse-chips-reserved" aria-hidden="true">
                <ChipToggle className="concierge-browse-chip-sizer" pressed={false} onClick={() => {}}>全部月份</ChipToggle>
              </div>
            )}
            {isBrowseScreen && !dataLoading && state.kind === 'empty' && !seriesRowShown && filters.year !== undefined && browseMonths.length > 0 && (
              <FluidHoverList as="div" axis="xy" ref={monthFade} className="concierge-browse-chips" itemSelector=".concierge-browse-chip" gapClick={false} role="group" aria-label="月份">
                <ChipToggle className="concierge-browse-chip" pressed={filters.month === undefined} onClick={() => selectBrowseMonth(undefined)}>全部月份</ChipToggle>
                {browseMonths.map(option => (
                  <ChipToggle key={option.value} className="concierge-browse-chip" pressed={filters.month === Number(option.value)} onClick={() => selectBrowseMonth(Number(option.value))}>
                    {option.label}
                  </ChipToggle>
                ))}
              </FluidHoverList>
            )}
            {/* 特色分类（BUB-570）：选了「模拟」才出，占月份那一排的位置，列表不下移。
                左半段是系列，竖线右边是下一层：大市 → 城市，名校联考 → 联盟；没有下一层又选了年份时放月份。 */}
            {browseChipsShown && seriesRowShown && (
              <FluidHoverList as="div" axis="xy" ref={seriesFade} className={seriesChildren.length > 0 ? 'concierge-browse-chips concierge-series-row concierge-series-open' : 'concierge-browse-chips concierge-series-row'} itemSelector=".concierge-browse-chip" gapClick={false} role="group" aria-label="特色分类">
                {browseSeries.map(series => (
                  <ChipToggle key={series.id} className="concierge-browse-chip concierge-series-chip" pressed={activeSeries?.id === series.id}
                    onClick={() => selectBrowseSeries(activeSeries?.id === series.id ? undefined : series.id)}>
                    {series.label}
                  </ChipToggle>
                ))}
                {seriesChildren.length > 0 && <span className="concierge-browse-chip-divider" aria-hidden="true" />}
                {seriesChildren.map(child => seriesChildChip(child))}
                {seriesMonthsShown && (
                  <>
                    <span className="concierge-browse-chip-divider" aria-hidden="true" />
                    {browseMonths.map(option => (
                      <ChipToggle key={option.value} className="concierge-browse-chip" pressed={filters.month === Number(option.value)} onClick={() => selectBrowseMonth(Number(option.value))}>
                        {option.label}
                      </ChipToggle>
                    ))}
                  </>
                )}
              </FluidHoverList>
            )}
          </div>
          {/* 题库的连接状态：命令行下面固定一处，一行（共用提示行）。
              没连上时不悄悄换成样例题（走查第四节第 7 条），直说并给「重试」；草稿卷在服务器上，不受影响。 */}
          {(dataConnecting || dataDown) && (
            <div className="concierge-status-slot">
              {dataDown ? (
                <Notice
                  kind="error"
                  className="concierge-data-error"
                  detail={dataError}
                  action={onRetryData ? { label: '重试', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: onRetryData } : undefined}
                >
                  题库没连上，草稿卷里的题还在
                </Notice>
              ) : (
                <Notice kind="waiting" className="concierge-data-loading">正在连接本地题库，连上就能搜</Notice>
              )}
            </div>
          )}
          {/* 结果数的播报区一直挂着、只换字（审查 2026-12-07）：第一次出结果和点筛选后数变了，读屏都会念；看得见的那句在下面的结果栏里。 */}
          <p className="visually-hidden" role="status">
            {state.kind === 'results' && !dataLoading && (paperResults.length > 0 || hasActiveFilters) ? resultsSummaryText : ''}
          </p>
          {state.kind === 'results' && !dataLoading && (paperResults.length > 0 || hasActiveFilters) && (
            <div className="concierge-results-bar">
              <p className="concierge-results-summary" aria-hidden="true">
                {resultsCountText}
                {usedHiddenText && <>，<span className="concierge-results-summary-part">{usedHiddenText}</span></>}
              </p>
              {!locating && filteredPaperResults.length > 0 && (
                <Menu
                  label="排序"
                  triggerClassName="concierge-results-sort"
                  triggerText={RESULTS_SORT_LABEL[resultsSort]}
                  triggerIcon={<ChevronDown size={16} aria-hidden="true" />}
                  items={(['relevance', 'newest'] as const).map((key) => ({
                    key,
                    label: RESULTS_SORT_LABEL[key],
                    checked: resultsSort === key,
                    onSelect: () => setResultsSort(key),
                  }))}
                />
              )}
              {!locating && filteredPaperResults.length > 0 && (
                <Button
                  className="concierge-results-view"
                  tone="subtle"
                  size="md"
                  onClick={() => actions.pickView(resultsView === 'passages' ? 'papers' : 'passages')}
                >
                  {resultsView === 'passages' ? '按卷看' : '按篇章看'}
                </Button>
              )}
            {/* 构件厂第 4 步第八页：换成 shared-ui/Button 墨字大号（高 36，原来也是 36）。展开时图标反白、
                字墨色加粗，不垫灰（Owner 2026-12-27「只靠反白」，BUB-727；原来挂 data-opens-popup 垫选中灰）。
                开的是筛选面板，不是菜单，不加 aria-haspopup。
                首页找题改版第 6 条（2026-12-07）：和结果数同一行，放在右边。 */}
            <Button
              className="concierge-command-filter-toggle"
              tone="subtle"
              size="md"
              icon={<Sliders size={16} variant={filterPanelExpanded ? 'fill' : 'line'} aria-hidden="true" />}
              selected={filterPanelExpanded}
              aria-expanded={filterPanelExpanded}
              aria-controls={filterPanelId}
              onClick={() => setFilterPanelExpanded((value) => !value)}
            >
              筛选{activeFilterCount > 0 ? ` · ${activeFilterCount}` : ''}
            </Button>
            </div>
          )}
        </div>

        {(showListSurface || showFeed) && (
          <div className="concierge-list-surface">
      {/* 好默认: 筛选默认收起。收起态下若有激活筛选，命令行下方露出可移除的
          激活 chip 摘要，替代整块筛选面板。 */}
      {!dataLoading &&
        (state.kind === 'empty' || state.kind === 'results') &&
        !filterPanelExpanded &&
        summaryFilterEntries.length > 0 && (
          <ul className="concierge-active-filter-chips" aria-label="已激活筛选">
            {/* 胶囊第二轮（2026-11-14）：已选筛选点了是「移除这个筛选」，是动作，不是标记也不是开关，
                照「胶囊只给标签类」归 Button（墨字小号 28），不再是胶囊；一直垫桌色底（Button「打开着」的样子，ConciergeDesk.css）。
                读屏名以看得见的字开头，后面补上点了会怎样（「×」是装饰，不念）。 */}
            {summaryFilterEntries.map((entry) => (
              <li key={entry.key}>
                <Button
                  tone="strong"
                  size="sm"
                  className="concierge-active-filter-chip"
                  aria-label={`${filterEntryText(entry)}，移除这个筛选`}
                  onClick={() => removeFilter(entry.key)}
                >
                  {filterEntryText(entry)}
                  <span aria-hidden="true"> ×</span>
                </Button>
              </li>
            ))}
          </ul>
        )}

      {filters.unused && usedStatus === 'error' && !dataLoading && (state.kind === 'empty' || state.kind === 'results') && (
        <Notice kind="error" className="concierge-notice" action={{ label: '重试', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: reloadUsed }}>
          没取到你用过哪些题，下面列的是全部
        </Notice>
      )}

      {/* 语法单空题库入口一（规格「语法单空题库与两个入口」）：题型筛到语法填空时，给一条去「语法考点」视图的直达；题库没开放时不出（useGrammarBankOpen）。 */}
      {!dataLoading && grammarBankOpen && (state.kind === 'empty' || state.kind === 'results') && (
        <p className="concierge-grammar-points-link">
          <ButtonLink href="/?view=grammar-points" size="sm" tone="strong">语法填空 · 按考点挑单空小题</ButtonLink>
        </p>
      )}

      {connectingSkeletonShown && (
        <>
          {/* ui-search-feel 刀⑤ #1 — dataLoading skeleton. The status line
              (.concierge-status-slot under the command bar) carries the a11y state; these blocks are pure visual
              placeholders (aria-hidden) so the first paint isn't a blank
              page while the local SQLite connects. */}
          <ul className="concierge-skeleton-chip-row" aria-hidden="true">
            {SKELETON_CHIP_WIDTHS.map((width, index) => (
              <li key={index}><Skeleton shape="pill" width={width} height={24} /></li>
            ))}
          </ul>
          <SkeletonFeed />
        </>
      )}

      {/* Cut ai-mode-filter-chips (C5): structured filter row replaces the
          retired STARTER_CHIPS. Shown for 'empty', 'results', and the true
          vacuum ('results' + zero hits); NOT during 'loading' or
          'clarification' (existing region left untouched per plan C5).
          home-editorial round 2 — 好默认: additionally gated on the
          command-line "筛选" toggle (`filterPanelExpanded`), default
          collapsed. */}
      {!dataLoading && (state.kind === 'empty' || state.kind === 'results') && filterPanelPresence.mounted && (
        <div
          className="concierge-filter-row"
          id={filterPanelId}
          aria-label="结构化筛选"
          data-visible={filterPanelPresence.visible}
        >
          {visibleFilterDims.filter(showFilterDim).map((dimension) => (
            <div key={dimension} className="concierge-filter-dim-row">
              <span className="concierge-filter-dim-label">{FILTER_DIM_LABEL[dimension]}</span>
              <FluidHoverList
                className="concierge-starter-chips"
                axis="xy"
                itemSelector=".concierge-starter-chip"
                gapClick={false}
                aria-label={dimension}
              >
                {/* 胶囊第二轮（2026-11-14）：筛选胶囊换成 shared-ui/Chip.tsx 的 ChipToggle（aria-pressed），样子在 chip.css。
                    类名 concierge-starter-chip 留给 FluidHoverList 的 itemSelector 和脚本当钩子；is-zero（这一项 0 条）的变淡还在 ConciergeDesk.css。 */}
                {panelOptions(dimension).map((option) => {
                  const selected = String(filters[dimension] ?? '') === option.value
                  const isZero = option.count === 0
                  return (
                    <li key={option.value}>
                      <ChipToggle
                        pressed={selected}
                        className={`concierge-starter-chip${isZero ? ' is-zero' : ''}`}
                        onClick={() =>
                          toggleFilter(
                            dimension,
                            (dimension === 'year' || dimension === 'month' ? Number(option.value) : option.value) as never,
                          )
                        }
                      >
                        {option.label} {option.count}
                      </ChipToggle>
                    </li>
                  )
                })}
              </FluidHoverList>
            </div>
          ))}
          {(hasUsedGroups || filters.unused) && (
            <div className="concierge-filter-dim-row">
              <span className="concierge-filter-dim-label">{FILTER_DIM_LABEL.unused}</span>
              <FluidHoverList className="concierge-starter-chips" axis="xy" itemSelector=".concierge-starter-chip" gapClick={false} aria-label={FILTER_DIM_LABEL.unused}>
                <li>
                  <ChipToggle pressed={filters.unused === true} className="concierge-starter-chip" onClick={() => toggleFilter('unused', true)}>
                    {UNUSED_LABEL}
                  </ChipToggle>
                </li>
              </FluidHoverList>
            </div>
          )}
          {(canToggleFilters || hasActiveFilters) && (
            <div className="concierge-filter-actions">
              {/* Owner 2026-11-14 决定 #1：这一排的两个纯文字键换成淡墨小号（quiet sm），负边距见 ConciergeDesk.css
                  .concierge-filter-actions。句子里带下划线的「清除筛选」（concierge-filter-clear-inline）不动。 */}
              {canToggleFilters && (
                <Button
                  tone="quiet"
                  size="sm"
                  className="concierge-filter-more"
                  aria-expanded={showAllFilterDims}
                  onClick={() => setFiltersExpanded((value) => !value)}
                >
                  {filtersExpanded ? '收起筛选' : '更多筛选'}
                </Button>
              )}
              {hasActiveFilters && (
                <Button tone="quiet" size="sm" className="concierge-filter-clear" onClick={clearFilters}>
                  清除筛选
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {state.kind === 'clarification' && (
        <div className="concierge-clarification" role="status">
          <p className="concierge-clarification-line">
            {pickClarificationLine(state.pendingQuery, state.question)}
          </p>
          <p className="concierge-clarification-examples">
            比如：科技话题 / 说明文 / 主旨概括 / 抽象推断。
          </p>
        </div>
      )}

      {/* 首页找题改版第 6 条（2026-12-07）：「已按本地题库精确信息匹配」这类讲系统怎么做的话不再单独占一行；
          「没有完全对上」并进结果栏那一句。只有 AI 额度用完这件事还单独说（它改变老师下一步做什么）。 */}
      {state.kind === 'results' && state.usedFallback && !filtersEmptiedResults && state.fallbackReason === 'daily-limit-exceeded' && (
        <Notice kind="info" className="concierge-notice">
          {pickResultsNoticeLine(isAllWeakResultsState(state), state.assistantMessage, state.fallbackReason)}
        </Notice>
      )}
      {/* AI 今天的额度用完这件事不能因为筛空了就不说（它改变老师下一步做什么）；只说额度那一句，不带「以下是…」。 */}
      {state.kind === 'results' && state.usedFallback && filtersEmptiedResults && state.fallbackReason === 'daily-limit-exceeded' && (
        <Notice kind="info" className="concierge-notice">
          {state.assistantMessage}
        </Notice>
      )}

      {/* C2 (trust-cracks) — 前端空态一个声音: a steward-source (non-fallback)
          result with zero hits is the honest empty state (concierge_search
          returned honest empty matches, C1). Don't also narrate an
          assistantMessage paragraph here — the true vacuum is carried by the
          `concierge-empty` block below ("没找到匹配…返回浏览全部 N 套卷") +
          the default feed, a single voice instead of two. Local fallback
          paths (state.usedFallback) are untouched — this only gates the
          steward-source paragraph. */}
      {state.kind === 'results' && !state.usedFallback && state.hits.length > 0 && state.assistantMessage && !filtersEmptiedResults && (
        <p className="concierge-assistant">{state.assistantMessage}</p>
      )}

      {/* 找题检索第一期（BUB-502）：服务器检索放宽了条件、或者查询提到听力时，各说一句（共用 Notice）。 */}
      {state.kind === 'results' && searchResultsShown && relaxedHintLine(state.hints) && paperResults.length > 0 && !filtersEmptiedResults && (
        <Notice kind="info" className="concierge-notice concierge-search-relaxed">{relaxedHintLine(state.hints)}</Notice>
      )}
      {state.kind === 'results' && searchResultsShown && unsupportedHintLine(state.hints) && (
        <Notice kind="info" className="concierge-notice concierge-search-unsupported">{unsupportedHintLine(state.hints)}</Notice>
      )}

      {state.kind === 'error' && (
        // 连不上搜索不会丢东西（输入还在），不上危险色；后面是 errorCopy 换好的中文（不登英文原话和状态码）。
        <Notice
          kind="error"
          className="concierge-error"
          detail={state.message}
          action={{ label: '重试', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: () => void actions.submit(state.query) }}
        >
          搜索没连上，你输入的内容还在
        </Notice>
      )}

      <div ref={resultsRef} className="concierge-results" aria-live="polite">
        {state.kind === 'loading' && (
          <Notice kind="waiting" className="concierge-loading">
            {state.mode === 'locate'
              ? '正在按原文找这段英文出自哪套卷'
              : searchSlow ? `正在为「${state.query}」找题，比平时慢，可以先去做别的` : `正在为「${state.query}」找题`}
          </Notice>
        )}
        {/* ui-p1-panels #7 — 找题主面状态三缺: an AI search in flight
            used to blank straight to this one line with nothing else
            on screen (audit 62 "取题中整屏白屏"). Reuse the same
            skeleton placeholder the dataLoading (SQLite connect) path
            already shows, instead of introducing a second loading
            idiom — verify-home-default-feed.mjs locks the feed block
            itself to `showFeed` only, so this is a sibling skeleton,
            not a faded copy of the feed. 2026-11-15 第二轮：灰块走门槛（searchSkeletonShown），读屏靠上面那行字。 */}
        {searchSkeletonShown && <SkeletonFeed />}

        {searchResultsShown && paperResults.length === 0 && (
          // 「没找到」做成卡片，摊手獭獭从卡片上沿露出半身（BRAND.md 第 118、119、31 条）。话照原来那一行：
          // 两条出路，「换个说法」留在句子里，「返回浏览全部 N 套卷」原来是行内墨字链接，现在是卡片里的墨字键。
          // 类名 concierge-empty 留着给 smoke 脚本认。
          <EmptyState
            className="concierge-empty"
            scene="not-found"
            action={{ label: `返回浏览全部 ${catalogPaperCount} 套卷`, tone: 'strong', onClick: () => actions.reset() }}
          >
            {state.kind === 'results' && state.mode === 'locate' ? '库里没找到这段原文。' : '没找到匹配。可以换个说法。'}
          </EmptyState>
        )}

        {/* C4: honest empty handling — when the search itself found hits but
            the active chip filters narrowed them to zero, say so plainly
            (筛选筛空的, not "没搜到") and offer a one-click reset, instead of
            silently rendering a blank list. */}
        {/* 2026-12-02: say plainly that the filters emptied the results, name
            the filter the teacher just picked and offer to drop just that one;
            清除筛选 too when more than one is on. */}
        {filtersEmptiedResults && (
          // 「更早」(yearBefore) has no named entry; then only the generic line + 清除筛选.
          <p className="concierge-empty">
            {usedHiddenCount > 0
              ? activeFilterCount > 1 ? '这次搜到又符合筛选的题，你都用过了。' : '这次搜到的题，你都用过了。'
              : activeFilterCount > 1
              ? '这次搜到的题里没有同时符合这些筛选的。'
              : zeroLineEntry
                ? `这次搜到的题里没有「${filterEntryText(zeroLineEntry)}」的。`
                : '这次搜到的题里没有符合筛选的。'}
            {zeroLineEntry && (
              <button
                type="button"
                className="concierge-filter-clear-inline"
                onClick={() => removeFilter(zeroLineEntry.key)}
              >
                {activeFilterCount === 1
                  ? '去掉这个筛选'
                  : `去掉「${filterEntryText(zeroLineEntry)}」`}
              </button>
            )}
            {(activeFilterCount > 1 || !zeroLineEntry) && (
              <button type="button" className="concierge-filter-clear-inline" onClick={clearFilters}>
                清除筛选
              </button>
            )}
          </p>
        )}

        {searchResultsShown && resultsView === 'passages' && passageHits.length > 0 && (
          <div ref={passageListRef}>
            <RowList className="concierge-paper-list concierge-passage-list" itemSelector=".concierge-group-row-line">
              {passageHits.slice(0, passageLimit).map(({ group, reason }) => (
                <li key={group.id}>
                  <ConciergeGroupCard
                    group={group}
                    origin={{
                      paper: homePaperOrigin(group.paperName, group.region, group.year),
                      paperTitle: group.paperName,
                      realExam: group.sourceType === 'real_exam',
                      reason: reason && SERVER_REASON.test(reason) ? reason : undefined,
                    }}
                    highlightTerms={highlightTerms}
                    onOpenDetail={stableOpenDetail}
                    onOpenAnalysis={noteOpened}
                    onOpenPaperBrowse={openResultPaper}
                    questionGroupById={questionGroupById}
                    isSimilarPassagesOpen={expandedSimilarGroupId === group.id}
                    similarPassagesRequest={expandedSimilarGroupId === group.id ? similarPassagesRequest : null}
                    onToggleSimilar={rowCallbacks.onToggleSimilar}
                    onRetrySimilar={rowCallbacks.onRetrySimilar}
                    onRefreshSimilar={rowCallbacks.onRefreshSimilar}
                  />
                </li>
              ))}
            </RowList>
            {passageHits.length > passageLimit && (
              <Button
                className="concierge-passage-more"
                tone="subtle"
                size="md"
                onClick={() => { focusPassageRef.current = passageLimit; actions.showMorePassages() }}
              >
                再看 {Math.min(PASSAGE_PAGE_SIZE, passageHits.length - passageLimit)} 篇
              </Button>
            )}
          </div>
        )}

        {searchResultsShown && resultsView === 'papers' && filteredPaperResults.length > 0 && (
          <RowList className="concierge-paper-list" itemSelector=".concierge-paper-row-head" hitArea={paperRowHitArea}>
            {filteredPaperResults.map((paper) => {
              return (
                <li key={paper.key}>
                  <ConciergePaperRow
                    paper={paper}
                    expanded={expandedPaperKey === paper.key}
                    onTogglePaper={togglePaper}
                    onOpenDetail={stableOpenDetail}
                    onOpenAnalysis={noteOpened}
                    onOpenPaperBrowse={openResultPaper}
                    onPaperBrowseIntent={onPaperBrowseIntent}
                    highlightTerms={highlightTerms}
                    questionGroupById={questionGroupById}
                    topicFrequency={topicFrequency}
                    hideHitName={hideHitName}
                    expandedSimilarGroupId={expandedSimilarGroupId}
                    similarPassagesRequest={similarPassagesRequest}
                    onToggleSimilar={rowCallbacks.onToggleSimilar}
                    onRetrySimilar={rowCallbacks.onRetrySimilar}
                    onRefreshSimilar={rowCallbacks.onRefreshSimilar}
                  />
                </li>
              )
            })}
          </RowList>
        )}
      </div>

      {showFeed && (
        <div ref={feedRef} className="concierge-default-feed" role="region" aria-label={isBrowseScreen ? '题库浏览' : '备课桌'}>
          {questionGroups.length === 0 ? (
            <EmptyState className="concierge-feed-empty-corpus" illustration="question-bank">题库还没有题目。先导入一套卷，这里就能按卷浏览。</EmptyState>
          ) : hasActiveFilters && feedPaperCount === 0 ? (
            <p className="concierge-empty">
              {usedHiddenCount > 0
                ? activeFilterCount > 1 ? '符合筛选的题，你都用过了。' : '题库里的题，你都用过了。'
                : '筛选条件太严格，题库里没有匹配的卷。'}
              {usedHiddenCount > 0 && (
                <button type="button" className="concierge-filter-clear-inline" onClick={() => removeFilter('unused')}>
                  {`去掉「${UNUSED_LABEL}」`}
                </button>
              )}
              {(usedHiddenCount === 0 || activeFilterCount > 1) && <button type="button" className="concierge-filter-clear-inline" onClick={clearFilters}>
                清除筛选
              </button>}
            </p>
          ) : feedShowsCatalog ? (
            <div className="concierge-feed-groups">
              {feedByYear.map((yearGroup) => (
                <div key={yearGroup.label} className="concierge-feed-year-group">
                  <div className="concierge-feed-year-head">
                    <span className="concierge-feed-year-label">{yearGroup.label}</span>
                    <span className="concierge-feed-year-count">{yearGroup.papers.length} 套</span>
                  </div>
                  <RowList className="concierge-paper-list" itemSelector=".concierge-paper-row-head" hitArea={paperRowHitArea}>
                    {yearGroup.papers.map((paper) => (
                      <li key={paper.key}>
                        <ConciergePaperRow
                          paper={paper}
                          variant="feed"
                          showGroupCount={paper.hitCount !== usualGroupCount}
                          expanded={expandedPaperKey === paper.key}
                          onTogglePaper={togglePaper}
                          onOpenDetail={stableOpenDetail}
                          onOpenPaperBrowse={onOpenPaperBrowse}
                          onPaperBrowseIntent={onPaperBrowseIntent}
                          questionGroupById={questionGroupById}
                          topicFrequency={topicFrequency}
                          expandedSimilarGroupId={expandedSimilarGroupId}
                          similarPassagesRequest={similarPassagesRequest}
                          onToggleSimilar={rowCallbacks.onToggleSimilar}
                          onRetrySimilar={rowCallbacks.onRetrySimilar}
                          onRefreshSimilar={rowCallbacks.onRefreshSimilar}
                        />
                      </li>
                    ))}
                  </RowList>
                </div>
              ))}
            </div>
          ) : (
            <div className="home-sections">
              {onOpenDetail && onOpenDraftPaper && (
                <HomeContinueSection
                  questionGroupById={questionGroupById}
                  recentlyOpened={recentlyOpened}
                  draftPaperId={currentDraftPaperId}
                  draftGroupCount={currentDraftGroupCount}
                  onOpenDetail={onOpenDetail}
                  onOpenDraftPaper={onOpenDraftPaper}
                />
              )}
              {homeRecentFeed.length > 0 && onOpenPaperBrowse && (
                <HomeRecentPapers
                  papers={homeRecentFeed}
                  topicFrequency={topicFrequency}
                  onOpenPaperBrowse={onOpenPaperBrowse}
                  onPaperBrowseIntent={onPaperBrowseIntent}
                />
              )}
              {onOpenDetail && (
                <HomeDailyPassage questionGroups={questionGroups} onOpenDetail={onOpenDetail} />
              )}
            </div>
          )}
        </div>
      )}
          </div>
        )}
      </div>
    </section>
  )
}
