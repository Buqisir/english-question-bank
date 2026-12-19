// 纸面上面的一层（和纸一起缩放）：块拖柄、拖动时的落点线、选中文本框的框和手柄、吸附参考线。
// 位置全用不缩放的纸面坐标算：第 p 页的顶 = p ×（页高 + 页间距），版心再往里挪 22mm / 20mm。
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { DndContext, PointerSensor, useDraggable, useSensor, useSensors, type DragMoveEvent, type DragStartEvent } from '@dnd-kit/core'
import { Move, QuestionBank } from '../../icons'
import { BlockDragHandle } from '../../shared-ui/BlockDragHandle.tsx'
import { ResizeHandle } from '../../shared-ui/ResizeHandle.tsx'
import { HANDOUT_COL2_X_PX, HANDOUT_PAGE, MM_TO_PX } from '../../../../shared/handout/handoutStyles.mjs'
import { KIND_NAMES } from './handoutCatalog'
import type { HandoutEngine, HandoutEngineState, HandoutFragGeom } from './handoutEngine'
import { snapBox, snapWidth, type SnapBox } from './handoutSnap'

const BODY_TOP = HANDOUT_PAGE.bodyTopMm * MM_TO_PX
const BODY_LEFT = HANDOUT_PAGE.bodyLeftMm * MM_TO_PX
const PAGE_H = HANDOUT_PAGE.heightMm * MM_TO_PX

type Drop = { index: number; y: number; x: number; w: number }

function DraggableHandle({ id, top, left, label, dragging }: { id: string; top: number; left: number; label: string; dragging: boolean }) {
  const { attributes, listeners, setNodeRef } = useDraggable({ id })
  return (
    <BlockDragHandle
      ref={setNodeRef}
      label={label}
      dragging={dragging}
      className="handout-drag-handle"
      style={{ top, left }}
      {...attributes}
      {...listeners}
    />
  )
}

