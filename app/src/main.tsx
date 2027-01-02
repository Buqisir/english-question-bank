import { tracePaperOpen } from './services/paperOpenTrace'
import { StrictMode, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import './index.css'
import { preloadPaperFonts } from './shared-ui/papersurface/preloadPaperFonts.ts'
import { discardPaperBrowseBoot, readPaperBrowseTarget, readPaperSheetItems, startPaperBrowseBoot,
  startPaperSheetBoot } from './auth/paperBrowseBoot.ts'
import { installClientLog, reportPageError } from './services/clientLog.ts'
import { PageErrorBoundary } from './components/PageErrorBoundary.tsx'
import { pageTitleOf, setPageTitle } from './components/documentTitle.ts'
import { readMotionMs } from './shared-ui/waitDotsMotion.ts'
// 启动壳和启动失败页（等待第五轮，2026-11-15）：只有壳的标记和样式，不拿页面代码；页面代码块照旧按需加载（verify-launch-deploy Slice 1）。
import {
  BootstrapError,
  PublicVocabularyDictationBootShell,
} from './publicVocabularyBootShell.tsx'
import { MISTAKES_NOTEBOOK_ID, MISTAKES_VIEW } from './features/listening-notebook/mistakesRoute'
import type { VocabularyAudioAccent } from './features/vocabulary-listen/vocabularyAudioVariants.ts'

/**
 * reading-analysis-retire (2026-07-16): boot-time self-heal for the two
 * retired orphan routes — `?view=reading-analysis` (+ `?demo=` /
 * `#reading-analysis` aliases) and `?view=paper-intelligence` (both the
 * default preview and the `surface=paper` harness). Neither route parser
 * nor either feature survives this cut (see
 * docs/cuts/reading-analysis-retire/reachability.md §2); any old URL still
 * pointing at them must not dead-end on a blank/broken screen.
 *
 * Self-heal contract (owner-ratified, plan.md Scope 步 1):
 *   - `?view=paper-intelligence&paperId=<id>` (with or without
 *     `surface=paper`) → replaceState to
 *     `?view=paper-browse&paperId=<id>&lecture=1` (the live 整卷页讲评态).
 *   - `?view=paper-intelligence` with no `paperId`, or
 *     `?view=reading-analysis` / `?demo=reading-analysis` /
 *     `#reading-analysis` → replaceState to the bare home URL.
 *
 * Runs once, synchronously, before the first render — `history.replaceState`
 * so the broken URL never enters browser history (nothing to Back into).
 */
function healRetiredOrphanRoutes(): void {
  if (typeof window === 'undefined') return
  const { location, history } = window
  const params = new URLSearchParams(location.search)
  const view = params.get('view')

  if (view === 'paper-intelligence') {
    const paperId = params.get('paperId')?.trim()
    if (paperId) {
      const next = new URLSearchParams()
      next.set('view', 'paper-browse')
      next.set('paperId', paperId)
      next.set('lecture', '1')
      history.replaceState(history.state, '', `${location.pathname}?${next.toString()}`)
    } else {
      history.replaceState(history.state, '', location.pathname)
    }
    return
  }

  if (
    view === 'reading-analysis' ||
    params.get('demo') === 'reading-analysis' ||
    location.hash === '#reading-analysis'
  ) {
    history.replaceState(history.state, '', location.pathname)
  }
}

healRetiredOrphanRoutes()
installClientLog()

function getPublicVocabularyShareId(): string | null {
  if (typeof window === 'undefined') return null
  const match = window.location.pathname.match(/^\/vocabulary\/listen\/([^/]+)\/?$/)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return ''
  }
}

const publicVocabularyShareId = getPublicVocabularyShareId()

function getPublicVocabularyDictationRequest(): { shareId: string; accent: VocabularyAudioAccent } | null {
  if (typeof window === 'undefined') return null
  const match = window.location.pathname.match(/^\/vocabulary\/dictation\/([^/]+)\/?$/)
  if (!match) return null
  try {
    return {
      shareId: decodeURIComponent(match[1]),
      accent: new URLSearchParams(window.location.search).get('accent') === 'british' ? 'british' : 'american',
    }
  } catch {
    return { shareId: '', accent: 'american' }
  }
}

const publicVocabularyDictationRequest = getPublicVocabularyDictationRequest()

// 不经过 App 的页（审卷、学生扫码页、分享页）在这里给标签名；App 里的页换页时由 App 设（BUB-803）。
setPageTitle(pageTitleOf(publicVocabularyShareId !== null ? 'vocabulary-listen'
  : publicVocabularyDictationRequest ? 'vocabulary-dictation'
    : new URLSearchParams(window.location.search).get('view')))

const root = createRoot(document.getElementById('root')!)

/** 每个页面都从这里挂上：外面有兜底，出错时不会整页空白（BUB-708）。 */
function renderPage(page: ReactNode) {
  root.render(<StrictMode><PageErrorBoundary>{page}</PageErrorBoundary></StrictMode>)
}

