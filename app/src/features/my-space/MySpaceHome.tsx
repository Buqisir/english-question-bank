/**
 * 个人空间首页（方案第一期 N1–N3；BUB-571 微拟物改版，Owner 2026-12-21 23:50 PT 定「桌面 + 微微」，12-22 00:02 PT 让直接改代码）。
 * 调研：https://claude.ai/artifact/M3isQ1HiprNC7GtbJU59Xv 。
 *
 * 一页四段，从上到下：窗外（小海湾）、桌上（正在做的）、架子（我的东西）、我的进展。
 * - 桌上最多一大两小：正在组的草稿卷是一张摊开的卷子，听力和该复习的词是两件小的。没有就不摆，不凑数。
 * - 架子六件位置写死（草稿卷、听力题本、生词本、过生词、已保存的 PDF、字帖），不按最近用过换位置：东西一直在原处才找得到。
 *   还没有的留一个浅印子和一句话。厚薄跟着份数走。单独一个去处的东西自己占一件，不挂在别的东西下面当小字。
 * - 画面（shared-ui/deskObjects）全部 aria-hidden，点它等于点旁边的名字；读屏和键盘只走文字链接。
 * - 点睛色每页最多一处：桌上第一件的动作（DESIGN.md）。不写错题数在封面上，不出红点（八条底线：不催）。
 * - 整页只发一个汇总请求；汇总在本机留一份，读不到时先显示上次的并写明时间。文字集中在 mySpaceCopy.ts。
 */

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { ArrowRight, ChevronRight } from '../../icons'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { Button, ButtonLink } from '../../shared-ui/Button.tsx'
import {
  DeskCopybook, DeskHeadphones, DeskNotebook, DeskPaperStack, DeskPdfBooklet, DeskSheet, DeskWordCards,
} from '../../shared-ui/deskObjects/DeskObjects.tsx'
import { calendarWeather } from '../../shared-ui/cove/ecology.ts'
import { deskLayers } from '../../shared-ui/deskObjects/layers.ts'
import { mistakesHref } from '../listening-notebook/mistakesRoute'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { ThanksMoment } from '../../shared-ui/ThanksMoment.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { pageNavigationStartedAt } from '../../components/pageShellMotion.ts'
import { relativeTimeClockLabel, relativeTimeLabel } from '../../domain/dateLabel.ts'
import {
  fetchMySpaceOverview, readCachedOverview, writeCachedOverview,
  type MySpaceOverview, type TodayRow, type WishEcho,
} from '../../services/mySpaceOverview.ts'
import { describeError } from '../shared/errorCopy'
import { markMemberReportEchoesSeen, memberReportEchoRow, type MemberReportEcho } from '../member-reports/memberReportsApi.ts'
import { mySpaceCopy as copy } from './mySpaceCopy.ts'
import { MyProgressSection } from './MyProgressSection'
import './MySpaceHome.css'
import './mySpaceDesk.css'

// 海湾画面只有页顶这一处用，另包加载：先出桌上的东西，画晚一步到（位置先留好，不推版面）。
const CoveFieldStrip = lazy(() => import('../../shared-ui/cove/field/CoveField.tsx').then(module => ({ default: module.CoveFieldStrip })))

