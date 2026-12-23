/**
 * ConciergeHomeSections — 首页搜索框下面的三段（DESIGN.md §5 ConciergeDesk，2026-12-23 改版）。
 *
 *   接着做   当前草稿卷（里面有题组时）和最近打开过的篇章（localStorage，见 recentlyOpened.ts）。有内容才出现。
 *   最近上新  刚收录的整卷，整行点进整卷。
 *   今天翻到  库里每天固定的一篇。
 *
 * 三段的行一个写法：第一行说「是什么」（这篇讲什么、这是哪套卷），第二行说「从哪来」，整行只有一个去处，行首不放图标。
 * 宽屏「接着做」「最近上新」左右并排，窄屏上下排（App.css .home-sections）。
 */

import { useEffect, useId, useMemo, useState, type HTMLAttributes, type ReactNode } from 'react'
import { Row, RowList } from '../shared-ui/Row.tsx'
import { groupTypeLabel, type DraftPaperSummary, type QuestionGroupCard } from '../domain/questionBank.ts'
import { fetchDraftPapers } from '../services/draftPapers.ts'
import { ChevronRight } from '../icons'
import { pickDailyPassage } from './dailyPassage.ts'
import { collectionDate } from './defaultFeed.ts'
import { homePaperName, homePaperOrigin } from './homePaperName.ts'
import type { PaperResult } from './aggregatePaperResults.ts'
import { buildTopicText, compactPassageTitle, compactSummary } from './passageText.ts'
import { representativeTopics } from './representativeTopics.ts'
import { relativeTimeLabel, type RecentlyOpenedEntry } from './recentlyOpened.ts'

const RECENT_PASSAGE_LIMIT = 3

/** "阅读 C" — the same passage label the group index uses, with a space before the letter so it reads as a label. */
function passageLabel(group: QuestionGroupCard): string {
  const compact = compactPassageTitle(group)
  const letter = compact.match(/^([A-G])篇$/)
  if (letter) return `${groupTypeLabel.reading.slice(0, 2)} ${letter[1]}`
  return compact
}

function paperOrigin(group: QuestionGroupCard): string {
  return homePaperOrigin(group.paperName, group.region, group.year || null)
}

/** 篇章行的两行字：第一行这篇讲什么（没有摘要就是题型），第二行题型和出处。 */
function passageLines(group: QuestionGroupCard): { title: string; detail: string } {
  const label = passageLabel(group)
  const summary = compactSummary(group)
  if (summary) return { title: summary.replace(/。$/, ''), detail: `${label} · ${paperOrigin(group)}` }
  return { title: label, detail: [paperOrigin(group), buildTopicText(group)].filter(Boolean).join(' · ') }
}

