/**
 * 浮动提示构件（BUB-376 草稿卷工作台改版，2026-12-06；规格「规范补充：构件」一）。
 *
 * 用在一小块东西上，给它补一句话说明（草稿卷页轨的一面：这一面有哪几组、各在第几页）。
 * 以后只靠 `title` 写的说明也改用它。
 *
 * - 样子：e3，圆角 8，字 12，内边距 6×10，最宽 240。
 * - 时机：第一次悬停等 400ms 再出（防路过误触）；已经有一个提示开着、或刚关不到 300ms，
 *   移到相邻的目标立刻换，不再淡入（emil-design-eng：后续悬停不等待）。
 *   键盘焦点（:focus-visible）到达时立刻出，鼠标点进去的焦点不出。
 * - 动效：出现走「出现」角色，只淡入，不挪不缩放；减少动态效果时由 motion.css 统一处理。
 * - 规矩：里面只放字，不放能点的东西（要放能点的，用 Popover）；读屏用 role=tooltip 加 aria-describedby；
 *   Esc 关上，焦点不动。
 *
 * 用法：<Tooltip content="第 1 张 · 正面">{<button …/>}</Tooltip>。孩子必须是一个能接 ref 和事件的元素，
 * 构件把悬停、焦点事件和 aria-describedby 加到它上面，原来的同名事件照常先调。
 */

import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { autoUpdate, computePosition, flip, offset, shift, type Placement } from '@floating-ui/react-dom'
import './tooltip.css'

/** 第一次悬停等多久再出。 */
export const TOOLTIP_DELAY_MS = 400
/** 关上以后多久之内，移到下一个目标算「接着看」，立刻出、不淡入。 */
export const TOOLTIP_WARM_MS = 300

// 全站同一时间只开一个提示：记住谁开着、上一个什么时候关的。
let openCount = 0
let lastClosedAt = -Infinity
const isWarm = () => openCount > 0 || performance.now() - lastClosedAt < TOOLTIP_WARM_MS

type ChildProps = {
  onPointerEnter?: (event: PointerEvent<HTMLElement>) => void
  onPointerLeave?: (event: PointerEvent<HTMLElement>) => void
  onFocus?: (event: FocusEvent<HTMLElement>) => void
  onBlur?: (event: FocusEvent<HTMLElement>) => void
  'aria-describedby'?: string
}

export type TooltipProps = {
  /** 提示里的字。只放字。 */
  content: ReactNode
  /** 提示在目标哪一边，放不下会翻到对面。默认右边（页轨在左）。 */
  placement?: Placement
  /** 暂时不出提示（比如浮层开着时）。 */
  disabled?: boolean
  children: ReactElement<ChildProps>
  className?: string
  /**
   * 由调用处说什么时候出（目标不在这个文档里时用，比如卷面 iframe 里的标题）：'pointer' 照悬停的时机出，
   * 'focus' 立刻出，null 关。给了它，孩子身上的悬停、焦点仍照常接，但通常孩子只是一个不接鼠标的定位块。
   */
  request?: 'pointer' | 'focus' | null
  /** 和 request 一起用：提示贴着哪个元素放（不给就贴着最后悬停、聚焦过的孩子）。 */
  anchorElement?: HTMLElement | null
}

export function Tooltip({ content, placement = 'right', disabled = false, children, className, request, anchorElement }: TooltipProps) {
  const id = useId()
  // 目标元素：在悬停、焦点事件里记下（event.currentTarget），不碰孩子自己的 ref。
  const [hoveredAnchor, setAnchor] = useState<HTMLElement | null>(null)
  const anchor = anchorElement ?? hoveredAnchor
  const floatingRef = useRef<HTMLDivElement | null>(null)
  const timerRef = useRef<number | undefined>(undefined)
  // open：开着；instant：这次出现不淡入。
  const [state, setState] = useState<{ open: boolean; instant: boolean }>({ open: false, instant: false })

  const show = useCallback((now: boolean) => {
    window.clearTimeout(timerRef.current)
    if (now || isWarm()) {
      setState({ open: true, instant: isWarm() })
      return
    }
    timerRef.current = window.setTimeout(() => setState({ open: true, instant: false }), TOOLTIP_DELAY_MS)
  }, [])

  const hide = useCallback(() => {
    window.clearTimeout(timerRef.current)
    setState((prev) => (prev.open ? { open: false, instant: false } : prev))
  }, [])

  // 记开着的个数和关上的时刻（给下一个提示判断要不要立刻出）。
  useEffect(() => {
    if (!state.open) return undefined
    openCount += 1
    return () => {
      openCount -= 1
      lastClosedAt = performance.now()
    }
  }, [state.open])

  useEffect(() => () => window.clearTimeout(timerRef.current), [])
  // 调用处要求出 / 关（request 没给时不管）。
  useEffect(() => {
    if (request === undefined) return
    // 外面来的信号（目标在 iframe 里，收不到孩子身上的事件），只能在这里接；show 本身要排计时器。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (request) show(request === 'focus')
    else hide()
  }, [request, show, hide])
  // disabled 时不画（不在 effect 里 setState，免得多渲染一轮）。
  const open = state.open && !disabled

  // Esc 关上，焦点不动。捕获阶段先收到并标记已处理，外层的 Popover 这一下就不关（一层一层关）。
  useEffect(() => {
    if (!open) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      hide()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [open, hide])

  // 贴着目标放；目标动了（滚动、改大小）跟着走。
  useLayoutEffect(() => {
    const floating = floatingRef.current
    if (!open || !anchor || !floating) return undefined
    const update = () => {
      void computePosition(anchor, floating, {
        strategy: 'fixed',
        placement,
        middleware: [offset(8), flip({ padding: 8 }), shift({ padding: 8 })],
      }).then(({ x, y }) => {
        floating.style.left = `${x}px`
        floating.style.top = `${y}px`
      })
    }
    return autoUpdate(anchor, floating, update)
  }, [open, placement, anchor])

  const child = children
  const childProps = child.props

  // 传进去的都是事件处理（里面才读 timerRef），渲染时不会调；编译器看不出 cloneElement 不立刻调它们。
  // eslint-disable-next-line react-hooks/refs
  const trigger = cloneElement(child, {
    'aria-describedby': [childProps['aria-describedby'], open ? id : undefined].filter(Boolean).join(' ') || undefined,
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      childProps.onPointerEnter?.(event)
      setAnchor(event.currentTarget)
      if (!disabled && event.pointerType !== 'touch') show(false)
    },
    onPointerLeave: (event: PointerEvent<HTMLElement>) => {
      childProps.onPointerLeave?.(event)
      hide()
    },
    onFocus: (event: FocusEvent<HTMLElement>) => {
      childProps.onFocus?.(event)
      setAnchor(event.currentTarget)
      if (!disabled && event.currentTarget.matches(':focus-visible')) show(true)
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      childProps.onBlur?.(event)
      hide()
    },
  })

  return (
    <>
      {trigger}
      {open && typeof document !== 'undefined'
        ? createPortal(
          <div
            ref={floatingRef}
            id={id}
            role="tooltip"
            className={['eqb-tooltip', className].filter(Boolean).join(' ')}
            data-instant={state.instant ? '' : undefined}
          >
            {content}
          </div>,
          document.body,
        )
        : null}
    </>
  )
}
