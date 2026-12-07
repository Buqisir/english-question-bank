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
import { DraftAddButton } from '../../shared-ui/DraftAddButton.tsx'
import { Chip } from '../../shared-ui/Chip.tsx'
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
}

export function SimilarPassagesPanel(props: SimilarPassagesPanelProps): ReactNode {
  const { request, questionGroupById, onCollapse, onRetry, variant = 'panel', limit, seedGroupId, onRefresh } = props
  const rail = variant === 'rail'
  const vector = request.status === 'ready' && request.data.engine === 'vector'
  const recipeSummary = vector
    ? similarPassagesRecipeSummary(request.data.seedProfile.groupType, 'vector')
    : props.recipeSummary
  const remaining = request.status === 'ready'
    ? Math.max(request.data.poolStats.totalInPool - request.data.poolStats.returned, 0)
    : 0
  function recordFeedback(groupId: string, event: 'added' | 'undo') {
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
        {!rail && <span className="similar-passages-sub">{recipeSummary}</span>}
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
                return (
                  <div key={result.groupId} className="similar-rcard" data-group-id={result.groupId}>
                    <div className="similar-rcard-body">
                      <div className="similar-rcard-title">{title}</div>
                      <div className="similar-rcard-source" title={rail ? result.sourceLabel : undefined}>{source}</div>
                      <div className="similar-rcard-chips">
                        {(rail ? result.reasons.slice(0, 2) : result.reasons).map((reason, index) => (
                          <Chip key={`${reason.kind}-${index}`} className="similar-chip">
                            {reason.label}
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
                  </div>
                )
              })}
            </div>
          )}
{/* 侧栏只列前几条，「还剩 N 组」对不上看得见的条数，不出。 */}
          {!rail && !vector && (
            <p className="similar-pool-note">
              库内同话题还剩 {remaining} 组
            </p>
          )}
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
