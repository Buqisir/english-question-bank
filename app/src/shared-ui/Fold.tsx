/**
 * Fold —— 折叠块（全站过渡二期 BUB-500，Owner 2026-12-11 同意新建，方案第五节）。
 *
 * 原地展开收起的那一块内容。被点的那一行不动；内容不位移、不缩放，前 160ms 淡入（「出现·面板」）；
 * 下面看得见的行由走位引擎（shared-ui/flip.ts）走到新位置；内容用裁切（clip-path: inset）跟着下面那一行的上边露出来，
 * 任何一帧都不和正在走位的行重叠（R4）。收起反过来：内容先脱离版面（绝对定位留在原处、inert，Tab 不进去），
 * 下面的行用快一档的时长走上来，裁切跟着收，最后 120ms 淡出，走完才卸掉。展开到一半再点，从当前位置收回。
 * 不自动滚动。不依赖只有 Chrome 有的 interpolate-size。
 *
 * 怎么用：触发键自己画（要有 aria-expanded、aria-controls 指向这里的 id）；改 open 之前在点击处理里调
 * `armFlip({ origins: [这一行], anchor: 这一行, instant: event.detail === 0 })`，记下改之前的位置。
 * 没有 arm 的开合（首次挂载、程序改的）不演，直接到。
 * 只有一个键、一块内容的「点标题开合」用 FoldSection（同目录），它把这些都接好了。
 *
 * 减少动态效果：不走位，内容只淡入 120ms（「出现」）；收起直接没。键盘触发：不演。
 */
import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { neighboursOf, prefersReducedMotion, readMotionRole, takeArmedFlip, boxAtProgress } from './flip.ts'
import './fold.css'

export const FOLD_ANIMATION_ID = 'eqb-fold'

export type FoldProps = Omit<HTMLAttributes<HTMLElement>, 'children'> & {
  open: boolean
  id: string
  /** 外层元素；收起后外层留着（高度 0），读屏的 aria-controls 一直指得到。 */
  as?: 'div' | 'section'
  /**
   * 收起时内容留在页面里、用 hidden="until-found" 藏着：浏览器的页内查找搜得到，搜中时发 beforematch，
   * 这里调 onFound（调用方把 open 改成 true，不 arm，不演，直接到）。代价是收起的内容也一直挂着，
   * 所以只给内容少、原来是原生 <details> 的地方开（讲评里的折叠段），不给卷行列表。
   * 不支持 until-found 的浏览器把它当普通 hidden：照常开合，只是搜不到收起的字（渐进增强）。
   * 支持面见 https://caniuse.com/mdn-html_global_attributes_hidden_until-found （2026-12-12 查：Chrome/Edge 102 起；Firefox 139 起部分、148 起完整；Safari 26.2 起部分，桌面和 iOS 同）。
   */
  findable?: boolean
  onFound?: () => void
  children: ReactNode
}

function stopFoldAnimations(element: HTMLElement): void {
  for (const target of [element, ...element.children]) {
    for (const animation of target.getAnimations()) if (animation.id === FOLD_ANIMATION_ID) animation.cancel()
  }
  delete element.dataset.revealing
}

/** 当前裁掉的底边（px），没有裁切时 0：位移做的裁切读外层往上挪了多少，退回 clip-path 的读 inset 底边。 */
function currentInset(element: Element): number {
  const style = getComputedStyle(element)
  const lifted = -(Number.parseFloat(style.translate.split(/\s+/)[1] ?? '0') || 0)
  const match = /^inset\(([^)]*)\)/.exec(style.clipPath)
  let clipped = 0
  if (match) {
    const parts = match[1].trim().split(/\s+/).map((part) => Number.parseFloat(part))
    const bottom = parts.length >= 3 ? parts[2] : parts[0]
    clipped = Number.isFinite(bottom) ? bottom : 0
  }
  return Math.max(0, lifted, clipped)
}

/**
 * 从底边裁掉 inset0 → inset1（px），和走位同一个时长、曲线、起点。
 * 用位移做：外层 overflow: clip 往上挪 inset，里面每个子元素往下挪回 inset —— 内容不动，外层的下沿就是裁切线。
 * 只用 translate，和行的走位一样交给合成器算，主线程卡了也不会错开（clip-path 只能在主线程算，Safari 上会和合成器的走位差一帧）。
 * 外层直接放了文字（没有元素包着）时退回 clip-path。外层不要有自己的底色（挪上去会盖住上面那一行）。
 */
