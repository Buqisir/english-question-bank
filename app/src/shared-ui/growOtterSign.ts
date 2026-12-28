/**
 * 点了獭獭手里的牌子，牌子长大，成了要打开的那块地方（BUB-739，Owner 2026-12-28 选的样子）。
 * motion-signature：300ms，大约一天几次，只在点牌子时演；别的打开方式不演。
 *
 * 先长后换：前 200ms 页面什么都不重画，白板已经盖满了再换内容（onCovered，要在里面当场画完，用 flushSync），
 * 换内容那一下再慢也压在白板下面，看不出卡；画完、长完了白板淡掉，露出新内容。
 * 减少动态效果、读不到动效变量时不演，直接换。返回 cancel：半路点了别的、关掉了，就拿掉白板，不再换内容。
 */
import { prefersReducedMotion, readMotionRole } from './flip.ts'

const GROW_MS = 300
/** ease-out 走到这时已经长到九成八，边线也淡没了。 */
const COVER_MS = 200

type Box = { top: number; left: number; bottom: number; right: number }

export function growOtterSign(sign: HTMLElement, into: Box, onCovered: () => void): () => void {
  const fade = readMotionRole('--motion-dismiss')
  const easing = getComputedStyle(document.documentElement).getPropertyValue('--ease-out').trim()
  if (prefersReducedMotion() || !fade || !easing || typeof sign.animate !== 'function') {
    onCovered()
    return () => {}
  }
  const from = sign.getBoundingClientRect()
  const board = document.createElement('div')
  board.className = 'eqb-otter-sign-grow'
  board.setAttribute('aria-hidden', 'true')
  document.body.appendChild(board)
  const at = (box: Box, borderColor: string, borderRadius: string) => ({
    top: `${box.top}px`, left: `${box.left}px`, width: `${box.right - box.left}px`, height: `${box.bottom - box.top}px`, borderColor, borderRadius,
  })
  const growing = board.animate([at(from, '#6e828c', '14px'), at(into, 'transparent', '0px')], { duration: GROW_MS, easing, fill: 'forwards' })
  const covering = window.setTimeout(() => {
    onCovered()
    void growing.finished.then(() => {
      const fading = board.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fade.duration, easing: fade.easing, fill: 'forwards' })
      fading.onfinish = () => board.remove()
    }, () => {})
  }, COVER_MS)
  return () => {
    window.clearTimeout(covering)
    growing.cancel()
    board.remove()
  }
}
