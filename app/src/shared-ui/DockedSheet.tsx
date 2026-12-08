/**
 * 底部停靠面板（DockedSheet）：贴在屏幕底部、不挡后面页面的一块板，2026-12-08 Owner 同意新建
 * （听力题本「完善听力相似推荐与题本体验」线程；草案写在方案文档「共享组件」一节）。
 *
 * 用在窄屏上「边看题、边对照原文」：后面的页面照常能滚、能点，所以它不是对话框（对话框是模态的，
 * 会挡住题目），也不锁焦点。同一页同一时间只放一个，不叠层。
 *
 * 三档（snap）：
 * - peek 收起：只露把手和 peek 那一行（比如当前句 + 播放键）。正文还挂着（里面的播放、跟读状态不丢），
 *   但看不见、Tab 不进去（inert）。
 * - half 半屏：约半个屏高，上面还看得到页面，这就是「对照」。
 * - full 全屏：几乎占满，顶上留一条，看得出后面还有页面。
 * 点把手依次切换（收起 → 半屏 → 全屏 → 收起），没有拖动也能用（WCAG 2.5.7）。不是收起时右上角有「收起」键；
 * 焦点在面板里按 Esc 也收起。档位由调用处管（受控），调用处可以按需要拉到半屏（比如点「听原句」）。
 *
 * 只给窄屏用：宽屏上调用处自己排成两栏，不渲染它。高度变化用全站动效角色「成块移动」（motion.css 的
 * --motion-travel），系统设了「减少动态效果」时直接到位。底部让出手机的安全区。
 */

import { useId, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown } from '../icons'
import './dockedSheet.css'

export type DockedSheetSnap = 'peek' | 'half' | 'full'

const NEXT: Record<DockedSheetSnap, DockedSheetSnap> = { peek: 'half', half: 'full', full: 'peek' }
const HANDLE_LABEL: Record<DockedSheetSnap, string> = {
  peek: '展开到半屏',
  half: '展开到全屏',
  full: '收起',
}
const HANDLE_HINT: Record<DockedSheetSnap, string> = {
  peek: '上拉看原文对照',
  half: '再拉高，全屏看',
  full: '收起',
}

export type DockedSheetProps = {
  /** 面板的名字，读屏读它，比如「原文对照」。 */
  label: string
  snap: DockedSheetSnap
  onSnapChange: (snap: DockedSheetSnap) => void
  /** 收起时露出来的那一行；半屏、全屏时也一直在把手下面。 */
  peek?: ReactNode
  /** 把手下面那行小字，不给就用默认的「上拉看原文对照」这类说法。 */
  hints?: Partial<Record<DockedSheetSnap, string>>
  className?: string
  children: ReactNode
}

export function DockedSheet({ label, snap, onSnapChange, peek, hints, className, children }: DockedSheetProps) {
  const titleId = useId()
  const hint = hints?.[snap] ?? HANDLE_HINT[snap]
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape' && snap !== 'peek' && !event.defaultPrevented) {
      event.preventDefault()
      onSnapChange('peek')
    }
  }
  return <section className={['eqb-docked-sheet', className].filter(Boolean).join(' ')} data-snap={snap}
    aria-labelledby={titleId} onKeyDown={onKeyDown}>
    <h2 id={titleId} className="eqb-docked-sheet-title">{label}</h2>
    <div className="eqb-docked-sheet-head">
      <button type="button" className="eqb-docked-sheet-handle" aria-label={`${label}：${HANDLE_LABEL[snap]}`}
        aria-expanded={snap !== 'peek'} onClick={() => onSnapChange(NEXT[snap])}>
        <span className="eqb-docked-sheet-grip" aria-hidden />
        <span className="eqb-docked-sheet-hint" aria-hidden>{hint}</span>
      </button>
      {snap !== 'peek' && <button type="button" className="eqb-docked-sheet-close" aria-label={`收起${label}`}
        onClick={() => onSnapChange('peek')}>
        <ChevronDown size={20} aria-hidden />
      </button>}
    </div>
    {peek && <div className="eqb-docked-sheet-peek">{peek}</div>}
    <div className="eqb-docked-sheet-body" inert={snap === 'peek'} aria-hidden={snap === 'peek' || undefined}>
      {children}
    </div>
  </section>
}
