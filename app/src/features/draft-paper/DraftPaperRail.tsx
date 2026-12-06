import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from '../../shared-ui/Button.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Chip } from '../../shared-ui/Chip.tsx'
import { SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { useRowReveal } from '../../shared-ui/useRowReveal.ts'
import { Surface } from '../../shared-ui/Surface.tsx'
import type { DraftPaperItem, QuestionGroupCard } from '../../domain/questionBank'
import { groupDisplayName } from '../../domain/groupDisplayName'
import { draftItemLabel } from './draftItemLabel.ts'
import type { SimilarPassagesRequestState } from '../similar-passages/SimilarPassagesPanel'
import { SimilarCardSkeletons } from '../similar-passages/SimilarCardSkeletons.tsx'

/** similar-workbench-swap (E7, plan.md "抽屉"): the swap drawer's own props,
 * kept in this file (not similar-passages/SimilarPassagesPanel.tsx) — plan's
 * 施工要点 3 calls for a sibling view when extending that shared panel with
 * per-card replace/add actions would cost more than it's worth (its `onAdd`
 * contract hands back a full QuestionGroupCard for a client-only basket;
 * this drawer's two actions are both server round-trips keyed by groupId
 * alone, and needs a SECOND action per card, not a single primary one). The
 * `.similar-*` chip/card class language is reused verbatim (DESIGN.md §7 —
 * no new color literal), only the structural wrapper (`.draft-swap-drawer`)
 * and the two-button `.similar-rcard-actions` stack are new.
 */
export type DraftPaperSwapDrawerProps = {
  seedTitle: string
  recipeSummary: string
  request: SimilarPassagesRequestState
  /** groupIds already present as an item in THIS draft paper (including the
   * seed's own item) — disables both actions, C8 "已在草稿卷中" wording. */
  existingGroupIds: Set<string>
  /** Full corpus lookup (App.tsx's questionGroupById, threaded through
   * DraftPaperWorkbench) — a candidate groupId absent here is "thin" (paper
   * asset analyzed, DB not yet synced), same SW-3 parity as
   * SimilarPassagesPanel. */
  questionGroupById: Map<string, QuestionGroupCard>
  onCollapse: () => void
  onRetry: () => void
  onReplace: (candidateGroupId: string) => void
  onAdd: (candidateGroupId: string) => void
}

export function DraftPaperSwapDrawer(props: DraftPaperSwapDrawerProps): ReactNode {
  const { seedTitle, recipeSummary, request, existingGroupIds, questionGroupById, onCollapse, onRetry, onReplace, onAdd } = props
  // 等待第六轮（2026-11-15）：读取中原来是一行「加载中」，换成照真卡画的 3 张灰卡，走门槛（300ms 内不出、出了至少留 500ms，
  // 这期间结果到了也先不换上）。listWaiting = 灰卡那一块还占着位置。
  const pending = request.status === 'loading'
  const listPhase = useDelayedBusy(pending)
  const listWaiting = pending || listPhase === 'waiting'
  // 等待第四轮（2026-11-15）：结果回来时，候选卡从上到下依次淡入（只动透明度）。每次请求回来演一次；
  // 勾选、加入、换篇这些不改 request.status 的变化不演。第六轮起等灰卡走了、真卡挂上那一拍再演。
  const drawerRef = useRef<HTMLDivElement>(null)
  useRowReveal(drawerRef, '.similar-rcard', request.status === 'ready' && !listWaiting)

  return (
    <div className="draft-swap-drawer" ref={drawerRef}>
      <div className="similar-passages-head">
        <h4 className="paper-browse-lecture-title">相似篇章 · {seedTitle}</h4>
        <Button tone="quiet" size="sm" className="similar-backlink" onClick={onCollapse}>
          返回目录
        </Button>
      </div>
      <p className="similar-passages-sub">{recipeSummary}</p>

      {listWaiting && (
        <SkeletonGate pending={pending} phase={listPhase} label="相似篇章加载中" skeleton={<SimilarCardSkeletons variant="drawer" />} />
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
              {request.data.results.map((result) => {
                const group = questionGroupById.get(result.groupId)
                const isThin = !group
                const alreadyInDraft = existingGroupIds.has(result.groupId)
                const disabled = isThin || alreadyInDraft
                const title = alreadyInDraft
                  ? '已在草稿卷中'
                  : isThin
                    ? '该卷未入库存，暂不能加入'
                    : undefined
                return (
                  <div key={result.groupId} className="similar-rcard" data-group-id={result.groupId}>
                    <div className="similar-rcard-body">
                      <div className="similar-rcard-title">{groupDisplayName({ ...group, groupType: group?.groupType ?? request.data.seedProfile.groupType, slotId: result.title })}</div>
                      <div className="similar-rcard-source">{result.sourceLabel}</div>
                    </div>
                    <div className="similar-rcard-actions">
                      {/* Owner 2026-11-14 决定 #17：「替换这篇」每张卡片都有，不用雾薄荷主键（草稿卷页的主键是「导出」），
                          改成墨字键 strong，和下面「加入」同一档。 */}
                      <Button
                        tone="strong"
                        size="sm"
                        className="similar-btn"
                        disabled={disabled}
                        title={title}
                        onClick={() => onReplace(result.groupId)}
                      >
                        ⇄ 替换这篇
                      </Button>
                      <Button
                        tone="strong"
                        size="sm"
                        className="similar-btn"
                        disabled={disabled}
                        title={title}
                        onClick={() => onAdd(result.groupId)}
                      >
                        ＋ 加入
                      </Button>
                    </div>
                    {/* 胶囊第二轮（2026-11-14）：换篇栏只有 208 宽，理由小签挤在标题左栏里，胶囊不折行以后连「同话题：人与自然」
                        都只剩「同话题：…」。这里把这一行挪到卡片底部、两个键下面，跨满整张卡（DraftPaperWorkbench.css .draft-swap-drawer）。
                        首页相似篇章面板（SimilarPassagesPanel.tsx）不动。 */}
                    <div className="similar-rcard-chips similar-rcard-chips--foot">
                      {result.reasons.map((reason, index) => (
                        <Chip key={`${reason.kind}-${index}`} className="similar-chip">
                          {reason.label}
                        </Chip>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          <p className="similar-pool-note">
            库内同话题还剩 {Math.max(request.data.poolStats.totalInPool - request.data.poolStats.returned, 0)} 组
          </p>
        </>
      )}
    </div>
  )
}

/** 换篇抽屉开着时左栏整个换成抽屉（宽 208）。平时的左栏是 72px 页轨（DraftPaperPageRail.tsx，BUB-376 第 4 步）。 */
export type DraftPaperRailProps = {
  items: DraftPaperItem[]
  swapDrawer: Omit<DraftPaperSwapDrawerProps, 'seedTitle'> & { seedItemId: string }
}

export function DraftPaperRail({ items, swapDrawer }: DraftPaperRailProps): ReactNode {
  const swapPanelRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (window.matchMedia('(max-width: 900px)').matches) {
      swapPanelRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
    }
  }, [])
  const seed = items.find(item => item.id === swapDrawer.seedItemId)
  return (
    <Surface as="nav" ref={swapPanelRef} className="draft-paper-rail draft-paper-rail--swap" aria-label="相似篇章候选">
      <DraftPaperSwapDrawer {...swapDrawer} seedTitle={seed ? draftItemLabel(items, seed) : '题组'} />
    </Surface>
  )
}
