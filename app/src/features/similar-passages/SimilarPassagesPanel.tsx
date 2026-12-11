/**
 * SimilarPassagesPanel — shared "相似篇章" candidate panel
 * (similar-passages-entry, E6).
 *
 * Pure presentational, owns no fetch: the host (QuestionGroupDetailView's
 * detail-page entry, ConciergeGroupCard's search-card entry) owns the
 * `fetchSimilarPassages` lifecycle and hands this component whichever
 * request state it's in — mirrors SimilarQuestionsRailView's split
 * (PaperBrowsePage owns fetch, the view is pure). Renders inline, "hero下方
 * 原地展开" per prototype-passage-entry.html 场景 1/3 (owner 拍板
 * 2026-07-15): head row (title + recipe subhead + 收起), one candidate card
 * per result (title, sourceLabel, reason chips, one immediate 加入草稿卷
 * button — no checkbox/batch selection, unlike the讲评栏 rail which persists
 * a multi-select), a pool-honesty note, and the server's diagnostic
 * `notice` (种子零话题标签的诚实空态) rendered verbatim when present.
 *
 * Styling reuses the `.similar-*` / `.paper-browse-lecture-*` class
 * language already established in
 * app/src/features/paper-browse/paperBrowsePage.css (DESIGN.md §7 — no new
 * color literals invented here); this file adds no CSS import of its own —
 * that stylesheet is part of the single app bundle regardless of route
 * (PaperBrowsePage.tsx is statically imported by App.tsx). The handful of
 * panel-specific rules this component needs
 * (`.similar-passages-panel/-head/-sub`) live alongside the rest of the
 * `.similar-*` block in that same file, not duplicated here.
 *
 * SW-3 parity: a candidate groupId absent from `questionGroupById` (paper-
 * asset analyzed, DB not yet synced) renders thin — disabled add button +
 * title tooltip, still shown (pool honesty, not hidden).
 */
import { useRef, type ReactNode } from 'react'
import { ChevronUp } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { InfoButton } from '../../shared-ui/InfoButton.tsx'
import { DraftAddButton } from '../../shared-ui/DraftAddButton.tsx'
import { Chip } from '../../shared-ui/Chip.tsx'
import { Row } from '../../shared-ui/Row.tsx'
import { SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { useRowReveal } from '../../shared-ui/useRowReveal.ts'
import { SimilarCardSkeletons } from './SimilarCardSkeletons.tsx'
import type { QuestionGroupCard, SimilarPassagesResponse } from '../../domain/questionBank'
import { sendSimilarPassageFeedback, similarFeedbackFields } from '../../services/similarQuestions.ts'
import { groupDisplayName, groupSlot } from '../../domain/groupDisplayName'
import { paperSourceName } from '../../domain/paperSourceName'
import './similarPassagesPanel.css'

export type SimilarPassagesRequestState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: SimilarPassagesResponse }

/** Per-groupType one-line recipe description for the panel subtitle —
 * 篇位 only ever scores for reading (server findSimilarPassages), so only
 * reading's line mentions it (CR SW-4: no overclaiming for the other three).
 * Purely presentational — the real ordering/scoring lives server-side. */
export function similarPassagesRecipeSummary(groupType: string, engine: 'rules' | 'vector' = 'rules'): string {
  // 相似篇章 v3（2026-12-07）：向量引擎按内容相近排，篇位、真题只做微调。
  if (engine === 'vector') {
    return groupType === 'reading' ? '内容相近优先 · 同篇位、真题微调' : '内容相近优先 · 真题微调'
  }
  return groupType === 'reading'
    ? '同话题硬门槛 · 同篇位优先 · 真题优先'
    : '同话题硬门槛 · 真题优先 · 年份新优先'
}

// 配方说明的白话（H4，docs/cuts/ui-hint-layers/spec.md 第 3 节 #2）：常驻的「同话题硬门槛 · 真题优先」这类
// 内部说法不再挂在标题旁，收进 ⓘ 弹层，用老师、学生都看得懂的话写。认不出的段原样留着。
const RECIPE_PLAIN: Record<string, string> = {
  同话题硬门槛: '只找同一话题的',
  同篇位优先: '同一篇位（比如都是阅读 C）的排前面',
  真题优先: '真题排在模拟题前面',
  年份新优先: '年份新的排前面',
  内容相近优先: '内容越相近越靠前',
  '同篇位、真题微调': '同篇位、真题的稍微往前挪',
  真题微调: '真题稍微往前挪',
  同小题题型命中: '先找有同类小题的',
  同话题优先: '同话题的排前面',
}

export function plainRecipeLines(summary: string): string[] {
  return summary
    .split(/\s*(?:·|→)\s*/u)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => RECIPE_PLAIN[part] ?? part)
}

