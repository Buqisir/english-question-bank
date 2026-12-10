/**
 * 个人空间首页（个人空间方案第一期：N1 今天、N2 我的东西；N3 草稿卷列表在 DraftShelfPage）。
 * 方案：https://claude.ai/artifact/1MgjaMJo3LqV3z9cNYVRxY 「页面怎么做到好看又简约」「手机端、低带宽地区与残障学生」。
 *
 * 一页三层，从上到下回答：现在做什么（今天）、我的东西在哪（我的东西）、我学得怎么样（我的进展，二期）。
 * - 一层一种画法：今天是行，我的东西是板，进展是条。都用共用构件（Surface 板、Row、RowList、EmptyState、Skeleton、Notice）。
 * - 数字跟着动作走；没有就不显示（没有到期就没有那一行，全空时整块不出）；新用户只看到四个入口板和一句空态。
 * - 强调色只给「今天」第一行的动作（DESIGN.md「点睛每页最多一处」）。
 * - 整页只发一个汇总请求；汇总在本机留一份，读不到时先显示上次的并写明时间。不预加载音频，不引图表库。
 * - 文字集中在 mySpaceCopy.ts。
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { BoardList, ChevronRight, Headphones, Paper, Target, VocabularyNotebook, VocabularyReview, PaperLined } from '../../icons'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { Row, RowList, RowTag } from '../../shared-ui/Row.tsx'
import { mistakesHref } from '../listening-notebook/mistakesRoute'
import { Surface } from '../../shared-ui/Surface.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { pageNavigationStartedAt } from '../../components/pageShellMotion.ts'
import { relativeTimeLabel } from '../../concierge/recentlyOpened.ts'
import {
  fetchMySpaceOverview, readCachedOverview, writeCachedOverview,
  type MySpaceOverview, type TodayRow,
} from '../../services/mySpaceOverview.ts'
import { describeError } from '../shared/errorCopy'
import { mySpaceCopy as copy } from './mySpaceCopy.ts'
import { MyProgressSection } from './MyProgressSection'
import './MySpaceHome.css'

export type MySpaceHomeNav = {
  /** 听力题本列表；导题账号没有听力题本时不给，题本板就不出。 */
  onOpenNotebooks?: () => void
  onOpenNotebook?: (notebookId: string) => void
  /** 我的错题；带 seed 时直接打开那一道。 */
  onOpenMistakes?: (seed?: { paperId: string; questionId: string }) => void
  /** 今日听力（听力题本后续规划 E 部分）。 */
  onOpenListeningToday?: () => void
  onOpenVocabularyNotebook?: (paperId?: string) => void
  onOpenVocabularyReview?: () => void
  onOpenDrafts: () => void
  onOpenDraft: (draftPaperId: string) => void
  onOpenPdfs: () => void
  /** 小海湾整页（人文关怀 K1）。 */
  onOpenCove?: () => void
  /** 字帖列表和某一份字帖（字帖二期）；账号有过字帖才出这块板。 */
  onOpenCopybooks: () => void
  onOpenCopybook: (documentId: string) => void
}

export type MySpaceHomeProps = {
  userId: string
  shellNav: AppTopbarNav
  nav: MySpaceHomeNav
  onBackToWorkbench: () => void
  onReturnContentReady?: (state: 'pending' | 'ready' | 'unavailable') => void
}

type Load =
  | { state: 'loading' }
  | { state: 'loaded'; overview: MySpaceOverview; stale: boolean }
  | { state: 'error'; message: string }

const href = {
  notebooks: '?view=my-space&spaceSection=listening-notebooks',
  notebook: (id: string) => `?view=listening-notebook&notebookId=${encodeURIComponent(id)}`,
  mistakes: (seed?: { paperId: string; questionId: string }) => mistakesHref(seed),
  vocabulary: (paperId?: string) => paperId ? `?view=vocabulary-notebook&paperId=${encodeURIComponent(paperId)}` : '?view=vocabulary-notebook',
  vocabularyReview: '?view=vocabulary-review',
  listeningToday: '?view=listening-today',
  drafts: '?view=my-space&spaceSection=drafts',
  draft: (id: string) => `?view=draft-paper&draftPaperId=${encodeURIComponent(id)}`,
  pdfs: '?view=my-space&spaceSection=files',
  cove: '?view=my-space&spaceSection=cove',
  copybooks: '?view=my-space&spaceSection=copybooks',
  copybook: (id: string) => `?view=copybook&documentId=${encodeURIComponent(id)}`,
}

