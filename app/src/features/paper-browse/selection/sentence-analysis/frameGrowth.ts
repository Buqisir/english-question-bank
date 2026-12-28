/** 和换一处读同一个钟（sentenceAnalysis.css 的 --sa-read）。 */
const READ_MS = 360
const READ_EASE = 'cubic-bezier(0.25, 0, 0.5, 1)'

/** 外框长高或收回时慢慢到位，不一下子弹过去。走的这一段不出滚动条。 */
export function growFrame(card: HTMLElement, pane: HTMLElement, from: number, to: number): Animation | null {
  if (from === to || typeof card.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null
  const animation = card.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: READ_MS, easing: READ_EASE })
  const free = () => { pane.style.overflow = '' }
  pane.style.overflow = 'hidden'
  animation.onfinish = free
  animation.oncancel = free
  return animation
}
