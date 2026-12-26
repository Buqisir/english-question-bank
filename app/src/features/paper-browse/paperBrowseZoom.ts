// 整卷页的缩放和各栏宽度。

// 投屏时卷面正文 14px × 1.7 ≈ 24px：Owner 12-10 嫌 2 倍时一行太短、段落碎成小句，折中到 1.7（一行约 60 个字母）。
// 讲评栏的放大写在 paperBrowsePage.css（zoom 1.6，正文 22.4px）。
const PROJECTOR_PAPER_ZOOM = 1.7

// BUB-522（Owner 2026-12-16 选 410 栏 · 讲评字 15）：栏从 440 收到 410，卷面在 1470 宽从 1.15 到 1.20。
const LECTURE_PANEL_WIDTH = 410
const RAIL_WIDTH = 120
const GUTTER_WIDTH = 140
const PAPER_BASE_WIDTH = 794
// BUB-522（Owner 2026-12-16）：≥1440 宽目录改成弹出（不再占一栏），纸栏变宽、倍数跟着变大；纸的白边不动。
const GRID_GAP = 24
// 794px paper + 410px notes + one gap and shell padding must fit.
export const DOCKED_LECTURE_MIN_WIDTH = 1440

/**
 * 整卷屏幕放大倍数。真卷面和首屏灰块（PaperBrowseOpeningSkeleton）共用，灰块的纸和真纸一样宽。
 * 合并 main（2026-11-15）：能不能停靠讲评照 CSS 的视口断点判（滚动条把 shell 挤窄时也一样），
 * 宽度用去掉 shell 左右内衬后的内宽。
 */
export function paperScreenZoomForShell(shell: HTMLElement, projector = false): number {
  if (projector) return PROJECTOR_PAPER_ZOOM
  // Reserve the docked layout even while closed: toggling only moves the paper.
  // Match CSS's viewport breakpoint even when the scrollbar narrows the shell.
  const canDockLecture = window.matchMedia(`(min-width: ${DOCKED_LECTURE_MIN_WIDTH}px)`).matches
  // ≥1440：目录是弹出的，不占栏；只剩纸和讲评栏两栏。
  const railColumn = canDockLecture ? 0 : RAIL_WIDTH + GRID_GAP
  const lectureColumn = canDockLecture ? GRID_GAP + LECTURE_PANEL_WIDTH : 0
  const shellStyle = getComputedStyle(shell)
  const shellPadding = parseFloat(shellStyle.paddingLeft) + parseFloat(shellStyle.paddingRight)
  const contentColumnWidth = shell.clientWidth - shellPadding - railColumn - lectureColumn
  const gutterReserve = canDockLecture ? 0 : GUTTER_WIDTH
  const available = contentColumnWidth - gutterReserve
  const raw = Math.max(1, Math.min(1.35, available / PAPER_BASE_WIDTH))
  return Math.floor(raw / 0.05) * 0.05
}
