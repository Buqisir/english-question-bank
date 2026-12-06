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
 *   - On expand, if a `primaryGroupId` is known, the row scrolls that
 *     `<li>` into view with a single smooth `scrollIntoView` call. The
 *     scroll runs once per expand (gated by a ref) — never on every render.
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

import { useEffect, useId, useRef, type ReactNode } from 'react'
import { ChevronDown, Paper } from '../icons'
import { DisclosureIcon } from '../icons/MotionIcons'
import { iconMotionInput } from '../icons/motionInput'
import { type QuestionGroupCard } from '../domain/questionBank.ts'
import { collectionDate } from './defaultFeed.ts'
import { paperHeadline } from './paperHeadline.ts'
import type { PaperHitContext, PaperResult, PaperResultGroup } from './aggregatePaperResults.ts'
import { ConciergeGroupCard } from './ConciergeGroupCard.tsx'
import { FluidHoverList } from '../components/FluidHoverList.tsx'
import { Button } from '../shared-ui/Button.tsx'
import { Row } from '../shared-ui/Row.tsx'
import type { SimilarPassagesRequestState } from '../features/similar-passages/SimilarPassagesPanel'
import { SOURCE_TYPE_LABEL } from './sourceTypeLabel.ts'
import { sortByPaperOrder } from '../domain/groupDisplayName.ts'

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
 * Distinct topic-label leaves ("生态环境", not the full
 * "人与自然-自然生态-生态环境" path) across every matched group inside this
 * paper row, in first-seen order. Capped small — this is a scan aid on the
 * collapsed row, not a full topic index.
 */
function buildTopicChips(paper: PaperResult, max = 3): string[] {
  const seen = new Set<string>()
  for (const { group } of paper.groups) {
    const first = group.topicLabels?.[0]
    if (!first) continue
    const leaf = (first.subtopic || first.label.split('-').pop() || '').trim()
    if (leaf) seen.add(leaf)
    if (seen.size >= max) break
  }
  return Array.from(seen)
}

/**
 * Cut 6 — badge wording switches by hit scope. The badge text uses
 * `paper.hitCount` as the dynamic count so existing verify regexes
 * (`/命中\s*\{paper\.hitCount\}\s*[组个]\s*[篇组]/`) keep matching.
 *
 * - 'passage' (V1's only emitted scope): "命中 N 个篇章"
 * - 'paper'   : "试卷匹配 · N 个篇章可选"  (reserved for a future intent)
 * - 'mixed'   : "试卷 + N 个篇章命中"      (reserved for a future intent)
 *
 * The renderer always prints `paper.hitCount` (not `hitContext.hitGroupIds.length`)
 * so we have one statement that ties UI text to the source-of-truth count
 * the existing verify already pins.
 */
function badgePrefix(scope: PaperHitContext['scope']): string {
  if (scope === 'paper') return '试卷匹配 · '
  if (scope === 'mixed') return '试卷 + '
  return '命中 '
}
function badgeSuffix(scope: PaperHitContext['scope']): string {
  if (scope === 'paper') return ' 个篇章可选'
  if (scope === 'mixed') return ' 个篇章命中'
  return ' 个篇章'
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
  onTogglePaper: (key: string) => void
  /** classic-retire-2-detail-view — opens the read-only detail view for a group. */
  onOpenDetail?: (group: QuestionGroupCard) => void
  /** paper-row-browse-entry — opens the whole-paper preview page for this row's paperId (no focusGroupId — from the paper's start). */
  onOpenPaperBrowse?: (paperId: string) => void
  onPaperBrowseIntent?: (paperId: string, owner: string, active: boolean) => void
  /**
   * 'search' rows describe a query outcome（命中）；'feed' rows are plain
   * browsing — nothing was searched, so the badge must not claim a hit.
   */
  variant?: 'search' | 'feed'
  /**
   * C7 (trust-cracks) — 搜索结果年份列去复读: when this row directly follows
   * another row with the same year in a flat search list, the desk passes
   * `hideYear` so the year column renders blank instead of repeating the
   * digits down the column. The row's aria-label always carries the year
   * regardless (see below), so a screen reader loses nothing. Ignored for
   * `variant='feed'` (feed rows already don't render the year column at all —
   * they're grouped under a year head instead).
   */
  hideYear?: boolean
  /** Home-only two-line catalog entry; browse/search retain their compact rows. */
  recentAddition?: boolean

  /** similar-passages-entry (E6): full corpus lookup, single expanded-groupId
   * slot, and its request state — threaded straight through to each row's
   * ConciergeGroupCard so only one card's候选面板 is open at a time across
   * the whole desk (owned by ConciergeDesk, see its own doc comment). */
  questionGroupById: Map<string, QuestionGroupCard>
  expandedSimilarGroupId: string | null
  similarPassagesRequest: SimilarPassagesRequestState | null
  onToggleSimilar: (groupId: string) => void
  onRetrySimilar: () => void
}

