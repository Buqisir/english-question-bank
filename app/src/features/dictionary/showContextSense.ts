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

/** 用户动了手：滚轮、触摸、点按、键盘。 */
const USER_EVENTS = ['wheel', 'pointerdown', 'keydown'] as const

/**
 * 带着本文义打开词条（BUB-552）：本文义已经在上半屏就不动，词头还看得见；靠下或在屏外才往上滚，下面留出放例句的地方。
 * 抽屉收起时内容没有高度，等拉起来再滚；刚打开时侧栏宽度还在变、上面的义还在补例句，都会把它顶走，跟着重算。
 * 用户一动手就不再管。
 */
export function showContextSense(node: HTMLElement, ownPage: boolean): (() => void) | undefined {
  const scroller = scrollerOf(node, ownPage)
  if (!scroller) return undefined
  let shown = false
  const place = () => {
    const rect = node.getBoundingClientRect()
    if (!rect.height) return
    shown = true
    const top = ownPage ? 0 : scroller.getBoundingClientRect().top
    const delta = Math.min(rect.bottom - top - scroller.clientHeight * (1 - ROOM_BELOW), rect.top - top - EDGE)
    if (Math.abs(delta) > 1) scroller.scrollTop = Math.max(0, scroller.scrollTop + delta)
  }
  const observer = new ResizeObserver(place)
  const stop = () => {
    observer.disconnect()
    for (const type of USER_EVENTS) window.removeEventListener(type, onUser, true)
  }
  // 抽屉还没拉起来时的那一下不算：本文义还没露过面。
  const onUser = () => { if (shown) stop() }
  place()
  observer.observe(node)
  const entry = node.closest('.otter-entry')
  if (entry) observer.observe(entry)
  for (const type of USER_EVENTS) window.addEventListener(type, onUser, { capture: true, passive: true })
  return stop
}
