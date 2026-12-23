/**
 * ConciergePaperRow — top-level row of the V1.1 concierge stream.
 *
 * Each row represents a 来源卷/原卷 (one bucket of question groups grouped by
 * paperName + year + region + source signature). Click to expand/collapse;
 * inside, render one ConciergeGroupCard per matching question group, grouped
 * by 部分 header into a 卷面目录 list (home-editorial cut — the old 9-card
 * grid is retired).
 *
 * No fetch happens on expand — we render what we already have from the search
 * hits.
 *
 * Cut 6 additions:
 *   - Badge wording is driven by `paper.hitContext.scope`, not by reason text.
 *   - Every inner <li> for a hit group carries `data-hit="true"` so the
 *     stylesheet can highlight it with a small accent (left rule + warm tint).
 *   - (Retired by BUB-499: expanding no longer scrolls the primary hit
 *     into view — the clicked row is the eye's anchor and must not move.)
 *
 * home-editorial additions:
 *   - A dedicated year column (行首独立列) replaces the year prefix that used
 *     to live inside the headline text.
 *   - round 2 (方向 C): for `variant='feed'` the year column retires again —
 *     the desk now groups feed rows under a year group head ("2026 · N 套"),
 *     so repeating the year per-row would be redundant weight. The column
 *     stays for `variant='search'` (flat, ungrouped results list). Gated via
 *     a `data-variant` attribute rather than an extra class on the row's own
 *     className (verify-concierge-desk.mjs pins that template literal to
 *     exactly `concierge-paper-row${expanded ? ' is-expanded' : ''}`).
 *   - The five-groupType strip is retired in favor of a fixed "全卷 · N 篇章"
 *     line (N = paper.hitCount, which already equals paper.groups.length).
 *   - Topic chips move from pill badges to a plain text line under the
 *     headline.
 *   - The explicit "展开题组"/"收起" button is retired; the whole row stays
 *     clickable (unchanged handler) and a hover/focus-reveal text hint
 *     replaces the button at the row's trailing edge.
 *   - Groups inside the expanded detail are bucketed by a best-effort "部分"
 *     header parsed from `group.section` (see `parseSectionGroupLabel`).
 */

import { memo, useEffect, useId, type ReactNode } from 'react'
import { ChevronDown, Eye, Paper } from '../icons'
import { DisclosureIcon } from '../icons/MotionIcons'
import { iconMotionInput } from '../icons/motionInput'
import { type QuestionGroupCard } from '../domain/questionBank.ts'
import { collectionDate } from './defaultFeed.ts'
import { paperHeadline } from './paperHeadline.ts'
import { shortPaperName } from './paperShortName.ts'
import { compactPassageTitle, compactSummary, HIGHLIGHT_STOP_WORDS, topicLeaf } from './passageText.ts'
import type { PaperResult, PaperResultGroup } from './aggregatePaperResults.ts'
import { ConciergeGroupCard } from './ConciergeGroupCard.tsx'
import { FluidHoverList } from '../components/FluidHoverList.tsx'
import { Button } from '../shared-ui/Button.tsx'
import { Row } from '../shared-ui/Row.tsx'
import { Fold } from '../shared-ui/Fold.tsx'
import { HighlightText } from '../shared-ui/HighlightText.tsx'
import { excerptHighlightTerms, excerptSegments } from './passageLocateHits.ts'
import type { SimilarPassagesRequestState } from '../features/similar-passages/SimilarPassagesPanel'
import { SOURCE_TYPE_LABEL } from './sourceTypeLabel.ts'
import { sortByPaperOrder } from '../domain/groupDisplayName.ts'
import { communityLine, communityShortLine, useCommunityUsage } from '../features/community/communityUsage.ts'

// 只显示服务器检索的理由行（BUB-502）；本地检索的「讲X的 C 篇」原来就不在这一行显示，保持不变。
const SERVER_REASON = /^(讲到：|原文出现 )/

function buildSourceTypeLabel(paper: PaperResult): string {
  if (!paper.sourceType) return ''
  return SOURCE_TYPE_LABEL[paper.sourceType] || ''
}