export function ConciergePaperRow(props: ConciergePaperRowProps): ReactNode {
  const {
    paper,
    expanded,
    onTogglePaper,
    onOpenDetail,
    onOpenPaperBrowse,
    onPaperBrowseIntent,
    variant = 'search',
    hideYear = false,
    recentAddition = false,
    questionGroupById,
    expandedSimilarGroupId,
    similarPassagesRequest,
    onToggleSimilar,
    onRetrySimilar,
  } = props
  const rowPaperId = onOpenPaperBrowse ? findRowPaperId(paper) : null
  const intentOwner = useId()
  useEffect(() => () => {
    if (!rowPaperId) return
    onPaperBrowseIntent?.(rowPaperId, intentOwner + '/pointer', false)
    onPaperBrowseIntent?.(rowPaperId, intentOwner + '/focus', false)
  }, [intentOwner, onPaperBrowseIntent, rowPaperId])

  const headline = buildHeadline(paper)
  const sourceTypeLabel = buildSourceTypeLabel(paper)
  const collected = recentAddition ? collectionDate(paper.importedAt) : null
  const topicChips = buildTopicChips(paper)
  // 卷内题组一律按卷面顺序排（Owner 2026-12-02：「顺序要一样」），搜索命中只靠深浅区分，不再决定先后。
  const groupBuckets = bucketGroupsBySection(sortByPaperOrder(paper.groups, (item) => item.group))

  // 行头是共用构件 shared-ui/Row（2026-11-15）：整行目标是一个真 <button>（就地展开 / 收起题组，不是去别的页），
  // 盖满行头；「看整卷」是它的兄弟，画在它上面，点它不会展开。原来 article 上的整行 onClick 和「点的是不是键」判断删了。
  // 读屏名字和原来 article 的名字一样：年份 + 卷名（年份列对读屏藏着）。
  const rowLabel = paper.year ? `${paper.year} 年 ${headline}` : headline
  const detailId = `concierge-paper-detail-${paper.key}`

  // Cut 6 — auto-scroll the first hit passage into view on expand.
  //
  // We hold a ref to the actual <li> element of the primary hit group and
  // run a small effect that fires only on the false→true transition of
  // `expanded`. Re-renders while already expanded (e.g. basket toggling)
  // do not re-trigger the scroll. Collapsing clears the gating ref so
  // the next expand fires again.
  const primaryHitRef = useRef<HTMLLIElement | null>(null)
  // 挂载时就已展开（从详情「返回找题」或浏览器后退回来，列表重新挂上）不算「刚展开」：
  // 这时页面要回到离开时的位置（App 的 returnScroll），再滚到命中题组会把它冲掉
  // （实测回到 218，原来在 298；UI 名词调研 2026-12-06「滚动位置恢复」）。
  const lastScrolledForExpandRef = useRef(expanded)
  useEffect(() => {
    if (!expanded) {
      lastScrolledForExpandRef.current = false
      return
    }
    if (lastScrolledForExpandRef.current) return
    if (!paper.hitContext.primaryGroupId) return
    const el = primaryHitRef.current
    if (!el) return
    lastScrolledForExpandRef.current = true
    // Fire on the next frame so the freshly-rendered <li> has its layout
    // box before we scroll. `block: 'nearest'` keeps a row at the top
    // from over-scrolling the page when it's already in view.
    requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: 'auto', block: 'nearest' })
    })
  }, [expanded, paper.hitContext.primaryGroupId])

  const hitIds = new Set(paper.hitContext.hitGroupIds)

  return (
    <article
      className={`concierge-paper-row${expanded ? ' is-expanded' : ''}`}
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
        padding={recentAddition ? 'home' : 'paper'}
        action={{ kind: 'button', label: rowLabel, onClick: () => onTogglePaper(paper.key), expanded, controls: detailId }}
      >
      {variant !== 'feed' && (
        <div className="concierge-paper-year" aria-hidden="true">
          {hideYear ? '' : paper.year ?? '—'}
        </div>
      )}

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
          onClick={() => onTogglePaper(paper.key)}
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
                {headline}
              </span>
            </>
          ) : (
            <div className="concierge-paper-title-line">
              <strong className="concierge-paper-headline" title={headline}>{headline}</strong>
              {paper.year && paper.month && (
                <time className="concierge-paper-sourcetype" dateTime={`${paper.year}-${String(paper.month).padStart(2, '0')}`}>
                  {paper.month}月
                </time>
              )}
              {sourceTypeLabel === '真题' && (
                <span className="concierge-paper-sourcetype">{sourceTypeLabel}</span>
              )}
            </div>
          )}
          {topicChips.length > 0 && (
            <p className="concierge-paper-topics-line" aria-label="题组主题">
              {topicChips.join(' · ')}
            </p>
          )}
        </div>
      </div>

      <div className="concierge-paper-body">
        <p className="concierge-paper-meta">
          {/* feed=库存事实「全卷 · N 篇章」；搜索=命中语义。二者互斥不叠报
              （曾双渲重复报数），且搜索场景 hitCount 是命中数≠篇章总数，
              不得冠「全卷」。 */}
          <span
            className="concierge-paper-hitcount"
            data-ra-hit-scope={paper.hitContext.scope}
          >
            {variant === 'feed'
              ? `${paper.hitCount} 篇章`
              : `${badgePrefix(paper.hitContext.scope)}${paper.hitCount}${badgeSuffix(paper.hitContext.scope)}`}
          </span>
        </p>
        {paper.hitContext.displayReason && (
          <p
            className="concierge-paper-reason"
            title={paper.hitContext.displayReason}
          >
            <span className="concierge-group-reason-label">推荐理由：</span>
            <span>{paper.hitContext.displayReason}</span>
          </p>
        )}
      </div>

      <div className="concierge-paper-actions" aria-label="来源卷操作">
        {recentAddition && collected ? (
          <time className="concierge-recent-date" dateTime={collected.iso}>{collected.label}</time>
        ) : variant === 'feed' ? (
          <span className="concierge-paper-hitcount">{paper.hitCount} 篇章</span>
        ) : null}
        {!rowPaperId && <span className="concierge-paper-hitcount">整卷未上线</span>}
        {/* Owner 2026-11-14 决定 #4：「看整卷」换成 shared-ui/Button。它嵌在行头里（行头才是滑块列表的项），
            滑块停在这一行时它悬停会自己垫一块底（button.css 嵌在行里的键）。 */}
        {rowPaperId && (
          <Button
            tone="strong"
            size="sm"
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
        {variant === 'feed' ? (
          <span className="concierge-row-chevron" aria-hidden="true">
            <ChevronDown size={14} />
          </span>
        ) : (
          <span className="concierge-row-expand-hint" aria-hidden="true">
            {expanded ? '收起' : '展开题组'} <DisclosureIcon size={12} expanded={expanded} />
          </span>
        )}
      </div>
      </Row>

      {expanded && (
        <section
          className="concierge-paper-detail"
          id={detailId}
          aria-live="polite"
        >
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
                  {bucket.rows.map(({ group, reason }) => {
                    const isHit = hitIds.has(group.id)
                    const isPrimaryHit =
                      isHit && group.id === paper.hitContext.primaryGroupId
                    return (
                      <li
                        key={group.id}
                        data-hit={isHit ? 'true' : undefined}
                        data-primary-hit={isPrimaryHit ? 'true' : undefined}
                        ref={isPrimaryHit ? primaryHitRef : null}
                      >
                        <ConciergeGroupCard
                          group={group}
                          reason={reason}
                          onOpenDetail={onOpenDetail}
                          dimmed={!isHit}
                          questionGroupById={questionGroupById}
                          isSimilarPassagesOpen={expandedSimilarGroupId === group.id}
                          similarPassagesRequest={expandedSimilarGroupId === group.id ? similarPassagesRequest : null}
                          onToggleSimilar={onToggleSimilar}
                          onRetrySimilar={onRetrySimilar}
                        />
                      </li>
                    )
                  })}
                </ul>
              </li>
            ))}
          </FluidHoverList>
        </section>
      )}
    </article>
  )
}
