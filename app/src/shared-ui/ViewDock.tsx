/**
 * 视图条 ViewDock（草稿卷第二轮，Owner 2026-12-10 同意新建；规划线程方案文档「共享组件」）。
 *
 * 纸的右下角一条：缩小、几个缩放档位（草稿卷：适合页宽 / 整页 / 100%）、放大，竖线，再写「第 3 / 9 页」。
 * 位置由调用处放（草稿卷 sticky 在纸栏右下角，滚动时停在视口底上）。
 *
 * - 样子：白底 e2，圆角 12，高 36；键 28 高、圆角 8，悬停垫悬停灰；当前档位垫选中灰、字重 600、aria-pressed。
 * - 动效：键只变底色（--motion-state）。缩放的走位由调用处演（草稿卷 BUB-508）；每一档的字宽按加粗留好，换档时整条不变宽。
 * - 键盘：整条 role=toolbar；−、+ 写 aria-keyshortcuts，快捷键本身由页面挂（草稿卷 + −）。
 * - status：页码后面的小字（例如等久了才出的「正在重排」），只有字，role=status。
 *
 * 调研：PDF.js 缩放下拉（自动 / 实际大小 / 适合整页 / 适合页宽 + 百分比）和页码框；Reactive Resume 纸上浮的缩放条
 * （−、+、Fit、页数）。只给三档加 −、+，不给八个百分比。
 */
import type { ReactNode } from 'react'
import { ZoomIn, ZoomOut } from '../icons'
import './viewDock.css'

export type ViewDockPreset = { value: string; label: string }

export type ViewDockProps = {
  label?: string
  presets: ViewDockPreset[]
  /** 当前档位；用 −、+ 调到不在档位上的大小时传 null。 */
  preset: string | null
  onPreset: (value: string) => void
  /** −、+：dir -1 缩小、1 放大。 */
  onStep: (dir: -1 | 1) => void
  canZoomOut?: boolean
  canZoomIn?: boolean
  /** 现在的缩放比例，读屏念「75%」。 */
  scale?: number
  page?: number | null
  pageCount?: number | null
  status?: ReactNode
  className?: string
}

export function ViewDock(props: ViewDockProps): ReactNode {
  const { presets, preset, onPreset, onStep, canZoomOut = true, canZoomIn = true, page, pageCount, status } = props
  const percent = typeof props.scale === 'number' ? `${Math.round(props.scale * 100)}%` : undefined
  return (
    <div role="toolbar" aria-label={props.label ?? '视图'} className={['eqb-view-dock', props.className].filter(Boolean).join(' ')}>
      <button
        type="button"
        className="eqb-view-dock-button is-icon"
        aria-label={percent ? `缩小（现在 ${percent}）` : '缩小'}
        title="缩小（−）"
        aria-keyshortcuts="-"
        aria-disabled={!canZoomOut || undefined}
        onClick={() => { if (canZoomOut) onStep(-1) }}
      >
        <ZoomOut size={16} aria-hidden="true" />
      </button>
      {presets.map((entry) => (
        <button
          key={entry.value}
          type="button"
          className="eqb-view-dock-button"
          aria-pressed={entry.value === preset}
          onClick={() => onPreset(entry.value)}
        >
          {/* 字宽按加粗留好：换档时选中的那一档加粗，整条不变宽、不挪（BUB-508）。 */}
          <span className="eqb-view-dock-label" data-label={entry.label}>{entry.label}</span>
        </button>
      ))}
      <button
        type="button"
        className="eqb-view-dock-button is-icon"
        aria-label={percent ? `放大（现在 ${percent}）` : '放大'}
        title="放大（+）"
        aria-keyshortcuts="+"
        aria-disabled={!canZoomIn || undefined}
        onClick={() => { if (canZoomIn) onStep(1) }}
      >
        <ZoomIn size={16} aria-hidden="true" />
      </button>
      {page != null && pageCount != null && pageCount > 0 && (
        <>
          <span className="eqb-view-dock-sep" aria-hidden="true" />
          <span className="eqb-view-dock-page">第 {page} / {pageCount} 页</span>
        </>
      )}
      {status && <span className="eqb-view-dock-status" role="status">{status}</span>}
    </div>
  )
}
