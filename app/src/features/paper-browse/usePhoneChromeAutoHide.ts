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
// 比 --motion-reveal-drawer（220ms）多留一点。
const SETTLE_MS = 300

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
      node instanceof HTMLElement && !node.classList.contains('pb-chrome-ghost')
      && (node.classList.contains('topbar') || node.classList.contains('paper-review-controls')))

    // 写在顶栏自己身上：只有它用。写在页根上，后代都继承，每写一次整页重算样式（手机上约 30ms，BUB-739）。
    const topbar = () => page.querySelector<HTMLElement>(':scope > .topbar')
    let chromeHeight = 0
    // 只有手机宽用得到这个高度。写这个变量要重算样式（原来写在页根上，电脑上开讲评栏时顶栏多一个键、高度一变，就白算约 20ms，
    // BUB-588），所以电脑上不量也不写；变宽时 onWidth 会再走一次这里，把它摘掉。
    const measure = () => {
      if (!phone.matches) {
        topbar()?.style.removeProperty('--paper-chrome-h')
        return
      }
      chromeHeight = chrome().reduce((sum, node) => sum + node.getBoundingClientRect().height, 0)
      topbar()?.style.setProperty('--paper-chrome-h', `${Math.ceil(chromeHeight)}px`)
    }
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    // 审核行等顶栏下的行可能晚一步挂上：根的子元素一变就重新盯。
    const watchChrome = () => {
      resize?.disconnect()
      for (const node of chrome()) resize?.observe(node)
      measure()
    }
    const children = typeof MutationObserver === 'function' ? new MutationObserver(watchChrome) : null
    children?.observe(page, { childList: true })
    watchChrome()

    // 有题组条时滚的是卷面容器；没有题组条（审核修订版）时整页跟着窗口滚。两处都听，位置相加（同一时刻只有一处在滚）。
    const position = () => scroller.scrollTop + window.scrollY
    const bottomGap = () => (scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop)
      + (document.documentElement.scrollHeight - window.innerHeight - window.scrollY)
    let last = position()
    let anchor = last
    let hidden = false
    let settleUntil = 0
    const setHidden = (next: boolean) => {
      if (next === hidden) return
      hidden = next
      page.classList.toggle(HIDDEN_CLASS, next)
      // 顶栏收起 / 放下时滚动区跟着变高变矮，浏览器会自己挪 scrollTop；这段时间的滚动不算人在滑。
      settleUntil = performance.now() + SETTLE_MS
    }
    const onScroll = () => {
      const top = position()
      // 页面自己为了让点的题露出来滚的那一下（整卷页讲评面板换档，data-chrome-settle-until），不算人在滑。
      if (Number(page.dataset.chromeSettleUntil ?? 0) > performance.now()) {
        anchor = top
        last = top
        return
      }
      if (!phone.matches || top <= chromeHeight) {
        setHidden(false)
        anchor = top
      } else if (performance.now() < settleUntil || bottomGap() <= chromeHeight) {
        // 过渡中，或读到卷尾（再收放一次顶栏，滚动区高度一变就会把位置往回压，顶栏来回闪）：不改状态。
        anchor = top
      } else if ((top > last) !== (last > anchor)) {
        anchor = last
      } else if (Math.abs(top - anchor) >= DIRECTION_THRESHOLD_PX) {
        setHidden(top > anchor)
      }
      last = top
    }
    const onWidth = () => { if (!phone.matches) setHidden(false); measure() }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('scroll', onScroll, { passive: true })
    phone.addEventListener?.('change', onWidth)
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      window.removeEventListener('scroll', onScroll)
      phone.removeEventListener?.('change', onWidth)
      resize?.disconnect()
      children?.disconnect()
      page.classList.remove(HIDDEN_CLASS)
      topbar()?.style.removeProperty('--paper-chrome-h')
    }
  }, [pageRef, scrollerRef, enabled])
}
