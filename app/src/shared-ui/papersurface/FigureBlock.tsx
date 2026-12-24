/**
 * 图形块：一张卷面图拆成的一批有编号的构件（方框、文字、线、描线、图片），BUB-619。
 * 样子只在 shared/papersurface/figureBlockTree.mjs 定，这里和打印画的是同一棵树。
 *
 * - 每个构件带 data-canonical-figure-region-id，讲评高亮和引线按编号找它；文字可以再标到词。
 * - 宽屏按原图坐标摆，占的宽度和原图一样；图里的字比 13px 小就放大一些，最宽到版心。
 * - 手机上放到版心还不到 11px 就上下排，字用正文大小，图下面给「看原图」。
 * - stack 是 'whole' 的图（图表、地图）不拆，手机上也按原位置缩小，图下面同样给「看原图」。
 */
import { createElement, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FIGURE_WHOLE, figureBlockTree, type FigureBlockNode } from '../../../../shared/papersurface/figureBlockTree.mjs'
import type { CanonicalFigureBlock } from '../../../../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import { Eye } from '../../icons'
import { Button } from '../Button.tsx'
import { Dialog } from '../Dialog.tsx'
import '../../../../shared/papersurface/figureBlock.css'
import './FigureBlock.css'

const COMFORTABLE_TYPE_PX = 13
const SMALLEST_TYPE_PX = 11
/** 版心比这还窄才算手机。电脑上卷面固定 794px 宽，小字的框线图照原位置摆。 */
const PHONE_WIDTH_PX = 480

function toReact(node: FigureBlockNode | string, key: number): ReactNode {
  if (typeof node === 'string') return node
  const { class: className, ...attrs } = node.attrs
  return createElement(node.tag, { key, className, ...attrs, style: node.style }, ...node.children.map(toReact))
}

export function FigureBlock({ block, widthRatio, source }: {
  block: CanonicalFigureBlock
  /** 原图占版心宽度的比例；没有时按原图自己的像素宽。 */
  widthRatio?: number
  source: { readonly src: string; readonly width: number }
}): ReactNode {
  const rootRef = useRef<HTMLDivElement>(null)
  const whole = block.stack === FIGURE_WHOLE
  const [small, setSmall] = useState(false)
  const [narrow, setNarrow] = useState(false)
  const layout = small && narrow && !whole ? 'stacked' : 'wide'
  const [originalOpen, setOriginalOpen] = useState(false)
  const idPrefix = useId()
  const typePerWidth = block.fontSize / block.canvas.width
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const fit = () => {
      if (root.clientWidth) {
        setSmall(root.clientWidth * typePerWidth < SMALLEST_TYPE_PX)
        setNarrow(root.clientWidth < PHONE_WIDTH_PX)
      }
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(root)
    return () => observer.disconnect()
  }, [typePerWidth])
  const drawn = useMemo(() => {
    const sourceWidth = widthRatio ? `calc(${widthRatio} * 100cqw)` : `${source.width}px`
    return toReact(figureBlockTree(block, {
      interactive: true, layout, idPrefix, imageHref: source.src,
      width: `max(${sourceWidth}, ${Math.round(COMFORTABLE_TYPE_PX / typePerWidth)}px)`,
    }), 0)
  }, [block, idPrefix, layout, source.src, source.width, typePerWidth, widthRatio])
  return (
    <div ref={rootRef} className="ps-figure-block">
      {drawn}
      {small && (
        <div className="ps-figure-block-tools">
          <Button size="sm" icon={<Eye size={16} aria-hidden="true" />} onClick={() => setOriginalOpen(true)}>看原图</Button>
          <Dialog open={originalOpen} onClose={() => setOriginalOpen(false)} title="卷面原图" size="lg" closeLabel="关闭" closeOnBackdrop>
            <div className="ps-figure-block-original">
              <img src={source.src} alt="卷面原图" style={{ width: `max(100%, ${Math.min(source.width, 800)}px)` }} />
            </div>
          </Dialog>
        </div>
      )}
    </div>
  )
}
