/**
 * 吸底操作条（本卷词汇线程，Owner 2026-12-10 同意建为共享构件）。
 *
 * 一排确认、生成之类的键贴在可视区底部，列表再长也不用滚回去找：position: sticky、bottom 0，
 * 上沿一条 1px 分隔线，底色跟着所在的面（桌面 `desk` 或纸面 `paper`），不投影（DESIGN.md §4 板不投影）。
 * - stick="always"：任何宽度都吸底（过生词「选择下一词」的确认条）。
 * - stick="narrow"：只在窄屏（≤640px）吸底，宽屏就是一行普通工具条（本卷词汇的勾选和打印）。
 * 条里怎么排（flex / grid、内衬、键的宽度）由调用处定；吸底时底部要加 env(safe-area-inset-bottom)，也由调用处写进内衬。
 * 打印时不吸底。
 */

import type { HTMLAttributes, Ref } from 'react'
import './stickyActionBar.css'

type StickyActionBarProps = HTMLAttributes<HTMLDivElement> & {
  stick?: 'always' | 'narrow'
  surface?: 'desk' | 'paper'
  ref?: Ref<HTMLDivElement>
}

export function StickyActionBar({ stick = 'always', surface = 'desk', className, ref, ...rest }: StickyActionBarProps) {
  return (
    <div
      ref={ref}
      className={className ? `eqb-sticky-action-bar ${className}` : 'eqb-sticky-action-bar'}
      data-stick={stick}
      data-surface={surface}
      {...rest}
    />
  )
}
