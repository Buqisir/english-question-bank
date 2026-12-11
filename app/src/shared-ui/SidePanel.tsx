/**
 * 侧栏 SidePanel（草稿卷第二轮，Owner 2026-12-10 同意新建；规划线程方案文档「共享组件」）。
 *
 * 页面左右两边可钉住、可收起的一栏：左边放结构（248 宽），右边按需放卷面设置、换篇、加题这类（320 宽），
 * 一次只有一样。宽屏（≥ dockFrom，默认 1100）时占自己那一列、纸让位不被盖（dock）；
 * 窄一些时变成盖在内容上的抽屉（overlay），按 Esc 收起，不锁页面、不加遮罩。
 *
 * - 样子：白底，圆角 12；钉住时 e1，抽屉时 e3。头一行写标题（600），右边是调用处的小键和收起键。
 * - 位置：dock 时 sticky，顶在 stickyTop，高到视口底留 16；抽屉 fixed，贴着那一侧留 16。
 * - 动效：从自己那一侧淡入并挪 12px（--motion-reveal-panel，160）；抽屉离开只淡出（--motion-dismiss，120）。
 *   钉住的栏收起时直接收（那一列马上还给纸，不演宽度动画）。键盘打开的（instant）不带动效。
 * - 读屏：<aside aria-labelledby=标题>；收起键写明收起什么。
 *
 * 调研：Reactive Resume 左右面板随模式换、纸居中让位；PDF.js 侧栏在缩略图和大纲间切；
 * 整卷页讲评栏（paper-browse）原来是页面自己写的一栏，这次抽成共享的。没用 Vaul 式底部抽屉（那是手机，见 DockedSheet）。
 */
import { useEffect, useId, type ReactNode, type Ref } from 'react'
import { useWide } from './useSidePanelDocked.ts'
import { ChevronLeft, X } from '../icons'
import { usePresence } from '../features/shared/useToastPresence.ts'
import './sidePanel.css'

export type SidePanelProps = {
  side: 'left' | 'right'
  open: boolean
  title: ReactNode
  /** 宽度：左栏 248、右栏 320。 */
  width?: number
  /** 给了就有收起键（左栏是左箭头，右栏是叉）。 */
  onClose?: () => void
  closeLabel?: string
  /** 标题右边、收起键左边的小键。 */
  actions?: ReactNode
  /** 底下固定的一行（例如「加题」）。 */
  footer?: ReactNode
  /** 窄于这个宽度时变抽屉。 */
  dockFrom?: number
  /** dock 时 sticky 顶在哪（px），抽屉时离视口顶多远。 */
  stickyTop?: number
  /** 键盘打开：不带动效。 */
  instant?: boolean
  className?: string
  id?: string
  panelRef?: Ref<HTMLElement>
  children: ReactNode
}

export function SidePanel(props: SidePanelProps): ReactNode {
  const { side, open, title, width = side === 'left' ? 248 : 320, onClose, closeLabel = '收起', actions, footer, dockFrom = 1100, stickyTop = 0, instant = false, className, id, panelRef, children } = props
  const docked = useWide(dockFrom)
  const mode = docked ? 'dock' : 'overlay'
  // 钉住的栏收起时直接收；抽屉淡出 120 再卸。
  const presence = usePresence(open, mode === 'overlay' && !instant ? 120 : 0)
  const titleId = useId()

  useEffect(() => {
    if (!open || mode !== 'overlay' || !onClose) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('.eqb-menu, [role="dialog"][aria-modal="true"]')) return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, mode, onClose])

  if (!presence.mounted) return null
  return (
    <aside
      ref={panelRef}
      id={id}
      className={['eqb-side-panel', className].filter(Boolean).join(' ')}
      aria-labelledby={titleId}
      data-side={side}
      data-mode={mode}
      data-open={open ? 'true' : 'false'}
      data-visible={open && presence.visible ? 'true' : 'false'}
      data-instant={instant ? '' : undefined}
      style={{ width: `${width}px`, ['--eqb-side-panel-top' as string]: `${stickyTop}px` }}
    >
      <div className="eqb-side-panel-head">
        <h2 className="eqb-side-panel-title" id={titleId}>{title}</h2>
        {actions}
        {onClose && (
          <button type="button" className="eqb-side-panel-close" aria-label={closeLabel} title={closeLabel} onClick={onClose}>
            {side === 'left' ? <ChevronLeft size={16} aria-hidden="true" /> : <X size={16} aria-hidden="true" />}
          </button>
        )}
      </div>
      <div className="eqb-side-panel-body">{children}</div>
      {footer && <div className="eqb-side-panel-foot">{footer}</div>}
    </aside>
  )
}
