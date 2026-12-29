// 讲评栏头（BUB-739）：左边是正在讲的那一组，前面有「回到黑板」键；右边关闭键。电脑停靠栏、窄屏抽屉、手机底部面板共用；
// 手机上关闭键在底部面板的把手那一行（DockedSheet 的 onClose），这里不给 onClose 就不放。
// children 放在关闭键左边：投屏，和卡片收起后没地方点的「讲评」「词汇显色」「长难句」「小卡」。
import type { ReactNode } from 'react'
import { ArrowLeft, X } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'

export function LecturePanelHead({ title, range, onBack, onClose, children }: {
  title: string | null
  /** 题号范围，比如「第 56–65 题」。 */
  range?: string | null
  /** 回到獭獭指黑板；没点开哪一组时不给，键就不在。 */
  onBack?: () => void
  onClose?: () => void
  children?: ReactNode
}) {
  return (
    <header className="paper-browse-lecture-head" data-paper-ui="">
      {onBack && <Button tone="quiet" size="sm" className="paper-browse-lecture-back" label="回到黑板" title="回到黑板"
        icon={<ArrowLeft size={16} aria-hidden="true" />} onClick={onBack} />}
      {/* 从卡片、牌子打开以后焦点落在标题上（键盘、读屏接着往下走），不进 Tab 顺序。 */}
      <h3 className="paper-browse-lecture-title" tabIndex={-1}>
        {title ?? '讲评'}
        {range && <span className="paper-browse-lecture-range"> · {range}</span>}
      </h3>
      {children && <div className="paper-browse-lecture-tools">{children}</div>}
      {onClose && <Button tone="quiet" size="sm" className="paper-browse-lecture-close" label="关闭讲评" title="关闭讲评"
        icon={<X size={16} aria-hidden="true" />} onClick={onClose} />}
    </header>
  )
}
