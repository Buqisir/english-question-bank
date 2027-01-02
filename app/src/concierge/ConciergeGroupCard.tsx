/**
 * ConciergeGroupCard — one 题组/篇章 row inside the expanded 卷面目录
 * (home-editorial cut retired the old nine-card grid; this component now
 * renders a dense index row, not a card — the file name is kept unchanged
 * per the cut's contract even though the visual is a list row).
 *
 * Carries the teacher-facing actions (加入草稿卷
 * as a `+` icon, plus 相似篇章 / 详情 / 阅读解析 inside a `…` menu).
 * Clicking the row (outside `+` / `…` / the menu) opens the same detail
 * view as the 详情 item.
 *
 * Smallest add unit is still QuestionGroup. There is no per-question add UI.
 */

import { type ReactNode } from 'react'
import { Eye, ReadingAnalysis, Paper, Papers } from '../icons'
import { DraftAddButton } from '../shared-ui/DraftAddButton.tsx'
import { type QuestionGroupCard } from '../domain/questionBank.ts'
import { buildTopicText, compactPassageTitle, compactSummary } from './passageText.ts'
import { Menu, type MenuAction } from '../shared-ui/Menu.tsx'
import { Row, type RowAction } from '../shared-ui/Row.tsx'
import { HighlightText } from '../shared-ui/HighlightText.tsx'
import { HIGHLIGHT_STOP_WORDS } from './passageText.ts'
import { buildPaperBrowseLectureHref, paperBrowseHref } from './paperSurfaceHref.ts'
import { isPlainClick } from '../shared-ui/linkClick.ts'
import {
  SimilarPassagesPanel,
  similarPassagesRecipeSummary,
  type SimilarPassagesRequestState,
} from '../features/similar-passages/SimilarPassagesPanel'

// similar-passages-entry (E6, was similar-entrypoints E3): the four
// groupTypes the v2 passages recipe supports (program.md Q5 — writing
// excluded, no facet). `QuestionGroupCard`'s `groupType` is DB-style
// (domain/questionBank.ts GroupType) — this file is not the domain schema,
// just a display-gate reading the type's existing string values.
const SIMILAR_SUPPORTED_GROUP_TYPES = new Set(['reading', 'cloze', 'seven_choices', 'grammar_cloze'])

export type ConciergeGroupCardProps = {
  group: QuestionGroupCard
  /** 首页找题改版（2026-12-07）：命中的篇章在摘要里标出检索词，代替原来的「推荐理由」一行（AI 写的理由，BUB-324 去掉 AI 后也没了）。 */
  highlightTerms?: readonly string[]
  /** classic-retire-2-detail-view — opens the read-only detail view for this group. */
  onOpenDetail?: (group: QuestionGroupCard) => void
  /** 从「⋯」点了「阅读解析」：链接照常走，只通知一声（搜索记录 BUB-631）。 */
  onOpenAnalysis?: (groupId: string, paperId?: string | null) => void
  /**
   * home-editorial — search-hit rows render at full ink; non-hit rows inside
   * an expanded search result dim to ink-faint instead of the retired
   * green-tint/teal-stripe treatment. Feed rows (browsing, no search) never
   * pass true here — every group in a browse feed is trivially "hit".
   */
  dimmed?: boolean

  /**
   * 搜索结果「篇章在前」（BUB-523）：给了出处就排成两行，第一行讲什么、第二行「阅读 A · 2026 温州二模」。
   * 不给就是卷行展开后的目录行（一行：篇章名 + 摘要）。
   */
  origin?: { paper: string; paperTitle: string; realExam: boolean; reason?: string }
  /** 篇章在前时，「看整卷」收在「⋯」里。 */
  onOpenPaperBrowse?: (paperId: string) => void

  /** similar-passages-entry (E6): full corpus lookup, for resolving a
   * candidate's groupId to a full QuestionGroupCard (加入草稿卷 + SW-3 thin
   * disabled state). Owned by ConciergeDesk. */
  questionGroupById: Map<string, QuestionGroupCard>
  /** similar-passages-entry (E6): true when THIS card's候选面板 is the one
   * currently expanded (ConciergeDesk enforces only one at a time —
   * "切卡自动收起"). */
  isSimilarPassagesOpen: boolean
  /** similar-passages-entry (E6): null until `isSimilarPassagesOpen`, then
   * the shared fetch's request state (owned by ConciergeDesk). */
  similarPassagesRequest: SimilarPassagesRequestState | null
  onToggleSimilar: (groupId: string) => void
  onRetrySimilar: () => void
  /** 相似篇章 v3「换一批」。 */
  onRefreshSimilar?: () => void
}

