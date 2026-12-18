/**
 * 块拖柄（候选共享组件，BUB-535 讲义台第 2 步；Owner 还没点头，点头前不进 main）。
 *
 * 鼠标停在一块上时，块左边页边里出现的六点小柄：按住拖动给块排序（拖动本身由调用处的 dnd-kit 接，
 * 这里只画柄、接 listeners / attributes）。参考 Notion、BlockNote、Tiptap DragHandle 的块柄。
 * 键盘排序不走拖柄，走操作带的「上移 / 下移」（WAI-ARIA 的拖放没有通用键盘做法，dnd-kit 的键盘拖在纸面这种
 * 绝对定位的版面上不好用）。
 *
 * - 样子：20×24，圆角 6，平常弱墨、悬停灰底；拖着时手型 grabbing。
 * - 触屏不显示（手机上用「更多」里的上移 / 下移）。
 */
import type { CSSProperties, HTMLAttributes, Ref } from 'react'
import { Grip } from '../icons'
import './blockDragHandle.css'

export type BlockDragHandleProps = HTMLAttributes<HTMLButtonElement> & {
  label: string
  style?: CSSProperties
  dragging?: boolean
  ref?: Ref<HTMLButtonElement>
}

export function BlockDragHandle({ label, style, dragging, ref, className, ...rest }: BlockDragHandleProps) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      className={['eqb-drag-handle', className].filter(Boolean).join(' ')}
      data-dragging={dragging || undefined}
      style={style}
      {...rest}
    >
      <Grip size={16} aria-hidden="true" />
    </button>
  )
}