export function HandoutOverlay({ engine, state, scale, gap, pagesRef, stale, onRefresh, onPickExample }: {
  engine: HandoutEngine
  state: HandoutEngineState
  scale: number
  gap: number
  pagesRef: React.RefObject<HTMLDivElement | null>
  /** 原题有新版的资源块：块右上角放「换成新版」。 */
  stale?: ReadonlySet<string>
  onRefresh?: (id: string) => void
  /** 空的例题卡：题面占位处放「从题库选题」（卡里一有字就不放）。 */
  onPickExample?: (id: string) => void
}) {
  const stride = PAGE_H + gap
  const [hover, setHover] = useState<HandoutFragGeom | null>(null)
  const [dragIds, setDragIds] = useState<string[] | null>(null)
  const [drop, setDrop] = useState<Drop | null>(null)
  const [chipAt, setChipAt] = useState<{ x: number; y: number } | null>(null)
  const [guides, setGuides] = useState<{ page: number; x: number | null; y: number | null } | null>(null)
  const indexOf = useMemo(() => new Map(state.outline.map((item, index) => [item.id, index])), [state.outline])
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))

  const toPaper = (clientX: number, clientY: number) => {
    const rect = pagesRef.current?.getBoundingClientRect()
    if (!rect) return null
    return { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale }
  }

  // 鼠标停在哪一块上（只看竖直位置，所以从块挪到左边页边的拖柄上时柄不会消失）。
  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      if (dragIds) return
      const at = toPaper(event.clientX, event.clientY)
      if (!at || at.x < BODY_LEFT - 48 || at.x > BODY_LEFT + HANDOUT_PAGE.bodyWidthMm * MM_TO_PX + 24) { setHover(null); return }
      const page = Math.floor(at.y / stride)
      const ly = at.y - page * stride - BODY_TOP
      const right = at.x - BODY_LEFT > HANDOUT_COL2_X_PX
      const hit = state.frags.find(frag => frag.page === page && ly >= frag.y && ly < frag.y + frag.h && (frag.col === null || (frag.col === 1) === right))
      setHover(current => (current?.id === hit?.id && current?.page === hit?.page ? current : hit ?? null))
    }
    window.addEventListener('mousemove', onMove, { passive: true })
    return () => window.removeEventListener('mousemove', onMove)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.frags, scale, stride, dragIds])

  const dropAt = (y: number): Drop => {
    const page = Math.max(0, Math.min(state.pageCount - 1, Math.floor(y / stride)))
    const ly = y - page * stride - BODY_TOP
    const onPage = state.frags.filter(frag => frag.page === page && frag.col !== 1)
    const width = HANDOUT_PAGE.bodyWidthMm * MM_TO_PX
    for (const frag of onPage) {
      if (ly < frag.y + frag.h / 2) return { index: indexOf.get(frag.id) ?? 0, y: page * stride + BODY_TOP + frag.y, x: BODY_LEFT, w: width }
    }
    const all = state.frags.filter(frag => frag.page === page)
    if (!all.length) return { index: state.outline.length, y: page * stride + BODY_TOP, x: BODY_LEFT, w: width }
    const lastIndex = Math.max(...all.map(frag => indexOf.get(frag.id) ?? 0))
    const bottom = Math.max(...all.map(frag => frag.y + frag.h))
    return { index: lastIndex + 1, y: page * stride + BODY_TOP + bottom, x: BODY_LEFT, w: width }
  }

  const onDragStart = (event: DragStartEvent) => {
    const id = String(event.active.id)
    const ids = state.selectedIds.includes(id) ? state.selectedIds : [id]
    if (!state.selectedIds.includes(id)) engine.select(id)
    setDragIds(ids)
  }
  const onDragMove = (event: DragMoveEvent) => {
    const start = event.activatorEvent as PointerEvent
    const cx = start.clientX + event.delta.x
    const cy = start.clientY + event.delta.y
    setChipAt({ x: cx, y: cy })
    const at = toPaper(cx, cy)
    if (at) setDrop(dropAt(at.y))
  }
  const onDragEnd = () => {
    if (dragIds && drop) engine.moveBlocksTo(dragIds, drop.index)
    setDragIds(null)
    setDrop(null)
    setChipAt(null)
  }
  const onDragCancel = () => {
    setDragIds(null)
    setDrop(null)
    setChipAt(null)
  }

  // 拖柄放在哪一块：鼠标停着的那块；没停在块上就放选中的那块。
  const handleFrag = hover ?? (state.selectedId ? state.frags.find(frag => frag.id === state.selectedId) ?? null : null)
  const handleKind = handleFrag ? state.outline[indexOf.get(handleFrag.id) ?? -1]?.kind : undefined
  const dragLabel = dragIds && dragIds.length > 1 ? `${dragIds.length} 块` : dragIds ? KIND_NAMES[state.outline[indexOf.get(dragIds[0]) ?? 0]?.kind ?? 'text'] : ''

  // ---------- 文本框 ----------
  const floatGeom = state.selectedFloat ? state.floats.find(item => item.id === state.selectedFloat) ?? null : null
  const moving = useRef<{ x: number; y: number; w: number; page: number; cx: number; cy: number; h: number } | null>(null)
  const othersOn = (page: number): SnapBox[] => state.floats
    .filter(item => item.id !== floatGeom?.id && item.page === page)
    .map(item => ({ x: item.x / MM_TO_PX, y: item.y / MM_TO_PX, w: item.w / MM_TO_PX, h: item.h / MM_TO_PX }))
  const startFloat = (clientX: number, clientY: number) => {
    if (!floatGeom) return
    const item = engine.floatOf(floatGeom.id)
    if (!item) return
    moving.current = { x: item.x, y: item.y, w: item.w, page: floatGeom.page, cx: clientX, cy: clientY, h: floatGeom.h / MM_TO_PX }
  }
  const onGripDown = (event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    startFloat(event.clientX, event.clientY)
  }
  const onGripMove = (event: ReactPointerEvent<HTMLElement>) => {
    const start = moving.current
    if (!start || !floatGeom) return
    const dx = (event.clientX - start.cx) / scale / MM_TO_PX
    const dy = (event.clientY - start.cy) / scale / MM_TO_PX
    const absTop = start.page * stride / MM_TO_PX + start.y + dy
    const page = Math.max(0, Math.min(state.pageCount - 1, Math.floor((absTop + start.h / 2) * MM_TO_PX / stride)))
    const y = absTop - page * stride / MM_TO_PX
    const snapped = snapBox({ x: start.x + dx, y, w: start.w, h: start.h }, othersOn(page))
    setGuides({ page, x: snapped.guideX, y: snapped.guideY })
    engine.setFloatGeom(floatGeom.id, { page, x: snapped.x, y: snapped.y, w: start.w }, false)
    lastGeom.current = { page, x: snapped.x, y: snapped.y, w: start.w }
  }
  const lastGeom = useRef<{ page: number; x: number; y: number; w: number } | null>(null)
  const onGripUp = () => {
    if (moving.current && floatGeom && lastGeom.current) engine.setFloatGeom(floatGeom.id, lastGeom.current, true)
    moving.current = null
    lastGeom.current = null
    setGuides(null)
  }
  const onResizeStart = () => {
    if (!floatGeom) return
    const item = engine.floatOf(floatGeom.id)
    if (item) moving.current = { x: item.x, y: item.y, w: item.w, page: floatGeom.page, cx: 0, cy: 0, h: floatGeom.h / MM_TO_PX }
  }
  const onResize = (dx: number) => {
    const start = moving.current
    if (!start || !floatGeom) return
    const raw = Math.max(20, Math.min(170, start.w + dx / scale / MM_TO_PX))
    const snapped = snapWidth({ x: start.x, y: start.y, w: raw, h: start.h }, othersOn(start.page))
    setGuides({ page: start.page, x: snapped.guideX, y: null })
    lastGeom.current = { page: start.page, x: start.x, y: start.y, w: snapped.w }
    engine.setFloatGeom(floatGeom.id, lastGeom.current, false)
  }
  const onResizeStep = (dir: -1 | 1, big: boolean) => {
    if (!floatGeom) return
    const item = engine.floatOf(floatGeom.id)
    if (item) engine.setFloatGeom(item.id, { page: item.page, x: item.x, y: item.y, w: item.w + dir * (big ? 10 : 2) }, true)
  }

  // 空例题卡的题面占位处：量出题面那一栏在纸上的位置，挂一个「从题库选题」。
  const [pickAt, setPickAt] = useState<{ id: string; x: number; y: number }[]>([])
  useEffect(() => {
    if (!onPickExample) return
    // 引擎排完版才有新位置，下一帧再量。
    const frame = requestAnimationFrame(() => {
      const root = pagesRef.current
      const rect = root?.getBoundingClientRect()
      if (!root || !rect) return
      const blank = (rows: { t: string }[][]) => rows.every(row => row.every(run => !run.t.trim()))
      const empty = engine.recipe().blocks.filter(block => block.type === 'example' && !block.ref && blank(block.stem) && blank(block.analysis) && blank([block.source]))
      const next = empty.flatMap((block) => {
        const field = root.querySelector<HTMLElement>(`.hd-frag[data-bid="${block.id}"] [data-field="stem"]`)
        if (!field) return []
        const box = field.getBoundingClientRect()
        return [{ id: block.id, x: (box.right - rect.left) / scale, y: (box.top - rect.top) / scale }]
      })
      setPickAt(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    })
    return () => cancelAnimationFrame(frame)
  }, [engine, state, scale, onPickExample, pagesRef])
  const pickChips = onPickExample ? pickAt.map(item => (
    <button
      key={`pick-${item.id}`}
      type="button"
      className="handout-ex-pick"
      style={{ top: item.y, left: item.x }}
      onPointerDown={event => event.stopPropagation()}
      onClick={() => onPickExample(item.id)}
    >
      <QuestionBank size={14} aria-hidden="true" />从题库选题
    </button>
  )) : null

  const staleChips = stale && onRefresh ? [...stale].map((id) => {
    const frag = state.frags.find(item => item.id === id)
    if (!frag) return null
    return (
      <button
        key={id}
        type="button"
        className="handout-res-stale"
        style={{ top: frag.page * stride + BODY_TOP + frag.y, left: BODY_LEFT + HANDOUT_PAGE.bodyWidthMm * MM_TO_PX }}
        onClick={() => onRefresh(id)}
        title="原题改过了：换成原题现在的样子（可以撤销）"
      >
        换成新版
      </button>
    )
  }) : null

  return (
    <div className="handout-overlay">
      {staleChips}
      {pickChips}
      <DndContext sensors={sensors} onDragStart={onDragStart} onDragMove={onDragMove} onDragEnd={onDragEnd} onDragCancel={onDragCancel}>
        {handleFrag && !floatGeom && (
          <DraggableHandle
            id={handleFrag.id}
            label={`拖动排序：${handleKind ? KIND_NAMES[handleKind] : '这一块'}`}
            dragging={!!dragIds}
            top={handleFrag.page * stride + BODY_TOP + handleFrag.y}
            left={BODY_LEFT + (handleFrag.col === 1 ? HANDOUT_COL2_X_PX : 0) - 28}
          />
        )}
        {/* 跟手的小签：自己放在 body 上（纸面在缩放层里，fixed 会跟着缩放层走）。 */}
        {dragIds && chipAt && createPortal(
          <div className="handout-drag-chip" style={{ position: 'fixed', left: chipAt.x + 12, top: chipAt.y - 14, zIndex: 70, pointerEvents: 'none' }}>{`移动 ${dragLabel}`}</div>,
          document.body,
        )}
      </DndContext>
      {drop && <div className="handout-drop-line" style={{ top: drop.y - 1, left: drop.x, width: drop.w }} />}
      {floatGeom && (
        <div
          className="handout-float-frame"
          style={{ top: floatGeom.page * stride + floatGeom.y, left: floatGeom.x, width: floatGeom.w, height: floatGeom.h }}
        >
          {/* 整圈边框都能按住拖（四条看不见的边，光标变成移动）。 */}
          {(['top', 'bottom', 'left', 'right'] as const).map(side => (
            <div
              key={side}
              className="handout-float-edge"
              data-side={side}
              onPointerDown={onGripDown}
              onPointerMove={onGripMove}
              onPointerUp={onGripUp}
              onPointerCancel={onGripUp}
            />
          ))}
          <button
            type="button"
            className="handout-float-grip"
            aria-label="拖动文本框"
            title="拖动文本框"
            onPointerDown={onGripDown}
            onPointerMove={onGripMove}
            onPointerUp={onGripUp}
            onPointerCancel={onGripUp}
          >
            <Move size={14} aria-hidden="true" />
          </button>
          <ResizeHandle
            label="调文本框宽度"
            style={{ right: -5, top: 'calc(50% - 11px)' }}
            onStart={onResizeStart}
            onResize={onResize}
            onEnd={onGripUp}
            onStep={onResizeStep}
          />
        </div>
      )}
      {guides && guides.x !== null && (
        <div className="handout-guide handout-guide--v" style={{ top: guides.page * stride, left: guides.x * MM_TO_PX, height: PAGE_H }} />
      )}
      {guides && guides.y !== null && (
        <div className="handout-guide handout-guide--h" style={{ top: guides.page * stride + guides.y * MM_TO_PX, left: 0, width: HANDOUT_PAGE.widthMm * MM_TO_PX }} />
      )}
    </div>
  )
}
