// 小卡和打开它的那个键（正文标记，或讲评里的入口）：关卡还焦点，手机上不让小卡盖住它。

/**
 * 把焦点还给打开小卡的键。用鼠标、手指关的不画焦点框（浏览器会把程序给的焦点当键盘焦点来画）；按了键再画。
 */
export function focusCardAnchor(anchor: HTMLElement, keyboard: boolean) {
  if (!keyboard) {
    const controller = new AbortController()
    const clear = () => {
      controller.abort()
      anchor.removeAttribute('data-quiet-focus')
    }
    anchor.setAttribute('data-quiet-focus', '')
    anchor.addEventListener('blur', clear, { signal: controller.signal })
    document.addEventListener('keydown', clear, { capture: true, signal: controller.signal })
  }
  anchor.focus({ preventScroll: true })
}

/** 标记那一行和小卡上沿之间留的空。 */
const GAP = 12

const scrolls = (element: HTMLElement) => element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(element).overflowY)

/**
 * 标记（或点到的词）会被底部面板盖住时，把卷面往上滚到这一行刚好露出来。面板还在升，量的是它落定的高度。
 * 一层套一层地滚（讲评栏里的录音稿自己也滚）：里层滚到头、或再滚就出了它自己的上沿，剩下的交给外层。
 */
export function liftAboveSheet(anchor: HTMLElement | Range, sheet: HTMLElement | null) {
  const height = sheet?.offsetHeight ?? 0
  const box = anchor.getBoundingClientRect()
  const element = anchor instanceof Range ? anchor.startContainer.parentElement : anchor
  // 手机半屏讲评时，栏头和面板之间只露一窄条：放不下平常的空，就摆在正中。
  const head = element?.closest('.eqb-docked-sheet')?.querySelector('.paper-browse-lecture-head')?.getBoundingClientRect().bottom ?? 0
  const gap = Math.max(0, Math.min(GAP, (window.innerHeight - height - head - box.height) / 2))
  let covered = box.bottom + gap - (window.innerHeight - height)
  if (!height || covered < 1) return
  // 页面自己滚的，顶栏自动收起不要当成人在往下读（usePhoneChromeAutoHide）。
  const page = element?.closest<HTMLElement>('.paper-browse-page')
  if (page) page.dataset.chromeSettleUntil = String(performance.now() + 600)
  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
  for (let scroller = element?.parentElement; scroller && scroller !== document.scrollingElement && covered >= 1; scroller = scroller.parentElement) {
    if (!scrolls(scroller)) continue
    const top = Math.min(covered, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop, Math.max(0, box.top - gap - scroller.getBoundingClientRect().top))
    if (top < 1) continue
    scroller.scrollBy({ top, behavior })
    covered -= top
  }
  if (covered >= 1) window.scrollBy({ top: covered, behavior })
}
