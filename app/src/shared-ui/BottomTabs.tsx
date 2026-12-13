/**
 * 底部标签 BottomTabs（草稿卷第二轮，Owner 2026-12-10 同意新建；规划线程方案文档「共享组件」「手机」）。
 *
 * 手机上一个页面里几样东西分开看（草稿卷：结构 / 卷面 / 设置），钉在屏幕底边，避开底部安全区。
 * 页面级的切换，不是表单里的分段选择（那是 OptionField / SegmentedField）。
 *
 * - 样子：桌面底色、顶上 1px 分隔线；每项一个 20px 图标在上、12px 字在下，整项至少 44 高。
 *   当前项：图标换实心（variant="fill"）、字变正文墨 600，图标后面垫一块选中灰（选中另带不靠灰的标记，DESIGN §5）。
 * - 动效：不滑（方案「最终的手感表」：手机三个标签直接切）；底色走 --motion-state。
 *   换标签时高亮当场换，新面板（aria-controls 指的那块）原地淡入 --motion-reveal（120ms），不横滑、不硬切
 *   （全站过渡三期 BUB-505：Material 底部导航也是交叉淡变不横移）。连点只认最后一次：上一段淡入当场停掉。
 *   减少动态效果时照样淡入（淡入不算「动」，motion.css 开头的约定）。
 * - 键盘和读屏：role=tablist，项是 role=tab + aria-selected，←→ / Home / End 换项（WAI-ARIA tabs，自动激活）；
 *   调用处给每个面板 role=tabpanel，用 panelId 连上 aria-controls。
 *
 * 调研：Reactive Resume 手机上底部四个标签（写、设计、检查、分享）；iOS / Material 底部导航栏的 3–5 项、图标加字、
 * 安全区。没用：可横滑的标签（三项用不着，滑动还和纸的横向滚动抢手势）。
 */
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import type { EqbIconProps } from '../icons'
import { readMotionRole } from './flip'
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
  const shown = useRef(value)
  const fade = useRef<Animation | null>(null)
  // 换了标签：在新面板挂上的同一帧起淡入（layout effect，不会先闪一帧全亮的新内容）。第一次挂上不演。
  const panelId = items.find((item) => item.value === value)?.panelId
  useLayoutEffect(() => {
    if (shown.current === value) return
    shown.current = value
    fade.current?.cancel()
    fade.current = null
    const panel = panelId ? document.getElementById(panelId) : null
    const timing = readMotionRole('--motion-reveal')
    if (!panel || !timing || typeof panel.animate !== 'function') return
    fade.current = panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: timing.duration, easing: timing.easing, id: 'eqb-bottom-tabs-panel' })
  }, [value, panelId])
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
