/**
 * 斜杠插入菜单（候选共享组件，BUB-535 讲义台第 2 步；Owner 还没点头，点头前不进 main）。
 *
 * 在空段落里打「/」弹出的插入菜单：接着打字筛选，↑↓ 选，回车插入，Esc 关。参考 Notion、Tiptap suggestion、
 * Slack 的「/」命令。焦点一直留在编辑区（键盘由编辑区转过来），菜单本身不拿焦点：role=listbox，当前项 aria-selected。
 *
 * - 样子：和 Menu 一样的面板（白底 e3，圆角 12，内边距 4，项高 32→这里两行字 44），项的小字说明是做什么用的。
 * - 位置：光标下方 6px，下面放不下翻到上方；左右不出屏。fixed 定位（光标坐标是窗口坐标）。
 * - 点项：mousedown 就插入（不让编辑区失焦）。
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './slashMenu.css'

export type SlashMenuItem = { key: string; label: string; hint?: string }

export type SlashMenuProps = {
  /** 光标位置（窗口坐标）；null 就不显示。 */
  anchor: { left: number; top: number; bottom: number } | null
  items: readonly SlashMenuItem[]
  active: number
  label: string
  /** 没有匹配项时显示的字。 */
  emptyText?: string
  onPick: (key: string) => void
  onActive: (index: number) => void
}

const GAP = 6
const EDGE = 8

export function SlashMenu({ anchor, items, active, label, emptyText = '没有对得上的', onPick, onActive }: SlashMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!anchor || !el) { setPos(null); return }
    const height = el.offsetHeight
    const width = el.offsetWidth
    const left = Math.max(EDGE, Math.min(window.innerWidth - width - EDGE, anchor.left))
    const fitsBelow = anchor.bottom + GAP + height < window.innerHeight - EDGE
    setPos({ left, top: fitsBelow ? anchor.bottom + GAP : Math.max(EDGE, anchor.top - GAP - height) })
  }, [anchor, items.length])
  useLayoutEffect(() => {
    ref.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])
  if (!anchor) return null
  return createPortal(
    <div
      ref={ref}
      role="listbox"
      aria-label={label}
      className="eqb-slash-menu"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      {items.length ? items.map((item, index) => (
        <div
          key={item.key}
          role="option"
          aria-selected={index === active}
          className="eqb-slash-menu-item"
          onMouseDown={(event) => { event.preventDefault(); onPick(item.key) }}
          onMouseMove={() => { if (index !== active) onActive(index) }}
        >
          <span className="eqb-slash-menu-label">{item.label}</span>
          {item.hint && <span className="eqb-slash-menu-hint">{item.hint}</span>}
        </div>
      )) : <div className="eqb-slash-menu-empty">{emptyText}</div>}
    </div>,
    document.body,
  )
}
