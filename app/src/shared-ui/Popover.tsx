/**
 * 非模态浮层构件（BUB-376 草稿卷工作台改版，2026-12-06；规格「规范补充：构件」二）。
 *
 * 用在草稿卷的「目录」：开着时页面照常能滚、能点卷面。Dialog 是模态的（锁住页面），这里不合适。
 *
 * - 样子：e3，圆角 12，宽由调用处给（className / style）。
 * - 位置：贴着触发键放（默认在右边、顶对齐），放不下翻到对面，不出屏。
 * - 动效：从触发键那一侧长出来（transform-origin 指向触发键）。鼠标打开走「出现·面板」；
 *   键盘打开（instant）不带动效，见 DESIGN §5「有用才动」。
 * - 规矩：Esc 关上，焦点回触发键；点外面关上，焦点不抢；不锁滚动；role=dialog、aria-modal=false。
 *   打开后焦点给 initialFocusRef（没给就给面板本身）。
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { autoUpdate, computePosition, flip, offset, shift, type Placement } from '@floating-ui/react-dom'
import './popover.css'

export type PopoverProps = {
  open: boolean
  /** 要关的时候调（Esc、点外面）。reason 用来区分要不要把焦点还给触发键。 */
  onClose: (reason: 'escape' | 'outside') => void
  /** 触发键：浮层贴着它放，Esc 关上后焦点回到它，点它不算点外面。 */
  anchorRef: RefObject<HTMLElement | null>
  /** 读屏名字。 */
  label: string
  placement?: Placement
  /** 上下（或左右）都放不下时，改放另外两侧；再不行就挪进屏幕，宁可盖住触发键也不切掉内容。内容长短不定时用。 */
  keepInView?: boolean
  /** 键盘打开时设 true：直接出现，不带动效。 */
  instant?: boolean
  /** 打开后焦点给谁；不给就给面板本身。 */
  initialFocusRef?: RefObject<HTMLElement | null>
  /** false：打开时不把焦点拿进来（「第一次用到」的提示用，不打断正在做的事）。默认 true。 */
  takeFocus?: boolean
  className?: string
  style?: CSSProperties
  children: ReactNode
}

// 浮层在触发键哪一侧 → 从哪边长出来（transform-origin 和挪动方向）。
const ORIGIN: Record<string, string> = { right: 'left', left: 'right', bottom: 'top', top: 'bottom' }

export function Popover({
  open,
  onClose,
  anchorRef,
  label,
  placement = 'right-start',
  keepInView = false,
  instant = false,
  initialFocusRef,
  takeFocus = true,
  className,
  style,
  children,
}: PopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [side, setSide] = useState(placement.split('-')[0])
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose })

  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const panel = panelRef.current
    if (!open || !anchor || !panel) return undefined
    const update = () => {
      void computePosition(anchor, panel, {
        strategy: 'fixed',
        placement,
        middleware: [offset(8), flip({ padding: 12, fallbackAxisSideDirection: keepInView ? 'end' : 'none' }), shift({ padding: 12, crossAxis: keepInView })],
      }).then(({ x, y, placement: actual }) => {
        panel.style.left = `${x}px`
        panel.style.top = `${y}px`
        setSide(actual.split('-')[0])
      })
    }
    return autoUpdate(anchor, panel, update)
  }, [open, placement, keepInView, anchorRef])

  // 打开后把焦点交进去。
  useEffect(() => {
    if (!open || !takeFocus) return
    const target = initialFocusRef?.current ?? panelRef.current
    target?.focus({ preventScroll: true })
  }, [open, initialFocusRef, takeFocus])

  // Esc 和点外面。
  useEffect(() => {
    if (!open) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // 焦点在菜单里（浮层里开着菜单）时，Esc 先关菜单（菜单自己也听 document，谁先注册谁先收到，所以这里让一步）。
      // 只看焦点所在，不看整页：页面别处开着的菜单不挡这个浮层。
      if (document.activeElement instanceof Element && document.activeElement.closest('.eqb-menu')) return
      event.preventDefault()
      onCloseRef.current('escape')
      anchorRef.current?.focus({ preventScroll: true })
    }
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      // 浮层里打开的菜单挂在 body 上，点它不算点外面。
      if (target instanceof Element && target.closest('.eqb-menu')) return
      onCloseRef.current('outside')
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown, true)
    }
  }, [open, anchorRef])

  if (!open || typeof document === 'undefined') return null
  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label={label}
      tabIndex={-1}
      className={['eqb-popover', className].filter(Boolean).join(' ')}
      data-side={side}
      data-instant={instant ? '' : undefined}
      style={{ transformOrigin: ORIGIN[side] ?? 'left', ...style }}
    >
      {children}
    </div>,
    document.body,
  )
}
