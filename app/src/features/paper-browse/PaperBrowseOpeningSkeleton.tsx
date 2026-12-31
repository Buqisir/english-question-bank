import { useLayoutEffect, useRef } from 'react'
import { PaperGroupSkeleton, Skeleton } from '../../shared-ui/Skeleton.tsx'
import { paperScreenZoomForShell } from './paperBrowseZoom.ts'

// 首屏灰块的目录：照 paper-2026-i 的目录（阅读 5 项、语言运用 2 项、写作 2 项）画，每项一行 32 高（.paper-browse-rail-group）。
const OPENING_SKELETON_RAIL_PARTS = [5, 2, 2]

/**
 * 整卷页首屏灰块（等待第四轮，2026-11-15；原来是居中一行「正在打开整卷」）。
 * 顶栏照常（调用处画），内容区照真卷面的位置画：左边目录面板、中间一张纸（同宽、同放大倍数、同页边距），
 * 纸上是卷头（标题、注意事项几行）加两组卷面灰块。几何由 paperBrowsePage.css 里和真卷面同一条规则给。
 * 灰块走门槛（调用处 useDelayedBusy）：300ms 内只有读屏那一句；出了至少留 500ms。
 */
export function PaperBrowseOpeningSkeleton({ showSkeleton }: { showSkeleton: boolean }) {
  // 放大倍数照灰块自己的 shell 量（和真卷面同一个算法，去掉内衬、照视口断点判停靠），
  // 量完直接写到内容区的 --paper-screen-zoom 上（paperBrowsePage.css 在 .paper-browse-skeleton-content 上给了默认 1，
  // 要写在它自己身上才盖得过），不经 state（不触发第二次渲染）。
  const shellRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const shell = shellRef.current
    const content = contentRef.current
    if (!shell || !content) return
    const apply = () => content.style.setProperty('--paper-screen-zoom', String(paperScreenZoomForShell(shell)))
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(shell)
    return () => observer.disconnect()
  }, [showSkeleton])
  return (
    <main ref={shellRef} className="paper-browse-skeleton-shell" role="status" aria-busy="true">
      <span className="visually-hidden">正在打开整卷</span>
      {showSkeleton ? <>
        <nav className="paper-browse-skeleton-rail" aria-hidden="true">
          <div className="paper-browse-skeleton-rail-panel">
            {OPENING_SKELETON_RAIL_PARTS.map((count, part) => (
              <div key={part} className="paper-browse-skeleton-rail-part">
                <span className="paper-browse-skeleton-rail-label"><Skeleton width={24} height={10} /></span>
                {Array.from({ length: count }, (_, item) => (
                  <span key={item} className="paper-browse-skeleton-rail-item"><Skeleton width={28} height={12} /></span>
                ))}
              </div>
            ))}
          </div>
        </nav>
        <div ref={contentRef} className="paper-browse-skeleton-content" aria-hidden="true">
          <div className="paper-browse-skeleton-sheet">
            <div className="paper-browse-skeleton-cover">
              <Skeleton className="paper-browse-skeleton-title" width={72} height={28} />
              <Skeleton width={72} height={14} />
              <Skeleton width="78%" height={12} />
              <Skeleton width="100%" height={12} />
              <Skeleton width="56%" height={12} />
              <Skeleton width={180} height={14} />
            </div>
            <PaperGroupSkeleton />
            <PaperGroupSkeleton />
          </div>
        </div>
      </> : null}
    </main>
  )
}
