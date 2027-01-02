import {
  QuestionGroup,
  BoardList,
} from './icons'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import './App.css'
import {
  type DraftPaper,
  type QuestionGroupCard,
  type QuestionGroupDetail,
  type ReadingParseQuestionGroupResult,
} from './domain/questionBank'
import { ConciergeDesk } from './concierge/ConciergeDesk'
import {
  RECENTLY_OPENED_OPEN_SCOPE,
  mergeRecentlyOpened,
  readRecentlyOpened,
  recordRecentlyOpened,
  type RecentlyOpenedEntry,
} from './concierge/recentlyOpened.ts'
import { parsePaperIdFromHref } from './concierge/paperSurfaceHref'
import { fetchResume, setResumeLearner } from './features/learner-resume/resumeSync.ts'
import { useConciergeDesk } from './concierge/useConciergeDesk'
import {
  deleteQuestionGroup as deleteQuestionGroupRequest,
  fetchQuestionGroupDetail,
  fetchQuestionGroups,
} from './services/questionGroups'
import type { AddGroupsOutcome } from './features/paper-browse/PaperBrowsePage'
import { loadPaperBrowsePage, paperBrowsePageForLazy } from './features/paper-browse/paperBrowsePageLoader.ts'
import { DEFAULT_VOCABULARY_PROGRAM_ID, vocabularyReviewStudentStorageKey } from './services/vocabulary'
import { AppTopbar, type AppTopbarNav, type AppTopbarProps } from './components/AppTopbar'
import { PageShellBoundary, PageShellPlaceholder } from './components/PageShell.tsx'
import { clearPageNavigationStart, createPageTransitionStore, fadeInPageContent, markPageNavigationStart, PageTransitionHost, type PageTransitionStore } from './components/pageShellMotion.ts'
import { pageTitleOf, setPageTitle } from './components/documentTitle.ts'
import { backLabel, backOriginState, originName, readBackOrigin } from './components/backOrigin'
import { DictionaryEntry } from './features/dictionary/DictionaryEntry'
import { EntryOccurrences } from './features/dictionary/EntryOccurrences'
import { WordFrequencyBoard } from './features/dictionary/WordFrequencyBoard'
import { DetailOpeningFallback } from './features/question-detail/DetailOpeningSkeleton'
import { DictionarySearch } from './features/dictionary/DictionarySearch'
import { Surface } from './shared-ui/Surface'
import { pageColumnProps } from './shared-ui/pageColumnProps.ts'
import { EmptyState } from './shared-ui/EmptyState.tsx'
import { addGroupToCurrentDraftPaper as addGroupToCurrentDraftPaperRequest, addGroupsToCurrentDraftPaper, deleteDraftPaperItem, removeDraftPaperItems, fetchCurrentDraftPaper, fetchCurrentDraftPaperSummary, fetchDraftPaper } from './services/draftPapers'
import { BackToTop } from './shared-ui/BackToTop.tsx'
import { Button } from './shared-ui/Button.tsx'
import { Row, RowChevron, RowList } from './shared-ui/Row.tsx'
import { Dialog } from './shared-ui/Dialog.tsx'
import { Notice } from './shared-ui/Notice.tsx'
import { programmaticFocusTarget } from './shared-ui/focusAfterRemoval.ts'
import { WholePaperDraftProvider } from './shared-ui/WholePaperDraftButton.tsx'
import { DraftAddContext, type DraftAddActions, type DraftAddPaperActions, type DraftAddPaperReceipt, type DraftAddReceipt } from './shared-ui/draftAddContext.ts'
import { useAuthLease, useCurrentUser, useIsOwnerView } from './auth/AuthGate.tsx'
import { finishCopybookSaves, OPEN_MODE_USER, setCopybookUser, signOutCopybooks } from './services/copybookLocalCopies.ts'
import { logout, openSessionChannel, SESSION_CHANGE_EVENT } from './auth/session.ts'
import { capturePaperBrowseDraftRead, createPaperBrowseDraftClock, discardPaperBrowseBootOutside,
  initialPaperBrowseDraftClock, paperBrowseOpenUrl, readPaperBrowseTarget, readPaperSheetItems,
  type PaperBrowseDraftRead } from './auth/paperBrowseBoot.ts'
import type { PaperBrowseOpenData } from './features/paper-browse/paperBrowseOpenClient.ts'
import { PaperBrowsePrefetch } from './features/paper-browse/paperBrowsePrefetch.ts'
import { notifyPaperPublicationChange, onPaperPublicationChange } from './features/paper-browse/paperPublicationNotice.ts'
import { ApiError, onProtectedAccessDenied } from './services/httpClient.ts'
import { EntryModal } from './workbench/EntryModal'
import { errorCopy, errorText, isDraftItemAlreadyGone } from './features/shared/errorCopy'
import { settleDraftWrite } from './features/draft-paper/settleDraftWrite.ts'
import { writeOutcome } from './features/shared/writeOutcome.ts'

const DraftPaperWorkbench = lazy(() => import('./features/draft-paper/DraftPaperWorkbench').then(module => ({ default: module.DraftPaperWorkbench })))
const MySpacePage = lazy(() => import('./features/my-space/MySpacePage').then(module => ({ default: module.MySpacePage })))
const MistakesPage = lazy(() => import('./features/mistakes/MistakesPage').then(module => ({ default: module.MistakesPage })))
const MySpaceHome = lazy(() => import('./features/my-space/MySpaceHome').then(module => ({ default: module.MySpaceHome })))
const CopybookShelfPage = lazy(() => import('./features/my-space/CopybookShelfPage').then(module => ({ default: module.CopybookShelfPage })))
const DraftShelfPage = lazy(() => import('./features/my-space/DraftShelfPage').then(module => ({ default: module.DraftShelfPage })))
const CovePage = lazy(() => import('./features/cove/CovePage').then(module => ({ default: module.CovePage })))
const ListeningNotebookPage = lazy(() => import('./features/listening-notebook/ListeningNotebookPage').then(module => ({ default: module.ListeningNotebookPage })))
const ListeningTodayPage = lazy(() => import('./features/listening-today/ListeningTodayPage').then(module => ({ default: module.ListeningTodayPage })))
const ListeningReplayPage = lazy(() => import('./features/listening-today/ListeningReplayPage').then(module => ({ default: module.ListeningReplayPage })))
const AdminWorkbench = lazy(() => import('./features/admin/AdminWorkbench').then(module => ({ default: module.AdminWorkbench })))
const VocabularyReviewPage = lazy(() => import('./features/vocabulary-review/VocabularyReviewPage').then(module => ({ default: module.VocabularyReviewPage })))
const VocabularyMarkSheetPage = lazy(() => import('./features/vocabulary-review/VocabularyMarkSheetPage').then(module => ({ default: module.VocabularyMarkSheetPage })))
const VocabularyPracticePage = lazy(() => import('./features/vocabulary-practice/VocabularyPracticePage').then(module => ({ default: module.VocabularyPracticePage })))
const VocabularyDictationWorkbench = lazy(() => import('./features/vocabulary-dictation-workbench/VocabularyDictationWorkbench').then(module => ({ default: module.VocabularyDictationWorkbench })))
// 教材单元（BUB-385）：只对 staff 开，按需加载。
const TextbookUnitsPage = lazy(() => import('./features/textbook-units/TextbookUnitsPage.tsx').then(module => ({ default: module.TextbookUnitsPage })))
const CopybookEditorPage = lazy(() => import('./features/copybook/CopybookEditorPage.tsx').then(module => ({ default: module.CopybookEditorPage })))
const VocabularyNotebookPage = lazy(() => import('./features/vocabulary-notebook/VocabularyNotebookPage.tsx').then(module => ({ default: module.VocabularyNotebookPage })))
const WordReviewPage = lazy(() => import('./features/word-review/WordReviewPage.tsx').then(module => ({ default: module.WordReviewPage })))
import { MISTAKES_NOTEBOOK_ID, MISTAKES_VIEW } from './features/listening-notebook/mistakesRoute'
// 整卷页按需加载（BUB-332）：直接打开整卷页时 main.tsx 先把代码块拿好，这里当场渲染；从首页点进去时等代码块到了再画。
const PaperBrowsePage = lazy(paperBrowsePageForLazy)
// 本卷词汇听写走过生词的课标 3000 词库；常量放这里不放页面里，免得首页静态引入整页代码块。
const PAPER_VOCABULARY_DICTATION_PROGRAM_ID = 'gaokao-curriculum-3000-frequency-v1'
// 语法考点视图（语法单空题库入口一）也按需加载。
const GrammarPointsPage = lazy(() => import('./features/grammar-points/GrammarPointsPage.tsx').then(module => ({ default: module.GrammarPointsPage })))
const PaperVocabularyPage = lazy(() => import('./features/paper-vocabulary/PaperVocabularyPage.tsx').then(module => ({ default: module.PaperVocabularyPage })))
// 题组详情要画卷面（PaperSurface），也按需加载（BUB-332），首页列表不带这块代码。
// 课件台（BUB-474）按需加载；编辑器代码块在它里面再按需加载。
const DeckPage = lazy(() => import('./features/deck/DeckPage.tsx').then(module => ({ default: module.DeckPage })))
const QuestionGroupDetailView = lazy(() => import('./features/question-detail/QuestionGroupDetailView').then(module => ({ default: module.QuestionGroupDetailView })))
// 小海湾组件预览（K2，只给 owner，假数据；K1 的真页面落地后删）。
const routeFallback = <div className="auth-gate-loading" aria-busy="true" />

// detail-page-redesign (2026-07-15): buildGrammarVerifyResult /
// buildClozeVerifyResult / buildSevenChoicesVerifyResult retired — their
// only call sites were the openDetail backfill's now-deleted
// setVerifyResult(...) calls (see the retired detail-page AI-analysis
// sections, spec 负空间①).

function parseAppRoute(search = typeof window === 'undefined' ? '' : window.location.search) {
  const params = new URLSearchParams(search)
  return {
    view: params.get('view'),
    groupId: params.get('groupId'),
    paperId: params.get('paperId'),
    draftPaperId: params.get('draftPaperId'),
    notebookId: params.get('notebookId'),
    spaceSection: params.get('spaceSection'),
    focusGroupId: params.get('focusGroupId'),
    focusParagraphId: params.get('focusParagraphId'),
    // 个人空间「你想看的那句写好了」：打开整卷页时直接开这一句的分析卡（BUB-739）。
    sentence: params.get('sentence'),
    word: params.get('w'),
    wordSense: params.get('wordSense'),
    questionId: params.get('questionId'),
    reviewRevision: params.get('reviewRevision'),
    paperVersion: params.get('version'),
    paperBrowseTarget: readPaperBrowseTarget(params),
    lecture: params.get('lecture') === '1',
    similar: params.get('similar') === '1',
    setId: params.get('setId'),
    meaningRecallSetId: params.get('meaningRecallSetId'),
    programId: params.get('programId'),
    grammarNode: params.get('node'),
    grammarFacet: params.get('facet'),
    grammarRoute: params.get('route'),
    unit: params.get('unit'),
    documentId: params.get('documentId'),
    // 「⋯ 做成字帖」（字帖二期）：从哪套卷、哪个题组来。
    copybookSourcePaper: params.get('sourcePaper'),
    copybookSourceGroup: params.get('sourceGroup'),
  }
}

function displayedAppView(route: ReturnType<typeof parseAppRoute>, isOwnerView: boolean) {
  // 'mistakes' 即 MISTAKES_VIEW；case 写字面量，C8 合同检查按字面量读这段 switch。
  switch (route.view) {
    case 'admin': return isOwnerView ? route.view : null
    case 'textbook': return isOwnerView ? route.view : null
    case 'paper-browse': return route.paperId ? route.view : null
    case 'paper-vocabulary': return route.paperId ? route.view : null
    case 'detail': return route.groupId ? route.view : null
    case 'deck': return route.paperId && route.groupId ? route.view : null
    case 'browse':
    case 'draft-paper':
    case 'vocabulary-notebook':
    case 'word-review':
    case 'vocabulary-review':
    case 'vocabulary-dictation-workbench':
    case 'vocabulary-practice':
    case 'my-space':
    case 'listening-notebook':
    case 'mistakes':
    case 'listening-today':
    case 'listening-replay':
    case 'word':
    case 'word-frequency':
    case 'grammar-points':
    case 'copybook':
      return route.view
    default:
      return null
  }
}

/**
 * 走错地址（BUB-332，Owner 2026-12-03 定：回首页并提示「这个页面不存在」，不单做 404 页）：
 * 不认识的 view、缺了必需参数的 view（没有 paperId 的整卷页、没有 groupId 的详情）、这个账号看不到的 view，
 * 以及首页以外的路径。公开分享页和审核页在 main.tsx 里先分走了，到不了这里。
 */
function isMissingPage(route: ReturnType<typeof parseAppRoute>, isOwnerView: boolean) {
  if (typeof window !== 'undefined' && !['/', '/index.html'].includes(window.location.pathname)) return true
  return route.view !== null && displayedAppView(route, isOwnerView) === null
}

// 纸面页（整卷、草稿卷、生词本打开的那张纸）的占位顶栏照真页铺满：不给版心（scripts/verify-page-width.mjs 认这个名字）。
const PAPER_PAGE_TOPBAR = undefined

type AppRoute = ReturnType<typeof parseAppRoute>

/**
 * 换页的「页」（BUB-499）：App 下面哪一块在画。同一块里换参数（找题 ↔ 浏览 ↔ 题组详情、整卷里开讲评）不算换页。
 * 用来定：换页走过渡更新、过渡等过 300ms 换成新页的壳、新页正文淡入。
 */
function routePageKey(route: AppRoute): string {
  switch (route.view) {
    case 'my-space': return route.spaceSection === 'drafts' ? 'my-space:drafts' : route.spaceSection ? 'my-space:section' : 'my-space'
    case 'listening-notebook': return route.notebookId === MISTAKES_NOTEBOOK_ID ? 'mistakes' : 'listening-notebook:' + (route.notebookId ?? '')
    case 'paper-browse': return route.paperId ? 'paper-browse:' + route.paperId : 'home'
    case 'paper-vocabulary': return route.paperId ? 'paper-vocabulary:' + route.paperId : 'home'
    case 'draft-paper': return 'draft-paper:' + (route.draftPaperId ?? '')
    case 'vocabulary-notebook': return 'vocabulary-notebook:' + (route.paperId ?? '')
    case 'word': return 'word:' + (route.word ?? '')
    case 'detail': return route.groupId ? 'detail:' + route.groupId : 'home'
    case 'browse': return 'home:browse'
    case null: case 'admin': return 'home'
    default: return route.view
  }
}

/** 换页时整块换掉的页（找题台以外的页都是）；找题台里列表、浏览、详情之间切换不算。 */
function routeBlock(key: string): string {
  return key.startsWith('home') || key.startsWith('detail:') ? 'home' : key
}

type DraftReturnOrigin = {
  scope: string
  search: string
  hash: string
  top: number
}

function readDraftReturnOrigin(value: unknown, scope: string): DraftReturnOrigin | null {
  if (!value || typeof value !== 'object') return null
  const { scope: owner, search, hash, top } = value as Partial<DraftReturnOrigin>
  if (owner !== scope || typeof search !== 'string' || (search && !search.startsWith('?'))
    || typeof hash !== 'string' || (hash && !hash.startsWith('#'))
    || typeof top !== 'number' || !Number.isFinite(top) || top < 0) return null
  const route = parseAppRoute(search)
  if (route.view === 'paper-browse') {
    if (!route.paperId || route.reviewRevision) return null
  } else if (route.view === 'detail') {
    if (!route.groupId) return null
  } else if (route.view === 'listening-notebook') {
    if (!route.notebookId) return null
  } else if (route.view !== null && route.view !== 'browse' && route.view !== 'my-space' && route.view !== MISTAKES_VIEW) {
    return null
  }
  return { scope, search, hash, top }
}