export function ConciergeGroupCard(props: ConciergeGroupCardProps): ReactNode {
  const {
    group,
    highlightTerms,
    onOpenDetail,
    onOpenAnalysis,
    dimmed,
    origin,
    onOpenPaperBrowse,
    questionGroupById,
    isSimilarPassagesOpen,
    similarPassagesRequest,
    onToggleSimilar,
    onRetrySimilar,
    onRefreshSimilar,
  } = props
  const passageTitle = compactPassageTitle(group)
  const summary = compactSummary(group)
  const topicText = buildTopicText(group)
  // flow-panel 刀 3: 看解析 entry migrates from the old解析页
  // (?view=paper-intelligence&surface=paper...) to the整卷页讲评态
  // (?view=paper-browse&...&lecture=1) via the shared href helper. Stays a
  // plain `<a href>` (native navigation — 中键/新标签可用); no SPA
  // click-intercept here because threading a paper-browse-lecture opener
  // through ConciergeDesk/ConciergePaperRow is out of this cut's Scope
  // whitelist (only ConciergeGroupCard.tsx itself is in-scope for this
  // entry's link shape).
  const paperSurfaceAnalysisHref =
    group.hasPaperSurfaceAnalysis && group.paperSurfaceHref && group.paperSurfaceLabel
      ? buildPaperBrowseLectureHref(group.paperSurfaceHref)
      : null
  // similar-passages-entry (E6, was similar-entrypoints E3 深链导航):「配
  // 相似」→「相似篇章」，深链退役——点击原地展开卡下方的共享候选面板
  // （ConciergeDesk 拥有 fetch，本组件只切换 isSimilarPassagesOpen）。渲染
  // 条件同详情页：只有配方收录的四类题型才出现，写作组隐藏（池子诚实）。
  const similarEligible = SIMILAR_SUPPORTED_GROUP_TYPES.has(group.groupType)

  // 题组行是共用构件 shared-ui/Row（2026-11-15）：能开详情时（onOpenDetail 在），整行目标是一个真 <a href>
  // （去详情页，有自己的地址：中键、新标签照浏览器的来，左键走站内跳转），盖满整行；「+」和「⋯」是它的兄弟，
  // 画在它上面，点它们不会打开详情。原来行上的 onClick 和「点的是不是键」判断删了。
  // 读屏名字以看得见的篇章标题开头。高 44（size="sm"），照原值；和 DESIGN.md 的 48 不一样，提案见设计记录。
  const detailHref = `?view=detail&groupId=${encodeURIComponent(group.id)}`
  const rowAction: RowAction | undefined = onOpenDetail
    ? { kind: 'link', label: origin ? `${summary ? `${summary.replace(/。$/, '')}，` : ''}${passageTitle}，${origin.paper}，打开详情` : `${passageTitle}，打开详情`, href: detailHref, onNavigate: () => onOpenDetail(group) }
    : undefined

  const menuItems: MenuAction[] = []
  if (similarEligible) {
    menuItems.push({
      key: 'similar',
      label: '相似篇章',
      icon: <Papers size={16} aria-hidden="true" />,
      data: { 'data-ra-entry': 'group-card-similar', 'data-ra-group-id': group.id },
      onSelect: () => onToggleSimilar(group.id),
    })
  }
  const paperId = group.canonicalPaperId
  if (origin && paperId && onOpenPaperBrowse) {
    menuItems.push({
      key: 'paper',
      label: '看整卷',
      icon: <Eye size={16} aria-hidden="true" />,
      data: { 'data-open-paper-id': paperId },
      href: paperBrowseHref(paperId),
      onSelect: (event) => {
        if (!isPlainClick(event)) return
        event.preventDefault()
        onOpenPaperBrowse(paperId)
      },
    })
  }
  // 篇章在前的行点整行就是详情，菜单里不再写一遍。
  if (onOpenDetail && !origin) {
    menuItems.push({
      key: 'detail',
      label: '详情',
      icon: <Paper size={16} aria-hidden="true" />,
      href: detailHref,
      onSelect: (event) => {
        if (!isPlainClick(event)) return
        event.preventDefault()
        onOpenDetail(group)
      },
    })
  }
  if (paperSurfaceAnalysisHref) {
    menuItems.push({
      key: 'analysis',
      label: group.paperSurfaceLabel || '阅读解析',
      icon: <ReadingAnalysis size={16} aria-hidden="true" />,
      href: paperSurfaceAnalysisHref,
      onSelect: () => onOpenAnalysis?.(group.id, group.canonicalPaperId),
      data: { 'data-ra-entry': 'group-card', 'data-ra-group-id': group.id },
    })
  }

  return (
    <div
      className={`concierge-group-row${dimmed ? ' is-dim' : ''}`}
      data-layout={origin ? 'passage' : undefined}
      data-group-id={group.id}
    >
      <Row as="div" className="concierge-group-row-line" padding="none" size="sm" action={rowAction}>
        <div className="concierge-group-row-body">
          {origin ? (
            <>
              <strong className="concierge-passage-lead" title={summary || undefined}>
                {summary ? <HighlightText text={summary} terms={highlightTerms ?? []} stopWords={HIGHLIGHT_STOP_WORDS} /> : passageTitle}
              </strong>
              <span className="concierge-passage-origin">
                {summary && <span>{passageTitle}</span>}
                <span title={origin.paperTitle}>{origin.paper}</span>
                {origin.realExam && <span>真题</span>}
                {origin.reason && <span>{origin.reason}</span>}
              </span>
            </>
          ) : (
            <div className="concierge-group-row-main">
              <strong className="concierge-group-row-title" title={passageTitle}>
                {passageTitle}
              </strong>
              {summary && (
                <span className="concierge-group-row-summary" title={summary}>
                  <HighlightText text={summary} terms={highlightTerms ?? []} stopWords={HIGHLIGHT_STOP_WORDS} />
                </span>
              )}
            </div>
          )}
        </div>

        <div className="concierge-group-row-trail">
          {topicText && !origin && <span className="concierge-group-row-topic">{topicText}</span>}
          {/* 走查第四节第 6 条：加入键换成共用 DraftAddButton（紧凑档，加入前只有加号；加入后是「已加入 · 撤回」那块纸）。
              它和整行目标是兄弟、画在整行目标上面（row.css），点它不会打开详情。 */}
          <DraftAddButton
            className="concierge-group-row-add"
            target={group}
            tone="subtle"
            size="sm"
            compact
          />
          {menuItems.length > 0 && <Menu items={menuItems} label="更多操作" triggerClassName="concierge-group-row-menu-trigger" />}
        </div>
      </Row>

      {isSimilarPassagesOpen && similarPassagesRequest && (
        <SimilarPassagesPanel
          recipeSummary={similarPassagesRecipeSummary(group.groupType)}
          request={similarPassagesRequest}
          questionGroupById={questionGroupById}
          onCollapse={() => onToggleSimilar(group.id)}
          onRetry={onRetrySimilar}
          seedGroupId={group.id}
          onRefresh={onRefreshSimilar}
          onOpenDetail={onOpenDetail}
        />
      )}
    </div>
  )
}
