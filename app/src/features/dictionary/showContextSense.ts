/** 本文义下面留多少（占可见高度）给例句；不够才往上滚。 */
const ROOM_BELOW = 0.45
/** 滚到最上面时，离顶边留的空。 */
const EDGE = 16

/** 词条自己的滚动区。词条页（ownPage）是整页在滚；卷面上的侧栏、抽屉只滚自己，找不到就返回 null，绝不动卷面。 */
function scrollerOf(node: HTMLElement, ownPage: boolean): HTMLElement | null {
  if (ownPage) return document.scrollingElement as HTMLElement | null
  for (let el = node.parentElement; el && el !== document.body; el = el.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(el).overflowY)) return el
  }
  return null
}

/**
 * 带着本文义打开词条（BUB-552）：本文义已经在上半屏就不动，词头还看得见；靠下或在屏外才往上滚，下面留出放例句的地方。
 * 抽屉收起时内容没有高度，等拉起来再滚；侧栏展开的头几百毫秒宽度还在变、换行会变，跟着重算。用户自己滚过以后就不再动。
 */
export function showContextSense(node: HTMLElement, ownPage: boolean): (() => void) | undefined {
  const scroller = scrollerOf(node, ownPage)
  if (!scroller) return undefined
  let placed = scroller.scrollTop
  let width = 0
  const place = () => {
    const rect = node.getBoundingClientRect()
    if (!rect.height || rect.width === width || Math.abs(scroller.scrollTop - placed) > 1) return
    width = rect.width
    const top = ownPage ? 0 : scroller.getBoundingClientRect().top
    const delta = Math.min(rect.bottom - top - scroller.clientHeight * (1 - ROOM_BELOW), rect.top - top - EDGE)
    scroller.scrollTop = Math.max(0, scroller.scrollTop + delta)
    placed = scroller.scrollTop
  }
  place()
  const observer = new ResizeObserver(place)
  observer.observe(node)
  return () => observer.disconnect()
}
