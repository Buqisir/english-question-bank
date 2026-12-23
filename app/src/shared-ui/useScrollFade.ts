/**
 * 手机上一行横着滑的胶囊、标签：哪一边还有没露出来的，哪一边的边缘就淡出（BUB-523 第二组，Owner 2026-12-23 同意）。
 * 滑到头那一边就不淡，免得最后一枚看着像没显示全；一行放得下时两边都不淡。
 *
 * 多数地方用 <ScrollRow>（就是带这个 ref 的 <div>）；行本身是 FluidHoverList 的，写 ref={useScrollFade()}。
 * 只在元素上写 data-fade-start / data-fade-end，不触发 React 重画；样子在 scrollFade.css。
 * 横滑本身（nowrap、overflow-x、出血边距）仍写在各页的窄屏样式里。
 */
import { useCallback, useRef } from 'react'
import './scrollFade.css'

function watch(node: HTMLElement) {
  let frame = 0
  const update = () => {
    frame = 0
    const rest = node.scrollWidth - node.clientWidth
    node.toggleAttribute('data-fade-start', rest > 1 && node.scrollLeft > 1)
    node.toggleAttribute('data-fade-end', rest > 1 && node.scrollLeft < rest - 1)
  }
  const queue = () => { frame ||= requestAnimationFrame(update) }
  update()
  node.addEventListener('scroll', queue, { passive: true })
  // 行宽变了（转屏）、里面的胶囊多了少了，都重新量。
  const sizes = new ResizeObserver(queue)
  sizes.observe(node)
  const items = new MutationObserver(queue)
  items.observe(node, { childList: true, subtree: true, characterData: true })
  return () => {
    cancelAnimationFrame(frame)
    node.removeEventListener('scroll', queue)
    sizes.disconnect()
    items.disconnect()
  }
}

export function useScrollFade() {
  const stop = useRef<(() => void) | null>(null)
  return useCallback((node: HTMLElement | null) => {
    stop.current?.()
    stop.current = node && watch(node)
  }, [])
}
