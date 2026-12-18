/**
 * 选字小条（候选共享组件，BUB-535 讲义台第 2 步；Owner 还没点头，点头前不进 main）。
 *
 * 在编辑区里选中一段字时，浮在选区正上方的一条：放「加粗、下划线、着重号……」这类只对选中的字起作用的键。
 * 参考：Notion / Tiptap BubbleMenu / Medium 的选字浮条。和 ObjectToolbar 的分工：ObjectToolbar 管「这一块」，
 * 这条管「这几个字」。
 *
 * - 样子：白底 e3，圆角 12，内边距 4，键间距 2（和 ObjectToolbar 一样的壳），里面放 Button sm。
 * - 位置：选区上方 12px，水平居中；上方放不下（离窗口顶或 avoidTop 不足）、或放上面会压到字而下面不会时，翻到选区下方；左右不出屏。fixed 定位（选区坐标是窗口坐标）。
 * - 焦点：按下键不抢编辑区的焦点（mousedown 默认行为取消），点完选区还在；里面的输入框照常拿焦点。
 * - 键盘：role=toolbar，←→ 在键之间走（和 ObjectToolbar 同一做法）。
 * - 动效：出现只淡入（--motion-state），跟着选区挪时不做过渡。
 */
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './selectionBar.css'

export type SelectionRect = { left: number; right: number; top: number; bottom: number }

export type SelectionBarProps = {
  /** 选区在窗口里的位置；null 就不显示。 */
  rect: SelectionRect | null
  label: string
  children: ReactNode
  /** 窗口顶上被别的东西占着的高度（如吸顶的操作带），小条不往这里放。默认 64。 */
  avoidTop?: number
}

const GAP = 12
const EDGE = 8
const TOP_ROOM = 64

/** 这一块地方底下有没有字：在几个点上找最近的插入点，看它的字是不是正好在这里。 */
function coversText(left: number, top: number, width: number, height: number, self: HTMLElement) {
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }
  if (!doc.caretRangeFromPoint) return false
  for (const fx of [0.15, 0.5, 0.85]) {
    for (const fy of [0.2, 0.8]) {
      const x = left + width * fx
      const y = top + height * fy
      const hit = document.elementFromPoint(x, y)
      if (!hit || self.contains(hit)) continue
      const range = doc.caretRangeFromPoint(x, y)
      if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) continue
      const box = range.getBoundingClientRect()
      if (box.height && y >= box.top && y <= box.bottom) return true
    }
  }
  return false
}

export function SelectionBar({ rect, label, children, avoidTop = TOP_ROOM }: SelectionBarProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!rect || !el) { setPos(null); return }
    const width = el.offsetWidth
    const height = el.offsetHeight
    const center = (rect.left + rect.right) / 2
    const left = Math.max(EDGE, Math.min(window.innerWidth - width - EDGE, center - width / 2))
    const aboveTop = rect.top - height - GAP
    const belowTop = rect.bottom + GAP
    // 放上面会压到上一行字、放下面不会时，放下面（规划验收：不压半行字）。上面放不下也放下面。
    const below = aboveTop < avoidTop
      || (coversText(left, aboveTop, width, height, el) && !coversText(left, belowTop, width, height, el) && belowTop + height < window.innerHeight - EDGE)
    setPos({ left, top: below ? belowTop : aboveTop, below })
  }, [rect, avoidTop])
  if (!rect) return null
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if ((event.target as HTMLElement).tagName === 'INPUT') return
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    event.preventDefault()
    items[(at + (event.key === 'ArrowLeft' ? items.length - 1 : 1)) % items.length]?.focus()
  }
  return createPortal(
    <div
      ref={ref}
      role="toolbar"
      aria-label={label}
      className="eqb-selection-bar"
      data-below={pos?.below || undefined}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      onMouseDown={(event) => { if ((event.target as HTMLElement).tagName !== 'INPUT') event.preventDefault() }}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>,
    document.body,
  )
}