export type MySpaceHomeNav = {
  /** 听力题本列表；导题账号没有听力题本时不给，题本板就不出。 */
  onOpenNotebooks?: () => void
  onOpenNotebook?: (notebookId: string) => void
  /** 我的错题；带 seed 时直接打开那一道。 */
  onOpenMistakes?: (seed?: { paperId: string; questionId: string }) => void
  /** 今日听力（听力题本后续规划 E 部分）。 */
  onOpenListeningToday?: () => void
  onOpenVocabularyNotebook?: (paperId?: string) => void
  /** 过生词；给了 setId 就直接打开那一组。 */
  onOpenVocabularyReview?: (setId?: string) => void
  /** 该复习的词（单词复习页）。 */
  onOpenWordReview?: () => void
  /** 去找题页（刚注册、桌上还空着时）。 */
  onFindQuestions: () => void
  onOpenDrafts: () => void
  onOpenDraft: (draftPaperId: string) => void
  /** 「你想看的那句写好了」：到那份卷，直接打开那一句的分析。 */
  onOpenSentence: (paperId: string, sentenceId: string) => void
  /** 「你报告的……」没有修正的那一处：到那份卷的那一组，自己再看一眼。 */
  onOpenPaperGroup: (paperId: string, groupId: string) => void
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
  home: '/',
  notebooks: '?view=my-space&spaceSection=listening-notebooks',
  notebook: (id: string) => `?view=listening-notebook&notebookId=${encodeURIComponent(id)}`,
  mistakes: () => mistakesHref(),
  vocabulary: (paperId?: string) => paperId ? `?view=vocabulary-notebook&paperId=${encodeURIComponent(paperId)}` : '?view=vocabulary-notebook',
  vocabularyReview: (setId?: string) => setId ? `?view=vocabulary-review&setId=${encodeURIComponent(setId)}` : '?view=vocabulary-review',
  wordReview: '?view=word-review',
  listeningToday: '?view=listening-today',
  drafts: '?view=my-space&spaceSection=drafts',
  sentence: (paperId: string, sentenceId: string) => `?${new URLSearchParams({ view: 'paper-browse', paperId, sentence: sentenceId })}`,
  paperGroup: (paperId: string, focusGroupId: string) => `?${new URLSearchParams({ view: 'paper-browse', paperId, focusGroupId })}`,
  draft: (id: string) => `?view=draft-paper&draftPaperId=${encodeURIComponent(id)}`,
  pdfs: '?view=my-space&spaceSection=files',
  cove: '?view=my-space&spaceSection=cove',
  copybooks: '?view=my-space&spaceSection=copybooks',
  copybook: (id: string) => `?view=copybook&documentId=${encodeURIComponent(id)}`,
}

type Target = { href: string; onOpen?: () => void }

/** 左键走站内跳转；中键、带修饰键的点照浏览器的来。 */
function follow(onOpen?: () => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (!onOpen || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onOpen()
  }
}

/** 画面那一格：鼠标和手指点得到，读屏和键盘跳过（旁边有同一去处的文字链接）。 */
function ObjectLink({ to, className, children }: { to: Target; className?: string; children: ReactNode }) {
  return <a className={className} href={to.href} onClick={follow(to.onOpen)} tabIndex={-1} aria-hidden="true">{children}</a>
}

// ── 桌上：正在做的 ──

type DraftRow = Extract<TodayRow, { source: 'draft-paper' }>
/** 去处二选一：to 是到别的页；onDone 是在这里点一下就算完（「知道了」）。 */
type Slip = { key: string; object: ReactNode; title: string; meta: string; action: string } & ({ to: Target; onDone?: undefined } | { to?: undefined; onDone: () => void })

function slipFor(row: TodayRow, overview: MySpaceOverview, nav: MySpaceHomeNav): Slip | null {
  if (row.kind === 'continue' && row.source === 'listening-notebook') {
    return nav.onOpenNotebook ? { key: row.module, object: <DeskHeadphones />, title: row.title, meta: copy.continueNotebookMeta(row.remaining),
      action: copy.continueNotebookAction, to: { href: href.notebook(row.id), onOpen: () => nav.onOpenNotebook?.(row.id) } } : null
  }
  if (row.kind !== 'due') return null
  if (row.source === 'listening-today') {
    return nav.onOpenListeningToday ? { key: row.module, object: <DeskHeadphones />, title: copy.listeningToday, meta: copy.listeningTodayMeta(row.remaining),
      action: copy.listeningTodayAction, to: { href: href.listeningToday, onOpen: nav.onOpenListeningToday } } : null
  }
  if (row.source === 'listening-dictation') {
    return nav.onOpenMistakes ? { key: row.module, object: <DeskHeadphones />, title: copy.dueDictation, meta: copy.dueDictationMeta(row.count),
      action: copy.dueAction, to: { href: href.mistakes(), onOpen: () => nav.onOpenMistakes?.() } } : null
  }
  if (row.source === 'word-review') {
    return nav.onOpenWordReview ? { key: row.module, title: copy.wordReview, meta: copy.wordReviewMeta(row.count), action: copy.wordReviewAction,
      object: <DeskWordCards small word={overview.shelf.vocabulary?.latest?.headword ?? ''} layers={Math.min(3, deskLayers(row.count))} />,
      to: { href: href.wordReview, onOpen: nav.onOpenWordReview } } : null
  }
  // 旧缓存里可能还有已下线的行：只认识的才画。
  return null
}

