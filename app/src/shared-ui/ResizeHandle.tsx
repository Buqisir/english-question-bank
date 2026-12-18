/**
 * 缩放手柄（候选共享组件，BUB-535 讲义台第 2 步；Owner 还没点头，点头前不进 main）。
 *
 * 贴在可调宽的东西（讲义台的文本框）右边沿正中的小竖条：按住左右拖改宽度。只管指针，算宽度、吸附由调用处做：
 * onResize 给的是从按下起累计的横向位移（屏幕像素，调用处按缩放换算）。参考 Figma / Canva 的边中点手柄、
 * react-rnd 的 handle。键盘：聚焦后 ←→ 每次 1 步（调用处定步长），Shift 加大。
 *
 * - 样子：6×20 圆角胶囊，白底、选中色描边；悬停和拖着时选中色实心。光标 ew-resize。
 */
import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import './resizeHandle.css'

export type ResizeHandleProps = {
  label: string
  /** 按下时（调用处记下起始宽度）。 */
  onStart: () => void
  /** 拖着：dx 是从按下起累计的横向位移（屏幕像素）。 */
  onResize: (dx: number) => void
  /** 松手（调用处记一格撤销）。 */
  onEnd: () => void
  /** 键盘一步：dir 为 -1 / 1，big 为按着 Shift。 */
  onStep?: (dir: -1 | 1, big: boolean) => void
  style?: CSSProperties
}

export function ResizeHandle({ label, onStart, onResize, onEnd, onStep, style }: ResizeHandleProps) {
  const start = useRef<number | null>(null)
  const down = (event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    start.current = event.clientX
    onStart()
  }
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    if (start.current === null) return
    onResize(event.clientX - start.current)
  }
  const up = () => {
    if (start.current === null) return
    start.current = null
    onEnd()
  }
  const key = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!onStep || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    onStep(event.key === 'ArrowLeft' ? -1 : 1, event.shiftKey)
  }
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="eqb-resize-handle"
      style={style}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={key}
    />
  )
}
