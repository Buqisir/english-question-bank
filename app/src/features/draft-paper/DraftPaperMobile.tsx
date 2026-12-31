/**
 * 草稿卷手机端（宽 ≤ 640，草稿卷第二轮线程 2，2026-12-10；规划线程方案「手机」一节和给线程 2 的说明）。
 *
 * 手机上一次只看一样：底部三个标签 结构 / 卷面 / 设置，进来默认是「结构」（定位文档：手机上不会有人精排，
 * 任务是检查、调顺序、加减题、导出）。本次会话里记住上次停在哪个标签（sessionStorage，换页回来还在）。
 * 选中一组（结构里点一行，或卷面上点一组）从底部升起这一组的操作面板（共享 DockedSheet，只给收起那一档 =
 * 按内容高度，可往下拖走）；换篇用 DockedSheet 的全屏档。卷面只用来核对：适合页宽、双指缩放、双击放大，
 * 角上一个小页码「2 / 9」，不放整条视图条。
 *
 * 调研（链接和取舍写在 Linear BUB-466 的方案评论里）：
 * - Reactive Resume（github.com/AmruthPillai/Reactive-Resume）手机上一次只看一样，底部标签切「写 / 设计 / 检查」：借了一次只看一样。
 * - Apple HIG Tab bars：标签只做导航，不放动作；一直看得见；单字标签。所以「加题」「导出」不进标签，放在页面里和顶栏。
 * - tldraw（tldraw.dev/examples/force-mobile）按容器宽度换紧凑布局、工具条收成一排：借了按宽度整块换布局，不在电脑骨架上硬压。
 * - Vaul / 共享 DockedSheet：操作面板贴底、可往下拖走，后面的页面还能看。
 * - PDF.js（mozilla/pdf.js PR 12212）关掉了浏览器自带的双指缩放，因为它把整个界面一起放大：所以卷面自己接双指，
 *   用 touch-action 不让浏览器缩整页。
 * - dnd-kit TouchSensor：按住 250ms 才拎起（共享 Sortable 已这么做），手指划过列表照常滚。
 */
import { useEffect, useState, type ReactNode } from 'react'
import { BottomTabs } from '../../shared-ui/BottomTabs.tsx'
import { DockedSheet } from '../../shared-ui/DockedSheet.tsx'
import { Check, List, Paper, Sliders, X } from '../../icons'
import './draftPaperMobile.css'

export type DraftPhoneTab = 'structure' | 'paper' | 'settings'

const PHONE_TAB_KEY = 'eqb.draftPaper.phoneTab'
// 手机布局的分界：和 BottomTabs、视图条藏起来的那条线同一处（DraftPaperWorkbench.css 的 max-width: 640px）。
export const DRAFT_PHONE_MAX_WIDTH = 640

function readPhoneTab(): DraftPhoneTab {
  try {
    const value = window.sessionStorage.getItem(PHONE_TAB_KEY)
    return value === 'paper' || value === 'settings' ? value : 'structure'
  } catch {
    return 'structure'
  }
}

/** 手机上停在哪个标签：默认「结构」，本次会话记住。 */
export function useDraftPhoneTab(): [DraftPhoneTab, (tab: DraftPhoneTab) => void] {
  const [tab, setTab] = useState<DraftPhoneTab>(readPhoneTab)
  useEffect(() => {
    try { window.sessionStorage.setItem(PHONE_TAB_KEY, tab) } catch { /* 存不上就只管这一次 */ }
  }, [tab])
  return [tab, setTab]
}

export const DRAFT_PHONE_PANEL_ID: Record<DraftPhoneTab, string> = {
  structure: 'draft-phone-panel-structure',
  paper: 'draft-phone-panel-paper',
  settings: 'draft-phone-panel-settings',
}

export function DraftPhoneTabs({ value, onChange }: { value: DraftPhoneTab, onChange: (tab: DraftPhoneTab) => void }): ReactNode {
  return (
    <BottomTabs
      label="草稿卷"
      className="draft-phone-tabs"
      value={value}
      onChange={(next) => onChange(next as DraftPhoneTab)}
      items={[
        { value: 'structure', label: '结构', icon: List, panelId: DRAFT_PHONE_PANEL_ID.structure },
        { value: 'paper', label: '卷面', icon: Paper, panelId: DRAFT_PHONE_PANEL_ID.paper },
        { value: 'settings', label: '设置', icon: Sliders, panelId: DRAFT_PHONE_PANEL_ID.settings },
      ]}
    />
  )
}

export type DraftPhoneAction = {
  key: string
  label: string
  onClick: () => void
  /** 点不了的原因（比如「已经是第一组」）；给了就灰掉，读屏念原因。 */
  reason?: string | null
  pressed?: boolean
  tone?: 'danger'
}

/**
 * 选中一组后的操作面板：标题是组名和页码，下面一排大按钮（每个至少 44 高），右上一个 × 取消选中。
 * 只停收起那一档（高度 = 内容），往下拖走、点 ×、Esc 都等于取消选中（Esc 由工作台管，卷面里也认）。
 */
export function DraftPhoneGroupSheet({ title, meta, busyNote, actions, onDismiss, groupId }: {
  title: string
  meta?: string
  /** 排版慢时组名换成这一行（「排版中」），按钮照常可点：点了排进队里。 */
  busyNote?: ReactNode
  actions: DraftPhoneAction[]
  onDismiss: () => void
  groupId: string
}): ReactNode {
  return (
    <DockedSheet
      label={`${title}的操作`}
      className="draft-phone-sheet"
      snap="peek"
      snaps={['peek']}
      onSnapChange={() => {}}
      onDismiss={onDismiss}
      peek={(
        <div className="draft-phone-sheet-body" data-draft-tools-group-id={groupId}>
          <div className="draft-phone-sheet-head">
            {busyNote ?? (
              <p className="draft-phone-sheet-title">
                <span className="draft-phone-sheet-name">{title}</span>
                {meta && <span className="draft-phone-sheet-meta">{meta}</span>}
              </p>
            )}
            <button type="button" className="draft-phone-sheet-close draft-group-deselect" aria-label="取消选中" onClick={onDismiss}>
              <X size={20} aria-hidden="true" />
            </button>
          </div>
          <div className="draft-phone-sheet-actions" role="group" aria-label={`${title}的操作`}>
            {actions.map((action) => (
              <button
                key={action.key}
                type="button"
                className={`draft-phone-action draft-group-${action.key}`}
                data-tone={action.tone}
                aria-pressed={action.pressed}
                aria-disabled={action.reason ? true : undefined}
                aria-label={action.reason ? `${action.label}（${action.reason}）` : undefined}
                onClick={() => { if (!action.reason) action.onClick() }}
              >
                {action.pressed && <Check size={16} aria-hidden="true" />}
                {action.label}
              </button>
            ))}
          </div>
        </div>
      )}
    />
  )
}

/** 卷面角上的小页码「2 / 9」：不放整条视图条（手机上底部留给标签）。 */
export function DraftPhonePageBadge({ page, pageCount }: { page: number | null, pageCount: number | null }): ReactNode {
  if (!page || !pageCount) return null
  return (
    <span className="draft-phone-page-badge" aria-label={`第 ${page} 页，共 ${pageCount} 页`}>
      {page} / {pageCount}
    </span>
  )
}
