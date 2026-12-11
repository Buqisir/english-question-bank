/**
 * 底部标签 BottomTabs（草稿卷第二轮，Owner 2026-12-10 同意新建；规划线程方案文档「共享组件」「手机」）。
 *
 * 手机上一个页面里几样东西分开看（草稿卷：结构 / 卷面 / 设置），钉在屏幕底边，避开底部安全区。
 * 页面级的切换，不是表单里的分段选择（那是 OptionField / SegmentedField）。
 *
 * - 样子：桌面底色、顶上 1px 分隔线；每项一个 20px 图标在上、12px 字在下，整项至少 44 高。
 *   当前项：图标换实心（variant="fill"）、字变正文墨 600，图标后面垫一块选中灰（选中另带不靠灰的标记，DESIGN §5）。
 * - 动效：直接切，不滑（方案「最终的手感表」：手机三个标签直接切）；只有底色走 --motion-state。
 * - 键盘和读屏：role=tablist，项是 role=tab + aria-selected，←→ / Home / End 换项（WAI-ARIA tabs，自动激活）；
 *   调用处给每个面板 role=tabpanel，用 panelId 连上 aria-controls。
 *
 * 调研：Reactive Resume 手机上底部四个标签（写、设计、检查、分享）；iOS / Material 底部导航栏的 3–5 项、图标加字、
 * 安全区。没用：可横滑的标签（三项用不着，滑动还和纸的横向滚动抢手势）。
 */
import { useRef, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import type { EqbIconProps } from '../icons'
import './bottomTabs.css'

export type BottomTab = {
  value: string
  label: string
  /** 图标组件（图标库里的），当前项用 fill。 */
  icon?: (props: EqbIconProps) => ReactElement
  /** 这一项管的面板 id（aria-controls）。 */
  panelId?: string
}

export type BottomTabsProps = {
  label: string
  items: BottomTab[]
  value: string
  onChange: (value: string) => void
  className?: string
}

export function BottomTabs({ label, items, value, onChange, className }: BottomTabsProps): ReactNode {
  const ref = useRef<HTMLDivElement | null>(null)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = items.findIndex((item) => item.value === value)
    let next = -1
    if (event.key === 'ArrowRight') next = (at + 1) % items.length
    else if (event.key === 'ArrowLeft') next = (at - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    if (next < 0) return
    event.preventDefault()
    onChange(items[next].value)
    ref.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }
  return (
    <div ref={ref} role="tablist" aria-label={label} className={['eqb-bottom-tabs', className].filter(Boolean).join(' ')} onKeyDown={onKeyDown}
      // 钉在底边：全站提示条（toast）量带这个属性的元素，抬到它上面，不被标签挡住。
      data-toast-clearance="">
      {items.map((item) => {
        const selected = item.value === value
        const Icon = item.icon
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            className="eqb-bottom-tab"
            aria-selected={selected}
            aria-controls={item.panelId}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(item.value)}
          >
            {Icon && <span className="eqb-bottom-tab-icon" aria-hidden="true"><Icon size={20} variant={selected ? 'fill' : 'line'} /></span>}
            <span className="eqb-bottom-tab-label">{item.label}</span>
          </button>
        )
      })}
    </div>
  )
}