/** Year-stripped, region-deduped headline — see paperHeadline.ts. */
function buildHeadline(paper: PaperResult): string {
  if (paper.isFallback) return '其他来源'
  if (paper.key.startsWith('canonical:')) return paper.paperName
  return paperHeadline(paper.paperName, paper.region, paper.year)
}

/**
 * 首页找题改版第 3 条（2026-12-07）：行上显示去掉套话的短卷名，月份已有小标签时连月份也去掉。
 * 完整卷名留在 title 和整卷页。
 */
function buildShortHeadline(paper: PaperResult, headline: string): string {
  if (paper.isFallback) return headline
  // 整卷行（canonical）的 headline 是原卷名，年份还在前面；年份已在组头或行首，这里先去掉。
  const withoutYear = paper.year ? headline.replace(new RegExp(`^\\s*${paper.year}\\s*年?\\s*`), '') || headline : headline
  const short = shortPaperName(withoutYear, { stripMonth: Boolean(paper.year && paper.month) }) || headline
  // 1 月的全国统一考试只有浙江在考（BUB-324 Owner 2026-12-03 第 2 条按这条认卷），原卷名里没有地名，这里按月份认作浙江卷；
  // 推断，不是数据里存的，所以 title 里写明。
  if (short === '全国统一考试' && paper.month === 1) return '浙江卷'
  return short
}

function headlineTitle(paper: PaperResult, shortHeadline: string): string {
  const full = paper.paperName || shortHeadline
  return shortHeadline === '浙江卷' && !full.includes('浙江') ? `${full}（1 月考试，按月份认作浙江卷）` : full
}


/**
 * Distinct topic-label leaves ("生态环境", not the full
 * "人与自然-自然生态-生态环境" path) across every matched group inside this
 * paper row, in first-seen order. Capped small — this is a scan aid on the
 * collapsed row, not a full topic index.
 */
function buildTopicChips(paper: PaperResult, topicFrequency?: ReadonlyMap<string, number>, max = 3): string[] {
  // 首页找题第二轮（2026-12-07）：取全卷所有篇章的所有子主题（不只每篇第一个），去重；
  // 给了全库出现次数时，少见的排前面（「大型体育赛事」比「个人生活」更能说明这套卷）。同次数保持卷内顺序。
  const leaves: string[] = []
  const seen = new Set<string>()
  for (const { group } of paper.groups) {
    for (const label of group.topicLabels ?? []) {
      const leaf = topicLeaf(label)
      if (leaf && !seen.has(leaf)) {
        seen.add(leaf)
        leaves.push(leaf)
      }
    }
  }
  if (!topicFrequency) return leaves.slice(0, max)
  return leaves
    .map((leaf, index) => ({ leaf, index, count: topicFrequency.get(leaf) ?? 0 }))
    .sort((a, b) => a.count - b.count || a.index - b.index)
    .slice(0, max)
    .map((item) => item.leaf)
}

/** Only whole-paper Screen admission advertises a whole-paper entry. */
function findRowPaperId(paper: PaperResult): string | null {
  return paper.groups[0]?.group.canonicalPaperId || null
}

/**
 * home-editorial — best-effort "部分" header parsed from `group.section`
 * (e.g. "第三部分 语言运用/完形填空" → "第三部分 语言运用"). Unparseable
 * sections return null and their groups fall into a header-less bucket
 * rendered inline (never crash, never render an empty catalog).
 */
function parseSectionGroupLabel(section: string | undefined): string | null {
  const raw = (section || '').trim()
  if (!raw) return null
  const partMatch = raw.match(/^(第[一二三四五六七八九十百]+部分[^/]*)/)
  if (partMatch) return partMatch[1].trim()
  const slashIndex = raw.indexOf('/')
  if (slashIndex > 0) return raw.slice(0, slashIndex).trim()
  return null
}

type GroupBucket = {
  label: string | null
  rows: PaperResultGroup[]
}

/**
 * Groups arrive already in paper order (see sortByPaperOrder); a new bucket
 * starts only when the parsed section label changes from the previous row,
 * so consecutive header-less rows collapse into one flat, header-less
 * bucket instead of one bucket per row.
 */
