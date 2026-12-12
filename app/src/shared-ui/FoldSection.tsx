/**
 * FoldSection —— 点标题开合的一段（全站过渡二期 BUB-500）：一个标题键 + 一块折叠块（Fold）。
 * 代替原生 <details>：原生的开合是一帧跳，收起也没法演。标题是真 <button>（aria-expanded、aria-controls），
 * 收起时内容卸掉，Tab 不进去。改开合之前先 armFlip 记下位置，下面的东西走过去、内容跟着露出来（见 Fold）。
 * 键盘按开的（Enter / 空格，click 的 detail 是 0）不演。
 *
 * 页内查找：收起的内容用 hidden="until-found" 留在页面里（Fold 的 findable），搜中时直接展开、不演，
 * 和原生 details 一样；不支持的浏览器搜不到收起的字，其余照常。
 *
 * `open` 给了就当「外面要它变成这样」：值变了跟着变（不演），之后用户照样能点开点合（同原来 details 的 open 属性）。
 */
import { useId, useRef, useState, type HTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import { armFlip } from './flip.ts'
import { Fold } from './Fold.tsx'
import { iconMotionInput } from '../icons/motionInput.ts'

export type FoldSectionProps = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {
  summary: ReactNode | ((open: boolean) => ReactNode)
  summaryClassName?: string
  bodyClassName?: string
  defaultOpen?: boolean
  /** 外面给的开合；变了就跟着变（不演）。 */
  open?: boolean
  children: ReactNode
}

export function FoldSection(props: FoldSectionProps): ReactNode {
  const { summary, summaryClassName, bodyClassName, defaultOpen = false, open: requested, className, children, ...rest } = props
  const [open, setOpen] = useState(requested ?? defaultOpen)
  const [seenRequest, setSeenRequest] = useState(requested)
  if (requested !== seenRequest) {
    setSeenRequest(requested)
    if (requested !== undefined && requested !== open) setOpen(requested)
  }
  const id = useId()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    if (rootRef.current) armFlip({ origins: [rootRef.current], instant: event.detail === 0, exit: open })
    setOpen(!open)
  }
  return (
    <div {...rest} ref={rootRef} className={`eqb-fold-section${className ? ` ${className}` : ''}`} data-open={open ? '' : undefined}>
      <button
        type="button"
        className={`eqb-fold-summary${summaryClassName ? ` ${summaryClassName}` : ''}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
        {...iconMotionInput}
      >
        {typeof summary === 'function' ? summary(open) : summary}
      </button>
      <Fold open={open} id={id} className={bodyClassName} findable onFound={() => setOpen(true)}>{children}</Fold>
    </div>
  )
}
