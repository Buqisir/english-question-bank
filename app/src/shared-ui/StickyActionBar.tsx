/**
 * 吸底操作条（本卷词汇线程，Owner 2026-12-10 同意建为共享构件）。
 *
 * 一排确认、生成之类的键贴在可视区底部，列表再长也不用滚回去找：position: sticky、bottom 0，
 * 上沿一条 1px 分隔线，底色跟着所在的面（桌面 `desk` 或纸面 `paper`），不投影（DESIGN.md §4 板不投影）。
 * - stick="always"：任何宽度都吸底（过生词「选择下一词」的确认条）。
 * - stick="narrow"：只在窄屏（≤640px）吸底，宽屏就是一行普通工具条（本卷词汇的勾选和打印）。
 * 条里怎么排（flex / grid、内衬、键的宽度）由调用处定；吸底时底部要加 env(safe-area-inset-bottom)，也由调用处写进内衬。
 * 打印时不吸底。
 * 吸底时把自己的高度写到根元素的 --eqb-sticky-bar-height 上，底部提示（Toast）抬到条的上方，两者不叠（BUB-386 Fable 12-10）。
 * liftToasts={false}：条吸在某个栏自己的滚动区底部、不在屏幕底边时（整卷页讲评栏底，BUB-522），不抬提示，
 * 也不写根元素——改根元素上的变量会让整页重算样式，开讲评栏那一下实测慢了约 20ms。
 */

import { useCallback, useLayoutEffect, useRef, type HTMLAttributes, type Ref } from 'react'
import './stickyActionBar.css'

// 页面上同时吸底的条（一般只有一条）：取最高的那条写给提示。
const stuckHeights = new Map<HTMLElement, number>()

function publishStuckHeight() {
  const height = Math.max(0, ...stuckHeights.values())
  const root = document.documentElement
  if (height > 0) root.style.setProperty('--eqb-sticky-bar-height', `${Math.ceil(height)}px`)
  else root.style.removeProperty('--eqb-sticky-bar-height')
}

type StickyActionBarProps = HTMLAttributes<HTMLDivElement> & {
  stick?: 'always' | 'narrow'
  surface?: 'desk' | 'paper'
  /** 默认 true：吸底时把高度报给底部提示（Toast）。条不在屏幕底边时给 false。 */
  liftToasts?: boolean
  ref?: Ref<HTMLDivElement>
}

export function StickyActionBar({ stick = 'always', surface = 'desk', liftToasts = true, className, ref, ...rest }: StickyActionBarProps) {
  const own = useRef<HTMLDivElement | null>(null)
  const setRef = useCallback((node: HTMLDivElement | null) => {
    own.current = node
    if (typeof ref === 'function') return ref(node)
    if (ref) ref.current = node
  }, [ref])
  useLayoutEffect(() => {
    const node = own.current
    if (!liftToasts || !node || typeof ResizeObserver === 'undefined') return
    const update = () => {
      // 宽屏上的 narrow 条不吸底（普通工具条），不用抬提示。
      if (getComputedStyle(node).position === 'sticky') stuckHeights.set(node, node.getBoundingClientRect().height)
      else stuckHeights.delete(node)
      publishStuckHeight()
    }
    const observer = new ResizeObserver(update)
    observer.observe(node)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      stuckHeights.delete(node)
      publishStuckHeight()
    }
  }, [stick, liftToasts])
  return (
    <div
      ref={setRef}
      className={className ? `eqb-sticky-action-bar ${className}` : 'eqb-sticky-action-bar'}
      data-stick={stick}
      data-surface={surface}
      {...rest}
    />
  )
}