function animateReveal(outer: HTMLElement, inset0: number, inset1: number, options: KeyframeAnimationOptions, startTime: CSSNumberish | null): Animation {
  const bareText = [...outer.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
  const run = (target: Element, keyframes: Keyframe[]) => {
    const animation = target.animate(keyframes, { ...options, id: FOLD_ANIMATION_ID })
    animation.startTime = startTime
    return animation
  }
  if (bareText) return run(outer, [{ clipPath: `inset(0px 0px ${inset0}px 0px)` }, { clipPath: `inset(0px 0px ${inset1}px 0px)` }])
  outer.dataset.revealing = ''
  for (const child of outer.children) run(child, [{ translate: `0px ${inset0}px` }, { translate: `0px ${inset1}px` }])
  return run(outer, [{ translate: `0px ${-inset0}px` }, { translate: `0px ${-inset1}px` }])
}

/**
 * 折叠块后面紧挨着的那个看得见的元素（下面那一行）：裁切跟着它的上边。它自己不一定在走——补滚动时折叠块所在的行在走、
 * 下面的行不动，相对位置照样在变。后面没有东西就返回 null。
 */
function nextNeighbour(fold: Element): Element | null {
  for (const neighbour of neighboursOf([fold], document.body)) {
    // 不在版面流里的（列表的悬停灰块、浮层这类绝对定位的东西）不算「下面那一行」。
    const position = getComputedStyle(neighbour).position
    if (position === 'absolute' || position === 'fixed') continue
    const box = neighbour.getBoundingClientRect()
    if (box.height > 0) return neighbour
  }
  return null
}

export const Fold = forwardRef<HTMLElement | null, FoldProps>(function Fold(props, forwardedRef) {
  const { open, id, as = 'div', findable = false, onFound, className, children, ...rest } = props
  const outerRef = useRef<HTMLElement | null>(null)
  useImperativeHandle(forwardedRef, () => outerRef.current as HTMLElement)
  // present：内容还挂着（开着，或在收起的路上）。
  const [present, setPresent] = useState(open)
  if (open && !present) setPresent(true)
  const leaving = !open && present
  const mountedRef = useRef(false)
  // 在等哪一个动画演完（演完收尾：卸掉内容或撤掉裁切）。换成别的或清空 = 不等了。跟着动画走而不是定时器，
  // 动画被放慢、页面在后台被节流时也在同一刻收尾。
  const waitingRef = useRef<Animation | null>(null)
  const whenDone = useCallback((animation: Animation, done: () => void) => {
    waitingRef.current = animation
    animation.finished.then(() => { if (waitingRef.current === animation) { waitingRef.current = null; done() } }, () => {})
  }, [])
  // 收起路上临时给父元素加的 position: relative。
  const positionedParentRef = useRef<HTMLElement | null>(null)
  const releaseParent = useCallback(() => {
    positionedParentRef.current?.style.removeProperty('position')
    positionedParentRef.current = null
  }, [])

  const finishLeaving = useCallback(() => {
    waitingRef.current = null
    setPresent(false)
  }, [])

  // 可查找的收起态：hidden 属性自己管（React 只认布尔的 hidden），搜中时开。要排在下面演动效的 effect 前面：
  // 展开时先撤掉 hidden，走位和裁切才量得到内容。
  const closed = !open && !leaving
  const onFoundRef = useRef(onFound)
  onFoundRef.current = onFound
  useLayoutEffect(() => {
    const outer = outerRef.current
    if (!outer || !findable) return
    if (closed) outer.setAttribute('hidden', 'until-found')
    else outer.removeAttribute('hidden')
  }, [findable, closed])
  useLayoutEffect(() => {
    const outer = outerRef.current
    if (!outer || !findable) return
    const found = () => onFoundRef.current?.()
    outer.addEventListener('beforematch', found)
    return () => outer.removeEventListener('beforematch', found)
  }, [findable])

  useLayoutEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true
      return
    }
    waitingRef.current = null
    const outer = outerRef.current
    if (!outer) return
    // 读出现在看得见的样子（可能正在半路），再停掉上一次的动画、撤掉收起时写的位置。
    const startOpacity = Number(getComputedStyle(outer).opacity)
    const startInset = Math.min(currentInset(outer), outer.getBoundingClientRect().height)
    stopFoldAnimations(outer)
    outer.style.removeProperty('top')
    outer.style.removeProperty('left')
    outer.style.removeProperty('width')
    releaseParent()
    const session = takeArmedFlip()

    if (!open) {
      // 收起：外层脱离版面（fold.css），放回收起前的位置。没 arm 过、键盘触发、找不到原位置的：直接没。
      const box = session && !session.instant ? session.foldBoxes.get(outer) : undefined
      const parent = outer.parentElement
      if (!session || !box || !parent) { setPresent(false); return }
      // 绝对定位以父元素为准：它本来没定位就临时给它 position: relative（走完撤掉）。不按 offsetParent 算，
      // 因为走位时祖先身上的 translate 会把它自己变成包含块，offsetParent 不认这个。
      if (getComputedStyle(parent).position === 'static') {
        parent.style.position = 'relative'
        positionedParentRef.current = parent
      }
      const parentBox = boxAtProgress(session, parent, 0)
      outer.style.top = `${box.top - parentBox.top - parent.clientTop}px`
      outer.style.left = `${box.left - parentBox.left - parent.clientLeft}px`
      outer.style.width = `${box.width}px`
    }
    if (!session || session.instant) {
      if (!open) setPresent(false)
      return
    }
    const follower = session.timing ? nextNeighbour(outer) : null

    if (!session.timing || !follower) {
      // 不走位（减少动态效果、超过一屏、后面没东西）：展开只淡入；收起有走位就淡出到走完，没有就直接没。
      if (open) {
        const fade = readMotionRole(prefersReducedMotion() ? '--motion-reveal' : '--motion-reveal-panel')
        if (fade) outer.animate([{ opacity: startOpacity >= 1 ? 0 : startOpacity }, { opacity: 1 }], { duration: fade.duration, easing: fade.easing, id: FOLD_ANIMATION_ID })
      } else if (session.timing) {
        const fade = readMotionRole('--motion-dismiss')
        const duration = fade ? Math.min(fade.duration, session.timing.duration) : 0
        whenDone(outer.animate([{ opacity: startOpacity }, { opacity: 0 }], { duration, easing: fade?.easing ?? 'linear', fill: 'forwards', id: FOLD_ANIMATION_ID }), finishLeaving)
      } else {
        setPresent(false)
      }
      return
    }

    // 裁切的底边 = 下面那一行的上边 − 两者之间本来的空隙：两个位置都随走位的进度线性变化，裁切值也是线性的，
    // 用同一个时长、同一条曲线、同一个起点演，每一帧都严丝合缝（不重叠）。
    const { duration, easing } = session.timing
    const content0 = boxAtProgress(session, outer, 0)
    const content1 = boxAtProgress(session, outer, 1)
    const follower0 = boxAtProgress(session, follower, 0)
    const follower1 = boxAtProgress(session, follower, 1)
    // 展开：走完时正好全露出来；收起：从现在露着的地方开始（展开到一半再点，从当前位置收回）。
    const gap = open ? follower1.top - content1.bottom : follower0.top - (content0.bottom - startInset)
    const insetAt0 = Math.max(0, content0.bottom + gap - follower0.top)
    const insetAt1 = Math.max(0, content1.bottom + gap - follower1.top)
    const reveal = animateReveal(outer, insetAt0, insetAt1, { duration, easing, fill: open ? 'none' : 'forwards' }, session.timelineStart)
    whenDone(reveal, open ? () => { delete outer.dataset.revealing } : finishLeaving)
    if (open) {
      const fade = readMotionRole('--motion-reveal-panel')
      if (fade) outer.animate([{ opacity: startOpacity >= 1 ? 0 : startOpacity }, { opacity: 1 }], { duration: fade.duration, easing: fade.easing, id: FOLD_ANIMATION_ID })
    } else {
      const fade = readMotionRole('--motion-dismiss')
      if (fade) {
        const fadeMs = Math.min(fade.duration, duration)
        outer.animate([{ opacity: startOpacity }, { opacity: 0 }], { duration: fadeMs, delay: duration - fadeMs, easing: fade.easing, fill: 'forwards', id: FOLD_ANIMATION_ID })
      }
    }
  }, [open, finishLeaving, releaseParent, whenDone])

  // 收完以后撤掉 fill 留下的透明度和裁切，下次展开从干净的状态开始。
  useLayoutEffect(() => {
    const outer = outerRef.current
    if (!present && outer) {
      releaseParent()
      stopFoldAnimations(outer)
      outer.style.removeProperty('top')
      outer.style.removeProperty('left')
      outer.style.removeProperty('width')
    }
  }, [present, releaseParent])

  useLayoutEffect(() => () => {
    waitingRef.current = null
    releaseParent()
  }, [releaseParent])

  const Outer = as
  return (
    <Outer
      {...rest}
      ref={outerRef as never}
      id={id}
      className={`eqb-fold${className ? ` ${className}` : ''}`}
      data-state={open ? 'open' : leaving ? 'leaving' : 'closed'}
      hidden={!findable && closed ? true : undefined}
      inert={leaving || undefined}
    >
      {(open || leaving || findable) && children}
    </Outer>
  )
})
