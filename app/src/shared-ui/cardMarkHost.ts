// 小卡标记的空壳和认它的选择器（CardMark.tsx 用；单独一个文件，好让组件文件只出组件）。

/** 选中标记的选择器：选区代码用它认出「这是标记，不是正文」。 */
export const CARD_MARK_SELECTOR = '[data-card-mark]'

export function createCardMarkHost(): HTMLSpanElement {
  const host = document.createElement('span')
  host.className = 'eqb-card-mark'
  host.setAttribute('data-card-mark', '')
  host.setAttribute('role', 'button')
  host.setAttribute('aria-haspopup', 'dialog')
  host.setAttribute('aria-expanded', 'false')
  host.tabIndex = 0
  return host
}

/** 触屏点击区 44×44 的一半。 */
const TOUCH_REACH = 22

/**
 * 触屏上点在图标 44×44 范围里就算点标记。不用透明块去撑：它会盖住紧挨着的短词，那个词就长按不出查词了。
 * 这里只认「点一下」；长按选字不产生 click，照旧查词。
 */
export function bindCardMarkTouch(root: HTMLElement): () => void {
  let touch = false
  const onDown = (event: PointerEvent) => { touch = event.pointerType === 'touch' }
  const onClick = (event: MouseEvent) => {
    if (!touch || !(event.target instanceof Element) || event.target.closest(`${CARD_MARK_SELECTOR}, a, button, input`)) return
    let nearest: { host: HTMLElement; distance: number } | null = null
    for (const host of root.querySelectorAll<HTMLElement>(CARD_MARK_SELECTOR)) {
      const icon = host.firstElementChild?.getBoundingClientRect()
      if (!icon?.width) continue
      const dx = Math.abs(event.clientX - (icon.left + icon.right) / 2)
      const dy = Math.abs(event.clientY - (icon.top + icon.bottom) / 2)
      if (dx > TOUCH_REACH || dy > TOUCH_REACH) continue
      const distance = Math.hypot(dx, dy)
      if (!nearest || distance < nearest.distance) nearest = { host, distance }
    }
    if (!nearest) return
    // 小卡和长难句各绑一次：点一下只算一次。
    event.stopImmediatePropagation()
    nearest.host.click()
  }
  root.addEventListener('pointerdown', onDown, true)
  root.addEventListener('click', onClick, true)
  return () => {
    root.removeEventListener('pointerdown', onDown, true)
    root.removeEventListener('click', onClick, true)
  }
}