/** 相似篇章 / 配相似的「怎么配的？」弹层正文。 */
export function SimilarRecipeInfo({ summary, seedLine, excludesPaper }: { summary: string; seedLine?: string; excludesPaper?: boolean }) {
  const lines = plainRecipeLines(summary)
  return (
    <>
      {seedLine ? <p>照「{seedLine}」找。</p> : null}
      {lines.length ? <p>{lines.join('；')}。</p> : null}
      {excludesPaper ? <p>不出这份卷里的题。</p> : null}
    </>
  )
}

export type SimilarPassagesPanelProps = {
  /** One-line recipe description shown next to the panel title. Purely
   * presentational — the real ordering/scoring lives server-side. */
  recipeSummary: string
  request: SimilarPassagesRequestState
  questionGroupById: Map<string, QuestionGroupCard>
  onCollapse: () => void
  onRetry: () => void
  /** panel（默认）：原样，首页题组卡下面原地展开。rail：题组详情右侧栏里的紧凑样子（2026-12-07 改版）——
   * 不出配方说明和「收起」（侧栏上方的「相似篇章」键管收起），卡片用中文题组名和卷名短写，只列前 limit 条，
   * 每张只出前两个相似理由（第三个「同话题·…」常常很长，侧栏放不下）。 */
  variant?: 'panel' | 'rail'
  limit?: number
  /** 种子题组 id。给了才记老师的反馈（加入、撤回）。 */
  seedGroupId?: string
  /** 「换一批」：只在向量引擎、库里还有更多相近篇章时出现。 */
  onRefresh?: () => void
  /** 给了就整张卡能点、打开那一篇的详情（2026-12-11 Owner）。卡片用共用的行（shared-ui/Row）：整张是一个真 <a href>，
   * 左键交给这里走站内跳转，中键、新标签照浏览器的来；「加入草稿卷」是它的兄弟，点它不会跳。
   * 只有读得到卡片（card 在）的候选才能点：card 来自服务器按当前账号看得见的题组投影出来的（未公开、软发布的卷
   * 普通账号拿不到），拿不到的照旧是不能点的薄卡，不给打不开的链接。 */
  onOpenDetail?: (card: QuestionGroupCard) => void
}

/** 「同话题·人与自我-生活与学习-社区服务」在窄卡上只看得到前半截，看不到真正相同的那一层。
 * 侧栏只留每条话题的最后一层（「同话题·社区服务」），完整的路径放进 title。 */
function compactTopicReasonLabel(label: string): string {
  const prefix = '同话题·'
  if (!label.startsWith(prefix)) return label
  const leaves = label
    .slice(prefix.length)
    .split('/')
    .map((topic) => topic.split('-').pop()?.trim() || topic.trim())
    .filter(Boolean)
  return leaves.length ? `${prefix}${leaves.join('/')}` : label
}

