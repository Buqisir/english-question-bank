import { useEffect, type RefObject } from 'react'

/**
 * 手机整卷页：往下读时顶栏（连同员工的审核行）收起，往上一划再出来（Owner 2026-12-10 选「三处都做」）。
 *
 * 调研（见线程「修好全站试卷排版代码问题」）：Docusaurus hideOnScroll（useHideableNavbar）、MUI「Hide App Bar」
 * （useScrollTrigger + Slide）、维基百科手机皮肤 Minerva、Thorium Web 阅读器，都是「下滑收、上划出、回到顶出」，
 * 不靠悬停，所以和 DESIGN.md「不做鼠标移上去再出」不冲突。借 Docusaurus 的两条：滚动不过一个小门槛不算换方向
 * （防手指抖动一闪一闪），离顶部不到一屏顶栏高度时总是露着。
 *
 * 不走 React 状态：每次滚动只改根元素上的一个类和一个量（顶栏实际高度），卷面不重画。
 * 只在手机宽（≤700，和 paperBrowsePage.css 的手机断点同一个数）生效；变宽时摘掉类。
 * 键盘焦点进了顶栏就露出来（CSS :focus-within），所以 Tab 走得到每个键。
 */
export const PHONE_CHROME_QUERY = '(max-width: 700px)'
const HIDDEN_CLASS = 'paper-browse-page--chrome-hidden'
const DIRECTION_THRESHOLD_PX = 8

export function usePhoneChromeAutoHide(
  pageRef: RefObject<HTMLElement | null>,
  scrollerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): void {
  useEffect(() => {
    const page = pageRef.current
    const scroller = scrollerRef.current
    if (!enabled || !page || !scroller || typeof window.matchMedia !== 'function') return
    const phone = window.matchMedia(PHONE_CHROME_QUERY)
    const chrome = () => [...page.children].filter((node): node is HTMLElement =>
      node instanceof HTMLElement && (node.classList.contains('topbar') || node.classList.contains('paper-review-controls')))

    let chromeHeight = 0
    const measure = () => {
      chromeHeight = chrome().reduce((sum, node) => sum + node.getBoundingClientRect().height, 0)
      page.style.setProperty('--paper-chrome-h', `${Math.ceil(chromeHeight)}px`)
    }
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    for (const node of chrome()) resize?.observe(node)
    measure()

    let last = scroller.scrollTop
    let anchor = last
    let hidden = false
    const setHidden = (next: boolean) => {
      if (next === hidden) return
      hidden = next
      page.classList.toggle(HIDDEN_CLASS, next)
    }
    const onScroll = () => {
      const top = scroller.scrollTop
      if (!phone.matches || top <= chromeHeight) {
        setHidden(false)
      } else if ((top > last) !== (last > anchor)) {
        anchor = last
      } else if (Math.abs(top - anchor) >= DIRECTION_THRESHOLD_PX) {
        setHidden(top > anchor)
      }
      last = top
    }
    const onWidth = () => { if (!phone.matches) setHidden(false); measure() }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    phone.addEventListener?.('change', onWidth)
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      phone.removeEventListener?.('change', onWidth)
      resize?.disconnect()
      page.classList.remove(HIDDEN_CLASS)
      page.style.removeProperty('--paper-chrome-h')
    }
  }, [pageRef, scrollerRef, enabled])
}