function HomeSection({ name, label, aside, children }: { name: string; label: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="home-section" data-home-section={name} aria-label={label}>
      <div className="home-section-head">
        <h2 className="home-section-label">{label}</h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

type HomeRowProps = {
  /** 标题后的弱墨年份（卷名自己没写年份时才有）；卷名放最前，一列扫下来先看到学校和地方。 */
  year?: number | null
  title: string
  /** 完整的名字，鼠标停上去看。 */
  fullTitle?: string
  detail?: string
  aside?: ReactNode
  action?: string
  /** 这一行打开的页的地址（详情、整卷、草稿卷），整行目标是 <a href>。 */
  href: string
  onOpen: () => void
  rowProps?: HTMLAttributes<HTMLElement> & { [key: `data-${string}`]: string }
}

// 首页行是共用构件 shared-ui/Row：<li> 本身是行，整行目标是一个真 <a href>（中键、新标签照浏览器的来，左键走站内跳转）。
// 行里没有次要键。读屏名字就是行上看得见的字。
function HomeRow({ year, title, fullTitle, detail, aside, action, href, onOpen, rowProps }: HomeRowProps) {
  return (
    <Row
      {...rowProps}
      className="home-row home-row--no-icon"
      padding="home"
      action={{ kind: 'link', label: [year ? `${title} ${year}` : title, detail, action].filter(Boolean).join('，'), href, onNavigate: onOpen }}
    >
      <span className="home-row-text">
        <span className="home-row-title" title={fullTitle}>
          {title}
          {year && <span className="home-row-year">{year}</span>}
        </span>
        {detail && <span className="home-row-detail">{detail}</span>}
      </span>
      <span className="home-row-aside">
        {aside && <span className="home-row-time">{aside}</span>}
        {action && <span className="home-row-action">{action}</span>}
        <span className="home-row-chevron" aria-hidden="true"><ChevronRight size={14} /></span>
      </span>
    </Row>
  )
}

const detailHref = (group: QuestionGroupCard) => `?view=detail&groupId=${encodeURIComponent(group.id)}`

export type HomeContinueSectionProps = {
  questionGroupById: Map<string, QuestionGroupCard>
  recentlyOpened: RecentlyOpenedEntry[]
  /** Current draft paper id and its group count, as App.tsx already derives them for the draft pill. */
  draftPaperId: string | null
  draftGroupCount: number
  onOpenDetail: (group: QuestionGroupCard) => void
  onOpenDraftPaper: (draftPaperId: string) => void
}

export function HomeContinueSection({
  questionGroupById,
  recentlyOpened,
  draftPaperId,
  draftGroupCount,
  onOpenDetail,
  onOpenDraftPaper,
}: HomeContinueSectionProps) {
  const showDraft = Boolean(draftPaperId) && draftGroupCount > 0
  // Keyed by draft id so a switched draft never shows the previous title.
  const [draftSummaries, setDraftSummaries] = useState<Record<string, DraftPaperSummary>>({})
  const draftSummary = draftPaperId ? draftSummaries[draftPaperId] ?? null : null
  useEffect(() => {
    if (!showDraft || !draftPaperId) return
    let cancelled = false
    fetchDraftPapers()
      .then((drafts) => {
        const found = drafts.find((draft) => draft.id === draftPaperId)
        if (!cancelled && found) setDraftSummaries((prev) => ({ ...prev, [found.id]: found }))
      })
      .catch(() => {
        /* the row still renders with its title fallback */
      })
    return () => {
      cancelled = true
    }
  }, [showDraft, draftPaperId, draftGroupCount])

  const recentPassages = useMemo(
    () => recentlyOpened
      .map((entry) => ({ entry, group: questionGroupById.get(entry.id) }))
      .filter((item): item is { entry: RecentlyOpenedEntry; group: QuestionGroupCard } => Boolean(item.group))
      .slice(0, RECENT_PASSAGE_LIMIT),
    [recentlyOpened, questionGroupById],
  )

  if (!showDraft && recentPassages.length === 0) return null

  return (
    <HomeSection name="continue" label="接着做">
      <RowList className="home-row-list">
        {showDraft && draftPaperId && (
          <HomeRow
            title={draftSummary?.title || '草稿卷'}
            fullTitle={draftSummary?.title}
            detail={draftSummary ? `草稿卷 · ${draftGroupCount} 题组` : `${draftGroupCount} 题组`}
            aside={draftSummary ? relativeTimeLabel(`${draftSummary.updatedAt.replace(' ', 'T')}Z`) : undefined}
            action="继续组卷"
            href={`?view=draft-paper&draftPaperId=${encodeURIComponent(draftPaperId)}`}
            onOpen={() => onOpenDraftPaper(draftPaperId)}
          />
        )}
        {recentPassages.map(({ entry, group }) => (
          <HomeRow
            key={group.id}
            {...passageLines(group)}
            aside={relativeTimeLabel(entry.at)}
            href={detailHref(group)}
            onOpen={() => onOpenDetail(group)}
          />
        ))}
      </RowList>
    </HomeSection>
  )
}

export type HomeRecentPapersProps = {
  papers: PaperResult[]
  topicFrequency: ReadonlyMap<string, number>
  onOpenPaperBrowse: (paperId: string) => void
  /** 鼠标停住或键盘焦点落在一行上，先把整卷取回来（和卷行「看整卷」同一套）。 */
  onPaperBrowseIntent?: (paperId: string, owner: string, active: boolean) => void
}

function HomePaperRow({ paper, aside, topicFrequency, onOpenPaperBrowse, onPaperBrowseIntent }: Omit<HomeRecentPapersProps, 'papers'> & { paper: PaperResult; aside?: string }) {
  const paperId = paper.groups[0]?.group.canonicalPaperId ?? ''
  const owner = useId()
  useEffect(() => () => {
    onPaperBrowseIntent?.(paperId, `${owner}/pointer`, false)
    onPaperBrowseIntent?.(paperId, `${owner}/focus`, false)
  }, [onPaperBrowseIntent, owner, paperId])
  const { year, name } = homePaperName(paper.paperName, paper.region, paper.year)
  return (
    <HomeRow
      year={year}
      title={name}
      fullTitle={paper.paperName}
      detail={representativeTopics(paper, topicFrequency).join(' · ')}
      aside={aside}
      href={`?view=paper-browse&paperId=${encodeURIComponent(paperId)}`}
      onOpen={() => onOpenPaperBrowse(paperId)}
      rowProps={{
        'data-open-paper-id': paperId,
        onPointerEnter: event => { if (event.pointerType !== 'touch') onPaperBrowseIntent?.(paperId, `${owner}/pointer`, true) },
        onPointerLeave: () => onPaperBrowseIntent?.(paperId, `${owner}/pointer`, false),
        onFocus: event => { if (event.target.matches(':focus-visible')) onPaperBrowseIntent?.(paperId, `${owner}/focus`, true) },
        onBlur: () => onPaperBrowseIntent?.(paperId, `${owner}/focus`, false),
      }}
    />
  )
}

/** 最近上新：几套都是同一天收录的，日期只在段标题旁写一次；不是同一天才写到各行。 */
export function HomeRecentPapers({ papers, ...rest }: HomeRecentPapersProps) {
  const dates = papers.map(paper => collectionDate(paper.importedAt))
  const sameDay = dates.length > 1 && dates.every(date => date?.iso === dates[0]?.iso) ? dates[0] : null
  if (papers.length === 0) return null
  return (
    <HomeSection
      name="recent"
      label="最近上新"
      aside={sameDay && <time className="home-section-date" dateTime={sameDay.iso}>{sameDay.label}</time>}
    >
      <RowList className="home-row-list">
        {papers.map((paper, index) => (
          <HomePaperRow key={paper.key} paper={paper} aside={sameDay ? undefined : dates[index]?.label.replace('收录', '')} {...rest} />
        ))}
      </RowList>
    </HomeSection>
  )
}

export type HomeDailyPassageProps = {
  questionGroups: QuestionGroupCard[]
  onOpenDetail: (group: QuestionGroupCard) => void
}

export function HomeDailyPassage({ questionGroups, onOpenDetail }: HomeDailyPassageProps) {
  const group = useMemo(() => pickDailyPassage(questionGroups), [questionGroups])
  if (!group) return null
  return (
    <HomeSection name="daily" label="今天翻到">
      <RowList className="home-row-list">
        <HomeRow
          {...passageLines(group)}
          href={detailHref(group)}
          onOpen={() => onOpenDetail(group)}
        />
      </RowList>
    </HomeSection>
  )
}