function bucketGroupsBySection(groups: PaperResultGroup[]): GroupBucket[] {
  const buckets: GroupBucket[] = []
  for (const item of groups) {
    const label = parseSectionGroupLabel(item.group.section)
    const last = buckets[buckets.length - 1]
    if (last && last.label === label) {
      last.rows.push(item)
    } else {
      buckets.push({ label, rows: [item] })
    }
  }
  return buckets
}

export type ConciergePaperRowProps = {
  paper: PaperResult
  expanded: boolean
  /** 第二个参数：这次是不是键盘按的（click 的 detail 为 0），键盘展开不走位。 */
  onTogglePaper: (key: string, input?: { keyboard: boolean }) => void
  /** classic-retire-2-detail-view — opens the read-only detail view for a group. */
  onOpenDetail?: (group: QuestionGroupCard) => void
  /** 点了某个题组的「阅读解析」，只通知（搜索记录 BUB-631）。 */
  onOpenAnalysis?: (groupId: string, paperId?: string | null) => void
  /** paper-row-browse-entry — opens the whole-paper preview page for this row's paperId (no focusGroupId — from the paper's start). */
  onOpenPaperBrowse?: (paperId: string) => void
  onPaperBrowseIntent?: (paperId: string, owner: string, active: boolean) => void
  /**
   * 'search' rows describe a query outcome（命中）；'feed' rows are plain
   * browsing — nothing was searched, so the badge must not claim a hit.
   */
  variant?: 'search' | 'feed'
  /** Home-only two-line catalog entry; browse/search retain their compact rows. */
  recentAddition?: boolean
  /** 浏览：篇章数和大多数卷一样时不显示（首页找题改版第 4 条）。 */
  showGroupCount?: boolean
  /** 搜索：在命中摘要里加底色的词。 */
  highlightTerms?: readonly string[]
  /** 搜索：所有命中都是同一种非阅读题型时，篇章名（「完形填空」）每行都一样，不显示。 */
  hideHitName?: boolean
  /** 全库每个子主题出现在几个篇章里，用来挑「这套卷最有代表性的主题」。 */
  topicFrequency?: ReadonlyMap<string, number>

  /** similar-passages-entry (E6): full corpus lookup, single expanded-groupId
   * slot, and its request state — threaded straight through to each row's
   * ConciergeGroupCard so only one card's候选面板 is open at a time across
   * the whole desk (owned by ConciergeDesk, see its own doc comment). */
  questionGroupById: Map<string, QuestionGroupCard>
  expandedSimilarGroupId: string | null
  similarPassagesRequest: SimilarPassagesRequestState | null
  onToggleSimilar: (groupId: string) => void
  onRetrySimilar: () => void
  onRefreshSimilar?: () => void
}