/** 他想看的句子写好了：一行，先说最近提的那句，点了直接打开那句的分析。看过以后整卷页会记下，下次来就没有这一行。 */
function wishSlip([wish, ...more]: readonly WishEcho[], nav: MySpaceHomeNav): Slip | null {
  return wish ? { key: 'wish', object: <DeskPaperStack title="" text={{ paragraphs: [wish.sentence.replace(/__\d+__/g, '____')], stems: [] }} />, title: copy.wishWritten, meta: copy.wishWrittenMeta(wish.label, more.length), action: copy.wishWrittenAction,
    to: { href: href.sentence(wish.paperId, wish.sentenceId), onOpen: () => nav.onOpenSentence(wish.paperId, wish.sentenceId) } } : null
}

/** 他报告的问题有结果了。只有一处、又没修正时请他自己去看一眼，别的点「知道了」就收走。 */
function reportSlip(echoes: readonly MemberReportEcho[], nav: MySpaceHomeNav, onSeen: ReportSeen): Slip | null {
  const row = memberReportEchoRow(echoes)
  if (!row) return null
  const [only] = row.rows
  const slip = { key: 'report', object: <DeskPaperStack title={only.label} />, title: row.title, meta: row.meta }
  const fixed = row.rows.filter(echo => echo.outcome === 'fixed')
  const seen = () => onSeen(row.rows, fixed.length ? `${fixed[0].label}${fixed.length > 1 ? ` 等 ${fixed.length} 处` : ''}` : null)
  return fixed.length || row.rows.length > 1 ? { ...slip, action: copy.reportSeenAction, onDone: seen }
    : { ...slip, action: copy.reportOpenAction, to: { href: href.paperGroup(only.paperId, only.groupId), onOpen: () => { seen(); nav.onOpenPaperGroup(only.paperId, only.groupId) } } }
}

/** thanks：有修正的才谢，是谢谢下面那行小字。 */
type ReportSeen = (rows: readonly MemberReportEcho[], thanks: string | null) => void

