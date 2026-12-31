/**
 * 对象工具条（BUB-376 草稿卷工作台改版，2026-12-06；规格「规范补充：构件」四）。
 *
 * 贴在被选中的那一块自己那一页的右上角，放这块能做的事（草稿卷：换篇、更多）。
 * 一次只有一条，跟着选中走；没选中就没有。
 *
 * - 样子：e2，圆角 12，内边距 4，键间距 2；里面放 Button sm 的文字键，最后一个通常是 Menu（更多）。
 * - 位置：outside（默认）浮在块的右上角外面；块上面紧挨着别的字（第一页卷名）时用 inside，放进块的右上角；
 *   bar：不浮，留在文档流里，由调用处放（草稿卷 2026-12-06 起放在卷面上方一条、滚动时停在窗口顶上）；
 *   band（操作带，2026-12-10 草稿卷第二轮）：纸外面固定的一条（外层 44 高、吸顶，由调用处放），和纸同一条中线；
 *   没选中时调用处放整卷概况，选中时放这一块的名字和操作，带子位置和高度不变，内容原地淡换（--motion-state）。
 *   重排中（busy）不淡出：键照样留在原处，由调用处决定点了怎么说。
 * - 动效：出现用 transition + @starting-style，只变透明度，不挪。连续点不同的块时过渡能从半路接上，
 *   不会每次从头闪一下（emil-design-eng：会被打断的界面用 transition，不用 keyframes）。
 * - busy：卷面在重排时设 true，工具条淡出且点不了，排好再淡回来。
 * - 键盘：role=toolbar，整条只占一个 Tab 停点（roving tabindex），←→ 在键之间走，Home / End 到头尾
 *   （WAI-ARIA toolbar 模式）。键盘事件来自工具条外面（例如「更多」菜单挂在 body 上，React 事件仍沿组件树冒上来）时不管。
 */

import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react'
import './objectToolbar.css'

export type ObjectToolbarProps = {
  /** 读屏名字，写明是哪一块的工具，例如「阅读 A（原卷 C 篇）的工具」。 */
  label: string
  placement?: 'outside' | 'inside' | 'bar' | 'band'
  busy?: boolean
  className?: string
  children: ReactNode
}

const FOCUSABLE = 'button:not([disabled]), a[href]'

export function ObjectToolbar({ label, placement = 'outside', busy = false, className, children }: ObjectToolbarProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const current = useRef(0)
  const itemsOf = () => Array.from(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
  // 每次渲染后重排 tabindex：只有当前那个键是 0，其余 -1。
  useLayoutEffect(() => {
    const items = itemsOf()
    if (current.current >= items.length) current.current = 0
    items.forEach((item, index) => { item.tabIndex = index === current.current ? 0 : -1 })
  })
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const items = itemsOf()
    const at = items.indexOf(event.target as HTMLElement)
    if (at < 0) return
    current.current = at
    items.forEach((item, index) => { item.tabIndex = index === at ? 0 : -1 })
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
    if (!keys.includes(event.key) || !ref.current) return
    if (event.defaultPrevented || !ref.current.contains(event.target as Node)) return
    const items = itemsOf()
    if (!items.length) return
    const at = items.indexOf(document.activeElement as HTMLElement)
    let next = at
    if (event.key === 'ArrowLeft') next = at <= 0 ? items.length - 1 : at - 1
    if (event.key === 'ArrowRight') next = at >= items.length - 1 ? 0 : at + 1
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = items.length - 1
    event.preventDefault()
    items[next]?.focus()
  }
  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={label}
      aria-busy={busy || undefined}
      className={['eqb-object-toolbar', className].filter(Boolean).join(' ')}
      data-placement={placement}
      data-busy={busy ? '' : undefined}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
    >
      {children}
    </div>
  )
}
