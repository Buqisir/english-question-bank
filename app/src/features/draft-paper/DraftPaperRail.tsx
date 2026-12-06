import { ArrowDown, ArrowUp, Grip, Trash } from '../../icons'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { FluidHoverList } from '../../components/FluidHoverList'
import { Button } from '../../shared-ui/Button.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Chip } from '../../shared-ui/Chip.tsx'
import { SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { useRowReveal } from '../../shared-ui/useRowReveal.ts'
import { Row } from '../../shared-ui/Row.tsx'
import { Surface } from '../../shared-ui/Surface.tsx'
import { groupTypeLabel, type DraftPaperItem, type QuestionGroupCard } from '../../domain/questionBank'
import { groupDisplayName, readingLetter } from '../../domain/groupDisplayName'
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

export type DraftPaperRailProps = {
  items: DraftPaperItem[]
  /** 跨页 / 跨面的组：行名后面写一个小字签（「跨页」「跨面」），悬停看原因。只是提示，不给按钮（Owner 2026-12-06）。 */
  crossing?: ReadonlyMap<string, { label: string; reason: string }>
  activeGroupId: string | null
  onItemClick: (groupId: string) => void
  onDragStart: (itemId: string) => void
  onDragEnd: () => void
  onDrop: (targetId: string) => void
  onMoveItem: (itemId: string, direction: -1 | 1) => boolean
  /** 每一项的「移除」：trigger 是被点的那个键，删之前用它定删完焦点落到哪（shared-ui/focusAfterRemoval.ts）。 */
  onDeleteItem: (item: DraftPaperItem, trigger: HTMLButtonElement) => void
  /* workbench-header-unify Locked Decision 5: the "共 N 页 · 双面 M 张"
     真值 text retired from `.draft-paper-meta-row` (which retired along with
     it) and relocates here as a quiet annotation at the rail's top —
     DraftPaperWorkbench.tsx still owns the pageCount/printForm math, this
     component only renders the finished string. */
  metaText?: string
  blankHalf?: boolean
  /* similar-workbench-swap (E7, plan.md "抽屉（rail 原地切换）"): non-null
     swaps the ENTIRE rail body (this nav's content) for the swap drawer —
     "目录 ⇄ 抽屉两态原地切换", never both at once. `<nav>` itself (width/
     sticky positioning) is unchanged either way. */
  swapDrawer?: (Omit<DraftPaperSwapDrawerProps, 'seedTitle'> & { seedItemId: string }) | null
  /** 目录列表（<ul>）的 ref，给草稿卷工作台的 useFlipRows：老师动了顺序时行走过去，不在一帧里换位。 */
  listRef?: Ref<HTMLElement>
}

type ActivePlate = {
  top: number
  left: number
  width: number
  height: number
  motion: 'none' | 'adjacent' | 'relocate'
  revision: number
}

export function DraftPaperRail(props: DraftPaperRailProps): ReactNode {
  const { items, crossing, activeGroupId, onItemClick, onDragStart, onDragEnd, onDrop, onMoveItem, onDeleteItem, metaText, blankHalf, swapDrawer, listRef } = props

  const panelRef = useRef<HTMLDivElement>(null)
  const swapPanelRef = useRef<HTMLElement>(null)
  const swapping = Boolean(swapDrawer)
  const previousActiveGroupIdRef = useRef<string | null>(null)
  const previousPanelRef = useRef<HTMLDivElement | null>(null)
  const [activePlate, setActivePlate] = useState<ActivePlate | null>(null)

  const syncActivePlate = useCallback((animate = false): void => {
    const panel = panelRef.current
    if (!panel || !activeGroupId) {
      setActivePlate(null)
      previousPanelRef.current = panel
      return
    }
    const row = panel.querySelector<HTMLElement>(
      `[data-draft-group-id="${CSS.escape(activeGroupId)}"]`,
    )
    if (!row) {
      setActivePlate(null)
      return
    }

    const previousGroupId = previousActiveGroupIdRef.current
    const previousIndex = previousGroupId
      ? items.findIndex((item) => item.groupId === previousGroupId)
      : -1
    const nextIndex = items.findIndex((item) => item.groupId === activeGroupId)
    const canAnimate = animate && previousPanelRef.current === panel && previousGroupId !== activeGroupId
    const motion = canAnimate && previousIndex >= 0 && nextIndex >= 0
      ? Math.abs(previousIndex - nextIndex) === 1 ? 'adjacent' : 'relocate'
      : 'none'

    previousPanelRef.current = panel
    previousActiveGroupIdRef.current = activeGroupId
    setActivePlate((previous) => ({
      top: row.offsetTop,
      left: row.offsetLeft,
      width: row.offsetWidth,
      height: row.offsetHeight,
      motion,
      revision: motion === 'relocate' ? (previous?.revision ?? 0) + 1 : previous?.revision ?? 0,
    }))
  }, [activeGroupId, items])

  useLayoutEffect(() => {
    syncActivePlate(true)
  }, [activeGroupId, swapDrawer, syncActivePlate])

  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const syncGeometry = (): void => syncActivePlate(false)
    const observer = new ResizeObserver(syncGeometry)
    observer.observe(panel)
    window.addEventListener('resize', syncGeometry)
    return (): void => {
      observer.disconnect()
      window.removeEventListener('resize', syncGeometry)
    }
  }, [swapDrawer, syncActivePlate])

  useEffect(() => {
    if (swapping && window.matchMedia('(max-width: 900px)').matches) {
      swapPanelRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
    }
  }, [swapping])

  // 卷面字母按草稿顺序排，缺失题组不占字母。
  const readingLetterByItemId = new Map(
    items
      .filter((item) => !item.groupMissing && item.questionGroup?.groupType === 'reading')
      .map((item, index) => [item.id, String.fromCharCode(65 + index)]),
  )
  function rowLabel(item: DraftPaperItem) {
    if (item.groupMissing) return '题组已从题库中移除'
    const group = item.questionGroup
    if (!group) return item.groupId
    const paperLetter = readingLetterByItemId.get(item.id)
    return paperLetter && readingLetter(group)
      ? `阅读 ${paperLetter}`
      : groupDisplayName(group)
  }

  if (swapDrawer) {
    const seed = items.find(item => item.id === swapDrawer.seedItemId)
    return (
      <Surface as="nav" ref={swapPanelRef} className="draft-paper-rail draft-paper-rail--swap" aria-label="相似篇章候选">
        <DraftPaperSwapDrawer {...swapDrawer} seedTitle={seed ? rowLabel(seed) : '题组'} />
      </Surface>
    )
  }

  // 卷面上看不到的项：缺题项（题库里没了）。草稿卷的学生卷印全部题组（含听力，draft-paper-v2 spec 第 2 节），
  // 不再有只在某个版本里不印的项。缺题项没有卷面上的「更多题组操作」，左栏是唯一能挪、能删它们的地方。
  const isOffPaper = (item: DraftPaperItem): boolean => item.groupMissing

  // 目录项换成共用行 Row（2026-11-15；记录 design/components-2026-11-13/migrate-rail/README.md）。
  // - 能跳的项（题组在卷上）：整行目标是 <button>（就地把卷面滚到这一组，不离开这一页），名字是行上看得见的字。
  //   原来整项是 role="button" 的 div 自己接 Enter / 空格，现在是真按钮。
  // - 卷面上看不到的项（缺题）：没有可跳的地方，是不可点的行；上移 / 下移 / 移除是行里的键。
  // - 每一项都有「移除」（2026-12-02）：原来只有缺题项有，别的项只能从卷面上的「⋯」移除；
  //   当时有的版本不画听力，听力题组就哪里都删不掉（Owner 报「草稿卷里的题删不掉」）。
  // - 当前项：<li aria-current="location">，白底板（.draft-paper-rail-current）照旧由这里量位置画。
  // - 拖动排序照旧挂在 <li> 上（draggable），类名 draft-paper-rail-item / active / is-missing / is-off-paper 留作脚本挂钩。
  // 列表是 <ul>，不用 RowList：左栏是板里的目录，行间是 4px 空隙、没有分隔线（和整卷页左栏一样），RowList 的分隔线不要。
  return (
    <Surface as="nav" className="draft-paper-rail" aria-label="卷面目录">
      {metaText && <p className="draft-paper-rail-meta">{metaText}</p>}
      {blankHalf && <p className="draft-paper-rail-meta">A3 对折最后一面右半空白</p>}
      {/* 当前项的白底板和列表共用这一层量位置：板是这一层里的第一个，列表（<ul>，从左上角 0,0 起排）画在它上面。 */}
      <div className="draft-paper-rail-panel" ref={panelRef}>
        {activePlate && (
          <span
            key={`active-plate-${activePlate.revision}`}
            aria-hidden="true"
            className={`draft-paper-rail-current draft-paper-rail-current--${activePlate.motion}`}
            style={{
              height: `${activePlate.height}px`,
              transform: `translate(${activePlate.left}px, ${activePlate.top}px)`,
              width: `${activePlate.width}px`,
            }}
          />
        )}
        {/* 滑块停在能跳的项的整行目标上（它和行一样大）；行和行之间 4px 空隙里点一下，FluidHoverList 点的是
            最近那一项的整行目标（原来点的是整项 div），照旧能跳。卷面上看不到的项（不可点）也要算进来、停在 <li> 上，
            否则滑块总挑最近的一项，鼠标停在这种项上会把它上面那一项铺上悬停底（换后第一次实拍看到的）；
            停在这种项上时滑块藏起来（DraftPaperWorkbench.css），不可点的行没有悬停。 */}
        <FluidHoverList
          as="ul"
          axis="y"
          className="draft-paper-rail-list"
          ref={listRef}
          itemSelector=".draft-paper-rail-item > .eqb-row-hit, .draft-paper-rail-item.is-off-paper"
        >
          {items.map((item, index) => {
            const isMissing = item.groupMissing
            const offPaper = isOffPaper(item)
            const sourceLetter = item.questionGroup?.groupType === 'reading'
              ? readingLetter(item.questionGroup) ?? undefined
              : undefined
            const paperLetter = readingLetterByItemId.get(item.id)
            const label = rowLabel(item)
            const sourceNote = !isMissing && sourceLetter && paperLetter ? `原卷 ${sourceLetter} 篇` : ''
            // Keep custom titles and ordering; secondary type/count information lives in the tooltip.
            const groupTypeText = groupTypeLabel[item.questionGroup?.groupType || 'other']
            const questionCount = item.questionGroup?.questionCount || 0
            const rowTitle = isMissing
              ? undefined
              : `${label}${sourceNote ? `（${sourceNote}）` : ''} · ${groupTypeText} · ${questionCount} 题`
            const isActive = activeGroupId === item.groupId
            const crossingTag = offPaper ? undefined : crossing?.get(item.groupId)

            function moveFromRail(trigger: HTMLButtonElement, direction: -1 | 1) {
              const reachesBoundary = index + direction === (direction < 0 ? 0 : items.length - 1)
              if (!onMoveItem(item.id, direction) || !reachesBoundary || document.activeElement !== trigger) return
              trigger.parentElement?.querySelector<HTMLButtonElement>('.draft-paper-rail-remove')?.focus({ preventScroll: true })
            }

            return (
              <Row
                key={item.id}
                className={`draft-paper-rail-item${isActive ? ' active' : ''}${isMissing ? ' is-missing' : ''}${offPaper ? ' is-off-paper' : ''}`}
                padding="none"
                size="sm"
                data-draft-group-id={item.groupId}
                data-flip-key={item.id}
                aria-current={isActive ? 'location' : undefined}
                draggable
                onDragOver={(event) => event.preventDefault()}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move'
                  onDragStart(item.id)
                }}
                onDragEnd={onDragEnd}
                onDrop={(event) => {
                  event.preventDefault()
                  onDrop(item.id)
                }}
                title={rowTitle}
                action={offPaper
                  ? undefined
                  : { kind: 'button', label: sourceNote ? `${label} ${sourceNote}` : label, onClick: () => onItemClick(item.groupId) }}
              >
                <span aria-hidden="true" className="draft-paper-rail-grip">
                  <Grip size={14} />
                </span>
                <span className="draft-paper-rail-label">
                  {label}
                  {sourceNote && <span className="draft-paper-rail-source">{sourceNote}</span>}
                  {crossingTag && <span className="draft-paper-rail-tag" title={crossingTag.reason}>{crossingTag.label}</span>}
                </span>
                <span className="draft-paper-rail-acts">
                  <Button
                    tone="subtle"
                    size="sm"
                    data-rail-move="up"
                    label={`上移：${label}`}
                    title="上移"
                    disabled={index === 0}
                    icon={<ArrowUp size={16} aria-hidden="true" />}
                    onClick={(event) => moveFromRail(event.currentTarget, -1)}
                  />
                  <Button
                    tone="subtle"
                    size="sm"
                    data-rail-move="down"
                    label={`下移：${label}`}
                    title="下移"
                    disabled={index === items.length - 1}
                    icon={<ArrowDown size={16} aria-hidden="true" />}
                    onClick={(event) => moveFromRail(event.currentTarget, 1)}
                  />
                  {/* 删后焦点：把这个键交给 onDeleteItem，删之前定好删完落到哪（DraftPaperWorkbench.tsx removeFromRail）。
                      只有图标，读屏名字带上这一项的名字（「移除：A篇」），几项的键才分得出删哪一项。 */}
                  <Button
                    tone="subtle"
                    size="sm"
                    className="draft-paper-rail-remove"
                    icon={<Trash size={16} aria-hidden="true" />}
                    label={`移除：${label}`}
                    title="移除"
                    onClick={(event) => onDeleteItem(item, event.currentTarget)}
                  />
                </span>
              </Row>
            )
          })}
        </FluidHoverList>
      </div>
      {items.length === 0 && <p className="draft-paper-rail-empty">从搜索结果添加题组。</p>}
    </Surface>
  )
}