function appRouteUrl(view: string | null, changes: Record<string, string | null>) {
  const url = new URL(window.location.href)
  for (const [key, value] of Object.entries({ view, ...changes })) {
    if (value === null) url.searchParams.delete(key)
    else url.searchParams.set(key, value)
  }
  return url
}

function draftPaperRouteParams(draftPaperId?: string | null, focusGroupId?: string | null) {
  return { groupId: null, draftPaperId: draftPaperId || null, focusGroupId: focusGroupId || null }
}

function withoutCurrentDraft<T extends QuestionGroupCard>(group: T): T {
  // An optimistic add from an empty draft has no server draft id yet.
  if (!group.currentDraftPaperId) return group
  const wasAdded = group.draftPaperButtonState === 'in_current_draft'
  const canAddToDraftPaper = wasAdded ? !group.printUnavailableReason : group.canAddToDraftPaper
  return {
    ...group,
    currentDraftPaperId: null,
    draftPaperButtonState: canAddToDraftPaper ? 'add' : 'disabled',
    canAddToDraftPaper,
  }
}

function withoutConfirmedMembership(group: QuestionGroupCard): QuestionGroupCard {
  return { ...group, currentDraftPaperId: null, draftPaperButtonState: 'disabled', canAddToDraftPaper: false }
}

function withDraftMembership<T extends QuestionGroupCard>(group: T, draftPaperId: string, groupIds: Set<string>): T {
  const added = groupIds.has(group.id)
  const canAdd = group.draftPaperButtonState === 'in_current_draft' ? !group.printUnavailableReason : group.canAddToDraftPaper
  const state = added ? 'in_current_draft' : canAdd ? 'add' : 'disabled'
  const canAddToDraftPaper = !added && canAdd
  if (group.currentDraftPaperId === draftPaperId
    && group.draftPaperButtonState === state && group.canAddToDraftPaper === canAddToDraftPaper) return group
  return { ...group, currentDraftPaperId: draftPaperId, draftPaperButtonState: state, canAddToDraftPaper }
}

