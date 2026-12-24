/**
 * 图形块：一张卷面图拆成的一批有编号的构件（方框、文字、线、描线、图片），BUB-619。
 * 样子只在 shared/papersurface/figureBlockTree.mjs 定，这里和打印画的是同一棵树。
 *
 * - 每个构件带 data-canonical-figure-region-id，讲评高亮和引线按编号找它；文字可以再标到词。
 * - 宽屏按原图坐标摆，占的宽度和原图一样；图里的字比 13px 小就放大一些，最宽到版心。
 * - 手机上放到版心还不到 11px 就上下排，字用正文大小，图下面给「看原图」。
 * - stack 是 'whole' 的图（图表、地图）不拆，手机上也按原位置缩小，图下面除了「看原图」还给「放大看」：
 *   同一张图连同此刻的高亮放大，左右滑着看（Owner 2026-12-24 同意）。
 */
import { createElement, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FIGURE_WHOLE, figureBlockTree, type FigureBlockNode } from '../../../../shared/papersurface/figureBlockTree.mjs'
import type { CanonicalFigureBlock } from '../../../../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import { Eye, ZoomIn } from '../../icons'
import { Button } from '../Button.tsx'
import { Dialog } from '../Dialog.tsx'
import { useScrollFade } from '../useScrollFade.ts'
import '../../../../shared/papersurface/figureBlock.css'
import './FigureBlock.css'

const COMFORTABLE_TYPE_PX = 13
const SMALLEST_TYPE_PX = 11
/** 版心比这还窄才算手机。电脑上卷面固定 794px 宽，小字的框线图照原位置摆。 */
const PHONE_WIDTH_PX = 480
/** 「放大看」里图上的字这么大。 */
const LARGE_TYPE_PX = 16

function toReact(node: FigureBlockNode | string, key: number): ReactNode {
  if (typeof node === 'string') return node
  const { class: className, ...attrs } = node.attrs
  return createElement(node.tag, { key, className, ...attrs, style: node.style }, ...node.children.map(toReact))
}

/**
 * 放大的图：把卷面上这张图此刻的样子抄一份，高亮照旧。
 * 抄的这份去掉构件编号和依据编号、改掉 svg 里的 id，点题和引线只认卷面上那一张。
 */
function LargeFigure({ figure, width }: { figure: () => Element | null | undefined; width: number }): ReactNode {
  const holderRef = useRef<HTMLDivElement>(null)
  const markRef = useRef<Element>(null)
  const fade = useScrollFade()
  useLayoutEffect(() => {
    const copy = figure()?.cloneNode(true)
    if (!holderRef.current || !(copy instanceof HTMLElement)) return
    copy.style.setProperty('--figure-block-width', '100%')
    copy.style.setProperty('--paper-figure-max-height', '1000000px')
    markRef.current = copy.querySelector('[data-paper-evidence-id]')
    for (const attribute of ['data-canonical-figure-region-id', 'data-paper-evidence-id', 'data-paper-browse-evidence-line-anchor']) {
      copy.querySelectorAll(`[${attribute}]`).forEach(element => element.removeAttribute(attribute))
    }
    copy.querySelectorAll('clipPath[id]').forEach(clip => {
      const id = `large-${clip.id}`
      clip.nextElementSibling?.setAttribute('style', `clip-path: url("#${id}")`)
      clip.id = id
    })
    holderRef.current.replaceChildren(copy)
  }, [figure])
  // 弹层显示出来以后才量得到位置：有标记就先滑到标记处。
  useEffect(() => {
    const scroller = holderRef.current?.parentElement, mark = markRef.current
    if (!scroller || !mark) return
    const centre = (box: Element, start: 'left' | 'top', size: 'width' | 'height') => {
      const at = mark.getBoundingClientRect(), frame = box.getBoundingClientRect()
      return at[start] + at[size] / 2 - frame[start] - frame[size] / 2
    }
    scroller.scrollBy(centre(scroller, 'left', 'width'), 0)
    const body = scroller.parentElement
    body?.scrollBy(0, centre(body, 'top', 'height'))
  }, [figure])
  return (
    <div ref={fade} className="ps-figure-block-original" role="region" aria-label="放大的图，可以左右滑" tabIndex={0}>
      <div ref={holderRef} style={{ width: `max(100%, ${width}px)` }} />
    </div>
  )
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
  const [largeOpen, setLargeOpen] = useState(false)
  const figure = useCallback(() => rootRef.current?.querySelector('.figure-block'), [])
  const largeButtonRef = useRef<HTMLButtonElement>(null)
  const originalButtonRef = useRef<HTMLButtonElement>(null)
  // 关掉弹层时按键可能已经收起（转成了横屏），焦点就回到图上。
  const backTo = (button: HTMLButtonElement | null) => {
    if (!button && rootRef.current) rootRef.current.tabIndex = -1
    return button ?? rootRef.current
  }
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
      {/* 题干里的图长在题目那一格里：按键和弹层里的点击不算点题。 */}
      <div onClick={event => event.stopPropagation()}>
        {small && (
          <div className="ps-figure-block-tools">
            {whole && narrow && (
              <Button ref={largeButtonRef} size="sm" icon={<ZoomIn size={16} aria-hidden="true" />} onClick={() => setLargeOpen(true)}>放大看</Button>
            )}
            <Button ref={originalButtonRef} size="sm" icon={<Eye size={16} aria-hidden="true" />} onClick={() => setOriginalOpen(true)}>看原图</Button>
          </div>
        )}
        {/* 弹层不跟着按键走：开着时把手机横过来，按键会收起，大图还在。 */}
        {whole && (
          <Dialog open={largeOpen} onClose={() => setLargeOpen(false)} returnFocus={() => backTo(largeButtonRef.current)} title="放大看图" size="lg" closeLabel="关闭" closeOnBackdrop>
            <LargeFigure figure={figure} width={Math.round(LARGE_TYPE_PX / typePerWidth)} />
          </Dialog>
        )}
        <Dialog open={originalOpen} onClose={() => setOriginalOpen(false)} returnFocus={() => backTo(originalButtonRef.current)} title="卷面原图" size="lg" closeLabel="关闭" closeOnBackdrop>
          <div className="ps-figure-block-original">
            <img src={source.src} alt="卷面原图" style={{ width: `max(100%, ${Math.min(source.width, 800)}px)` }} />
          </div>
        </Dialog>
      </div>
    </div>
  )
}