async function bootstrap() {
  const params = new URLSearchParams(window.location.search)
  // 「我的错题」曾借题本的地址（notebookId=mistakes），书签和旧链接换成通用地址 ?view=mistakes（听力题本规划 D）。
  if (params.get('view') === 'listening-notebook' && params.get('notebookId') === MISTAKES_NOTEBOOK_ID) {
    params.set('view', MISTAKES_VIEW)
    params.delete('notebookId')
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`)
  }
  if (params.get('view') === 'listening-notebook-share') {
    // 页面代码没到时留着 index.html 里的启动壳（獭石标志从水里浮上来），不另画一张卡片（BUB-583）。下面两处一样。
    const { SharedListeningNotebookPage } = await import('./features/listening-notebook/SharedListeningNotebookPage.tsx')
    renderPage(<SharedListeningNotebookPage shareId={params.get('shareId') ?? ''} />)
    return
  }

  // 听句填词（BUB-483）：学生扫码页不登录；课堂播放页要登录，不挂整站外壳，投屏只放这一块。
  if (params.get('view') === 'listening-dictation') {
    const { PublicListeningDictationPage } = await import('./features/listening-dictation/PublicListeningDictationPage.tsx')
    renderPage(<PublicListeningDictationPage code={params.get('code') ?? ''} />)
    return
  }
  if (params.get('view') === 'listening-dictation-play') {
    const [{ ListeningDictationPlayPage }, { AuthGate }] = await Promise.all([
      import('./features/listening-dictation/ListeningDictationPlayPage.tsx'), import('./auth/AuthGate.tsx'),
    ])
    renderPage(<AuthGate><ListeningDictationPlayPage id={params.get('id') ?? ''} /></AuthGate>)
    return
  }

  if (publicVocabularyDictationRequest) {
    const bootStartedAt = performance.now()
    // 灰块一呼一吸一圈的长度读 tokens.css 的 --wait-breathe-cycle（和 waiting.css .eqb-skeleton 同一个变量，等待第六轮收成 token）。
    // 读不到就不对相位（不写字面兜底）。
    const breatheCycle = readMotionMs('--wait-breathe-cycle')
    // flushSync：启动壳当场挂上，CSS 门槛（--wait-show-delay）从差不多 bootStartedAt 这一刻（下一帧算样式）开始数，
    // 页面用 bootStartedAt 算「启动壳的灰块出了没有、出了多久」，两边对得上（等待第六轮）。
    flushSync(() => root.render(
      <PublicVocabularyDictationBootShell phaseDelay={breatheCycle ? `-${Math.round(bootStartedAt % breatheCycle)}ms` : undefined} />,
    ))
    const { VocabularyDictationPage } = await import('./features/vocabulary-dictation/VocabularyDictationPage.tsx')
    renderPage(<VocabularyDictationPage {...publicVocabularyDictationRequest} bootStartedAt={bootStartedAt} />)
    return
  }

  if (publicVocabularyShareId !== null) {
    const { VocabularyListenPage } = await import('./features/vocabulary-listen/VocabularyListenPage.tsx')
    renderPage(<VocabularyListenPage shareId={publicVocabularyShareId} />)
    return
  }

  const paperTarget = readPaperBrowseTarget(params)
  if (paperTarget) {
    // BUB-325 trial: a draft sheet reads its slices, not this paper's whole open.
    const sheetItems = params.has('sheet') ? readPaperSheetItems(params) : null
    if (sheetItems) startPaperSheetBoot(paperTarget, sheetItems)
    else if (!params.has('sheet')) startPaperBrowseBoot(paperTarget)
    preloadPaperFonts()
  }

  if (params.get('view') === 'ops-review') {
    const [{ OpsReviewPage }, { AuthGate }] = await Promise.all([
      import('./features/ops-review/OpsReviewPage.tsx'), import('./auth/AuthGate.tsx'),
    ])
    renderPage(<AuthGate><OpsReviewPage /></AuthGate>)
    return
  }

  tracePaperOpen('bootstrap-start')
  // 整卷页按需加载（BUB-332）：直接打开整卷页时，整卷页代码块和 App 一起拿，不多等一轮。
  const [{ default: App }, { AuthGate }] = await Promise.all([
    import('./App.tsx'),
    import('./auth/AuthGate.tsx'),
    // 预取失败不拖垮启动：App 里的 lazy 会再取一次。
    paperTarget ? import('./features/paper-browse/paperBrowsePageLoader.ts').then((loader) => loader.loadPaperBrowsePage()).catch(() => null) : null,
  ])
  tracePaperOpen('bootstrap-ready')
  renderPage(<AuthGate><App /></AuthGate>)
}

void bootstrap().catch((error) => {
  reportPageError(error)
  discardPaperBrowseBoot()
  root.render(<BootstrapError />)
})