function App({ pageTransition }: { pageTransition: PageTransitionStore<AppRoute> }) {
  const currentUser = useCurrentUser()
  const notebookUserId = currentUser?.accountKind !== 'import_agent' ? currentUser?.id : undefined
  // M0-3 (docs/cuts/m0-3-role-gate/plan.md 2b): AuthGate is the only place that
  // translates open-mode/owner/member into this boolean — consume it directly,
  // never re-derive from `currentUser`.
  const isOwnerView = useIsOwnerView()
  const [route, setRoute] = useState(parseAppRoute)
  // 听写纸上的码：手机扫开就是这张纸，关掉回过生词。
  const [markSheetId, setMarkSheetId] = useState(() => new URLSearchParams(window.location.search).get('markSheet'))
  // 换页（BUB-499，规矩 R1/R2）：换到另一块页面走过渡更新，新页的代码没到之前旧页留着、旧正文变淡；
  // 等过 300ms 换成新页的壳（usePageShellWaiting）。连点只认最后一次：过渡更新本来就只留最后一次的 setRoute。
  const pageShellTarget = useSyncExternalStore(pageTransition.subscribe, pageTransition.getShellTarget)
  const routeRef = useRef(route)
  useLayoutEffect(() => {
    routeRef.current = route
    // 新路由的页面已经挂上（它们在渲染时读过起点）：清掉，之后挂上的等待照常从自己算。
    clearPageNavigationStart()
  }, [route])
  // 后退、前进回到的那一页（onPopState 记）：换上时不淡入。别的换页一开始就清掉。
  const skipFadeKeyRef = useRef<string | null>(null)
  const commitRoute = useCallback((next: AppRoute, options: { urgent?: boolean } = {}) => {
    skipFadeKeyRef.current = null
    markPageNavigationStart(routePageKey(next))
    const crossesPage = routeBlock(routePageKey(next)) !== routeBlock(routePageKey(routeRef.current))
    // 找题台里（列表 ↔ 浏览）也走过渡：浏览全部要画一大张表，过渡更新先把薄纱画出来（S1）。
    // 带回位的（返回找题恢复滚动位置）和详情页进出照旧同步：它们和 viewMode、回位这几件同一拍改，拆开会先画错一帧。
    if (options.urgent || (!crossesPage && (next.view === 'detail' || routeRef.current.view === 'detail'
      || next.view === 'admin' || routeRef.current.view === 'admin'))) {
      pageTransition.cancel()
      setRoute(next)
      return
    }
    // 过渡的 isPending 在 PageTransitionHost 里：点击这一拍 App 不重画（Fable 验收：点击帧回到 main 的水平）。
    pageTransition.start(next, () => setRoute(next))
  }, [pageTransition])
  // 新页画出来：正文 120ms 淡入，不位移（D2）。第一次打开不演（那是启动，不是换页）。
  const pageKey = routePageKey(route)
  const shownPageKeyRef = useRef(pageKey)
  useLayoutEffect(() => {
    if (shownPageKeyRef.current === pageKey) return
    const crossedBlock = routeBlock(shownPageKeyRef.current) !== routeBlock(pageKey) && skipFadeKeyRef.current !== pageKey
    shownPageKeyRef.current = pageKey
    skipFadeKeyRef.current = null
    // 找题台里（首页 ↔ 浏览 ↔ 详情）不淡：同一块里搜索框、筛选都留在原地，只是列表换了。
    if (crossedBlock) fadeInPageContent()
  }, [pageKey])
  const [draftReadClock] = useState(() => initialPaperBrowseDraftClock(route.paperBrowseTarget) ?? createPaperBrowseDraftClock())
  const authLease = useAuthLease()
  const [paperPrefetch] = useState(() => new PaperBrowsePrefetch(draftReadClock))
  const listPaperIntent = useRef<string | null>(null)
  useLayoutEffect(() => {
    paperPrefetch.setLease(authLease)
    const unsubscribe = authLease?.authMode === 'enforced' && authLease.user.accountKind !== 'import_agent'
      ? onProtectedAccessDenied(() => paperPrefetch.invalidateAccess(authLease)) : undefined
    return () => {
      unsubscribe?.()
      paperPrefetch.setLease(null)
    }
  }, [authLease, paperPrefetch])
  useLayoutEffect(() => onPaperPublicationChange(paperPrefetch.invalidatePaper), [paperPrefetch])
  useLayoutEffect(() => discardPaperBrowseBootOutside(route.paperBrowseTarget), [route.paperBrowseTarget])
  const paperOpenUrl = route.paperBrowseTarget ? paperBrowseOpenUrl(route.paperBrowseTarget) : null
  const view = displayedAppView(route, isOwnerView)
  // 标签名在换页这一处统一设（BUB-803）；打开具体一套卷、一篇、一个词的页自己用 usePageName 换成那样东西的名字。
  useLayoutEffect(() => { setPageTitle(pageTitleOf(view, route.spaceSection)) }, [view, route.spaceSection])
  const [missingPage, setMissingPage] = useState(false)
  useLayoutEffect(() => {
    if (!isMissingPage(route, isOwnerView)) return
    setMissingPage(true)
    window.history.replaceState(window.history.state, '', '/')
    setRoute(parseAppRoute(''))
  }, [route, isOwnerView])
  // 离开首页就不再提示。
  useEffect(() => { if (view !== null) setMissingPage(false) }, [view])
  // 词条页「在卷子里」每篇行尾的加入草稿卷键要用题组卡片（带草稿卷成员状态），所以词条页也取题库。
  const needsCorpus = view === null || view === 'browse' || view === 'detail' || (view === 'word' && Boolean(route.word))
  const detailId = view === 'detail' ? route.groupId : null
  const similarScope = paperOpenUrl ?? (detailId ? 'detail:' + detailId : null)
  const dataRouteRef = useRef({ paperOpenUrl, needsCorpus, similarScope })
  const detailVisitRef = useRef<{ scope: string } | null>(null)
  useLayoutEffect(() => {
    dataRouteRef.current = { paperOpenUrl, needsCorpus, similarScope }
    if (detailVisitRef.current?.scope !== similarScope || !detailId) {
      detailVisitRef.current = detailId && similarScope ? { scope: similarScope } : null
    }
  }, [paperOpenUrl, needsCorpus, similarScope, detailId])
  const [returnScroll, setReturnScroll] = useState<DraftReturnOrigin | null>(null)
  const [destinationReturnState, setDestinationReturnState] = useState<'pending' | 'ready' | 'unavailable'>('pending')
  const scrollAnchorOwnerRef = useRef<symbol | null>(null)
  const returnScrollPendingRef = useRef(false)
  const adminRouteActive = view === 'admin'
  const browseRouteActive = route.view === 'browse'
  // In-page detail and admin returns keep the browse mode they opened from.
  const returnToBrowse = useRef(false)

  const navigate = useCallback((
    view: string | null,
    changes: Record<string, string | null> = {},
    options: { replace?: boolean; state?: object; returnOrigin?: DraftReturnOrigin } = {},
  ) => {
    const url = appRouteUrl(view, {
      ...(view !== 'listening-notebook' && view !== 'listening-replay' && { notebookId: null }),
      ...(view !== 'my-space' && { spaceSection: null }),
      ...(view !== 'paper-browse' && { version: null, reviewRevision: null }),
      sentence: null,
      markSheet: null,
      ...(view !== 'grammar-points' && { node: null, facet: null, route: null }),
      ...(view !== 'textbook' && { unit: null, part: null }),
      ...(view !== 'copybook' && { documentId: null, sourcePaper: null, sourceGroup: null }),
      ...changes,
    })
    setMarkSheetId(null)
    if (options.returnOrigin) {
      url.search = options.returnOrigin.search
      url.hash = options.returnOrigin.hash
    } else {
      returnScrollPendingRef.current = false
      setReturnScroll(null)
      setDestinationReturnState('pending')
    }
    const fromSearch = window.location.search
    const state = { ...(options.state ?? window.history.state) }
    if (view !== 'draft-paper') delete state.draftReturnOrigin
    // 顶栏返回键回到来处（components/backOrigin.ts）：新推的一条记下从哪来。replace 留在同一页时照旧留着原来的来处；
    // replace 换到别的页（草稿卷回整卷、听写回过生词、题本回个人空间）就去掉，免得新页的返回键退回同一页。
    if (!options.replace) Object.assign(state, backOriginState(fromSearch))
    else if (parseAppRoute(url.search).view !== parseAppRoute(fromSearch).view) delete state.eqbBack
    try {
      const method = options.replace ? 'replaceState' : 'pushState'
      window.history[method](state, '', `${url.pathname}${url.search}${url.hash}`)
    } catch {
      // Keep the in-app transition usable even if history is unavailable.
    }
    if (view !== 'detail' && view !== 'admin') returnToBrowse.current = false
    commitRoute(parseAppRoute(url.search), { urgent: Boolean(options.returnOrigin) })
  }, [commitRoute])

  const [loadedQuestionGroups, setQuestionGroups] = useState<QuestionGroupCard[]>([])
  const [paperCards, setPaperCards] = useState<{ url: string; cards: QuestionGroupCard[]; membershipPending: boolean } | null>(null)
  const [similarCards, setSimilarCards] = useState<{
    scope: string; cards: QuestionGroupCard[]; awaitingSummary?: boolean
  } | null>(null)
  const updateDraftCards = useCallback((update: (group: QuestionGroupCard) => QuestionGroupCard) => {
    setQuestionGroups(groups => groups.map(update))
    setPaperCards(state => state && { ...state, cards: state.cards.map(group => group.printUnavailableReason ? group : update(group)) })
    setSimilarCards(state => state && { ...state, cards: state.cards.map(update) })
  }, [])
  // 走查第四节第 7 条（Owner 2026-11-14）：题库没拿到时不再悄悄换成仓库里的样例题（原来退到
  // data/sampleQuestionGroups，首页看着像有题，草稿丸却变成 0 组），改成 'error' + 原话，首页说「题库没连上」给「重试」。
  const [dataStatus, setDataStatus] = useState<'loading' | 'sqlite' | 'error'>('loading')
  const [dataError, setDataError] = useState<string | null>(null)
  // 题库没拿到时草稿丸的数：单独问一次当前草稿卷（不新建）拿真数；问不到就是不知道（不写 0）。
  const [draftSummary, setDraftSummary] = useState<{ id: string | null; count: number } | null>(null)
  const currentDraftPaperId = draftSummary?.id ?? null
  const currentDraftGroupCount = draftSummary?.count ?? null
  const draftCountKnown = draftSummary !== null
  const questionGroups = useMemo(() => loadedQuestionGroups.map(group =>
    group.currentDraftPaperId === currentDraftPaperId ? group : withoutCurrentDraft(group)),
  [currentDraftPaperId, loadedQuestionGroups])
  const confirmedDraftIdentityRef = useRef<{ id: string | null; generation: number }>({ id: null, generation: 0 })
  const draftRevisionRef = draftReadClock.revision
  const confirmedSummaryReadRef = useRef<{ id: string | null; revision: number } | null>(null)
  const confirmedMembershipRef = useRef<({ id: string; groupIds: Set<string> } | { id: null }) & { revision: number } | null>(null)
  const readConfirmedMembership = useCallback(() => {
    const known = confirmedMembershipRef.current
    if (known?.id === null && (known.revision !== draftRevisionRef.current || draftReadClock.pendingWrites)) return null
    return known
  }, [draftReadClock, draftRevisionRef])
  const publishDraftSummary = useCallback((summary: { id: string | null; count: number }) => {
    const identity = confirmedDraftIdentityRef.current
    const confirmedRead = confirmedSummaryReadRef.current
    if (confirmedRead?.id !== summary.id || confirmedRead.revision !== draftRevisionRef.current) {
      confirmedSummaryReadRef.current = { id: summary.id, revision: draftRevisionRef.current }
    }
    // Returning to an earlier ID must not revive an undo already in the queue.
    if (identity.id !== summary.id) {
      confirmedDraftIdentityRef.current = { id: summary.id, generation: identity.generation + 1 }
      confirmedMembershipRef.current = null
      updateDraftCards(group => group.currentDraftPaperId === summary.id ? group : withoutCurrentDraft(group))
      setSelectedDetail(detail => detail && detail.currentDraftPaperId !== summary.id ? withoutCurrentDraft(detail) : detail)
      setSimilarCards(state => state?.scope.startsWith('detail:')
        && state.cards.some(card => card.currentDraftPaperId !== summary.id) ? { ...state, awaitingSummary: true } : state)
    }
    if (summary.id === null) confirmedMembershipRef.current = { id: null, revision: draftRevisionRef.current }
    setDraftSummary(summary)
  }, [draftRevisionRef, updateDraftCards])
  const draftSessionRef = useRef<{ active: boolean } | null>(null)
  useLayoutEffect(() => {
    const session = { active: true }
    draftSessionRef.current = session
    const invalidate = () => { session.active = false }
    const channel = openSessionChannel()
    channel?.addEventListener('message', invalidate)
    window.addEventListener(SESSION_CHANGE_EVENT, invalidate)
    return () => {
      invalidate()
      channel?.close()
      window.removeEventListener(SESSION_CHANGE_EVENT, invalidate)
    }
  }, [])
  const questionGroupsRequestRef = useRef(0)
  const draftSummaryRequestRef = useRef(0)
  const detailMembershipCheckRef = useRef<{
    session: { active: boolean }; revision: number; scopes: Set<string>
  } | null>(null)
  const draftWritesRef = useRef<Promise<unknown>>(Promise.resolve())
  const waitForDraftWrites = useCallback(() => draftWritesRef.current, [])
  const matchesDraftRead = useCallback((read: PaperBrowseDraftRead) => read.clock === draftReadClock
    && read.revision === draftReadClock.revision.current && !read.hadPendingWrite && draftReadClock.pendingWrites === 0,
  [draftReadClock])
  const reconcileScopedCard = useCallback((card: QuestionGroupCard) => {
    const known = readConfirmedMembership()
    return known?.id && !card.printUnavailableReason
      ? withDraftMembership(card, known.id, known.groupIds) : withoutCurrentDraft(card)
  }, [readConfirmedMembership])
  const receivePaperOpen = useCallback((url: string, data: PaperBrowseOpenData, read: PaperBrowseDraftRead) => {
    if (!draftSessionRef.current?.active || dataRouteRef.current.paperOpenUrl !== url) return
    const summary = data.draftSummary
    const currentRead = matchesDraftRead(read)
    const accepted = currentRead && summary !== undefined
    const membershipPending = !currentRead && !readConfirmedMembership()
    if (accepted) {
      questionGroupsRequestRef.current += 1
      draftSummaryRequestRef.current += 1
      confirmedMembershipRef.current = null
      publishDraftSummary(summary ?? { id: null, count: 0 })
    }
    const cards = membershipPending ? data.groupCards : accepted
      ? data.groupCards.map(group => group.currentDraftPaperId === (summary?.id ?? null) ? group : withoutCurrentDraft(group))
      : data.groupCards.map(reconcileScopedCard)
    setPaperCards({ url, cards, membershipPending })
  }, [matchesDraftRead, publishDraftSummary, readConfirmedMembership, reconcileScopedCard])
  const receiveScopedSimilarCards = useCallback((scope: string, cards: QuestionGroupCard[], read: PaperBrowseDraftRead) => {
    if (!draftSessionRef.current?.active || dataRouteRef.current.similarScope !== scope) return
    const draftId = confirmedDraftIdentityRef.current.id
    setSimilarCards({ scope, cards: matchesDraftRead(read)
      ? cards.map(card => card.currentDraftPaperId === draftId ? card : reconcileScopedCard(card))
      : cards.map(reconcileScopedCard) })
  }, [matchesDraftRead, readConfirmedMembership, reconcileScopedCard])
  const receiveSimilarCards = useCallback((cards: QuestionGroupCard[], read: PaperBrowseDraftRead) => {
    if (paperOpenUrl) receiveScopedSimilarCards(paperOpenUrl, cards, read)
  }, [paperOpenUrl, receiveScopedSimilarCards])
  const readSimilarDraft = useCallback(() => ({
    ...capturePaperBrowseDraftRead(draftReadClock), confirmedSummary: confirmedSummaryReadRef.current,
  }), [draftReadClock])
  const receiveDetailSimilarCards = useCallback((id: string, cards: QuestionGroupCard[], read: PaperBrowseDraftRead) => {
    const scope = 'detail:' + id
    if (!draftSessionRef.current?.active || detailVisitRef.current?.scope !== scope) return
    const known = readConfirmedMembership()
    if (known?.revision === draftRevisionRef.current && !draftReadClock.pendingWrites) {
      setSimilarCards({ scope, cards: cards.map(reconcileScopedCard) })
      return
    }
    // A summary that arrived during the request cannot validate its snapshot.
    const summary = confirmedSummaryReadRef.current
    if (summary?.revision === draftRevisionRef.current && matchesDraftRead(read)
      && 'confirmedSummary' in read && read.confirmedSummary === summary
      && cards.every(card => card.currentDraftPaperId === summary.id)) {
      setSimilarCards({ scope, cards })
      return
    }
    setSimilarCards({ scope, cards, awaitingSummary: true })
  }, [draftReadClock, draftRevisionRef, matchesDraftRead, readConfirmedMembership, reconcileScopedCard])
  const [isEntryOpen, setEntryOpen] = useState(false)
  const [entryInitialDetail, setEntryInitialDetail] = useState<QuestionGroupDetail | null>(null)
  // 直接打开题组详情的网址时第一帧就是详情，不先闪一下找题台（BUB-820）。
  const [viewMode, setViewMode] = useState<'list' | 'detail'>(() => detailId ? 'detail' : 'list')
  const [wordLookupStart, setWordLookupStart] = useState<{ entryId: string; startedAt: number } | null>(null)
  // 那次查词的起点只给它打开的这一次用：离开这个词条就作废，后退再前进照常重新数 300ms。
  useEffect(() => {
    const entryId = route.word
    if (view !== 'word' || !entryId) return
    return () => setWordLookupStart(start => start?.entryId === entryId ? null : start)
  }, [view, route.word])
  const onPaperList = (view === null || view === 'browse') && viewMode === 'list'
  useLayoutEffect(() => {
    if (onPaperList) {
      listPaperIntent.current = null
      return
    }
    const keep = listPaperIntent.current === paperOpenUrl ? paperOpenUrl : null
    listPaperIntent.current = keep
    paperPrefetch.leaveList(keep)
  }, [onPaperList, paperOpenUrl, paperPrefetch])
  const handlePaperListIntent = useCallback((paperId: string, owner: string, active: boolean) => {
    // 老师要点卷了：整卷页的代码块和卷子数据一起先拿（BUB-332 按需加载后，点进去不用再等代码块）。
    if (active) void loadPaperBrowsePage().catch(() => undefined)
    if (onPaperList || !active) paperPrefetch.intent({ paperId, version: null, reviewRevision: null }, owner, active)
  }, [onPaperList, paperPrefetch])
  const [selectedDetail, setSelectedDetail] = useState<QuestionGroupDetail | null>(null)
  const [detailStatus, setDetailStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle')
  const [detailError, setDetailError] = useState<{ groupId: string; text: string; gone: boolean } | null>(null)
  // detail-page-redesign (2026-07-15): verifyResult/clozeParseResult/
  // sevenChoicesParseResult/grammarParseResult (+ their status/error/
  // saveStatus/saveError siblings) retired — they existed solely to feed
  // the old detail page's per-question AI-analysis sections, which are
  // now structurally gone (spec 负空间①). readingParseResult is the ONE
  // survivor: the new 速览头 chips need its per-question `questionType`
  // (spec data contract, chips 数据源 §阅读). See verify-classic-retire-2.mjs
  // for the matching anchor update.
  const [readingParseResult, setReadingParseResult] = useState<ReadingParseQuestionGroupResult | null>(null)
  // 首页是归来 — the teacher's own trail of opened passages (localStorage only).
  // Scoped by user id so a shared browser never shows another teacher's trail;
  // AuthGate remounts App when the session identity changes.
  const recentlyOpenedScope = currentUser?.id ?? RECENTLY_OPENED_OPEN_SCOPE
  const draftReturnScope = currentUser
    ? JSON.stringify([currentUser.id, currentUser.role, currentUser.accountKind]) : RECENTLY_OPENED_OPEN_SCOPE
  const [recentlyOpened, setRecentlyOpened] = useState<RecentlyOpenedEntry[]>(() => readRecentlyOpened(recentlyOpenedScope))
  // 换设备不丢（个人空间 N5）：登录的真人账号打开网站时取一次服务器上的最近打开，和本机合并。
  const resumeLearnerId = currentUser && currentUser.accountKind !== 'import_agent' ? currentUser.id : null
  useLayoutEffect(() => { setResumeLearner(resumeLearnerId) }, [resumeLearnerId])
  const copybookUserId = currentUser?.id ?? OPEN_MODE_USER
  useLayoutEffect(() => { setCopybookUser(copybookUserId) }, [copybookUserId])
  useEffect(() => {
    if (!resumeLearnerId) return
    const controller = new AbortController()
    void fetchResume('recent-group', '', controller.signal).then((server) => {
      if (server && !controller.signal.aborted) setRecentlyOpened(mergeRecentlyOpened(resumeLearnerId, server))
    })
    return () => controller.abort()
  }, [resumeLearnerId])
  const conciergeDesk = useConciergeDesk({
    enabled: view === null || view === 'browse',
    questionGroups,
  })
  const detailRequestRef = useRef(0)
  const refreshDraftSummary = useCallback(async (isCurrent: () => boolean) => {
    const request = ++draftSummaryRequestRef.current
    try {
      const summary = await fetchCurrentDraftPaperSummary()
      if (!isCurrent() || request !== draftSummaryRequestRef.current) return 'retired'
      publishDraftSummary(summary ?? { id: null, count: 0 })
      return 'confirmed'
    } catch {
      return isCurrent() && request === draftSummaryRequestRef.current ? 'unavailable' : 'retired'
    }
  }, [publishDraftSummary])

  const refreshQuestionGroups = useCallback(async (
    ignore?: () => boolean,
    draftRead: 'confirmed' | 'verify' = 'verify',
  ) => {
    if (draftReadClock.pendingWrites) await waitForDraftWrites()
    if (!dataRouteRef.current.needsCorpus) return
    const request = ++questionGroupsRequestRef.current
    const revision = draftRevisionRef.current
    const session = draftSessionRef.current
    const isCurrent = () => Boolean(session?.active && !ignore?.() && dataRouteRef.current.needsCorpus
      && request === questionGroupsRequestRef.current && revision === draftRevisionRef.current)
    const applyCards = (groups: QuestionGroupCard[], acceptMembership: boolean) => {
      const readableDraftId = confirmedDraftIdentityRef.current.id
      const projectCard = (group: QuestionGroupCard, known?: QuestionGroupCard): QuestionGroupCard => {
        if (acceptMembership && readableDraftId && group.currentDraftPaperId === readableDraftId) return group
        const publicCard = withoutCurrentDraft(group)
        if (readableDraftId && known?.currentDraftPaperId === readableDraftId) {
          const added = known.draftPaperButtonState === 'in_current_draft'
          return { ...publicCard, currentDraftPaperId: readableDraftId,
            draftPaperButtonState: added ? 'in_current_draft' : publicCard.draftPaperButtonState,
            canAddToDraftPaper: !added && publicCard.canAddToDraftPaper }
        }
        return publicCard
      }
      // A later response can omit this group, so keep its latest printing
      // eligibility and any confirmed membership in the open detail.
      setSelectedDetail(detail => {
        if (!detail) return detail
        const group = groups.find(group => group.id === detail.id)
        if (!group) return detail
        const { currentDraftPaperId, draftPaperButtonState, canAddToDraftPaper, printUnavailableReason } = projectCard(group, detail)
        return { ...detail, currentDraftPaperId, draftPaperButtonState, canAddToDraftPaper, printUnavailableReason }
      })
      setQuestionGroups(previous => {
        const previousById = new Map(previous.map(group => [group.id, group]))
        return groups.map(group => projectCard(group, previousById.get(group.id)))
      })
    }
    const summary = draftRead === 'verify' ? refreshDraftSummary(isCurrent) : undefined
    let groups
    try {
      groups = await fetchQuestionGroups()
      if (!isCurrent()) return
      applyCards(groups, draftRead === 'confirmed')
      setDataStatus('sqlite')
      setDataError(null)
    } catch (error) {
      if (!isCurrent()) return
      setDataStatus((status) => (status === 'sqlite' ? status : 'error'))
      setDataError(errorCopy(error).kind === 'temporary' ? null : errorText(error))
      return
    }
    if (!summary) return
    const result = await summary
    if (!isCurrent() || result === 'retired') return
    if (result === 'unavailable' && await refreshDraftSummary(isCurrent) !== 'confirmed') return
    if (isCurrent()) applyCards(groups, true)
  }, [refreshDraftSummary, draftReadClock, draftRevisionRef, waitForDraftWrites])
  const retryQuestionGroups = useCallback(() => {
    setDataStatus((status) => (status === 'error' ? 'loading' : status))
    void refreshQuestionGroups(undefined, 'verify')
  }, [refreshQuestionGroups])
  useEffect(() => {
    if (!needsCorpus) return
    let ignore = false

    refreshQuestionGroups(() => ignore)

    return () => {
      ignore = true
    }
  }, [needsCorpus, refreshQuestionGroups])

  const questionGroupById = useMemo(() => new Map(questionGroups.map((group) => [group.id, group])), [questionGroups])
  const detailRevision = draftRevisionRef.current
  const detailWritesPending = draftReadClock.pendingWrites > 0
  const detailMembershipConfirmed = !detailWritesPending && readConfirmedMembership()?.revision === detailRevision
  const pendingDetailScope = detailId && similarCards?.scope === similarScope && similarCards.awaitingSummary
    && similarCards.cards.length && !detailMembershipConfirmed ? similarCards.scope : null
  const detailGroupById = useMemo(() => {
    const scoped = detailId && similarCards?.scope === similarScope ? similarCards : null
    const groups = new Map(questionGroupById)
    for (const card of scoped?.cards ?? []) {
      const memberCard = !scoped?.awaitingSummary ? card : detailMembershipConfirmed
        ? reconcileScopedCard(card) : withoutConfirmedMembership(card)
      const metadata = questionGroupById.get(card.id) ?? card
      groups.set(card.id, {
        ...metadata,
        currentDraftPaperId: memberCard.currentDraftPaperId,
        draftPaperButtonState: memberCard.draftPaperButtonState,
        canAddToDraftPaper: memberCard.canAddToDraftPaper && !metadata.printUnavailableReason,
      })
    }
    return groups
  }, [detailId, similarCards, similarScope, questionGroupById, detailMembershipConfirmed, reconcileScopedCard])
  const paperGroupById = useMemo(() => {
    const similar = similarCards?.scope === paperOpenUrl ? similarCards.cards : []
    const paper = paperCards?.url === paperOpenUrl ? paperCards : null
    // Keep the received eligibility for reconciliation, but disable actions
    // until membership from a read overlapping a write is confirmed.
    const cards = paper?.membershipPending ? paper.cards.map(withoutConfirmedMembership) : paper?.cards ?? []
    return new Map([...similar, ...cards].map(group => [group.id, group]))
  }, [paperCards, paperOpenUrl, similarCards])
  // readingParseByQuestionNo / clozeParseByQuestionNo / sevenChoicesParseByQuestionNo /
  // grammarParseByQuestionNo / verifyByQuestionNo / answerCompareStats moved into
  // QuestionGroupDetailView (classic-retire-2-detail-view, PA MF-2) — recomputed
  // there from the same parse/verify results instead of being passed as props.

  // Patch draftPaperButtonState/currentDraftPaperId in place on both the list
  // (questionGroups) and the open detail view (selectedDetail), if it happens
  // to be one of the affected groups. This is the only surface the
  // add-to-draft optimistic-feedback cut is allowed to touch — no other
  // QuestionGroupCard field is ever patched this way.
  function patchDraftButtonState(patchesByGroupId: Map<string, Pick<QuestionGroupCard, 'draftPaperButtonState' | 'currentDraftPaperId'> & Partial<Pick<QuestionGroupCard, 'canAddToDraftPaper'>>>) {
    updateDraftCards(group => patchesByGroupId.has(group.id) ? { ...group, ...patchesByGroupId.get(group.id) } : group)
    setSelectedDetail((detail) => (detail && patchesByGroupId.has(detail.id) ? { ...detail, ...patchesByGroupId.get(detail.id) } : detail))
  }

  const applyAuthoritativeDraft = useCallback((draftPaper: DraftPaper, revision: number): boolean => {
    if (revision !== draftRevisionRef.current || draftPaper.isCurrent === false) return false
    publishDraftSummary({ id: draftPaper.id, count: draftPaper.items.length })
    const groupIds = new Set(draftPaper.items.map(item => item.groupId))
    confirmedMembershipRef.current = { id: draftPaper.id, groupIds, revision }
    updateDraftCards(group => withDraftMembership(group, draftPaper.id, groupIds))
    setPaperCards(state => state?.membershipPending ? { ...state, membershipPending: false } : state)
    setSimilarCards(state => state?.awaitingSummary ? { ...state, awaitingSummary: undefined } : state)
    setSelectedDetail(detail => detail && withDraftMembership(detail, draftPaper.id, groupIds))
    return true
  }, [draftRevisionRef, publishDraftSummary, updateDraftCards])

  const readDetailCurrentDraft = useCallback(async (visit: { scope: string }, revision: number) => {
    const session = draftSessionRef.current
    const isCurrent = () => Boolean(session?.active && draftSessionRef.current === session
      && draftRevisionRef.current === revision && detailVisitRef.current === visit)
    if (!session || !isCurrent()) return null
    let attempts = detailMembershipCheckRef.current
    if (attempts?.session !== session || attempts.revision !== revision) {
      attempts = { session, revision, scopes: new Set() }
      detailMembershipCheckRef.current = attempts
    }
    if (attempts.scopes.has(visit.scope)) return null
    attempts.scopes.add(visit.scope)
    try {
      const current = await fetchCurrentDraftPaper(false)
      if (!isCurrent() || current.isCurrent === false) return null
      draftSummaryRequestRef.current += 1
      applyAuthoritativeDraft(current, revision)
      return current
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && isCurrent()) await refreshDraftSummary(isCurrent)
      return null
    }
  }, [applyAuthoritativeDraft, draftRevisionRef, refreshDraftSummary])

  useEffect(() => {
    if (!pendingDetailScope || detailWritesPending) return
    const visit = detailVisitRef.current
    if (visit?.scope === pendingDetailScope) void readDetailCurrentDraft(visit, detailRevision)
  }, [pendingDetailScope, detailRevision, detailWritesPending, readDetailCurrentDraft])

  function onDraftChanged(draftPaper?: DraftPaper) {
    if (!draftSessionRef.current?.active) return
    const revision = ++draftRevisionRef.current
    const needsSummary = !draftPaper || !applyAuthoritativeDraft(draftPaper, revision)
    refreshAfterDraftChange(needsSummary)
  }

  function refreshAfterDraftChange(needsSummary: boolean) {
    if (dataRouteRef.current.needsCorpus) {
      void refreshQuestionGroups(undefined, needsSummary ? 'verify' : 'confirmed')
      return
    }
    if (needsSummary) reconcileCurrentDraftAfterWrites()
  }

  function reconcileCurrentDraftAfterWrites() {
    const revision = draftRevisionRef.current
    const session = draftSessionRef.current
    const isCurrent = () => Boolean(session?.active && draftRevisionRef.current === revision)
    void waitForDraftWrites().then(async () => {
      if (!isCurrent()) return
      try {
        const current = await fetchCurrentDraftPaper(false)
        if (isCurrent()) applyAuthoritativeDraft(current, revision)
      } catch (error) {
        if (error instanceof ApiError && error.status === 404 && isCurrent()
          && await refreshDraftSummary(isCurrent) === 'confirmed' && isCurrent()
          && confirmedDraftIdentityRef.current.id === null) {
          setPaperCards(state => state?.membershipPending
            ? { ...state, membershipPending: false, cards: state.cards.map(withoutCurrentDraft) } : state)
        }
      }
    })
  }

  function queueDraftWrite<T>(write: (assertSession: () => void) => Promise<T>): Promise<T> {
    const session = draftSessionRef.current
    draftRevisionRef.current += 1
    draftReadClock.pendingWrites += 1
    paperPrefetch.invalidateDraft()
    const detailVisit = detailVisitRef.current
    if (detailVisit) setSimilarCards(state => state?.scope === detailVisit.scope && state.awaitingSummary
      ? { ...state } : state)
    questionGroupsRequestRef.current += 1
    draftSummaryRequestRef.current += 1
    const assertSession = () => {
      if (!session?.active) throw new DOMException('草稿卷会话已结束', 'AbortError')
    }
    const next = draftWritesRef.current.then(() => {
      assertSession()
      return write(assertSession)
    }).finally(() => {
      draftReadClock.pendingWrites -= 1
      const visit = detailVisitRef.current
      if (session?.active && visit) setSimilarCards(state => state?.scope === visit.scope && state.awaitingSummary
        ? { ...state } : state)
    })
    draftWritesRef.current = next.catch(() => {})
    return next
  }

  // 加入结果交回调用处，由它用共用提示行说（不再弹浏览器警告框，走查「路上的构件」第 1 名）。
  async function addGroupsToBasket(groups: QuestionGroupCard[]): Promise<AddGroupsOutcome> {
    const addableGroups = groups.filter((group) => group.draftPaperButtonState === 'add' && group.canAddToDraftPaper)
    if (addableGroups.length === 0) {
      const existing = groups.find((group) => group.draftPaperButtonState === 'in_current_draft')
      if (existing) {
        openDraftPaperWorkbench(existing.currentDraftPaperId, existing.id)
        return { kind: 'opened' }
      }
      const blocked = groups.find((group) => group.printUnavailableReason)
      return blocked?.printUnavailableReason ? { kind: 'blocked', reason: blocked.printUnavailableReason } : { kind: 'none' }
    }

    // Optimistic feedback (docs/cuts/add-to-draft-feel/plan.md): flip each
    // group's button state immediately instead of waiting on the full
    // questionGroups refetch (504KB payload — measured 1-2s on the prod
    // network path, the reported "加题按钮卡顿" root cause). The add request
    // itself still confirms/rolls back per group below; refreshQuestionGroups
    // only runs afterward, in the background, to reconcile the rest of the
    // list — it never blocks the button feedback.
    const previousStateByGroupId = new Map(
      addableGroups.map((group) => [group.id, { draftPaperButtonState: group.draftPaperButtonState, currentDraftPaperId: group.currentDraftPaperId }]),
    )
    questionGroupsRequestRef.current += 1
    patchDraftButtonState(
      new Map(
        addableGroups.map((group) => [group.id, { draftPaperButtonState: 'in_current_draft' as const, currentDraftPaperId }]),
      ),
    )

    const noteAdded = conciergeDesk.actions.startAddNote()
    return queueDraftWrite(async (assertSession): Promise<AddGroupsOutcome> => {
      questionGroupsRequestRef.current += 1
      let hasAuthoritativeDraft = false
      let firstError: unknown = null
      const addedIds: string[] = []
      const failedIds: string[] = []
      const unknownIds: string[] = []
      const pending = new Set(addableGroups.map(group => group.id))
      function observe(current?: DraftPaper) {
        const revision = ++draftRevisionRef.current
        hasAuthoritativeDraft = Boolean(current && applyAuthoritativeDraft(current, revision))
        if (current && hasAuthoritativeDraft) {
          patchDraftButtonState(new Map([...pending].map(id => [id, {
            draftPaperButtonState: 'in_current_draft' as const,
            currentDraftPaperId: current.id,
          }])))
        }
      }

      for (const group of addableGroups) {
        assertSession()
        pending.delete(group.id)
        let unverified = false
        let observed = false
        try {
          const { draftPaper } = await addToCurrentDraft(group.id, assertSession, current => {
            observed = true
            unverified = current === undefined
            observe(current)
          })
          observe(draftPaper)
          addedIds.push(group.id)
          noteAdded(group.id, group.canonicalPaperId)
        } catch (error) {
          assertSession()
          if (unverified) unknownIds.push(group.id)
          else failedIds.push(group.id)
          firstError ??= error
          const previous = previousStateByGroupId.get(group.id)
          if (!observed || unverified) {
            if (previous) patchDraftButtonState(new Map([[group.id, previous]]))
          }
        }
      }
      assertSession()
      refreshAfterDraftChange(!hasAuthoritativeDraft)
      if (failedIds.length || unknownIds.length) {
        return { kind: 'failed', addedIds, failedIds, unknownIds, message: errorText(firstError, { subject: '这个题组' }) }
      }
      return { kind: 'added', addedIds }
    }).catch((error) => ({
      kind: 'failed' as const,
      addedIds: [],
      failedIds: addableGroups.map(group => group.id),
      message: errorText(error, { subject: '这个题组' }),
    }))
  }

  // 加入键（shared-ui/DraftAddButton）用的加入和撤回，走查第四节第 6 条。
  // 和上面 addGroupsToBasket 不同：不先乐观翻状态，键先进 busy（所以点），服务器确认后才算加入，
  // 这样「已加入」和草稿丸的组数都是真的；失败不弹浏览器警告框，抛给加入键，由它说一句没成功（原始报错进 console）。
  async function addToCurrentDraft(groupId: string, assertSession: () => void, observeCurrent = onDraftChanged,
    detailVisit?: { scope: string } | null) {
    const revision = draftRevisionRef.current
    const result = await settleDraftWrite({
      send: () => addGroupToCurrentDraftPaperRequest(groupId),
      read: async () => {
        assertSession()
        return detailVisit ? readDetailCurrentDraft(detailVisit, revision) : fetchCurrentDraftPaper(false)
      },
      landed: (current) => current.items.some(item => item.groupId === groupId),
      refusedMeansStale: false,
    })
    assertSession()
    if (result.status === 'sent') return result.value
    // 读回来的分不清是不是这一次加的，不给「撤回」。
    if (result.status === 'landed') return { draftPaper: result.draft, addedItemId: null }
    if (!detailVisit) {
      if (result.status === 'unknown') observeCurrent(undefined)
      else if (result.draft) observeCurrent(result.draft)
    } else if (result.status === 'unknown' && detailVisitRef.current === detailVisit) {
      setSimilarCards(state => state?.scope === detailVisit.scope ? { ...state, awaitingSummary: true } : state)
    }
    throw result.error
  }

  function addGroupToDraft(groupId: string): Promise<DraftAddReceipt> {
    const detailVisit = detailVisitRef.current
    const noteAdded = conciergeDesk.actions.startAddNote()
    return queueDraftWrite(async (assertSession) => {
      const { draftPaper, addedItemId } = await addToCurrentDraft(groupId, assertSession, undefined, detailVisit).catch(error => {
        assertSession()
        if (writeOutcome(error) === 'refused') {
          if (dataRouteRef.current.paperOpenUrl) reconcileCurrentDraftAfterWrites()
        }
        throw error
      })
      patchDraftButtonState(new Map([[groupId, { draftPaperButtonState: 'in_current_draft', currentDraftPaperId: draftPaper.id }]]))
      onDraftChanged(draftPaper)
      noteAdded(groupId, questionGroups.find(group => group.id === groupId)?.canonicalPaperId)
      return { groupId, draftPaperId: draftPaper.id, itemId: addedItemId }
    })
  }

  function undoAddGroupToDraft(receipt: DraftAddReceipt): Promise<void> {
    const { itemId, draftPaperId } = receipt
    const queuedIdentity = confirmedDraftIdentityRef.current
    if (itemId === null) return Promise.reject(new Error('找不到刚加入的那一条，没法撤回'))
    if (queuedIdentity.id !== draftPaperId) return Promise.reject(new Error('当前草稿卷已变更，无法撤回'))
    return queueDraftWrite(async (assertSession) => {
      const currentIdentity = confirmedDraftIdentityRef.current
      if (currentIdentity.id !== draftPaperId || currentIdentity.generation !== queuedIdentity.generation) {
        throw new Error('当前草稿卷已变更，无法撤回')
      }
      const result = await settleDraftWrite({
        send: async () => (await deleteDraftPaperItem(draftPaperId, itemId)).draftPaper,
        read: async () => {
          assertSession()
          return fetchDraftPaper(draftPaperId)
        },
        landed: (draft) => !draft.items.some(item => item.id === itemId),
      })
      assertSession()
      // 服务器说那一条已经不在了，就是撤回了；读没读到都算。
      if ((result.status === 'failed' || result.status === 'unknown') && !isDraftItemAlreadyGone(result.error)) throw result.error
      const removed = result.status === 'sent' ? result.value : result.status === 'landed' ? result.draft : undefined
      onDraftChanged(removed)
    })
  }

  // 整卷加入和整批撤销（BUB-326）：和单篇加入走同一条写队列，各只发一次请求。
  function addPaperToDraft(groupIds: string[]): Promise<DraftAddPaperReceipt> {
    const noteAdded = conciergeDesk.actions.startAddNote()
    return queueDraftWrite(async (assertSession) => {
      const result = await settleDraftWrite({
        send: () => addGroupsToCurrentDraftPaper(groupIds),
        read: async () => {
          assertSession()
          return fetchCurrentDraftPaper(false)
        },
        landed: (current) => groupIds.every(groupId => current.items.some(item => item.groupId === groupId)),
        refusedMeansStale: false,
      })
      assertSession()
      if (result.status === 'sent') {
        onDraftChanged(result.value.draftPaper)
        for (const { groupId } of result.value.added) noteAdded(groupId, questionGroups.find(group => group.id === groupId)?.canonicalPaperId)
        return { draftPaperId: result.value.draftPaper.id, addedCount: result.value.added.length, itemIds: result.value.added.map(item => item.itemId) }
      }
      if (result.status === 'landed') {
        // 读回来的分不清哪几条是这一次加的，不给「撤销」。
        onDraftChanged(result.draft)
        return { draftPaperId: result.draft.id, addedCount: null, itemIds: [] }
      }
      onDraftChanged(result.status === 'failed' ? result.draft ?? undefined : undefined)
      throw result.error
    })
  }

  function undoAddPaperToDraft({ draftPaperId, itemIds }: DraftAddPaperReceipt): Promise<number | null> {
    const queuedIdentity = confirmedDraftIdentityRef.current
    if (queuedIdentity.id !== draftPaperId) return Promise.reject(new Error('当前草稿卷已变更，无法撤回'))
    return queueDraftWrite(async (assertSession) => {
      const currentIdentity = confirmedDraftIdentityRef.current
      if (currentIdentity.id !== draftPaperId || currentIdentity.generation !== queuedIdentity.generation) {
        throw new Error('当前草稿卷已变更，无法撤回')
      }
      const result = await settleDraftWrite({
        send: () => removeDraftPaperItems(draftPaperId, itemIds),
        read: async () => {
          assertSession()
          return fetchDraftPaper(draftPaperId)
        },
        landed: (draft) => !draft.items.some(item => itemIds.includes(item.id)),
      })
      assertSession()
      if (result.status === 'failed' || result.status === 'unknown') throw result.error
      onDraftChanged(result.status === 'sent' ? result.value.draftPaper : result.draft)
      return result.status === 'sent' ? result.value.removedGroupIds.length : null
    })
  }

  const draftAddPaperActions: DraftAddPaperActions = {
    add: addPaperToDraft,
    undo: undoAddPaperToDraft,
    openDraft: draftPaperId => openDraftPaperWorkbench(draftPaperId),
  }

  // 「已加入」点了打开草稿卷工作台并定位到这一组（Owner 2026-11-14：恢复成改之前「再点一下」的去处）。
  const draftAddActions: DraftAddActions = {
    add: addGroupToDraft,
    undo: undoAddGroupToDraft,
    openDraft: (draftPaperId, groupId) => openDraftPaperWorkbench(draftPaperId, groupId),
    draftHref: (draftPaperId, groupId) => {
      const url = appRouteUrl('draft-paper', draftPaperRouteParams(draftPaperId, groupId))
      return `${url.pathname}${url.search}${url.hash}`
    },
  }


  const loadDetail = useCallback(async (id: string) => {
    const requestId = ++detailRequestRef.current
    setRecentlyOpened(recordRecentlyOpened(recentlyOpenedScope, id))
    setViewMode('detail')
    setDetailStatus('loading')
    setDetailError(null)
    setReadingParseResult(null)

    try {
      const detail = await fetchQuestionGroupDetail(id)
      if (requestId !== detailRequestRef.current) return
      setSelectedDetail(detail)
      setReadingParseResult(detail.readingParseResult ?? null)
      setDetailStatus('loaded')
    } catch (error) {
      if (requestId !== detailRequestRef.current) return
      setDetailStatus('error')
      const copy = errorCopy(error, { subject: '这个题组' })
      setDetailError({ groupId: id, text: copy.text, gone: copy.kind === 'not-found' })
    }
  }, [recentlyOpenedScope])

  // 从列表进详情再回来，回到原来那一行（UI 名词调研 2026-12-06「滚动位置恢复」）。实测原来「返回找题」
  // 回到页顶（y 0，原来在 298），浏览器后退回到 218。列表的位置记两处：详情这一条 history 记录上
  // （「返回找题」用），列表那一条记录上（浏览器后退用）。复用草稿卷回来的同一套恢复（returnScroll）。
  function openDetail(id: string) {
    returnToBrowse.current = browseRouteActive
    const { search, hash } = window.location
    const origin = readDraftReturnOrigin({ scope: draftReturnScope, search, hash, top: window.scrollY }, draftReturnScope)
    if (origin) {
      try {
        window.history.replaceState({ ...window.history.state, listReturnOrigin: origin }, '')
      } catch {
        // 记不下就照旧回页顶。
      }
    }
    const entryState = { ...window.history.state }
    delete entryState.listReturnOrigin
    navigate('detail', { groupId: id, draftPaperId: null, focusGroupId: null, paperId: null, questionId: null, lecture: null, similar: null }, {
      state: { ...entryState, detailReturnOrigin: origin },
    })
    void loadDetail(id)
  }

  // 详情页侧栏「相似篇章」点卡片进另一篇的详情（2026-12-11 Owner）。新开一条 history 记录（浏览器后退回到上一篇），
  // 「返回找题」仍回到最初进详情的那一页：沿用当前这条记录上的 detailReturnOrigin，returnToBrowse 也不动。
  function openSimilarDetail(id: string) {
    const entryState = { ...window.history.state }
    navigate('detail', { groupId: id, draftPaperId: null, focusGroupId: null, paperId: null, questionId: null, lecture: null, similar: null }, {
      state: entryState,
    })
    window.scrollTo({ top: 0, behavior: 'instant' })
    void loadDetail(id)
  }

  function backToList() {
    detailRequestRef.current += 1
    const origin = readDraftReturnOrigin(window.history.state?.detailReturnOrigin, draftReturnScope)
    const destination = origin ? parseAppRoute(origin.search).view : null
    if (origin && (destination === null || destination === 'browse')) {
      returnScrollPendingRef.current = true
      setDestinationReturnState('pending')
      setReturnScroll(origin)
      navigate(destination, { groupId: null }, { replace: true, returnOrigin: origin })
    } else {
      navigate(returnToBrowse.current ? 'browse' : null, { groupId: null }, { replace: true })
    }
    setViewMode('list')
  }

  // 点标志回首页（BUB-803）：回到什么都没搜、没筛的首页。找题台的筛选在它自己里面，换一个 key 重新挂；
  // 之后浏览器后退、前进，筛选和搜索词由找题台自己照地址恢复（BUB-807）。
  const [deskVisit, setDeskVisit] = useState(0)
  const clearedRouteParams = () => Object.fromEntries([...new URLSearchParams(window.location.search).keys()]
    .filter((key) => key !== 'view').map((key) => [key, null]))
  function goHome() {
    detailRequestRef.current += 1
    conciergeDesk.actions.reset()
    navigate(null, clearedRouteParams())
    setDeskVisit(visit => visit + 1)
    setViewMode('list')
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  // 搜索词和排序（f.q、f.sort）不看地址：清掉搜索的那一次重画时地址还没改完，搜没搜看 state.kind。
  const atHome = view === null && viewMode === 'list' && conciergeDesk.retrieval.state.kind === 'empty'
    && !/[?&]f\.(?!q=|sort=)/.test(window.location.search)

  useEffect(() => {
    function onPopState() {
      returnScrollPendingRef.current = false
      setReturnScroll(null)
      setDestinationReturnState('pending')
      const next = parseAppRoute()
      // 浏览器后退、前进：换到另一块页面时同样走过渡（旧页留着）；同一块里照旧同步，回位逻辑紧跟在后面。
      // 后退、前进回到看过的页：直接出来，不淡入（淡入第一帧正文几乎透明，回去时像闪了一下空页；Fable 收尾逐帧截图）。
      commitRoute(next, { urgent: routeBlock(routePageKey(next)) === routeBlock(routePageKey(routeRef.current)) })
      skipFadeKeyRef.current = routePageKey(next)
      returnToBrowse.current = false
      if (next.view === 'detail' && next.groupId) {
        void loadDetail(next.groupId)
      } else {
        detailRequestRef.current += 1
        setViewMode('list')
      }
    }
    onPopState()
    window.addEventListener('popstate', onPopState)
    return () => {
      detailRequestRef.current += 1
      window.removeEventListener('popstate', onPopState)
    }
  }, [commitRoute, loadDetail])

  // 浏览器后退回到列表：上面的 onPopState 先把恢复清空（它先注册、先跑），这里再按列表那条记录上记的位置恢复。
  // 两个监听在同一次 popstate 里依次跑，React 合并更新，以后跑的这个为准。
  useEffect(() => {
    function onListPopState(event: PopStateEvent) {
      const origin = readDraftReturnOrigin(event.state?.listReturnOrigin, draftReturnScope)
      if (!origin || origin.search !== window.location.search) return
      const view = parseAppRoute(origin.search).view
      if (view !== null && view !== 'browse') return
      returnScrollPendingRef.current = true
      setReturnScroll(origin)
    }
    window.addEventListener('popstate', onListPopState)
    return () => window.removeEventListener('popstate', onListPopState)
  }, [draftReturnScope])

  // 删除题组：从题库删掉，不可恢复，也没有回收站，照 DESIGN.md Deletion-Cost Rule 用具名确认框（Dialog alert），
  // 不改成即删撤销（构件收尾 2026-11-15，原来是浏览器自带的 window.confirm / window.alert）。
  // 确认框一直挂着、只切 open（退场动画播完再卸载）；删除中 Esc、「取消」都不关；删不掉时框不关，出错写在框里。
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<QuestionGroupDetail | null>(null)
  // 开关单独放：关上时 deleteGroupTarget 留着，退场那 120ms 里标题不会变成「删除「」？」；下次打开整个换掉。
  const [deleteGroupOpen, setDeleteGroupOpen] = useState(false)
  const [deleteGroupBusy, setDeleteGroupBusy] = useState(false)
  const [deleteGroupError, setDeleteGroupError] = useState('')
  // 删掉以后详情页没了，打开确认框的「更多操作」键也跟着没了：焦点落到回到的那一页（找题台的搜索框，没有就落到「题库取题流」那一块），
  // 不掉到页面最外层（shared-ui/focusAfterRemoval.ts 规则第 3 条的变体：整页换了，落到新一页的开头）。
  const deletedGroupRef = useRef(false)

  function handleDeleteQuestionGroup(detail: QuestionGroupDetail) {
    if (!isOwnerView || !detail.canEdit) return
    deletedGroupRef.current = false
    setDeleteGroupError('')
    setDeleteGroupTarget(detail)
    setDeleteGroupOpen(true)
  }

  async function confirmDeleteQuestionGroup() {
    const detail = deleteGroupTarget
    if (!detail || deleteGroupBusy) return
    setDeleteGroupBusy(true)
    setDeleteGroupError('')
    try {
      await deleteQuestionGroupRequest(detail.id)
      if (detail.canonicalPaperId) notifyPaperPublicationChange(detail.canonicalPaperId)
      deletedGroupRef.current = true
      setQuestionGroups((groups) => groups.filter((group) => group.id !== detail.id))
      setSelectedDetail(null)
      setDeleteGroupOpen(false)
      backToList()
    } catch (error) {
      setDeleteGroupError(errorText(error, { subject: '这个题组' }))
    } finally {
      setDeleteGroupBusy(false)
    }
  }

  function openEditEntry(detail: QuestionGroupDetail) {
    if (!isOwnerView || !detail.canEdit) return
    setEntryInitialDetail(detail)
    setEntryOpen(true)
  }

  async function handleEntrySaved(saved: QuestionGroupCard, context: { mode: 'create' | 'edit' }) {
    const paperId = context.mode === 'edit' && entryInitialDetail?.id === saved.id
      ? entryInitialDetail.canonicalPaperId : null
    if (paperId) notifyPaperPublicationChange(paperId)
    setQuestionGroups((groups) =>
      context.mode === 'edit'
        ? groups.map((group) => (group.id === saved.id ? saved : group))
        : [saved, ...groups.filter((group) => group.id !== saved.id)],
    )
    if (context.mode === 'edit') {
      const detail = await fetchQuestionGroupDetail(saved.id)
      setSelectedDetail(detail)
      setDetailStatus('loaded')
    }
    setDataStatus('sqlite')
    setEntryOpen(false)
    setEntryInitialDetail(null)
  }

  // Detail fetch (GET /api/question-groups/:id) omits draftContext, so
  // selectedDetail.draftPaperButtonState lags the list cards that
  // addGroupsToBasket patches via questionGroups. Mirror ConciergeGroupCard:
  // overlay the list card's draft fields when the open detail group is in
  // questionGroupById.
  const selectedDetailForView = useMemo(() => {
    if (!selectedDetail) return null
    const card = questionGroupById.get(selectedDetail.id)
    if (!card) return selectedDetail.currentDraftPaperId !== currentDraftPaperId
      ? withoutCurrentDraft(selectedDetail) : selectedDetail
    // A detail write may have provided membership while the initial corpus
    // was still held. A public-only card cannot replace that observation.
    const membership = currentDraftPaperId && card.currentDraftPaperId !== currentDraftPaperId
      && selectedDetail.currentDraftPaperId === currentDraftPaperId
      && selectedDetail.draftPaperButtonState === 'in_current_draft' ? selectedDetail : card
    return {
      ...selectedDetail,
      canAddToDraftPaper: membership.canAddToDraftPaper,
      draftPaperButtonState: membership.draftPaperButtonState,
      currentDraftPaperId: membership.currentDraftPaperId,
      printUnavailableReason: card.printUnavailableReason,
    }
  }, [questionGroupById, selectedDetail, currentDraftPaperId])

  const openDraftPaperWorkbench = useCallback((draftPaperId?: string | null, focusGroupId?: string | null) => {
    // BUB-325: the workbench draws the draft on the paper page's sheet, so the
    // click starts that code chunk; the paged print is only made for A4 / A3.
    void loadPaperBrowsePage().catch(() => undefined)
    const { search, hash } = window.location
    const origin = parseAppRoute(search).view === 'draft-paper'
      ? readDraftReturnOrigin(window.history.state?.draftReturnOrigin, draftReturnScope)
      : readDraftReturnOrigin({ scope: draftReturnScope, search, hash, top: window.scrollY }, draftReturnScope)
    navigate('draft-paper', draftPaperRouteParams(draftPaperId, focusGroupId), {
      state: { ...window.history.state, draftReturnOrigin: origin },
    })
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [navigate, draftReturnScope])

  const draftPaperOnBackToWorkbench = useCallback(() => {
    const origin = readDraftReturnOrigin(window.history.state?.draftReturnOrigin, draftReturnScope)
      ?? { scope: draftReturnScope, search: '', hash: '', top: 0 }
    const destination = parseAppRoute(origin.search)
    returnScrollPendingRef.current = true
    setDestinationReturnState('pending')
    setReturnScroll(origin)
    navigate(destination.view, {}, { replace: true, returnOrigin: origin })
    if (destination.view === 'detail' && destination.groupId) void loadDetail(destination.groupId)
    else setViewMode('list')
  }, [loadDetail, navigate, draftReturnScope])

  const returnView = returnScroll ? parseAppRoute(returnScroll.search).view : null
  const waitsForDestination = returnView === 'paper-browse' || returnView === 'my-space' || returnView === 'listening-notebook' || returnView === MISTAKES_VIEW
  // 换页走过渡时（BUB-499），旧页会留到新页能画：要等路由真换到目的页，再按记下的位置滚，不然滚的是还留着的旧页。
  const returnCommitted = returnScroll ? routePageKey(parseAppRoute(returnScroll.search)) === routePageKey(route) : false
  const returnReady = returnCommitted && (waitsForDestination ? destinationReturnState === 'ready'
    : returnView === 'detail' ? detailStatus === 'loaded' : dataStatus !== 'loading')
  const returnUnavailable = (waitsForDestination && destinationReturnState === 'unavailable')
    || (returnView === 'detail' && detailStatus === 'error')

  useLayoutEffect(() => {
    if (!returnScroll || !returnScrollPendingRef.current || returnScroll.scope !== draftReturnScope) return
    if (returnUnavailable) {
      returnScrollPendingRef.current = false
      return
    }
    let frame = 0
    let checkedMaxTop: number | undefined
    const scrollingRoot = document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null
    const owner = Symbol()
    let previousOverflowAnchor = ''
    const observer = new ResizeObserver(schedule)
    const release = () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('wheel', stop)
      window.removeEventListener('touchstart', stop)
      window.removeEventListener('pointerdown', stop)
      window.removeEventListener('keydown', onKeyDown)
      if (scrollingRoot && scrollAnchorOwnerRef.current === owner) {
        scrollingRoot.style.overflowAnchor = previousOverflowAnchor
        scrollAnchorOwnerRef.current = null
      }
    }
    const stop = () => {
      returnScrollPendingRef.current = false
      release()
    }
    function restore() {
      if (!returnScroll || !returnScrollPendingRef.current) return
      if (!returnCommitted || (returnScroll.top > 0 && !returnReady)) return
      const maxTop = Math.max(0, (scrollingRoot?.scrollHeight ?? 0) - (scrollingRoot?.clientHeight ?? window.innerHeight))
      if (returnScroll.top > maxTop && checkedMaxTop !== maxTop) {
        checkedMaxTop = maxTop
        frame = requestAnimationFrame(restore)
        return
      }
      // Protect just this scroll from anchoring to the preceding layout.
      if (scrollingRoot) {
        previousOverflowAnchor = scrollingRoot.style.overflowAnchor
        scrollAnchorOwnerRef.current = owner
        scrollingRoot.style.overflowAnchor = 'none'
      }
      window.scrollTo({ top: Math.min(returnScroll.top, maxTop), behavior: 'instant' })
      returnScrollPendingRef.current = false
      frame = requestAnimationFrame(release)
    }
    function schedule() {
      if (!returnScrollPendingRef.current) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(restore)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) stop()
    }
    observer.observe(document.body)
    window.addEventListener('resize', schedule)
    window.addEventListener('wheel', stop, { passive: true })
    window.addEventListener('touchstart', stop, { passive: true })
    window.addEventListener('pointerdown', stop, { passive: true })
    window.addEventListener('keydown', onKeyDown)
    schedule()
    return release
  }, [draftReturnScope, returnCommitted, returnReady, returnScroll, returnUnavailable])

  const openPaperBrowse = useCallback((paperId: string, focusGroupId?: string | null, options?: {
    questionId?: string | null
    lecture?: boolean
    similar?: boolean
  }) => {
    navigate('paper-browse', {
      paperId, focusGroupId: focusGroupId || null, focusParagraphId: null, questionId: options?.questionId || null,
      version: null, reviewRevision: null, groupId: null, lecture: options?.lecture ? '1' : null,
      similar: options?.lecture && options.similar ? '1' : null,
    })
  }, [navigate])

  const openPaperSentence = useCallback((paperId: string, sentence: string) => {
    navigate('paper-browse', {
      paperId, sentence, focusGroupId: null, focusParagraphId: null, questionId: null,
      groupId: null, lecture: null, similar: null,
    })
  }, [navigate])
  /** 开过了就从地址里拿掉：刷新、返回不再自己弹出来。 */
  const clearLinkedSentence = useCallback(() => {
    const url = new URL(window.location.href)
    url.searchParams.delete('sentence')
    window.history.replaceState(window.history.state, '', url)
  }, [])

  const openPaperBrowseFromList = useCallback((paperId: string) => {
    listPaperIntent.current = paperBrowseOpenUrl({ paperId, version: null, reviewRevision: null })
    // 列表进整卷再后退，回到原来那一行（BUB-499 验收「后退回原位置」）：和 openDetail 一样把列表的位置记在
    // 列表那条 history 记录上，onListPopState 按它恢复。原来只靠浏览器自己恢复，手机上整卷页高、首页还没画好时
    // 被夹回 0（实测 200 → 0）。
    const { search, hash } = window.location
    const origin = readDraftReturnOrigin({ scope: draftReturnScope, search, hash, top: window.scrollY }, draftReturnScope)
    if (origin) {
      try {
        window.history.replaceState({ ...window.history.state, listReturnOrigin: origin }, '')
      } catch {
        // 记不下就照旧交给浏览器。
      }
    }
    const entryState = { ...window.history.state }
    delete entryState.listReturnOrigin
    navigate('paper-browse', {
      paperId, focusGroupId: null, focusParagraphId: null, questionId: null,
      version: null, reviewRevision: null, groupId: null, lecture: null, similar: null,
    }, { state: entryState })
  }, [navigate, draftReturnScope])
  const claimListPrefetch = useCallback<PaperBrowsePrefetch['claim']>((target, lease, signal) => {
    if (listPaperIntent.current !== paperBrowseOpenUrl(target)) return null
    listPaperIntent.current = null
    return paperPrefetch.claim(target, lease, signal)
  }, [paperPrefetch])
  const notePaperOpenFailure = useCallback<PaperBrowsePrefetch['noteFailure']>((lease, paperId, error) => {
    paperPrefetch.noteFailure(lease, paperId, error)
  }, [paperPrefetch])

  // Whole-paper navigation follows Screen admission, not analysis availability.
  const openPaperBrowseFromDetail = useCallback(
    (detail: QuestionGroupDetail) => {
      const paperId = detail.canonicalPaperId
      if (!paperId) return
      openPaperBrowse(paperId, detail.id)
    },
    [openPaperBrowse],
  )

  // flow-panel 刀 3: detail-page "看解析" SPA fast-path — same href parsing
  // as 看整卷 above, plus questionId, opened into 讲评态 (not 挑题态).
  const openPaperBrowseLectureFromDetail = useCallback(
    (detail: QuestionGroupDetail) => {
      const paperId = parsePaperIdFromHref(detail.paperSurfaceHref)
      if (!paperId) return
      const [, query = ''] = (detail.paperSurfaceHref || '').split('?')
      const params = new URLSearchParams(query)
      const groupId = params.get('groupId') || detail.id
      const questionId = params.get('questionId') || null
      openPaperBrowse(paperId, groupId, { questionId, lecture: true })
    },
    [openPaperBrowse],
  )

  // 课件台（BUB-474）：从题组详情、整卷页进来。
  const openDeck = useCallback((paperId: string, groupId: string) => {
    navigate('deck', {
      paperId, groupId, focusGroupId: null, focusParagraphId: null, questionId: null, version: null,
      reviewRevision: null, lecture: null, similar: null, draftPaperId: null,
    })
  }, [navigate])
  const openDeckFromDetail = useCallback((detail: QuestionGroupDetail) => {
    if (detail.canonicalPaperId) openDeck(detail.canonicalPaperId, detail.id)
  }, [openDeck])

  const paperBrowseOnBackToWorkbench = useCallback(() => {
    navigate(null, { paperId: null, focusGroupId: null, focusParagraphId: null, questionId: null, reviewRevision: null, lecture: null, similar: null, w: null, wordSense: null }, { replace: true })
  }, [navigate])

  const enterBrowse = useCallback(() => navigate('browse'), [navigate])
  const exitBrowse = useCallback(() => navigate(null, {}, { replace: true }), [navigate])

  // 「我的错题」曾借题本的地址（notebookId=mistakes）：main.tsx 启动时已换成 ?view=mistakes；
  // 浏览器后退回到旧记录时这里照样打开错题页。
  const legacyMistakes = route.view === 'listening-notebook' && route.notebookId === MISTAKES_NOTEBOOK_ID

  const openMistakes = useCallback((open?: { paperId: string; questionId: string }) => {
    navigate(MISTAKES_VIEW, {
      paperId: open?.paperId ?? null, questionId: open?.questionId ?? null, reviewRevision: null, lecture: null, similar: null,
      focusGroupId: null, focusParagraphId: null, draftPaperId: null, groupId: null, w: null, wordSense: null,
    })
  }, [navigate])

  const openMySpace = useCallback(() => {
    navigate('my-space', { draftPaperId: null, focusGroupId: null, groupId: null, spaceSection: null })
  }, [navigate])

  // 字帖列表（字帖二期）：首页字帖板和编辑器的返回都回这里。
  const openCopybookShelf = useCallback(() => {
    navigate('my-space', { draftPaperId: null, focusGroupId: null, groupId: null, spaceSection: 'copybooks' })
  }, [navigate])

  // PDF 文件柜降为个人空间的子页（第一期）：存完 PDF 的「查看个人空间」直接到这里。
  const openMySpaceFiles = useCallback(() => {
    navigate('my-space', { draftPaperId: null, focusGroupId: null, groupId: null, spaceSection: 'files' })
  }, [navigate])
  // 「⋯ 做成字帖」（字帖二期）：题组页、整卷页去字帖编辑器，带着来源；导题账号没有。
  const openCopybookFromSource = useCallback((paperId: string, groupId: string | null) => {
    navigate('copybook', {
      sourcePaper: paperId, sourceGroup: groupId, documentId: null,
      draftPaperId: null, focusGroupId: null, groupId: null, paperId: null, questionId: null,
      focusParagraphId: null, lecture: null, similar: null,
    })
  }, [navigate])
  // 站点要登录（AuthGate）；本地无账号的开放模式也让用，和编辑器本身一样。
  const canMakeCopybook = currentUser?.accountKind !== 'import_agent'

  // 顶栏返回键没有站内来处时退到个人空间：用 replace，不推新记录，免得和浏览器后退在两页之间打转。
  const returnToMySpace = useCallback(() => {
    navigate('my-space', {
      draftPaperId: null, focusGroupId: null, groupId: null, spaceSection: null,
      paperId: null, questionId: null, setId: null, mode: null, w: null, wordSense: null,
    }, { replace: true })
  }, [navigate])

  const openListeningNotebooks = useCallback(() => {
    navigate('my-space', {
      spaceSection: 'listening-notebooks', draftPaperId: null, focusGroupId: null, groupId: null,
      paperId: null, questionId: null, focusParagraphId: null, lecture: null, similar: null,
    })
  }, [navigate])

  const openVocabularyNotebook = useCallback((nextPaperId?: string | null, options: { replace?: boolean } = {}) => {
    navigate('vocabulary-notebook', {
      paperId: nextPaperId || null, draftPaperId: null, focusGroupId: null, groupId: null,
      questionId: null, lecture: null, similar: null, setId: null, mode: null,
    }, options)
  }, [navigate])

  const openWordReview = useCallback(() => {
    navigate('word-review', {
      paperId: null, draftPaperId: null, focusGroupId: null, groupId: null,
      questionId: null, lecture: null, similar: null, setId: null, mode: null,
    })
  }, [navigate])

  const openVocabularyReview = useCallback((setId?: string) => {
    navigate('vocabulary-review', {
      paperId: null, draftPaperId: null, focusGroupId: null, groupId: null,
      questionId: null, lecture: null, similar: null, setId: setId ?? null, mode: null,
      meaningRecallSetId: null,
    })
  }, [navigate])

  const openVocabularyDictationWorkbench = useCallback((programId: string, studentId: string, setId?: string) => {
    // 'today' 不是词组号：直接打开看词说义，查今天该查的词。
    const originSetId = (setId === 'today' ? null : setId) ?? new URLSearchParams(window.location.search).get('setId')
    navigate('vocabulary-dictation-workbench', {
      paperId: null, draftPaperId: null, focusGroupId: null, groupId: null,
      questionId: null, lecture: null, similar: null, setId: null, mode: null,
      programId,
      meaningRecallSetId: setId ?? null,
    }, {
      state: {
        ...window.history.state,
        vocabularyDictationStudent: { programId, studentId },
        vocabularyDictationOrigin: { programId, studentId, setId: originSetId },
      },
    })
  }, [navigate])

  const changeVocabularyDictationProgram = useCallback((programId: string, studentId: string, requestedSetId?: string) => {
    navigate('vocabulary-dictation-workbench', { programId, meaningRecallSetId: requestedSetId ?? null }, {
      replace: true,
      state: { ...window.history.state, vocabularyDictationStudent: { programId, studentId } },
    })
  }, [navigate])

  const vocabularyDictationOnBackToReview = useCallback((programId: string, studentId: string) => {
    const origin = window.history.state?.vocabularyDictationOrigin
    const legacySetId = window.history.state?.vocabularyDictationReturnSetId
    const setId = origin
      ? origin.programId === programId && origin.studentId === studentId ? origin.setId : null
      : programId === DEFAULT_VOCABULARY_PROGRAM_ID && typeof legacySetId === 'string' ? legacySetId : null
    if (studentId) window.localStorage.setItem(vocabularyReviewStudentStorageKey(programId), studentId)
    navigate('vocabulary-review', { programId, setId: setId ?? null, meaningRecallSetId: null }, { replace: true })
  }, [navigate])

  const clearMeaningRecallSet = useCallback((programId: string, studentId: string, setId: string) => {
    navigate('vocabulary-dictation-workbench', { programId, meaningRecallSetId: null }, {
      replace: true,
      state: {
        ...window.history.state,
        vocabularyDictationStudent: { programId, studentId },
        vocabularyDictationOrigin: { programId, studentId, setId },
      },
    })
  }, [navigate])

  const openVocabularyPractice = useCallback((setId: string) => {
    navigate('vocabulary-review', { setId, mode: null }, { replace: true })
    navigate('vocabulary-practice', { setId, mode: 'match' }, {
      state: { ...window.history.state, vocabularyPracticeSetId: setId },
    })
  }, [navigate])

  const vocabularyPracticeOnBackToSet = useCallback((setId: string) => {
    if (window.history.state?.vocabularyPracticeSetId === setId) {
      window.history.back()
      return
    }
    navigate('vocabulary-review', { setId, mode: null }, { replace: true })
  }, [navigate])

  const vocabularyReviewOnBackToWorkbench = useCallback(() => {
    navigate(null, { setId: null, mode: null }, { replace: true })
  }, [navigate])

  const mySpaceOnBackToWorkbench = useCallback(() => {
    navigate(null, {}, { replace: true })
    void refreshQuestionGroups(undefined, 'verify')
  }, [navigate, refreshQuestionGroups])

  const toggleAdminRoute = useCallback(() => {
    if (!isOwnerView) return
    if (adminRouteActive) {
      navigate(returnToBrowse.current ? 'browse' : null, {}, { replace: true })
    } else {
      returnToBrowse.current = browseRouteActive
      navigate('admin')
    }
  }, [isOwnerView, adminRouteActive, browseRouteActive, navigate])

  const handleLogout = useCallback(() => {
    if (draftSessionRef.current) draftSessionRef.current.active = false
    void finishCopybookSaves().then(logout).then(() => signOutCopybooks()).finally(() => {
      // 搜索词在地址里（f.q）：共用电脑时别留给下一个登录的人。
      try { window.history.replaceState(window.history.state, '', appRouteUrl(parseAppRoute().view, { 'f.q': null })) } catch { /* 改不了地址也照常重载 */ }
      window.location.reload()
    })
  }, [])

  // Shared shell navigation for the unified AppTopbar (ui-shell-unify).
  // 管理 stays home-only: it is a mode toggle wired to the home shell's
  // adminRouteActive state, not cross-view navigation.
  // 獭獭词典从顶栏进（BUB-332）：干净的地址，不带上一页的卷、题组参数。
  const openDictionary = () => {
    navigate('word', clearedRouteParams())
  }
  // 试卷审核（BUB-332）：只有管理账号（Owner）顶栏上有这一项；审核页在 main.tsx 单独启动，整页跳过去。
  const canOpenOpsReview = currentUser?.role === 'owner' && currentUser.accountKind !== 'import_agent'
  const openOpsReview = () => window.location.assign('/?view=ops-review')
  const shellNav: AppTopbarNav = {
    user: currentUser,
    onLogout: handleLogout,
    onGoHome: goHome,
    onOpenMySpace: openMySpace,
    onReturnToMySpace: returnToMySpace,
    onOpenDictionary: openDictionary,
    onOpenOpsReview: canOpenOpsReview ? openOpsReview : undefined,
  }

  // 新页的壳（PageShell，BUB-499）：顶栏和页面自己画的同一套属性，正文栏空着、带读屏的一句。
  // 用在两处：冷启动时按需加载的那一段（边界的 fallback），换页的过渡等过 300ms 还没好时。
  function renderPageShell(target: AppRoute): ReactNode {
    const key = routePageKey(target)
    if (key.startsWith('paper-browse:')) {
      return <PageShellPlaceholder root="paper-browse-page" className="paper-browse-skeleton-shell" label="正在打开整卷"
        topbar={<AppTopbar {...shellNav} pageTitle="整卷预览" onBack={paperBrowseOnBackToWorkbench} pageWidth={PAPER_PAGE_TOPBAR} />} />
    }
    if (key.startsWith('draft-paper:')) {
      return <PageShellPlaceholder root={null} className="draft-workbench-shell" label="正在打开草稿卷"
        topbar={<AppTopbar {...shellNav} pageTitle="草稿卷" onBack={draftPaperOnBackToWorkbench} pageWidth={PAPER_PAGE_TOPBAR}
          backLabel={backLabel(originName(readDraftReturnOrigin(window.history.state?.draftReturnOrigin, draftReturnScope)?.search ?? ''))} />} />
    }
    const sub = (props: Partial<AppTopbarProps>, label: string, width: 'standard' | 'wide' = 'wide') => (
      <PageShellPlaceholder width={width} label={label}
        topbar={<AppTopbar {...shellNav} onBack={mySpaceOnBackToWorkbench} {...props} pageWidth={width} />} />
    )
    const notebookNav = notebookUserId ? 'listening-notebooks' : 'my-space'
    switch (key.split(':')[0]) {
      case 'my-space':
        return sub({ currentNav: key === 'my-space:section'
          ? (notebookUserId && target.spaceSection === 'listening-notebooks' ? 'listening-notebooks' : 'my-space-section') : 'my-space',
        ...(key === 'my-space:section' && { onOpenMySpace: openMySpace }) }, '正在打开个人空间')
      case 'mistakes': return sub({ currentNav: notebookNav, pageTitle: '我的错题' }, '正在打开我的错题')
      case 'listening-notebook': return sub({ currentNav: notebookNav, pageTitle: '听力题本', onBack: enterBrowse }, '正在打开听力题本')
      case 'vocabulary-notebook': return target.paperId
        ? <PageShellPlaceholder root="notebook-page" label="正在打开生词本"
          topbar={<AppTopbar {...shellNav} currentNav="vocabulary-notebook" pageTitle="生词本" onBack={paperBrowseOnBackToWorkbench} pageWidth={PAPER_PAGE_TOPBAR} />} />
        : sub({ currentNav: 'vocabulary-notebook', pageTitle: '生词本', onBack: paperBrowseOnBackToWorkbench }, '正在打开生词本', 'standard')
      case 'vocabulary-review': return sub({ currentNav: 'vocabulary-review', pageTitle: '过生词', onBack: vocabularyReviewOnBackToWorkbench }, '正在打开过生词', 'standard')
      case 'vocabulary-dictation-workbench': return sub({ currentNav: 'vocabulary-review', pageTitle: '单词复习', backLabel: '返回过生词' }, '正在打开单词复习')
      case 'vocabulary-practice': return sub({ currentNav: 'vocabulary-review', pageTitle: '趣味练习' }, '正在准备卡片')
      case 'paper-vocabulary': return sub({ pageTitle: '本卷词汇' }, '正在整理本卷词汇', 'standard')
      default: return sub({ pageTitle: undefined }, '正在打开')
    }
  }

  // 所有页面都挂在同一个 Suspense 边界下（PageShellBoundary）：每个分支返回的根都是它，React 认作同一个边界，
  // 换页的过渡更新里它一直显示着内容，按需加载不会退回 fallback（React startTransition 的规矩）。
  const pageFallback = renderPageShell(route)
  // 过渡在等、过了 300ms 还没好：先换成新页的壳（顶栏在、正文栏空着），新页的代码到了再换真页。
  if (pageShellTarget && routeBlock(routePageKey(pageShellTarget)) !== routeBlock(routePageKey(route))) {
    return <PageShellBoundary fallback={pageFallback}>{renderPageShell(pageShellTarget)}</PageShellBoundary>
  }

  if (view === 'draft-paper') {
    return (
      <PageShellBoundary fallback={pageFallback}>
        <DraftPaperWorkbench
          draftPaperId={route.draftPaperId}
          focusGroupId={route.focusGroupId}
          onBackToWorkbench={draftPaperOnBackToWorkbench}
          onOpenSavedPdfs={openMySpaceFiles}
          backLabel={backLabel(originName(readDraftReturnOrigin(window.history.state?.draftReturnOrigin, draftReturnScope)?.search ?? ''))}
          onDraftChanged={onDraftChanged}
          runDraftWrite={queueDraftWrite}
          waitForDraftWrites={waitForDraftWrites}
          shellNav={shellNav}
          questionGroupById={questionGroupById}
        />
      </PageShellBoundary>
    )
  }

  // 字帖编辑器（1 期 A）：从个人空间字帖板 / 字帖列表进来，返回回字帖列表（二期）。
  if (view === 'copybook') {
    return (
      <Suspense fallback={routeFallback}>
        <CopybookEditorPage
          documentId={route.documentId}
          sourcePreset={route.copybookSourcePaper ? { paperId: route.copybookSourcePaper, groupId: route.copybookSourceGroup } : null}
          onSourcePresetUsed={() => navigate('copybook', { sourcePaper: null, sourceGroup: null }, { replace: true })}
          shellNav={shellNav}
          onBack={openCopybookShelf}
          onDocumentCreated={documentId => navigate('copybook', { documentId, sourcePaper: null, sourceGroup: null }, { replace: true })}
        />
      </Suspense>
    )
  }

  if (view === 'vocabulary-notebook') {
    return (
      <PageShellBoundary fallback={pageFallback}>
        <VocabularyNotebookPage
          paperId={route.paperId}
          shellNav={{ ...shellNav, currentNav: 'vocabulary-notebook' }}
          onBack={paperBrowseOnBackToWorkbench}
          onOpenPaper={(nextPaperId) => openVocabularyNotebook(nextPaperId)}
          // 直接打开某卷词表（没有站内来处）时回列表用 replace，免得列表页的返回键又退回这张卷、来回打转。
          onOpenList={() => openVocabularyNotebook(null, { replace: !readBackOrigin() })}
          onOpenWordReview={openWordReview}
        />
        <BackToTop />
      </PageShellBoundary>
    )
  }

  if (view === 'word-review') {
    return (
      <PageShellBoundary fallback={pageFallback}>
        <WordReviewPage
          onBack={() => openVocabularyNotebook(null)}
          onOpenOrigin={(paperId, groupId) => openPaperBrowse(paperId, groupId)}
        />
      </PageShellBoundary>
    )
  }

  if (view === 'vocabulary-review' && markSheetId) {
    return (
      <PageShellBoundary fallback={pageFallback}>
        <VocabularyMarkSheetPage sheetId={markSheetId} onExit={() => navigate('vocabulary-review', { setId: null }, { replace: true })} shellNav={{ ...shellNav, currentNav: 'vocabulary-review' }} />
      </PageShellBoundary>
    )
  }

  if (view === 'vocabulary-review') {
    return (
      <PageShellBoundary fallback={pageFallback}>
        <VocabularyReviewPage
          onBackToWorkbench={vocabularyReviewOnBackToWorkbench}
          onOpenVocabularyPractice={openVocabularyPractice}
          onOpenVocabularyDictationWorkbench={openVocabularyDictationWorkbench}
          onVocabularySetRouteChange={(setId) => setRoute((current) => ({ ...current, setId }))}
          requestedSetId={route.setId}
          shellNav={{ ...shellNav, currentNav: 'vocabulary-review' }}
        />
      </PageShellBoundary>
    )
  }

  if (view === 'vocabulary-dictation-workbench') {
    const programId = route.programId || DEFAULT_VOCABULARY_PROGRAM_ID
    const student = window.history.state?.vocabularyDictationStudent
    return (
      <PageShellBoundary fallback={pageFallback}>
        <VocabularyDictationWorkbench
          key={programId}
          programId={programId}
          requestedStudentId={student?.programId === programId ? student.studentId : null}
          onProgramChange={changeVocabularyDictationProgram}
          onBackToVocabulary={vocabularyDictationOnBackToReview}
          requestedSetId={route.meaningRecallSetId}
          onRequestedSetOpened={clearMeaningRecallSet}
          shellNav={{ ...shellNav, currentNav: 'vocabulary-review' }}
        />
      </PageShellBoundary>
    )
  }

  if (view === 'vocabulary-practice') {
    return (
      <PageShellBoundary fallback={pageFallback}>
        <VocabularyPracticePage
          key={route.setId ?? 'missing-set'}
          setId={route.setId ?? ''}
          onBackToSet={() => vocabularyPracticeOnBackToSet(route.setId ?? '')}
          shellNav={{ ...shellNav, currentNav: 'vocabulary-review' }}
        />
      </PageShellBoundary>
    )
  }

  // 字帖列表（字帖二期）：个人空间「我的东西」字帖板点进来；打开、改名、复制、删除。
  if (view === 'my-space' && route.spaceSection === 'copybooks') {
    return (
      <Suspense fallback={routeFallback}>
        <CopybookShelfPage
          shellNav={{ ...shellNav, currentNav: 'my-space-section' }}
          onBack={mySpaceOnBackToWorkbench}
          onOpenHome={openMySpace}
          onOpenCopybook={documentId => navigate('copybook', { documentId })}
          onNewCopybook={() => navigate('copybook', { documentId: null })}
        />
      </Suspense>
    )
  }

  if (view === 'my-space' && route.spaceSection === 'drafts') {
    return (
      <PageShellBoundary fallback={pageFallback}>
        <DraftShelfPage
          shellNav={{ ...shellNav, currentNav: 'my-space-section' }}
          onBack={mySpaceOnBackToWorkbench}
          onOpenHome={openMySpace}
          onOpenDraft={(draftPaperId) => openDraftPaperWorkbench(draftPaperId)}
          onFindQuestions={mySpaceOnBackToWorkbench}
          onCurrentDraftChanged={() => onDraftChanged()}
        />
      </PageShellBoundary>
    )
  }

  // 小海湾整页（人文关怀 K1）：画（K2）+ 按日期的清单。Owner 2026-12-22：第一版先只给他看；别人直接打开这个地址时出个人空间首页。
  if (view === 'my-space' && route.spaceSection === 'cove' && isOwnerView) {
    return (
      <Suspense fallback={routeFallback}>
        <CovePage
          shellNav={{ ...shellNav, currentNav: 'my-space-section' }}
          onBack={mySpaceOnBackToWorkbench}
          onOpenHome={openMySpace}
          onOpenPaper={(paperId, groupId) => openPaperBrowse(paperId, groupId)}
        />
      </Suspense>
    )
  }

  // 个人空间首页（第一期）：没有分区时是三层首页；PDF 文件柜（files）和听力题本（listening-notebooks）是它下面的子页。
  if (view === 'my-space' && (!route.spaceSection || route.spaceSection === 'cove')) {
    return (
      <PageShellBoundary fallback={pageFallback}>
        <MySpaceHome
          key={currentUser?.id ?? 'local'}
          userId={currentUser?.id ?? 'local'}
          shellNav={{ ...shellNav, currentNav: 'my-space' }}
          onBackToWorkbench={mySpaceOnBackToWorkbench}
          onReturnContentReady={returnView === 'my-space' ? setDestinationReturnState : undefined}
          nav={{
            onOpenNotebooks: notebookUserId ? openListeningNotebooks : undefined,
            onOpenNotebook: notebookUserId ? notebookId => navigate('listening-notebook', {
              notebookId, paperId: null, reviewRevision: null, lecture: null, similar: null, focusGroupId: null,
              focusParagraphId: null, questionId: null, draftPaperId: null, groupId: null, w: null, wordSense: null,
            }) : undefined,
            onOpenMistakes: notebookUserId ? seed => openMistakes(seed) : undefined,
            onOpenListeningToday: notebookUserId ? () => navigate('listening-today', {
              notebookId: null, paperId: null, reviewRevision: null, lecture: null, similar: null, focusGroupId: null,
              focusParagraphId: null, questionId: null, draftPaperId: null, groupId: null, w: null, wordSense: null,
            }) : undefined,
            onOpenVocabularyNotebook: paperId => openVocabularyNotebook(paperId ?? null),
            onOpenVocabularyReview: openVocabularyReview,
            onOpenWordReview: openWordReview,
            onFindQuestions: mySpaceOnBackToWorkbench,
            onOpenDrafts: () => navigate('my-space', { spaceSection: 'drafts' }),
            onOpenDraft: draftPaperId => openDraftPaperWorkbench(draftPaperId),
            onOpenSentence: openPaperSentence,
            onOpenPaperGroup: openPaperBrowse,
            onOpenPdfs: openMySpaceFiles,
            // 小海湾：K2 画面挂上之前只给 owner 看（规划线程 12-10）。
            onOpenCove: isOwnerView ? () => navigate('my-space', { spaceSection: 'cove' }) : undefined,
            onOpenCopybooks: openCopybookShelf,
            onOpenCopybook: documentId => navigate('copybook', { documentId }),
          }}
        />
      </PageShellBoundary>
    )
  }

  if (view === 'my-space') {
    const listeningActive = Boolean(notebookUserId && route.spaceSection === 'listening-notebooks')
    return (
      <PageShellBoundary fallback={pageFallback}>
        <MySpacePage
          onBackToWorkbench={mySpaceOnBackToWorkbench}
          onReturnContentReady={returnView === 'my-space' ? setDestinationReturnState : undefined}
          onOpenDraft={(draftPaperId) => openDraftPaperWorkbench(draftPaperId)}
          shellNav={{
            ...shellNav,
            // PDF 文件柜、草稿卷列表和听力题本是个人空间首页的子页：顶栏「个人空间」点亮（在这一区里）并回首页。
            onOpenMySpace: openMySpace,
            currentNav: listeningActive ? 'listening-notebooks' : 'my-space-section',
          }}
          notebookUser={notebookUserId}
          showNotebooks={route.spaceSection === 'listening-notebooks'}
          onOpenHome={openMySpace}
          onOpenNotebook={notebookId => notebookId === MISTAKES_NOTEBOOK_ID ? openMistakes() : navigate('listening-notebook', {
            notebookId, paperId: null, reviewRevision: null, lecture: null, similar: null, focusGroupId: null,
            focusParagraphId: null, questionId: null, draftPaperId: null, groupId: null, w: null, wordSense: null,
          })}
        />
        <BackToTop />
      </PageShellBoundary>
    )
  }

  if (view === MISTAKES_VIEW || legacyMistakes) {
    return (
      <PageShellBoundary fallback={pageFallback}>
        <MistakesPage
          key={notebookUserId}
          userId={notebookUserId}
          onReturnContentReady={returnView === MISTAKES_VIEW || (legacyMistakes && returnView === 'listening-notebook') ? setDestinationReturnState : undefined}
          shellNav={{ ...shellNav, currentNav: notebookUserId ? 'listening-notebooks' : 'my-space' }}
          onBack={() => navigate('my-space', { spaceSection: 'listening-notebooks', paperId: null, questionId: null }, { replace: true })}
          openFirst={route.paperId && route.questionId ? { paperId: route.paperId, questionId: route.questionId } : undefined}
        />
        <BackToTop />
      </PageShellBoundary>
    )
  }

  if (view === 'listening-today' || view === 'listening-replay') {
    const listeningShell = { ...shellNav, currentNav: notebookUserId ? 'listening-notebooks' as const : 'my-space' as const }
    const backToNotebooks = () => navigate('my-space', { spaceSection: 'listening-notebooks' }, { replace: true })
    return (
      <Suspense fallback={routeFallback}>
        {view === 'listening-today'
          ? <ListeningTodayPage key={notebookUserId} userId={notebookUserId} shellNav={listeningShell} onBack={backToNotebooks} onBrowse={enterBrowse} />
          : <ListeningReplayPage key={JSON.stringify([notebookUserId, route.notebookId])} userId={notebookUserId}
            notebookId={route.notebookId ?? null} shellNav={listeningShell} onBack={backToNotebooks} onBrowse={enterBrowse} />}
      </Suspense>
    )
  }

  if (view === 'listening-notebook') {
    return (
      <PageShellBoundary fallback={pageFallback}>
        <ListeningNotebookPage
          key={JSON.stringify([notebookUserId, route.notebookId])}
          userId={notebookUserId} notebookId={route.notebookId ?? ''}
          onReturnContentReady={returnView === 'listening-notebook' ? setDestinationReturnState : undefined}
          shellNav={{ ...shellNav, currentNav: notebookUserId ? 'listening-notebooks' : 'my-space' }}
          onBack={() => navigate('my-space', { spaceSection: 'listening-notebooks' }, { replace: true })}
          onBrowse={enterBrowse}
        />
        <BackToTop />
      </PageShellBoundary>
    )
  }

  if (view === 'paper-vocabulary' && route.paperId) {
    const paperId = route.paperId
    return (
      <PageShellBoundary fallback={pageFallback}>
        <PaperVocabularyPage
          paperId={paperId}
          version={route.paperVersion}
          shellNav={shellNav}
          onBack={() => navigate('paper-browse', { paperId, version: route.paperVersion })}
          onOpenDictation={(words) => navigate('vocabulary-review', {
            paperId: null, setId: null, meaningRecallSetId: null, programId: PAPER_VOCABULARY_DICTATION_PROGRAM_ID,
          }, { state: { vocabularyDirectInput: words.join('，') } })}
        />
        <BackToTop />
      </PageShellBoundary>
    )
  }

  if (view === 'word') {
    const source = appRouteUrl('paper-browse', { w: null, wordSense: null })
    const wordSearch = window.history.state?.wordSearch
    return (
      <PageShellBoundary fallback={pageFallback}>
      <div className="app-shell">
        <AppTopbar {...shellNav} currentNav="dictionary" variant="sub" pageTitle="獭獭词典" onBack={paperBrowseOnBackToWorkbench} pageWidth="standard" />
        <main {...pageColumnProps('standard', 'otter-page')}>
          {/* 每页一个 h1（BUB-332）：查到词条时词条名是 h1，还没查时给读屏一个页名。 */}
          {!route.word && <h1 className="visually-hidden">獭獭词典</h1>}
          <DictionarySearch onFound={(result, startedAt) => {
            setWordLookupStart({ entryId: result.entryId, startedAt })
            navigate('word', {
              w: result.entryId, wordSense: null,
              ...(route.paperId && { version: route.paperVersion, reviewRevision: route.reviewRevision }),
            }, { state: { wordSearch: result } })
          }} idle={!route.word && <RowList className="otter-home-list">
            <Row padding="home" className="otter-home-row" action={{
              kind: 'link', label: '真题词频看板',
              href: appRouteUrl('word-frequency', { w: null, wordSense: null }).search,
              onNavigate: () => navigate('word-frequency', { w: null, wordSense: null }),
            }}>
              <span>真题词频看板</span>
              <RowChevron />
            </Row>
          </RowList>} />
          {route.word && <Surface variant="board" padding="md">
            <DictionaryEntry key={route.word} density="full" word={route.word}
              pendingSince={wordLookupStart?.entryId === route.word ? wordLookupStart.startedAt : undefined}
              alternatives={wordSearch?.entryId === route.word ? wordSearch.alternatives : undefined}
              surface={wordSearch?.entryId === route.word ? wordSearch.surface : undefined}
              senseId={route.paperId ? route.wordSense : undefined}
              returnHref={route.paperId ? `${source.pathname}${source.search}` : undefined}
              occurrences={entry => (
                <DraftAddContext.Provider value={draftAddActions}>
                  <EntryOccurrences entry={entry} groupById={questionGroupById} />
                </DraftAddContext.Provider>
              )} />
          </Surface>}
        </main>
      </div>
      </PageShellBoundary>
    )
  }

  if (view === 'grammar-points') {
    return (
      <Suspense fallback={routeFallback}>
        <GrammarPointsPage
          shellNav={shellNav}
          nodeId={route.grammarNode}
          legacyFacet={route.grammarFacet}
          legacyRoute={route.grammarRoute}
          onNavigate={(node, replace) => navigate('grammar-points', { node, facet: null, route: null }, { replace })}
          onBack={paperBrowseOnBackToWorkbench}
          onDraftChanged={() => onDraftChanged()}
          onOpenDraft={draftPaperId => openDraftPaperWorkbench(draftPaperId)}
        />
        <BackToTop />
      </Suspense>
    )
  }

  if (view === 'textbook') {
    return (
      <div className="app-shell">
        <AppTopbar {...shellNav} variant="sub" pageTitle="教材单元" onBack={paperBrowseOnBackToWorkbench} pageWidth="standard" />
        <main {...pageColumnProps('standard')}>
          <Suspense fallback={routeFallback}>
            <TextbookUnitsPage unitKey={route.unit} onDraftChanged={() => onDraftChanged()}
              onOpenDraft={draftPaperId => openDraftPaperWorkbench(draftPaperId)} onNavigate={unitKey => {
              navigate('textbook', { unit: unitKey, part: null })
              window.scrollTo(0, 0)
            }} />
          </Suspense>
        </main>
        <BackToTop />
      </div>
    )
  }

  if (view === 'word-frequency') {
    return (
      <PageShellBoundary fallback={pageFallback}>
      <div className="app-shell">
        <AppTopbar {...shellNav} currentNav="dictionary" variant="sub" pageTitle="真题词频" onBack={paperBrowseOnBackToWorkbench} pageWidth="standard" />
        <main {...pageColumnProps('standard')}>
          <WordFrequencyBoard onOpenWord={entryId => navigate('word', {
            w: entryId, wordSense: null, sort: null, level: null, type: null, q: null,
          })} />
        </main>
      </div>
        <BackToTop />
      </PageShellBoundary>
    )
  }

  if (view === 'deck' && route.paperId && route.groupId) {
    const paperId = route.paperId
    const groupId = route.groupId
    const backToGroup = () => openPaperBrowse(paperId, groupId)
    // 课件台一期只对 staff 开（规格第 1 节）：别的账号直接开地址只看到「暂不可用」，不下载课件台代码。
    if (!isOwnerView) {
      return (
        <div className="app-shell">
          <AppTopbar {...shellNav} variant="sub" pageTitle="做课件" onBack={backToGroup} backLabel="返回这组题" pageWidth="standard" />
          <main {...pageColumnProps('standard')}>
            <h1 className="visually-hidden">做课件</h1>
            <EmptyState scene="gone" action={{ label: '回到这组题', onClick: backToGroup, tone: 'strong' }}>暂不可用</EmptyState>
          </main>
        </div>
      )
    }
    return (
      <Suspense fallback={routeFallback}>
        <DeckPage key={`${paperId}\u0000${groupId}`} paperId={paperId} groupId={groupId} shellNav={shellNav} onBack={backToGroup} />
      </Suspense>
    )
  }

  if (view === 'paper-browse' && route.paperId) {
    // BUB-325 trial only: ?sheet=paperId~groupId,paperId~groupId draws those groups on one sheet.
    const sheetParams = new URLSearchParams(window.location.search)
    const sheetItems = readPaperSheetItems(sheetParams)
    const sheet = sheetItems ? { title: '混编草稿（试验）', items: sheetItems } : undefined
    // A malformed sheet address is an invalid target, not the whole source paper.
    const invalidSheet = sheetParams.has('sheet') && !sheetItems
    return (
      <PageShellBoundary fallback={pageFallback}>
      <DraftAddContext.Provider value={draftAddActions}>
      <WholePaperDraftProvider actions={draftAddPaperActions}>
      {/* 代码块还没到时：页面壳的 fallback 画整卷的顶栏和首屏容器（PageShell，BUB-499），300ms 门槛内只有读屏那一句（BUB-332）。 */}
      <PaperBrowsePage
        paperId={route.paperId}
        onMakeCopybook={canMakeCopybook && !route.reviewRevision ? paperId => openCopybookFromSource(paperId, null) : undefined}
        sheet={sheet}
        version={route.paperVersion}
        invalidTarget={!route.paperBrowseTarget || invalidSheet}
        draftReadClock={draftReadClock}
        claimListPrefetch={claimListPrefetch}
        notePaperOpenFailure={notePaperOpenFailure}
        onOpenData={receivePaperOpen}
        onSimilarCards={receiveSimilarCards}
        reviewRevision={route.reviewRevision}
        focusGroupId={route.focusGroupId}
        suppressInitialFocusScroll={returnScroll !== null && returnView === 'paper-browse'}
        onReturnContentReady={returnScroll && returnView === 'paper-browse' ? setDestinationReturnState : undefined}
        focusParagraphId={route.focusParagraphId}
        questionId={route.questionId}
        lecture={route.lecture}
        similar={route.similar}
        linkedSentence={route.sentence}
        onLinkedSentenceOpen={clearLinkedSentence}
        questionGroupById={paperGroupById}
        onAddGroupsToBasket={addGroupsToBasket}
        currentDraftPaperId={currentDraftPaperId}
        currentDraftGroupCount={currentDraftGroupCount}
        onOpenDraftPaperWorkbench={(draftPaperId) => openDraftPaperWorkbench(draftPaperId)}
        onOpenMistake={notebookUserId ? (paperId, questionId) => openMistakes({ paperId, questionId }) : undefined}
        onOpenDeck={isOwnerView ? openDeck : undefined}
        onBackToWorkbench={paperBrowseOnBackToWorkbench}
        shellNav={shellNav}
      />
      </WholePaperDraftProvider>
      </DraftAddContext.Provider>
      </PageShellBoundary>
    )
  }

  return (
    <PageShellBoundary fallback={pageFallback}>
    <DraftAddContext.Provider value={draftAddActions}>
    <WholePaperDraftProvider actions={draftAddPaperActions}>
    <div className="app-shell home-mode-ai">
      <AppTopbar
        variant="home"
        user={currentUser}
        onLogout={handleLogout}
        onGoHome={atHome ? undefined : goHome}
        onOpenMySpace={openMySpace}
        onOpenDictionary={shellNav.onOpenDictionary}
        onOpenOpsReview={shellNav.onOpenOpsReview}
        showAdmin={isOwnerView}
        adminActive={adminRouteActive}
        onToggleAdmin={toggleAdminRoute}
        hideBrand={false}
        // 题组详情走宽档（左纸右栏，2026-12-07 改版），顶栏跟正文栏同宽同左边线。
        pageWidth={viewMode === 'detail' ? 'wide' : 'standard'}
        // 顶栏全站一个高度（Owner 2026-11-16 定）：找题台原来导航用大号 36、顶栏 64，现在和别的页一样用默认小号、顶栏 48。
      />

      {adminRouteActive && <Suspense fallback={routeFallback}><AdminWorkbench /></Suspense>}

      {!adminRouteActive && (
      <main className="workbench" aria-label="獭石">
        <section {...pageColumnProps(viewMode === 'detail' ? 'wide' : 'standard', 'library-panel')} aria-label="题库">
          {missingPage && viewMode === 'list' && (
            <Notice kind="info" className="app-missing-page" action={{ label: '知道了', onClick: () => setMissingPage(false) }}>
              这个页面不存在，已回到首页
            </Notice>
          )}
          <div className="library-header">
            <div>
              <p className="eyebrow">Question Groups</p>
              <h2>
                {viewMode === 'detail' ? '题组详情' : '题组列表'}
              </h2>
            </div>
            <div className="library-header-actions">
              <div className="filter-bar-summary">
                <QuestionGroup size={16} />
                <strong>{questionGroups.length}</strong>
                <span>个题组</span>
              </div>
            </div>
          </div>

          {viewMode === 'list' ? (
              <ConciergeDesk
                key={deskVisit}
                retrieval={conciergeDesk.retrieval}
                actions={conciergeDesk.actions}
                onOpenDetail={(group) => openDetail(group.id)}
                onOpenPaperBrowse={openPaperBrowseFromList}
                onPaperBrowseIntent={handlePaperListIntent}
                questionGroups={questionGroups}
                dataStatus={dataStatus}
                dataError={dataError}
                onRetryData={retryQuestionGroups}
                browseActive={browseRouteActive}
                onEnterBrowse={enterBrowse}
                onOpenTextbook={isOwnerView ? () => navigate('textbook', { unit: null }) : undefined}
                onExitBrowse={exitBrowse}
                recentlyOpened={recentlyOpened}
                currentDraftPaperId={currentDraftPaperId}
                currentDraftGroupCount={currentDraftGroupCount ?? undefined}
                onOpenDraftPaper={(draftPaperId) => openDraftPaperWorkbench(draftPaperId)}
              />
          ) : viewMode === 'detail' ? (
            <>
            {/* 每页一个 h1，给读屏和标题导航用；详情页的看得见的标题是题组名（h3），这里只给读屏。 */}
            <h1 className="visually-hidden">题组详情</h1>
            <Suspense fallback={<DetailOpeningFallback onBack={backToList} />}>
            <QuestionGroupDetailView
              isOwnerView={isOwnerView}
              onMakeCopybook={canMakeCopybook ? openCopybookFromSource : undefined}
              detail={{ selectedDetail: selectedDetailForView, detailStatus, detailError,
                retryDetail: () => { if (detailError) void loadDetail(detailError.groupId) } }}
              readingParse={{ result: readingParseResult }}
              onBack={backToList}
              onEdit={openEditEntry}
              onDelete={handleDeleteQuestionGroup}
              onOpenPaperBrowse={openPaperBrowseFromDetail}
              onOpenPaperBrowseLecture={openPaperBrowseLectureFromDetail}
              onOpenDeck={isOwnerView ? openDeckFromDetail : undefined}
              questionGroupById={detailGroupById}
              captureSimilarDraftRead={readSimilarDraft}
              onSimilarCards={receiveDetailSimilarCards}
              onOpenSimilarDetail={openSimilarDetail}
            />
            </Suspense>
            </>
          ) : null}
        </section>
      </main>
      )}

      {!adminRouteActive && viewMode === 'list' && <BackToTop />}

      {!adminRouteActive && (
      // 草稿丸（清单 chip-03 / chip-04）：点了是去草稿卷，是按钮，所以用共用 Button（墨字 strong）；
      // 浮在右下、白底、e2 这几样浮件的样子在 components/basketChip.css .eqb-button.basket-chip；圆角随 Button 用 8px（构件收尾 2026-11-15：动作键不用胶囊）。
      // 首页（找题台，下面是 ConciergeDesk）用大号 36，别的页小号 28，和原来一样高。
      // 读屏名以看得见的字开头（Owner 2026-11-14 第 3 条），冒号后补上点了会怎样。
      <Button
        tone="strong"
        size={viewMode === 'list' ? 'lg' : 'sm'}
        className="basket-chip"
        onClick={() => openDraftPaperWorkbench(currentDraftPaperId)}
        aria-label={draftCountKnown ? `草稿卷（${currentDraftGroupCount} 组）：打开草稿卷` : '草稿卷：打开草稿卷'}
        disabled={!currentDraftPaperId || !currentDraftGroupCount}
        icon={
          <>
            <BoardList size={16} />
            {currentDraftGroupCount !== null && currentDraftGroupCount > 0 && (
              // key 随组数变：每加一组就重挂一次，小圆点跳一下，告诉老师"落袋了"。
              <span key={currentDraftGroupCount} className="basket-chip-dot" aria-hidden="true" />
            )}
          </>
        }
      >
        {draftCountKnown ? `草稿卷（${currentDraftGroupCount} 组）` : '草稿卷'}
      </Button>
      )}

      <Dialog
        tone="alert"
        open={deleteGroupOpen}
        onClose={() => setDeleteGroupOpen(false)}
        busy={deleteGroupBusy}
        className="question-group-delete-dialog"
        title={`删除「${deleteGroupTarget?.title ?? ''}」？`}
        description="题组会从题库和草稿卷里移除，不可恢复。"
        // 删掉以后回到找题台：落到它的搜索框（换前 window.confirm 时实测也落在这里，是那一页第一个能操作的东西）；
        // 搜索框不在（或禁用）时落到「题库取题流」那一块。取消、Esc 回到「更多操作」（默认）。
        returnFocus={() => {
          if (!deletedGroupRef.current) return null
          const search = document.querySelector<HTMLInputElement>('.concierge-desk .concierge-intent-input')
          return search && !search.disabled ? search : programmaticFocusTarget(document.querySelector<HTMLElement>('.concierge-desk'))
        }}
        cancel={{ label: '取消' }}
        confirm={{
          // 删的时候键上的字不换（宽度不变），过了 300ms 门槛字隐去、所以点放在正中（Button busy，DESIGN.md §5 Waiting）。
          label: '删除题组',
          busy: deleteGroupBusy,
          className: 'question-group-delete-confirm',
          onClick: () => void confirmDeleteQuestionGroup(),
        }}
      >
        {/* 原来删不掉时弹 window.alert「删除失败：…」，现在写在框里（共用 Notice，出错读屏马上念），字照原来。 */}
        {deleteGroupError ? <Notice kind="error" detail={deleteGroupError}>删除失败</Notice> : null}
      </Dialog>

      {isEntryOpen && (
        <EntryModal
          open={isEntryOpen}
          mode="edit"
          initialDetail={entryInitialDetail}
          onClose={() => setEntryOpen(false)}
          onSaved={handleEntrySaved}
        />
      )}
    </div>
    </WholePaperDraftProvider>
    </DraftAddContext.Provider>
    </PageShellBoundary>
  )
}

// 换页过渡的等待状态挂在 App 旁边（PageTransitionHost），isPending 变了不连带整页重画。
function AppRoot() {
  const [pageTransition] = useState(() => createPageTransitionStore<AppRoute>())
  return (
    <>
      <PageTransitionHost store={pageTransition} />
      <App pageTransition={pageTransition} />
    </>
  )
}

export default AppRoot
