/**
 * 要等好几秒的事（BUB-583，DESIGN.md §5「Waiting 等待」、BRAND.md §7 第 133 条，Owner 2026-12-22 点头）：
 * 獭獭漂着看书，隔一会儿翻一页，下面写正在做什么。
 *
 * 只给整块地方都在等、并且明知道要好几秒的事（准备听写的录音）。等一下就好的整块内容用灰块（Skeleton），
 * 按钮和一行字用所以点（WaitDots）；做题、读卷、编辑的时候不用它。
 *
 * - 门槛和灰块一样：等不到 300ms 什么都不出，出了至少留 500ms（useDelayedBusy）。
 * - 那句话先出，獭獭等满 1 秒才淡入（emptyState.css），一会儿就好的时候不闪一下。
 * - 超过 10 秒加一句「比平时慢，可以先去做别的」（useSlowWait）。
 * - 要让「至少留 500ms」生效，把真东西作为 children 传进来，别在外面用条件把它换掉。
 */

import type { ReactNode } from 'react'
import { SceneArt } from './SceneArt.tsx'
import { useDelayedBusy, useSlowWait } from './useDelayedBusy.ts'
import './emptyState.css'

export type OtterWaitProps = {
  pending: boolean
  /** 正在做什么，「正在准备录音」。不写省略号。 */
  label: string
  children?: ReactNode
}

export function OtterWait({ pending, label, children }: OtterWaitProps) {
  const shown = useDelayedBusy(pending) === 'waiting'
  const slow = useSlowWait(pending)
  if (!pending && !shown) return <>{children}</>
  return (
    <div className="eqb-otter-wait" role="status" aria-busy="true" data-shown={shown ? '' : undefined}>
      <SceneArt scene="wait" />
      <p className="eqb-otter-wait-text">{slow ? `${label}，比平时慢，可以先去做别的` : label}</p>
    </div>
  )
}