type LineProps = {
  icon?: ReactNode
  title: string
  meta?: string
  aside?: string
  action?: string
  /** 今天第一行的动作用点睛色（全页唯一一处）。 */
  accent?: boolean
  label: string
  href: string
  onOpen: () => void
  className?: string
  strong?: boolean
}

/** 一行：整行是 <a href>，左键走站内跳转。图标、标题、次要字、右边的时间或动作。 */
function Line({ icon, title, meta, aside, action, accent, label, href: target, onOpen, className, strong }: LineProps) {
  return (
    <Row
      className={`my-space-line${strong ? ' my-space-line--head' : ''}${icon ? '' : ' my-space-line--no-icon'}${className ? ` ${className}` : ''}`}
      padding="home"
      action={{ kind: 'link', label, href: target, onNavigate: onOpen }}
    >
      {icon && <span className="my-space-line-icon" aria-hidden="true">{icon}</span>}
      <span className="my-space-line-text">
        <span className="my-space-line-title">{title}</span>
        {meta && <span className="my-space-line-meta">{meta}</span>}
      </span>
      <span className="my-space-line-aside">
        {aside && <span className="my-space-line-time">{aside}</span>}
        {action && <RowTag tone={accent ? 'accent' : 'plain'}>{action}</RowTag>}
        <span className="my-space-line-chevron" aria-hidden="true"><ChevronRight size={14} /></span>
      </span>
    </Row>
  )
}

function todayLine(row: TodayRow, index: number, nav: MySpaceHomeNav): ReactNode {
  const accent = index === 0
  if (row.kind === 'continue' && row.source === 'listening-notebook') {
    if (!nav.onOpenNotebook) return null
    const title = copy.continueNotebook(row.title)
    return <Line key={row.module} icon={<Headphones size={16} />} title={title} meta={copy.continueNotebookMeta(row.remaining)}
      action={copy.continueAction} accent={accent} label={`${title}，${copy.continueNotebookMeta(row.remaining)}`}
      href={href.notebook(row.id)} onOpen={() => nav.onOpenNotebook?.(row.id)} />
  }
  if (row.kind === 'continue' && row.source === 'draft-paper') {
    const title = copy.continueDraft(row.title)
    return <Line key={row.module} icon={<BoardList size={16} />} title={title} meta={copy.continueDraftMeta(row.itemCount)}
      action={copy.continueAction} accent={accent} label={`${title}，${copy.continueDraftMeta(row.itemCount)}`}
      href={href.draft(row.id)} onOpen={() => nav.onOpenDraft(row.id)} />
  }
  if (row.kind === 'due' && row.source === 'listening-today') {
    if (!nav.onOpenListeningToday) return null
    const meta = copy.listeningTodayMeta(row.remaining)
    return <Line key={row.module} icon={<Headphones size={16} />} title={copy.listeningToday} meta={meta} action={copy.listeningTodayAction}
      accent={accent} label={`${copy.listeningToday}，${meta}`} href={href.listeningToday} onOpen={() => nav.onOpenListeningToday?.()} />
  }
  // 旧缓存里可能还有已下线的 weakness 行：只认识的 kind 才画。
  if (row.kind !== 'due' || !nav.onOpenMistakes) return null
  const title = copy.dueDictation(row.count)
  return <Line key={row.module} icon={<PaperLined size={16} />} title={title} action={copy.dueAction} accent={accent}
    label={`${title}，${copy.dueAction}`} href={href.mistakes()} onOpen={() => nav.onOpenMistakes?.()} />
}

type BoardKey = 'notebooks' | 'vocabulary' | 'drafts' | 'pdfs' | 'copybooks'
// 新账号的默认顺序（方案「学生优先」）：练习在前；用过以后按最近用过的排。
// 字帖板（老师工具箱，字帖二期）只在账号有过字帖后出现，默认排最后。
const DEFAULT_ORDER: BoardKey[] = ['notebooks', 'vocabulary', 'drafts', 'pdfs', 'copybooks']

