/**
 * ⓘ 说明键（H4「按需」，docs/cuts/ui-hint-layers/spec.md 第 2 节；DESIGN.md §5「Hints 说明文字分层」）。
 *
 * 可选的知识（怎么排的、为什么这样分、发送了什么）不常驻，收进这里：点开一个 Popover，标题是问句，正文 3 句以内。
 * - 点开，不靠悬停：手机没有悬停。
 * - 静止就看得见（弱墨），悬停、焦点变深；开着时图标反白（实心），不垫灰。照「入口不能只在悬停时出现」。
 * - 读屏名称「关于 X 的说明」。点击区照 Button：24px 起，触屏 44px。
 * - 只组合现有 Button 和 Popover，不另写浮层。
 */

import { useRef, useState, type ReactNode } from 'react'
import { InfoCircle } from '../icons'
import { Button } from './Button.tsx'
import { Popover } from './Popover.tsx'
import type { Placement } from '@floating-ui/react-dom'
import './infoButton.css'

export type InfoButtonProps = {
  /** 问句标题，比如「怎么配的？」。也是弹层的读屏名字。 */
  question: string
  /** 读屏念的键名里「关于」后面那一截，比如「相似题配法」。不给就用 question。 */
  topic?: string
  placement?: Placement
  className?: string
  children: ReactNode
}

export function InfoButton({ question, topic, placement = 'bottom-start', className, children }: InfoButtonProps) {
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [instant, setInstant] = useState(false)
  return (
    <>
      <Button
        ref={anchorRef}
        tone="subtle"
        size="sm"
        className={['eqb-info-button', className].filter(Boolean).join(' ')}
        icon={<InfoCircle size={16} variant={open ? 'fill' : 'line'} />}
        selected={open}
        label={`关于${topic ?? question.replace(/[？?]$/u, '')}的说明`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={(event) => {
          setInstant(event.detail === 0)
          setOpen((value) => !value)
        }}
      />
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        label={question}
        placement={placement}
        instant={instant}
        className="eqb-info-popover"
      >
        <p className="eqb-info-popover-title">{question}</p>
        <div className="eqb-info-popover-body">{children}</div>
      </Popover>
    </>
  )
}