function ConciergePaperRowView(props: ConciergePaperRowProps): ReactNode {
  const {
    paper,
    expanded,
    onTogglePaper,
    onOpenDetail,
    onOpenAnalysis,
    onOpenPaperBrowse,
    onPaperBrowseIntent,
    variant = 'search',
    recentAddition = false,
    showGroupCount = true,
    highlightTerms = [],
    hideHitName = false,
    topicFrequency,
    questionGroupById,
    expandedSimilarGroupId,
    similarPassagesRequest,
    onToggleSimilar,
    onRetrySimilar,
    onRefreshSimilar,
  } = props
  const rowPaperId = onOpenPaperBrowse ? findRowPaperId(paper) : null
  const intentOwner = useId()
  useEffect(() => () => {
    if (!rowPaperId) return
    onPaperBrowseIntent?.(rowPaperId, intentOwner + '/pointer', false)
    onPaperBrowseIntent?.(rowPaperId, intentOwner + '/focus', false)
  }, [intentOwner, onPaperBrowseIntent, rowPaperId])

  const headline = buildHeadline(paper)
  const shortHeadline = buildShortHeadline(paper, headline)
  const sourceTypeLabel = buildSourceTypeLabel(paper)
  const collected = recentAddition ? collectionDate(paper.importedAt) : null
  const topicChips = buildTopicChips(paper, topicFrequency)
  // 卷内题组一律按卷面顺序排（Owner 2026-12-02：「顺序要一样」），搜索命中只靠深浅区分，不再决定先后。
  const groupBuckets = bucketGroupsBySection(sortByPaperOrder(paper.groups, (item) => item.group))

  // 行头是共用构件 shared-ui/Row（2026-11-15）：整行目标是一个真 <button>（就地展开 / 收起题组，不是去别的页），
  // 盖满行头；「看整卷」是它的兄弟，画在它上面，点它不会展开。原来 article 上的整行 onClick 和「点的是不是键」判断删了。
  // 读屏名字和原来 article 的名字一样：年份 + 卷名（年份列对读屏藏着）。
  const rowLabel = paper.year ? `${paper.year} 年 ${headline}` : headline
  const detailId = `concierge-paper-detail-${paper.key}`

  // 展开后不再自动滚到命中篇章（全站过渡一期 BUB-499，规矩「被点的那一行不动」）：原来展开后
  // 再滚一帧（手机实测 14ms 变高、24ms 又滚 244px，两帧错位），被点的行跑出眼睛的位置。
  // 命中篇章仍有 data-hit 底色和 data-primary-hit 标记，用户自己往下看。

  // 社区「N 人用过」（规划 C1）：满 3 人才有字；首页「最近上新」行那个位置放收录日期，不加。
  const usagePaperId = recentAddition ? null : findRowPaperId(paper)
  // 「12 人用过 · 6 人评 · 值得做 83% · 比高考略难」（C1 + C2），没满门槛的那段不出。
  const community = useCommunityUsage([usagePaperId])
  const usedBy = communityLine(community.paper(usagePaperId), community.paperRating(usagePaperId))
  const usedByShort = communityShortLine(community.paper(usagePaperId), community.paperRating(usagePaperId))
  const hitIds = new Set(paper.hitContext.hitGroupIds)
  // 2026-12-07 Owner 定 C 版：卷行右边只在草稿卷已用过这套卷的篇章时提一句（讲评数每套卷都一样，不列）。
  // 只给浏览 / 搜索卷行；首页「最近上新」行不在这次范围里，不加。
  const inDraftCount = recentAddition ? 0 : paper.groups.filter(({ group }) => group.draftPaperButtonState === 'in_current_draft').length
  // 收起时卷行下面列出最多 2 篇命中的篇章（名称 + 截一句摘要，命中词加底色），代替原来的「命中 N 个篇章 / 推荐理由」。
  const hitRows = sortByPaperOrder(paper.groups.filter(({ group }) => hitIds.has(group.id)), (item) => item.group).slice(0, expanded ? 0 : 2)

  return (
    <article
      className={`concierge-paper-row${expanded ? ' is-expanded' : ''}`}
      data-paper-row-key={paper.key}
      data-variant={variant}
      data-recent={recentAddition || undefined}
      data-canonical={paper.key.startsWith('canonical:') || undefined}
      // CR should-watch 收口：年份列 aria-hidden 后，行级 label 补回年份，
      // 屏幕阅读器才能区分同名不同年卷。
      aria-label={rowLabel}
      {...iconMotionInput}
    >
      <Row
        as="div"
        className="concierge-paper-row-head"
        padding={recentAddition ? 'home' : variant === 'feed' ? 'dense' : 'paper'}
        size={!recentAddition && variant === 'feed' ? 'sm' : 'md'}
        action={{ kind: 'button', label: rowLabel, onClick: (event) => onTogglePaper(paper.key, { keyboard: event.detail === 0 }), expanded, controls: detailId }}
      >

      <div className="concierge-paper-anchor">
        {recentAddition && (
          <span className="home-row-icon" aria-hidden="true">
            <Paper size={16} />
          </span>
        )}
        {/* 搜索结果行首的小箭头：键盘和读屏走整行目标（上面 Row 的 action），这个只留给鼠标（样子、悬停都不变），
            不进 Tab 顺序、对读屏藏起来，免得同一件事念两遍、按两次 Tab。 */}
        <button
          type="button"
          className={`concierge-row-expand${expanded ? ' open' : ''}`}
          onClick={(event) => onTogglePaper(paper.key, { keyboard: event.detail === 0 })}
          aria-expanded={expanded}
          aria-controls={detailId}
          aria-hidden="true"
          tabIndex={-1}
          title={expanded ? '收起来源卷' : '展开来源卷'}
        >
          <DisclosureIcon kind="branch" size={14} expanded={expanded} />
        </button>
        <div className="concierge-paper-anchor-text">
          {recentAddition ? (
            <>
              {/* 原来标题本身是一个展开键；2026-11-15 起整行目标（Row 的 action）就是展开键，标题回成一行字。 */}
              <span className="concierge-recent-title">
                {paper.year && <span className="concierge-recent-year">{paper.year}</span>}
                <span title={headlineTitle(paper, shortHeadline)}>{shortHeadline}</span>
              </span>
            </>
          ) : (
            <div className="concierge-paper-title-line">
              {variant !== 'feed' && paper.year && (
                <span className="concierge-paper-inline-year" aria-hidden="true">{paper.year}</span>
              )}
              <strong className="concierge-paper-headline" title={headlineTitle(paper, shortHeadline)}>{shortHeadline}</strong>
              {paper.year && paper.month && (
                <time className="concierge-paper-sourcetype" dateTime={`${paper.year}-${String(paper.month).padStart(2, '0')}`}>
                  {paper.month}月
                </time>
              )}
              {sourceTypeLabel === '真题' && (
                <span className="concierge-paper-sourcetype">{sourceTypeLabel}</span>
              )}
              {/* 窄屏行尾只放得下两个图标，「草稿卷已用」挪到卷名这一行；宽屏这份藏起来，用行尾那份（同时只出一份，读屏不念两遍）。 */}
              {inDraftCount > 0 && <span className="concierge-paper-indraft" data-at="title">已用 {inDraftCount} 篇</span>}
              {usedByShort && <span className="concierge-paper-usedby" data-at="title" title={usedBy ?? undefined}>{usedByShort}</span>}
            </div>
          )}
          {variant === 'feed' && topicChips.length > 0 && (
            <p className="concierge-paper-topics-line" aria-label="题组主题">
              {topicChips.join(' · ')}
            </p>
          )}
          {variant !== 'feed' && hitRows.length > 0 && (
            <ul className="concierge-paper-hits" aria-label="命中的篇章">
              {hitRows.map(({ group, reason, excerpt, unpublished, locateKind }) => {
                const summary = compactSummary(group)
                return (
                  <li key={group.id} className="concierge-paper-hit" data-locate={locateKind}>
                    {!hideHitName && <span className="concierge-paper-hit-name">{compactPassageTitle(group)}</span>}
                    {reason && SERVER_REASON.test(reason) && <span className="concierge-paper-hit-why">{reason}</span>}
                    {unpublished && <span className="concierge-paper-sourcetype" title="软发布，只有管理账号看得到">未公开</span>}
                    {/* 找原卷（F1）：带空原文里命中的句子，逐字对上的片段垫底色；听力原文作答前不露，只说命中在哪。 */}
                    {excerpt ? (
                      <span lang="en" className="concierge-paper-hit-excerpt">
                        <span className="concierge-paper-hit-text">
                          {excerptSegments(excerpt.text).map((segment, index) => segment.kind === 'blank' ? (
                            <span key={index} className="concierge-excerpt-blank" aria-label={segment.number ? `第 ${segment.number} 空` : '空'}>
                              {segment.number}
                            </span>
                          ) : (
                            <HighlightText key={index} text={segment.text} terms={excerptHighlightTerms(excerpt.highlights)} />
                          ))}
                        </span>
                      </span>
                    ) : locateKind === 'transcript' ? (
                      <span className="concierge-paper-hit-text">听力原文里有这段</span>
                    ) : locateKind ? null : (
                      summary && <HighlightText className="concierge-paper-hit-text" text={summary} terms={highlightTerms} stopWords={HIGHLIGHT_STOP_WORDS} snippet={64} />
                    )}
                  </li>
                )
              })}
              {hitIds.size > hitRows.length && (
                <li className="concierge-paper-hit concierge-paper-hit-more">还有 {hitIds.size - hitRows.length} 篇命中，展开看全部</li>
              )}
            </ul>
          )}
        </div>
      </div>

      <div className="concierge-paper-actions" aria-label="来源卷操作">
        {inDraftCount > 0 && <span className="concierge-paper-indraft" data-at="actions">草稿卷已用 {inDraftCount} 篇</span>}
        {usedBy && <span className="concierge-paper-usedby" data-at="actions">{usedBy}</span>}
        {recentAddition && collected ? (
          <time className="concierge-recent-date" dateTime={collected.iso}>{collected.label}</time>
        ) : variant === 'feed' && showGroupCount ? (
          <span className="concierge-paper-hitcount">{paper.hitCount} 篇章</span>
        ) : null}
        {!rowPaperId && <span className="concierge-paper-hitcount">整卷未上线</span>}
        {/* Owner 2026-11-14 决定 #4：「看整卷」换成 shared-ui/Button。它嵌在行头里（行头才是滑块列表的项），
            滑块停在这一行时它悬停会自己垫一块底（button.css 嵌在行里的键）。 */}
        {rowPaperId && (
          <Button
            tone="strong"
            size="sm"
            className="concierge-open-paper"
            icon={<Eye size={14} aria-hidden="true" />}
            data-open-paper-id={rowPaperId}
            onPointerEnter={event => {
              if (event.pointerType !== 'touch') onPaperBrowseIntent?.(rowPaperId, intentOwner + '/pointer', true)
            }}
            onPointerLeave={() => onPaperBrowseIntent?.(rowPaperId, intentOwner + '/pointer', false)}
            onFocus={event => {
              if (event.currentTarget.matches(':focus-visible')) onPaperBrowseIntent?.(rowPaperId, intentOwner + '/focus', true)
            }}
            onBlur={() => onPaperBrowseIntent?.(rowPaperId, intentOwner + '/focus', false)}
            onClick={() => onOpenPaperBrowse?.(rowPaperId)}
          >
            看整卷
          </Button>
        )}
        <span className="concierge-row-chevron" aria-hidden="true">
          <ChevronDown size={14} />
        </span>
      </div>
      </Row>

      {/* 折叠块（全站过渡二期 BUB-500）：展开时这一行不动，内容原地淡入、跟着下面那一行的上边露出来，下面的行走过去；
          收起反过来。改开合前由 ConciergeDesk 在点击处理里 armFlip。收起时外层留着（hidden），aria-controls 一直指得到。 */}
      <Fold as="section" open={expanded} id={detailId} className="concierge-paper-detail" aria-live="polite">
          <FluidHoverList
            as="ul"
            className="concierge-group-index"
            itemSelector=".concierge-group-row-line"
            gapClick={false}
            aria-label={variant === 'feed' ? '该卷的题组' : '该卷命中的题组'}
          >
            {groupBuckets.map((bucket, bucketIndex) => (
              <li key={bucket.label ?? `flat-${bucketIndex}`} className="concierge-group-index-bucket">
                {bucket.label && (
                  <div className="concierge-group-section-head">{bucket.label}</div>
                )}
                <ul className="concierge-group-index-rows">
                  {bucket.rows.map(({ group }) => {
                    const isHit = hitIds.has(group.id)
                    const isPrimaryHit =
                      isHit && group.id === paper.hitContext.primaryGroupId
                    return (
                      <li
                        key={group.id}
                        data-hit={isHit ? 'true' : undefined}
                        data-primary-hit={isPrimaryHit ? 'true' : undefined}
                      >
                        <ConciergeGroupCard
                          group={group}
                          highlightTerms={isHit ? highlightTerms : undefined}
                          onOpenDetail={onOpenDetail}
                          onOpenAnalysis={onOpenAnalysis}
                          dimmed={!isHit}
                          questionGroupById={questionGroupById}
                          isSimilarPassagesOpen={expandedSimilarGroupId === group.id}
                          similarPassagesRequest={expandedSimilarGroupId === group.id ? similarPassagesRequest : null}
                          onToggleSimilar={onToggleSimilar}
                          onRetrySimilar={onRetrySimilar}
                          onRefreshSimilar={onRefreshSimilar}
                        />
                      </li>
                    )
                  })}
                </ul>
              </li>
            ))}
          </FluidHoverList>
      </Fold>
    </article>
  )
}

// memo：长列表里展开一行只重画变了的行（全站过渡二期 BUB-500）。ConciergeDesk 传进来的回调都是稳定的。
export const ConciergePaperRow = memo(ConciergePaperRowView)