function NowSection({ overview, nav, blank, onReportSeen }: { overview: MySpaceOverview; nav: MySpaceHomeNav; blank: boolean; onReportSeen: ReportSeen }): ReactNode {
  const draft = overview.today.rows.find((row): row is DraftRow => row.kind === 'continue' && row.source === 'draft-paper') ?? null
  // 回音只占一行，不把正事挤下去：报告的先说，看过了才轮到写好的句子。
  const echo = reportSlip(overview.echoes?.reports ?? [], nav, onReportSeen) ?? wishSlip(overview.echoes?.wishes ?? [], nav)
  const slips = [echo, ...overview.today.rows.map(row => slipFor(row, overview, nav))].filter((slip): slip is Slip => slip !== null).slice(0, draft ? 2 : 3)
  if (!draft && !slips.length && !blank) return null
  const openDraft: Target | null = draft && { href: href.draft(draft.id), onOpen: () => nav.onOpenDraft(draft.id) }
  const findQuestions: Target = { href: href.home, onOpen: nav.onFindQuestions }
  return (
    <section className="my-space-now" aria-labelledby="my-space-now" data-open={draft || blank ? '' : undefined} data-slips={slips.length || undefined}>
      <h2 id="my-space-now" className="visually-hidden">{copy.now}</h2>
      {draft && openDraft && (
        <div className="my-space-open" data-desk-lift="">
          <ObjectLink to={openDraft} className="my-space-open-sheet">
            <DeskSheet title={draft.title} label={draft.preview?.groupType ? copy.groupType(draft.preview.groupType) : undefined}
              text={draft.preview} layers={deskLayers(draft.itemCount * 2)} />
          </ObjectLink>
          <div className="my-space-open-text">
            {draft.at && <p className="my-space-muted">{copy.stoppedAt(relativeTimeClockLabel(draft.at))}</p>}
            <h3>{draft.title}</h3>
            <p className="my-space-muted">{copy.draftItems(draft.itemCount)}</p>
            <ButtonLink className="my-space-open-action" tone="primary" size="lg" href={openDraft.href} onClick={follow(openDraft.onOpen)}
              aria-label={`${copy.continueDraftAction}「${draft.title}」`}>{copy.continueDraftAction}</ButtonLink>
          </div>
        </div>
      )}
      {!draft && blank && (
        <div className="my-space-open">
          <span className="my-space-open-sheet"><DeskSheet title="" /></span>
          <div className="my-space-open-text">
            <h3>{copy.blankTitle}</h3>
            <p className="my-space-muted">{copy.blankHint}</p>
            <ButtonLink className="my-space-open-action" tone="primary" size="lg" href={findQuestions.href} onClick={follow(findQuestions.onOpen)}>{copy.emptyAction}</ButtonLink>
          </div>
        </div>
      )}
      {slips.length > 0 && (
        <ul className="my-space-slips">
          {slips.map((slip, index) => (
            <li key={slip.key} className="my-space-slip" data-desk-lift="">
              {slip.to ? <ObjectLink to={slip.to} className="my-space-slip-object">{slip.object}</ObjectLink>
                : <span className="my-space-slip-object" aria-hidden="true">{slip.object}</span>}
              <span className="my-space-slip-text"><b>{slip.title}</b><span className="my-space-muted">{slip.meta}</span></span>
              {slip.onDone ? <Button tone="strong" size="lg" onClick={slip.onDone} aria-label={`${slip.action}，${slip.title}，${slip.meta}`}>{slip.action}</Button> : <ButtonLink tone={!draft && !blank && index === 0 ? 'primary' : 'strong'} size="lg" icon={<ArrowRight size={16} />} href={slip.to.href} onClick={follow(slip.to.onOpen)}
                aria-label={`${slip.action}，${slip.title}，${slip.meta}`}>{slip.action}</ButtonLink>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// ── 架子：我的东西 ──

type ShelfItem = {
  key: string
  name: string
  /** 「3 本」；没有就不写。 */
  count?: string
  object: ReactNode
  to: Target
  /** 还空着时名字下面的一句话。 */
  hint?: string
  /** 封面上那一份：点名字直接打开它。 */
  latest?: { title: string; note?: string; to: Target }
  extra?: { label: string; to: Target }
}

function shelfItems(overview: MySpaceOverview, nav: MySpaceHomeNav): ShelfItem[] {
  const { drafts, notebooks, vocabulary, vocabularyReview, pdfs, copybooks } = overview.shelf
  const items: ShelfItem[] = []

  // 桌上已经摊开一份时，架子上露的是另一份。
  const onDesk = overview.today.rows.find(row => row.kind === 'continue' && row.source === 'draft-paper')
  const draft = drafts?.recent.find(row => !onDesk || !('id' in onDesk) || row.id !== onDesk.id) ?? drafts?.recent[0]
  items.push({
    key: 'drafts', name: copy.drafts, count: drafts && copy.draftsMeta(drafts.count), hint: copy.boardEmpty.drafts,
    to: { href: href.drafts, onOpen: nav.onOpenDrafts },
    object: <DeskPaperStack empty={!draft} layers={deskLayers(drafts?.count ?? 0)} title={draft?.title ?? ''} text={draft?.preview} />,
    latest: draft && { title: draft.title, note: draft.updatedAt ? relativeTimeLabel(draft.updatedAt) : undefined,
      to: { href: href.draft(draft.id), onOpen: () => nav.onOpenDraft(draft.id) } },
  })

  if (nav.onOpenNotebooks) {
    const notebook = notebooks?.recent[0]
    items.push({
      key: 'notebooks', name: copy.notebooks, count: notebooks?.count ? copy.notebooksMeta(notebooks.count) : undefined, hint: copy.boardEmpty.notebooks,
      to: { href: href.notebooks, onOpen: nav.onOpenNotebooks },
      object: <DeskNotebook empty={!notebook} layers={deskLayers(notebooks?.count ?? 0)} title={notebook?.name ?? ''} note={notebook && copy.notebookItems(notebook.itemCount)} />,
      latest: notebook && { title: notebook.name, note: copy.notebookItems(notebook.itemCount),
        to: { href: href.notebook(notebook.id), onOpen: () => nav.onOpenNotebook?.(notebook.id) } },
      extra: notebooks?.mistakes && nav.onOpenMistakes
        ? { label: `${copy.mistakes} ${copy.mistakesMeta(notebooks.mistakes)}`, to: { href: href.mistakes(), onOpen: () => nav.onOpenMistakes?.() } } : undefined,
    })
  }

  const vocabularyPaper = vocabulary?.recent[0]
  items.push({
    key: 'vocabulary', name: copy.vocabulary, count: vocabulary && copy.vocabularyMeta(vocabulary.count), hint: copy.boardEmpty.vocabulary,
    to: { href: href.vocabulary(), onOpen: () => nav.onOpenVocabularyNotebook?.() },
    object: <DeskWordCards empty={!vocabulary} layers={deskLayers(vocabulary?.count ?? 0)} word={vocabulary?.latest?.headword ?? ''} ipa={vocabulary?.latest?.ipa} />,
    latest: vocabularyPaper && { title: vocabularyPaper.paperTitle, note: copy.vocabularyPaperMeta(vocabularyPaper.entryCount),
      to: { href: href.vocabulary(vocabularyPaper.paperId), onOpen: () => nav.onOpenVocabularyNotebook?.(vocabularyPaper.paperId) } },
  })

  // 过生词自己占一件，不挂在生词本下面当一行小字：老师给学生过词都从这里进（Owner 2026-12-23 以为它被去掉了）。
  if (nav.onOpenVocabularyReview) {
    const set = vocabularyReview?.latest ?? undefined
    items.push({
      key: 'vocabulary-review', name: copy.vocabularyReview, count: vocabularyReview && copy.vocabularyReviewMeta(vocabularyReview.count), hint: copy.boardEmpty.vocabularyReview,
      to: { href: href.vocabularyReview(), onOpen: () => nav.onOpenVocabularyReview?.() },
      object: <DeskWordCards empty={!set} layers={deskLayers(vocabularyReview?.count ?? 0)} word={set?.headword ?? ''} />,
      latest: set && { title: set.title, note: set.createdAt ? relativeTimeLabel(set.createdAt) : undefined,
        to: { href: href.vocabularyReview(set.id), onOpen: () => nav.onOpenVocabularyReview?.(set.id) } },
    })
  }

  const pdf = pdfs?.recent[0]
  items.push({
    key: 'pdfs', name: copy.pdfs, count: pdfs && copy.pdfsMeta(pdfs.count), hint: copy.boardEmpty.pdfs,
    to: { href: href.pdfs, onOpen: nav.onOpenPdfs },
    object: <DeskPdfBooklet empty={!pdf} layers={deskLayers(pdfs?.count ?? 0)} title={pdf?.title ?? ''} band={pdf && copy.pdfPages(pdf.pageCount)} />,
    latest: pdf && { title: pdf.title, note: pdf.generatedAt ? relativeTimeLabel(pdf.generatedAt) : undefined, to: { href: href.pdfs, onOpen: nav.onOpenPdfs } },
  })

  const copybook = copybooks?.recent[0]
  items.push({
    key: 'copybooks', name: copy.copybooks, count: copybooks && copy.copybooksMeta(copybooks.count), hint: copy.boardEmpty.copybooks,
    to: { href: href.copybooks, onOpen: nav.onOpenCopybooks },
    object: <DeskCopybook empty={!copybook} layers={deskLayers(copybooks?.count ?? 0)} title={copybook?.title ?? ''} />,
    latest: copybook && { title: copybook.title, note: copybook.updatedAt ? relativeTimeLabel(copybook.updatedAt) : undefined,
      to: { href: href.copybook(copybook.id), onOpen: () => nav.onOpenCopybook(copybook.id) } },
  })
  return items
}

function ShelfSection({ items }: { items: ShelfItem[] }): ReactNode {
  return (
    <section className="my-space-layer" aria-labelledby="my-space-shelf">
      <h2 id="my-space-shelf" className="my-space-layer-label">{copy.shelf}</h2>
      <ul className="my-space-things">
        {items.map(item => (
          <li key={item.key} className="my-space-thing" data-desk-lift="" data-empty={item.latest || item.count ? undefined : ''}>
            <ObjectLink to={item.to} className="my-space-thing-object">{item.object}</ObjectLink>
            <div className="my-space-thing-caption">
              <p className="my-space-thing-head">
                <a href={item.to.href} onClick={follow(item.to.onOpen)} aria-label={item.count ? `${item.name}，${item.count}` : `${item.name}，${copy.stillEmpty}`}>{item.name}</a>
                {item.count && <span className="my-space-muted" aria-hidden="true">{item.count}</span>}
              </p>
              {item.latest
                ? <p className="my-space-thing-latest"><a href={item.latest.to.href} onClick={follow(item.latest.to.onOpen)} title={item.latest.title}>{item.latest.title}</a>{item.latest.note && <span className="my-space-thing-note">{` · ${item.latest.note}`}</span>}</p>
                : !item.count && <p className="my-space-thing-hint">{item.hint}</p>}
              {item.extra && <p className="my-space-thing-extra"><a href={item.extra.to.href} onClick={follow(item.extra.to.onOpen)}>{item.extra.label}</a></p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

// ── 窗外：小海湾 ──

// 页顶天气和小海湾页一样，但总是白天：夜里裁成这一窄条只剩一片灰（2026-12-22 截图比过）；真的早晚在小海湾页里看。

function CoveWindow({ cove, onOpen }: { cove: NonNullable<MySpaceOverview['cove']>; onOpen: () => void }): ReactNode {
  return (
    <a className="my-space-window" href={href.cove} onClick={follow(onOpen)} aria-label={copy.cove}>
      <Suspense fallback={null}>
        <CoveFieldStrip className="my-space-window-scene" model={cove} weather={calendarWeather(cove.today, 'day')} />
      </Suspense>
      <span className="my-space-window-name">{copy.cove}<ChevronRight size={14} /></span>
    </a>
  )
}

function HomeSkeleton(): ReactNode {
  return (
    <div className="my-space-home-skeleton" aria-hidden="true">
      <div className="my-space-open">
        <Skeleton width="100%" height={200} />
        <div className="my-space-open-text"><Skeleton width={160} height={20} /></div>
      </div>
      <div className="my-space-layer">
        <span className="my-space-layer-label"><Skeleton inline width={56} height={10} /></span>
        <div className="my-space-things">
          {[0, 1, 2, 3, 4, 5].map(index => (
            <div className="my-space-thing" key={index}>
              <span className="my-space-thing-object"><Skeleton width={96} height={index === 2 || index === 3 ? 76 : 127} /></span>
              <div className="my-space-thing-caption"><Skeleton width={72} height={12} /></div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function MySpaceHome({ userId, shellNav, nav, onBackToWorkbench, onReturnContentReady }: MySpaceHomeProps): ReactNode {
  const [load, setLoad] = useState<Load>(() => {
    const cached = readCachedOverview(userId)
    return cached ? { state: 'loaded', overview: cached, stale: true } : { state: 'loading' }
  })
  const [refreshing, setRefreshing] = useState(true)
  const requestRef = useRef<AbortController | null>(null)
  const seenReports = useRef(new Set<string>())

  const run = useCallback((controller: AbortController) => {
    requestRef.current = controller
    fetchMySpaceOverview(controller.signal).then((overview) => {
      if (controller.signal.aborted) return
      // 先看着本机那份点了「知道了」，这份还是点之前读的：别把那一行又带回来。
      const reports = overview.echoes?.reports?.filter(row => !seenReports.current.has(row.id))
      if (reports) overview.echoes = { ...overview.echoes, reports }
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

  // 点了「知道了」这一行当场收走；没存上也不打扰，下次来还会看到。
  const [thanks, setThanks] = useState<{ token: number; detail: string } | null>(null)
  const seeReports: ReportSeen = (rows, thanked) => {
    for (const row of rows) seenReports.current.add(row.id)
    void markMemberReportEchoesSeen(rows.map(row => row.id)).catch(() => {})
    if (load.state !== 'loaded') return
    const overview = { ...load.overview, echoes: { ...load.overview.echoes, reports: load.overview.echoes?.reports?.filter(row => !rows.includes(row)) } }
    writeCachedOverview(userId, overview)
    setLoad({ ...load, overview })
    if (thanked) setThanks({ token: Date.now(), detail: thanked })
  }

  const overview = load.state === 'loaded' ? load.overview : null
  const blank = overview !== null && overview.today.rows.length === 0 && Object.keys(overview.shelf).length === 0
  const showStale = load.state === 'loaded' && load.stale && !refreshing
  // 窗：画面挂上以后入口仍只给 owner（外层不给 onOpenCove 就不出）；没有窗时桌上的东西从页题下面开始摆。
  const cove = !waiting && overview?.cove && nav.onOpenCove ? overview.cove : null

  return (
    <div className="my-space-page my-space-home">
      <AppTopbar {...shellNav} onBack={onBackToWorkbench} pageWidth="wide" />
      <main {...pageColumnProps('wide', 'my-space-home-shell my-space-desk')} aria-labelledby="my-space-home-title">
        <div className="my-space-heading">
          <h1 id="my-space-home-title">{copy.pageTitle}</h1>
        </div>

        {showStale && overview && (
          <Notice kind="info" className="my-space-home-notice" action={{ label: copy.retry, onClick: refresh }}>
            {copy.offline(relativeTimeClockLabel(overview.generatedAt))}
          </Notice>
        )}

        {waiting && <SkeletonGate pending={pending} phase={phase} label={copy.loading} skeleton={<HomeSkeleton />} />}

        {!waiting && load.state === 'error' && (
          <EmptyState scene="offline" role="alert" action={{ label: copy.retry, onClick: refresh }}>{load.message}</EmptyState>
        )}

        {!waiting && overview && (
          <>
            <div className="my-space-top" data-window={cove ? '' : undefined}>
              {cove && nav.onOpenCove && <CoveWindow cove={cove} onOpen={nav.onOpenCove} />}
              <NowSection overview={overview} nav={{ ...nav, onOpenSentence: (paperId, sentenceId) => {
                // 点开就算看过：本机留的那份也拿掉这一句，回来时不先闪一下旧的。
                const wishes = overview.echoes?.wishes?.filter(wish => wish.sentenceId !== sentenceId || wish.paperId !== paperId)
                writeCachedOverview(userId, { ...overview, echoes: { ...overview.echoes, wishes } })
                nav.onOpenSentence(paperId, sentenceId)
              } }} blank={blank} onReportSeen={seeReports} />
            </div>
            <ShelfSection items={shelfItems(overview, nav)} />
            {/* 我的进展（二期）：没有作答数据时整层不出。 */}
            <MyProgressSection
              listening={overview.progress.listening ?? null}
              onOpenMistakes={nav.onOpenMistakes ? () => nav.onOpenMistakes?.() : undefined}
            />
          </>
        )}
      </main>
      <ThanksMoment kind="fixed" token={thanks?.token} detail={thanks?.detail} onClose={() => setThanks(null)} />
    </div>
  )
}