function boardOrder(overview: MySpaceOverview, available: Set<BoardKey>): BoardKey[] {
  const lastUsed = (key: BoardKey) => overview.shelf[key]?.lastUsedAt ?? ''
  return DEFAULT_ORDER.filter(key => available.has(key))
    .map((key, index) => ({ key, index, at: lastUsed(key) }))
    .sort((a, b) => (b.at > a.at ? 1 : b.at < a.at ? -1 : a.index - b.index))
    .map(entry => entry.key)
}

function Board({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  // 板的名字给读屏：看得见的标题在整行链接里，另放一个读屏才念的标题当 section 的名字。
  return (
    <section className="my-space-board" aria-labelledby={id}>
      <h3 id={id} className="visually-hidden">{title}</h3>
      <RowList className="my-space-board-list">{children}</RowList>
    </section>
  )
}

function ShelfBoard({ which, overview, nav, quiet }: { which: BoardKey; overview: MySpaceOverview; nav: MySpaceHomeNav; quiet: boolean }): ReactNode {
  const headId = `my-space-board-${which}`
  const empty = (hint: string) => (quiet ? undefined : hint)
  const head = (props: Omit<LineProps, 'strong' | 'className'>) => (
    <Line {...props} strong className="my-space-board-head" />
  )
  if (which === 'notebooks') {
    const data = overview.shelf.notebooks
    return (
        <Board id={headId} title={copy.notebooks}>
          {head({ icon: <Headphones size={16} />, title: copy.notebooks, meta: data ? copy.notebooksMeta(data.count) : empty(copy.boardEmpty.notebooks),
            label: copy.notebooks, href: href.notebooks, onOpen: () => nav.onOpenNotebooks?.() })}
          {data && data.mistakes > 0 && nav.onOpenMistakes && (
            <Line icon={<Target size={16} />} title={copy.mistakes} meta={copy.mistakesMeta(data.mistakes)} label={`${copy.mistakes}，${copy.mistakesMeta(data.mistakes)}`}
              href={href.mistakes()} onOpen={() => nav.onOpenMistakes?.()} />
          )}
          {data?.recent.map(item => (
            <Line key={item.id} className="my-space-line--recent" title={item.name} meta={copy.notebookItems(item.itemCount)}
              label={`${item.name}，${copy.notebookItems(item.itemCount)}`} href={href.notebook(item.id)} onOpen={() => nav.onOpenNotebook?.(item.id)} />
          ))}
        </Board>
    )
  }
  if (which === 'vocabulary') {
    const data = overview.shelf.vocabulary
    return (
        <Board id={headId} title={copy.vocabulary}>
          {head({ icon: <VocabularyNotebook size={16} />, title: copy.vocabulary, meta: data ? copy.vocabularyMeta(data.count) : empty(copy.boardEmpty.vocabulary),
            label: copy.vocabulary, href: href.vocabulary(), onOpen: () => nav.onOpenVocabularyNotebook?.() })}
          {data?.recent.map(item => (
            <Line key={item.paperId} className="my-space-line--recent" title={item.paperTitle} meta={copy.vocabularyPaperMeta(item.entryCount)}
              label={`${item.paperTitle}，${copy.vocabularyPaperMeta(item.entryCount)}`} href={href.vocabulary(item.paperId)}
              onOpen={() => nav.onOpenVocabularyNotebook?.(item.paperId)} />
          ))}
          {/* 生词到期（学生复习线程的 word-review summary）以后接在「今天」里；这里过生词一直在。 */}
          {nav.onOpenVocabularyReview && (
            <Line icon={<VocabularyReview size={16} />} title={copy.vocabularyReview} label={copy.vocabularyReview}
              href={href.vocabularyReview} onOpen={() => nav.onOpenVocabularyReview?.()} />
          )}
        </Board>
    )
  }
  if (which === 'drafts') {
    const data = overview.shelf.drafts
    return (
        <Board id={headId} title={copy.drafts}>
          {head({ icon: <BoardList size={16} />, title: copy.drafts, meta: data ? copy.draftsMeta(data.count) : empty(copy.boardEmpty.drafts),
            label: copy.drafts, href: href.drafts, onOpen: nav.onOpenDrafts })}
          {data?.recent.map(item => (
            <Line key={item.id} className="my-space-line--recent" title={item.title} meta={copy.draftItems(item.itemCount)}
              aside={item.updatedAt ? relativeTimeLabel(item.updatedAt) : undefined}
              label={`${item.title}，${copy.draftItems(item.itemCount)}`} href={href.draft(item.id)} onOpen={() => nav.onOpenDraft(item.id)} />
          ))}
        </Board>
    )
  }
  if (which === 'copybooks') {
    const data = overview.shelf.copybooks
    if (!data) return null
    return (
        <Board id={headId} title={copy.copybooks}>
          {head({ icon: <PaperLined size={16} />, title: copy.copybooks, meta: copy.copybooksMeta(data.count),
            label: copy.copybooks, href: href.copybooks, onOpen: nav.onOpenCopybooks })}
          {data.recent.map(item => (
            <Line key={item.id} className="my-space-line--recent" title={item.title}
              aside={item.updatedAt ? relativeTimeLabel(item.updatedAt) : undefined}
              label={item.title} href={href.copybook(item.id)} onOpen={() => nav.onOpenCopybook(item.id)} />
          ))}
        </Board>
    )
  }
  const data = overview.shelf.pdfs
  return (
      <Board id={headId} title={copy.pdfs}>
        {head({ icon: <Paper size={16} />, title: copy.pdfs, meta: data ? copy.pdfsMeta(data.count) : empty(copy.boardEmpty.pdfs),
          label: copy.pdfs, href: href.pdfs, onOpen: nav.onOpenPdfs })}
        {data?.recent.map(item => (
          <Line key={item.id} className="my-space-line--recent" title={item.title} meta={copy.pdfPages(item.pageCount)}
            aside={item.generatedAt ? relativeTimeLabel(item.generatedAt) : undefined}
            label={`${item.title}，${copy.pdfPages(item.pageCount)}`} href={href.pdfs} onOpen={nav.onOpenPdfs} />
        ))}
      </Board>
  )
}

function HomeSkeleton(): ReactNode {
  return (
    <div className="my-space-home-skeleton" aria-hidden="true">
      <div className="my-space-layer">
        <span className="my-space-layer-label"><Skeleton inline width={32} height={10} /></span>
        <Surface variant="board" className="my-space-skeleton-board">
          {[180, 140].map(width => <div className="my-space-skeleton-line" key={width}><Skeleton width={16} height={16} /><Skeleton width={width} height={12} /></div>)}
        </Surface>
      </div>
      <div className="my-space-layer">
        <span className="my-space-layer-label"><Skeleton inline width={56} height={10} /></span>
        <div className="my-space-shelf">
          {[0, 1, 2, 3].map(index => (
            <Surface variant="board" className="my-space-skeleton-board" key={index}>
              <div className="my-space-skeleton-line"><Skeleton width={16} height={16} /><Skeleton width={72} height={12} /></div>
            </Surface>
          ))}
        </div>
      </div>
    </div>
  )
}

function clockLabel(iso: string): string {
  const relative = relativeTimeLabel(iso)
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return relative
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return relative === '今天' || relative === '昨天' ? `${relative} ${time}` : relative
}

export function MySpaceHome({ userId, shellNav, nav, onBackToWorkbench, onReturnContentReady }: MySpaceHomeProps): ReactNode {
  const [load, setLoad] = useState<Load>(() => {
    const cached = readCachedOverview(userId)
    return cached ? { state: 'loaded', overview: cached, stale: true } : { state: 'loading' }
  })
  const [refreshing, setRefreshing] = useState(true)
  const requestRef = useRef<AbortController | null>(null)

  const run = useCallback((controller: AbortController) => {
    requestRef.current = controller
    fetchMySpaceOverview(controller.signal).then((overview) => {
      if (controller.signal.aborted) return
      writeCachedOverview(userId, overview)
      setLoad({ state: 'loaded', overview, stale: false })
      setRefreshing(false)
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      setRefreshing(false)
      setLoad(current => current.state === 'loaded'
        ? { ...current, stale: true }
        : { state: 'error', message: describeError('读取个人空间', error) })
    })
  }, [userId])

  useEffect(() => {
    const controller = new AbortController()
    run(controller)
    return () => controller.abort()
  }, [run])

  const refresh = useCallback(() => {
    requestRef.current?.abort()
    setRefreshing(true)
    setLoad(current => current.state === 'error' ? { state: 'loading' } : current)
    run(new AbortController())
  }, [run])

  const pending = load.state === 'loading'
  const phase = useDelayedBusy(pending, { pendingSince: pageNavigationStartedAt(), minVisibleFromMount: true })
  const waiting = pending || phase === 'waiting'

  useLayoutEffect(() => {
    onReturnContentReady?.(waiting ? 'pending' : load.state === 'loaded' ? 'ready' : 'unavailable')
  }, [waiting, load.state, onReturnContentReady])

  const overview = load.state === 'loaded' ? load.overview : null
  const todayLines = useMemo(() => overview
    ? overview.today.rows.map((row, index) => todayLine(row, index, nav)).filter(Boolean)
    : [], [overview, nav])
  const boards = useMemo(() => {
    if (!overview) return []
    const available = new Set<BoardKey>(['vocabulary', 'drafts', 'pdfs'])
    if (nav.onOpenNotebooks) available.add('notebooks')
    if (overview.shelf.copybooks) available.add('copybooks')
    return boardOrder(overview, available)
  }, [overview, nav.onOpenNotebooks])
  const allEmpty = overview !== null && todayLines.length === 0 && Object.keys(overview.shelf).length === 0
  const showStale = load.state === 'loaded' && load.stale && !refreshing

  return (
    <div className="my-space-page my-space-home">
      <AppTopbar {...shellNav} onBack={onBackToWorkbench} pageWidth="wide" />
      <main {...pageColumnProps('wide', 'my-space-home-shell')} aria-labelledby="my-space-home-title">
        <div className="my-space-heading">
          <h1 id="my-space-home-title">{copy.pageTitle}</h1>
        </div>

        {showStale && overview && (
          <Notice kind="info" className="my-space-home-notice" action={{ label: copy.retry, onClick: refresh }}>
            {copy.offline(clockLabel(overview.generatedAt))}
          </Notice>
        )}

        {waiting && <SkeletonGate pending={pending} phase={phase} label={copy.loading} skeleton={<HomeSkeleton />} />}

        {!waiting && load.state === 'error' && (
          <Notice kind="error" className="my-space-home-notice" action={{ label: copy.retry, onClick: refresh }}>
            {load.message}
          </Notice>
        )}

        {!waiting && overview && (
          <>
            {todayLines.length > 0 && (
              <section className="my-space-layer" aria-labelledby="my-space-today">
                <h2 id="my-space-today" className="my-space-layer-label">{copy.today}</h2>
                <RowList className="my-space-today-list">{todayLines}</RowList>
              </section>
            )}

            <section className="my-space-layer" aria-labelledby="my-space-shelf">
              <h2 id="my-space-shelf" className="my-space-layer-label">{copy.shelf}</h2>
              {/* 新账号：一句空态，四块板只留标题（不摆一排 0，也不再每块各说一句）。 */}
              {allEmpty && <p className="my-space-home-empty">{copy.emptyAll}</p>}
              <div className="my-space-shelf">
                {boards.map(key => <div className="my-space-shelf-cell" key={key}><ShelfBoard which={key} overview={overview} nav={nav} quiet={allEmpty} /></div>)}
              </div>
            </section>

            {/* 我的进展（二期）：没有作答数据时整层不出。 */}
            <MyProgressSection
              listening={overview.progress.listening ?? null}
              onOpenMistakes={nav.onOpenMistakes ? () => nav.onOpenMistakes?.() : undefined}
            />

            {/* 小海湾（人文关怀 K1）：三层下面一条，只有入口，没有数字、红点或「新」（八条底线：不催）。
                K2 的 CoveScene 矮条（约 96px，只有画）上线后换掉这一行，数据用 overview.cove。
                画面挂上之前只给 owner/staff（外层不给 onOpenCove 就不出），公测用户先看不到只有清单的半成品。 */}
            {overview.cove && nav.onOpenCove && (
              <section className="my-space-layer my-space-cove" aria-label={copy.cove}>
                <RowList className="my-space-cove-list">
                  <Row padding="home" className="my-space-line my-space-cove-line"
                    action={{ kind: 'link', label: copy.cove, href: href.cove, onNavigate: nav.onOpenCove }}>
                    <span className="my-space-line-text"><span className="my-space-line-title">{copy.cove}</span></span>
                    <span className="my-space-line-chevron" aria-hidden="true"><ChevronRight size={16} /></span>
                  </Row>
                </RowList>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  )
}