export function SimilarPassagesPanel(props: SimilarPassagesPanelProps): ReactNode {
  const { request, questionGroupById, onCollapse, onRetry, variant = 'panel', limit, seedGroupId, onRefresh, onOpenDetail } = props
  const rail = variant === 'rail'
  const vector = request.status === 'ready' && request.data.engine === 'vector'
  const recipeSummary = vector
    ? similarPassagesRecipeSummary(request.data.seedProfile.groupType, 'vector')
    : props.recipeSummary
  const remaining = request.status === 'ready'
    ? Math.max(request.data.poolStats.totalInPool - request.data.poolStats.returned, 0)
    : 0
  function recordFeedback(groupId: string, event: 'added' | 'undo' | 'opened') {
    if (!seedGroupId || request.status !== 'ready') return
    sendSimilarPassageFeedback({ event, seedGroupId, ...similarFeedbackFields(request.data, groupId) })
  }
  // 等待第六轮（2026-11-15）：读取中原来是一行「加载中」，换成照真卡画的 3 张灰卡，走门槛（300ms 内不出、出了至少留 500ms，
  // 这期间结果到了也先不换上）。listWaiting = 灰卡那一块还占着位置。
  const pending = request.status === 'loading'
  const listPhase = useDelayedBusy(pending)
  const listWaiting = pending || listPhase === 'waiting'
  // 等待第四轮（2026-11-15）：结果回来时，候选卡从上到下依次淡入（只动透明度）。每次请求回来演一次；
  // 加入草稿卷这类不改 request.status 的变化不演。第六轮起等灰卡走了、真卡挂上那一拍再演。
  const panelRef = useRef<HTMLDivElement>(null)
  useRowReveal(panelRef, '.similar-rcard', request.status === 'ready' && !listWaiting)

  return (
    <div className="similar-passages-panel" data-variant={variant} ref={panelRef}>
      <div className="similar-passages-head">
        <h4 className="paper-browse-lecture-title">相似篇章</h4>
        {!rail && (
          <InfoButton question="怎么配的？" topic="相似篇章配法">
            <SimilarRecipeInfo summary={recipeSummary} />
          </InfoButton>
        )}
        {!rail && (
          <Button tone="quiet" size="sm" className="similar-backlink" onClick={onCollapse}>
            收起 <ChevronUp size={12} aria-hidden="true" />
          </Button>
        )}
      </div>

      {listWaiting && (
        <SkeletonGate pending={pending} phase={listPhase} label="相似篇章加载中" skeleton={<SimilarCardSkeletons variant="panel" />} />
      )}

      {!listWaiting && request.status === 'error' && (
        <Notice kind="error" className="similar-rail-error" action={{ label: '重试', onClick: onRetry }}>
          {request.message}
        </Notice>
      )}

      {!listWaiting && request.status === 'ready' && (
        <>
          {request.data.results.length === 0 ? (
            <p className="paper-browse-lecture-empty">
              {request.data.notice || '库里暂时没有匹配的相似篇章。'}
            </p>
          ) : (
            <div className="similar-rcard-list">
              {(limit ? request.data.results.slice(0, limit) : request.data.results).map((result) => {
                const card = questionGroupById.get(result.groupId)
                const isThin = !card
                const title = rail && card && groupSlot(card) ? groupDisplayName(card) : result.title
                const source = rail && card?.paperName ? paperSourceName(card.paperName) : result.sourceLabel
                const cardInner = (
                  <>
                    <div className="similar-rcard-body">
                      <div className="similar-rcard-title">{title}</div>
                      <div className="similar-rcard-source" title={rail ? result.sourceLabel : undefined}>{source}</div>
                      <div className="similar-rcard-chips">
                        {(rail ? result.reasons.slice(0, 2) : result.reasons).map((reason, index) => (
                          <Chip
                            key={`${reason.kind}-${index}`}
                            className="similar-chip"
                            title={rail && reason.kind === 'topic-match' ? reason.label : undefined}
                          >
                            {rail && reason.kind === 'topic-match' ? compactTopicReasonLabel(reason.label) : reason.label}
                          </Chip>
                        ))}
                      </div>
                    </div>
                    <div className="similar-rcard-actions">
                      {/* Owner 2026-11-14 决定 #17：每张卡片一个键，一页会有好几个，不用雾薄荷主键（每页一处），
                          改成墨字键 strong。详情页上方「加入草稿卷」仍是那一页唯一的主键。
                          走查第四节第 6 条：能加的换成共用加入键（加入后「已加入 · 撤回」就在卡片上），
                          原来点完不管成没成都弹的「已把「…」加入草稿卷」提示条去掉了。 */}
                      {card ? (
                        <DraftAddButton
                          className="similar-btn"
                          target={card}
                          tone="strong"
                          size="sm"
                          onDone={(event) => recordFeedback(result.groupId, event)}
                        />
                      ) : (
                        <Button
                          tone="strong"
                          size="sm"
                          className="similar-btn"
                          disabled={isThin}
                          title="该卷未入库存，暂不能加入"
                        >
                          ＋ 加入草稿卷
                        </Button>
                      )}
                    </div>
                  </>
                )
                return card && onOpenDetail ? (
                  <Row
                    key={result.groupId}
                    as="div"
                    padding="none"
                    className="similar-rcard"
                    data-group-id={result.groupId}
                    action={{
                      kind: 'link',
                      label: `${title}，${source}，打开详情`,
                      href: `?view=detail&groupId=${encodeURIComponent(card.id)}`,
                      // 反馈只记站内左键点开（Row 只在这时调 onNavigate）；中键、修饰键开新标签的不记。只发不等，失败不挡跳转。
                      onNavigate: () => {
                        recordFeedback(card.id, 'opened')
                        onOpenDetail(card)
                      },
                    }}
                  >
                    {cardInner}
                  </Row>
                ) : (
                  <div key={result.groupId} className="similar-rcard" data-group-id={result.groupId}>
                    {cardInner}
                  </div>
                )
              })}
            </div>
          )}
{/* 「库内同话题还剩 N 组」没有对应的动作（规则引擎不给「换一批」），2026-12-08 起不出（H3：说明跟着能做的事走）。 */}
          {/* 向量引擎（v3）没有「同话题」的边界：库里还有就给「换一批」，没有就照服务器的话直说。 */}
          {!rail && vector && request.data.results.length > 0 && (
            <div className="similar-pool-note">
              {remaining > 0 ? (
                <>
                  还有 {remaining} 篇相近
                  {onRefresh && (
                    <Button tone="quiet" size="sm" className="similar-refresh" onClick={onRefresh}>
                      换一批
                    </Button>
                  )}
                </>
              ) : (
                request.data.notice || '库里和这篇相近的就这些'
              )}
            </div>
          )}
        </>
      )}

    </div>
  )
}
