/**
 * 底部停靠面板（DockedSheet）：贴在屏幕底部、不挡后面页面的一块板，2026-12-08 Owner 同意新建
 * （听力题本「完善听力相似推荐与题本体验」线程；草案写在方案文档「共享组件」一节）。
 *
 * 用在窄屏上「边看题、边对照原文」：后面的页面照常能滚、能点，所以它不是对话框（对话框是模态的，
 * 会挡住题目），也不锁焦点。同一页同一时间只放一个，不叠层。
 *
 * 三档（snap）：
 * - peek 收起：只露把手和 peek 那一行（比如当前句 + 播放键）。正文还挂着（里面的播放、跟读状态不丢），
 *   但看不见、Tab 不进去（inert）。
 * - half 半屏：约半个屏高，上面还看得到页面，这就是「对照」。
 * - full 全屏：几乎占满，顶上留一条，看得出后面还有页面。
 * 点把手依次切换（收起 → 半屏 → 全屏 → 收起），没有拖动也能用（WCAG 2.5.7）。也能按住把手上下拖（2026-12-08
 * Owner 同意）：只有把手这一条能拖，正文里手指滑动照常滚正文；松手停到最近的一档，甩得快就朝甩的方向走一档。不是收起时右上角有「收起」键；
 * 焦点在面板里按 Esc 也收起。档位由调用处管（受控），调用处可以按需要拉到半屏（比如点「听原句」）。
 *
 * 两个可选参数（草稿卷手机端「操作面板」，2026-12-10 规划线程同意；不传时和原来逐像素一致）：
 * - snaps：允许停的档位。只给 ['peek'] 时面板就是「按内容高度」的一块（比如选中一组后的操作），把手不展开、
 *   不当按钮（读屏不念、Tab 不进），但仍可按住往下拖。
 * - onDismiss：给了就能「拖走」——在最低那一档再往下拖过一段（DISMISS_DRAG，或面板高的 35%，取小）或往下甩，
 *   面板滑出屏幕后调它；调用处负责卸掉面板。轻碰、拖一点点不关，弹回原档。焦点在面板里按 Esc 也调它（不再收到 peek）。
 *
 * 只给窄屏用：宽屏上调用处自己排成两栏，不渲染它。高度变化用全站动效角色「成块移动」（motion.css 的
 * --motion-travel），系统设了「减少动态效果」时直接到位。底部让出手机的安全区。
 */

import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { ChevronDown } from '../icons'
import './dockedSheet.css'

export type DockedSheetSnap = 'peek' | 'half' | 'full'

const ORDER: DockedSheetSnap[] = ['peek', 'half', 'full']
/** 拖过这么多像素才算拖，不然还是点。 */
const DRAG_SLOP = 6
/** 松手时速度超过它（像素/毫秒）算「甩」，朝甩的方向走一档。 */
const FLING_SPEED = 0.5
/** 给了 onDismiss 时，在最低档再往下拖过这么多像素（或面板高的 35%，取小）松手就关。 */
const DISMISS_DRAG = 64

type Drag = {
  id: number; startY: number; startHeight: number; lastY: number; lastTime: number; speed: number; moved: boolean
  /** 当前看上去的高度、全屏高、收起高（像素），开拖时量一次。 */
  height: number; full: number; peek: number
  /** 允许的最高、最低档的高度（像素）。 */
  top: number; bottom: number
  settling?: boolean
}

const HANDLE_LABEL: Record<DockedSheetSnap, string> = {
  peek: '展开到半屏',
  half: '展开到全屏',
  full: '收起',
}
const HANDLE_HINT: Record<DockedSheetSnap, string> = {
  peek: '上拉看原文对照',
  half: '再拉高，全屏看',
  full: '收起',
}

export type DockedSheetProps = {
  /** 面板的名字，读屏读它，比如「原文对照」。 */
  label: string
  snap: DockedSheetSnap
  onSnapChange: (snap: DockedSheetSnap) => void
  /** 收起时露出来的那一行；半屏、全屏时也一直在把手下面。 */
  peek?: ReactNode
  /** 把手下面那行小字，不给就用默认的「上拉看原文对照」这类说法；给空字符串就不显示。 */
  hints?: Partial<Record<DockedSheetSnap, string>>
  className?: string
  /** 允许停的档位（按收起 → 半屏 → 全屏的顺序取），不给就是三档都可以。只给 ['peek'] 时把手不展开、不当按钮。 */
  snaps?: readonly DockedSheetSnap[]
  /** 给了就能往下拖走：在最低档再往下拖过一段或往下甩，面板滑出后调它。 */
  onDismiss?: () => void
  children?: ReactNode
}

export function DockedSheet({ label, snap, onSnapChange, peek, hints, className, snaps, onDismiss, children }: DockedSheetProps) {
  const allowed = snaps && snaps.length > 0 ? ORDER.filter((entry) => snaps.includes(entry)) : ORDER
  const fixed = allowed.length === 1
  const nextSnap = (from: DockedSheetSnap) => allowed[(allowed.indexOf(from) + 1) % allowed.length] ?? from
  const titleId = useId()
  const hint = hints?.[snap] ?? HANDLE_HINT[snap]
  const sheet = useRef<HTMLElement>(null)
  const drag = useRef<Drag | null>(null)
  const pendingReset = useRef(false)
  const stopWatching = useRef<() => void>(() => {})
  // 松手后的滑动收尾还没完时，用它停掉定时器和 transitionend 监听。
  const stopSettling = useRef<() => void>(() => {})
  // 最新的档位。收尾期间档位可能被外部改掉（点「收起」、按 Esc、点「听原句」），finish 要和最新的比。
  const latestSnap = useRef(snap)

  /** 上一次处在收起档时量到的真实高度（把手 + 收起那一行），没量过就按一行播放条估。 */
  const peekHeight = useRef(0)

  // 每一档对应的高度（像素）。半屏、全屏直接量 CSS 里同一个写法的探针（52dvh、100dvh - 56px），
  // 不用 window.innerHeight 去估：手机地址栏伸缩时两者会差几十像素，松手后换回 CSS 高度就会跳一下。
  function snapHeights(): Record<DockedSheetSnap, number> {
    const node = sheet.current
    const probe = (name: string) => node?.querySelector<HTMLElement>(`.eqb-docked-sheet-probe[data-probe='${name}']`)?.offsetHeight ?? 0
    const head = node?.querySelector<HTMLElement>('.eqb-docked-sheet-head')?.offsetHeight ?? 0
    return { peek: peekHeight.current || head + 56, half: probe('half'), full: probe('full') }
  }
  function onPointerDown(event: PointerEvent<HTMLElement>) {
    if (!event.isPrimary || event.button !== 0 || !sheet.current) return
    if (drag.current?.settling) return
    // 上一次拖动没收到松开（iOS 上手势被系统拿走时可能既不发 pointerup 也不发 pointercancel）：先收拾干净再开始。
    if (drag.current) resetDrag()
    drag.current = { id: event.pointerId, startY: event.clientY, startHeight: sheet.current.getBoundingClientRect().height,
      lastY: event.clientY, lastTime: event.timeStamp, speed: 0, moved: false, height: 0, full: 0, peek: 0, top: 0, bottom: 0 }
    // 一按下就抓住指针：鼠标拖出把手这一条以后也还收得到移动和松开（触屏本来就是这样）。
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const state = drag.current
    const node = sheet.current
    if (!state || state.id !== event.pointerId || !node || state.settling) return
    const dy = event.clientY - state.startY
    if (!state.moved) {
      if (Math.abs(dy) < DRAG_SLOP) return
      state.moved = true
      const heights = snapHeights()
      state.full = heights.full
      state.peek = heights.peek
      state.top = heights[allowed[allowed.length - 1]]
      state.bottom = heights[allowed[0]]
      // 跟手靠移动（translate，只合成、不重排），不靠改高度：拖的时候里面的原文不用每一帧重新排版。
      // 开拖时一次性把面板撑到全屏高，再往下挪到手指的位置，看上去没变。
      node.dataset.dragging = ''
      node.style.height = `${state.full}px`
      // iPhone 上手势有时被系统接走，把手自己收不到 pointerup / pointercancel，面板就卡在「拖动中」。
      // 所以开拖后在整页上也听手指抬起（触摸和指针两套都听），谁先到都按松手处理。
      const onWindowEnd = (end: Event) => release(end.type.endsWith('cancel'), end.timeStamp)
      const onBlur = () => release(true, performance.now())
      const types = ['pointerup', 'pointercancel', 'touchend', 'touchcancel'] as const
      types.forEach(type => window.addEventListener(type, onWindowEnd, { capture: true, passive: true }))
      window.addEventListener('blur', onBlur)
      stopWatching.current = () => {
        types.forEach(type => window.removeEventListener(type, onWindowEnd, { capture: true }))
        window.removeEventListener('blur', onBlur)
        stopWatching.current = () => {}
      }
    }
    const elapsed = event.timeStamp - state.lastTime
    if (elapsed > 0) {
      // 速度取几次移动的滑动平均，松手那一下抖一抖不至于判错方向。
      const instant = (event.clientY - state.lastY) / elapsed
      state.speed = state.speed * 0.6 + instant * 0.4
    }
    state.lastY = event.clientY
    state.lastTime = event.timeStamp
    let height = state.startHeight - dy
    // 拉过最高那一档（平常是全屏）不再动；压过最低档有一点橡皮筋（越往下越拉不动），松手弹回。
    // 能拖走（onDismiss）时往下不加橡皮筋，跟手走。
    if (height > state.top) height = state.top
    if (height < state.bottom && !onDismiss) height = state.bottom - Math.sqrt(state.bottom - height) * 3
    if (height < 0) height = 0
    state.height = height
    node.style.translate = `0 ${state.full - height}px`
  }
  function endDrag(event: PointerEvent<HTMLElement>) {
    const state = drag.current
    if (!state || state.id !== event.pointerId || state.settling) return
    if (!state.moved) {
      drag.current = null
      // 没拖动就是点了一下：在这里换档，不等 click（触屏拖过以后有的浏览器不再补发 click）。只有一档时不换。
      if (event.type === 'pointerup' && !fixed) onSnapChange(nextSnap(snap))
      return
    }
    release(event.type === 'pointercancel', event.timeStamp)
  }
  /** 拖动结束：滑到最近的一档（或甩的方向那一档）。cancelled 时回到开拖前那一档。 */
  function release(cancelled: boolean, timeStamp: number) {
    const state = drag.current
    const node = sheet.current
    if (!state || !state.moved || state.settling) return
    stopWatching.current()
    if (!node) { drag.current = null; return }
    const heights = snapHeights()
    let target: DockedSheetSnap = snap
    let dismiss = false
    if (!cancelled) {
      target = allowed.reduce((best, next) => Math.abs(heights[next] - state.height) < Math.abs(heights[best] - state.height) ? next : best)
      // 停住一会儿再松手不算甩。
      const flung = timeStamp - state.lastTime < 100 && Math.abs(state.speed) > FLING_SPEED
      const from = Math.max(0, allowed.indexOf(snap))
      if (flung) {
        // 往上甩（clientY 变小）是展开。从拖动开始时的那一档往甩的方向走一档。
        target = allowed[Math.min(allowed.length - 1, Math.max(0, from + (state.speed < 0 ? 1 : -1)))]
      }
      // 拖走：在最低档往下拖过一段，或从最低档往下甩。
      const below = state.bottom - state.height
      if (onDismiss && (below > Math.min(DISMISS_DRAG, state.bottom * 0.35) || (flung && state.speed > 0 && from === 0 && below > DRAG_SLOP))) dismiss = true
    }
    // 松手后接着手指的位置滑到那一档（一开始就快的曲线，不会「黏一下」才走），到了再换回按档的高度。
    state.settling = true
    node.dataset.settling = ''
    node.style.translate = `0 ${dismiss ? state.full : state.full - heights[target]}px`
    let done = false
    let timer = 0
    const stop = () => {
      done = true
      node.removeEventListener('transitionend', onEnd)
      window.clearTimeout(timer)
      stopSettling.current = () => {}
    }
    const finish = () => {
      if (done) return
      stop()
      if (dismiss) {
        // 滑出去了：交给调用处卸掉。万一调用处没卸，下一帧收拾干净回到原档。
        resetDrag()
        onDismiss?.()
        return
      }
      pendingReset.current = true
      if (target !== latestSnap.current) onSnapChange(target)
      else resetDrag()
    }
    const onEnd = (end: TransitionEvent) => { if (end.target === node && end.propertyName === 'translate') finish() }
    stopSettling.current = stop
    // 松手处离那一档不到 2px：没东西可动，浏览器也不会发 transitionend，直接收尾，别干等。
    if (!dismiss && Math.abs(heights[target] - state.height) < 2) {
      finish()
      return
    }
    node.addEventListener('transitionend', onEnd)
    // 兜底：按实际过渡时长多等一点点（减少动态效果时是 1ms）。
    const duration = Number.parseFloat(getComputedStyle(node).transitionDuration) * 1000 || 0
    timer = window.setTimeout(finish, duration + 60)
  }
  function resetDrag() {
    stopWatching.current()
    const node = sheet.current
    pendingReset.current = false
    drag.current = null
    if (!node) return
    // 先在「不过渡」的状态下换回按档的高度，强制排一次版，再撤掉拖动标记。
    // 不然 CSS 的 height 过渡会从全屏高往下播一遍：面板先往上蹦一截再落回来（Owner 12-08 反馈的「跳一下」）。
    node.style.height = ''
    node.style.translate = ''
    void node.offsetHeight
    delete node.dataset.dragging
    delete node.dataset.settling
  }
  // 档位换好、新高度生效的同一帧里撤掉拖动时的临时样式，不闪。顺手记下收起档的真实高度。
  useEffect(() => () => { stopWatching.current(); stopSettling.current() }, [])

  // 把面板现在的高度告诉页面（--eqb-docked-sheet-height），页面底部按它留空白，最后的内容不被挡住。
  // 拖动中面板临时撑到全屏高，不算；松手定档后再量。
  useEffect(() => {
    const node = sheet.current
    if (!node) return
    const root = document.documentElement
    const publish = () => {
      if (node.hasAttribute('data-dragging')) return
      root.style.setProperty('--eqb-docked-sheet-height', `${Math.round(node.getBoundingClientRect().height)}px`)
    }
    const observer = new ResizeObserver(publish)
    observer.observe(node)
    node.addEventListener('transitionend', publish)
    publish()
    return () => {
      observer.disconnect()
      node.removeEventListener('transitionend', publish)
      root.style.removeProperty('--eqb-docked-sheet-height')
    }
  }, [])

  // 面板上的手指滑动不许「漏」到整页：否则页面已在顶上时往下一拉，手机浏览器会当成下拉刷新（Owner 12-08）。
  // 规则：手指落在面板里能滚的区域（比如原文）、而且那块还能往这个方向滚，就让它滚；其余一律拦下。
  // 这和 Vaul 的做法一样（拖动只在内容滚到头以后才交出去）；CSS 的 overscroll-behavior 管不到不能滚的部分，所以用脚本。
  useEffect(() => {
    const node = sheet.current
    if (!node) return
    let lastX = 0
    let lastY = 0
    let scroller: HTMLElement | null = null
    const onStart = (event: TouchEvent) => {
      lastX = event.touches[0]?.clientX ?? 0
      lastY = event.touches[0]?.clientY ?? 0
      scroller = null
      for (let el = event.target instanceof Element ? event.target : null; el && el !== node; el = el.parentElement) {
        const overflow = getComputedStyle(el).overflowY
        if ((overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight + 1) {
          scroller = el as HTMLElement
          break
        }
      }
    }
    const onMove = (event: TouchEvent) => {
      const x = event.touches[0]?.clientX ?? lastX
      const y = event.touches[0]?.clientY ?? lastY
      const down = y > lastY
      const sideways = Math.abs(x - lastX) > Math.abs(y - lastY)
      lastX = x
      lastY = y
      // 双指缩放、横着滑不拦（只有竖着滑才会变成下拉刷新）。
      if (!event.cancelable || event.touches.length > 1 || sideways) return
      const canScroll = scroller && (down ? scroller.scrollTop > 0 : scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1)
      if (!canScroll) event.preventDefault()
    }
    node.addEventListener('touchstart', onStart, { passive: true })
    node.addEventListener('touchmove', onMove, { passive: false })
    return () => {
      node.removeEventListener('touchstart', onStart)
      node.removeEventListener('touchmove', onMove)
    }
  }, [])
  useLayoutEffect(() => {
    latestSnap.current = snap
    // 收尾中档位被外部改了：不再等滑动结束，直接按新档位收尾，不然拖动标记会一直留着、把手按不动。
    if (drag.current?.settling) {
      stopSettling.current()
      resetDrag()
    } else if (pendingReset.current) resetDrag()
    if (snap === 'peek' && sheet.current) peekHeight.current = sheet.current.getBoundingClientRect().height
  }, [snap])
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    // 能拖走的面板，Esc 和拖走一样：交给调用处关。
    if (onDismiss) {
      event.preventDefault()
      onDismiss()
    } else if (snap !== 'peek') {
      event.preventDefault()
      onSnapChange('peek')
    }
  }
  return <section ref={sheet} className={['eqb-docked-sheet', className].filter(Boolean).join(' ')} data-snap={snap}
    aria-labelledby={titleId} onKeyDown={onKeyDown} data-toast-clearance="">
    <h2 id={titleId} className="eqb-docked-sheet-title">{label}</h2>
    <span className="eqb-docked-sheet-probe" data-probe="half" aria-hidden />
    <span className="eqb-docked-sheet-probe" data-probe="full" aria-hidden />
    <div className="eqb-docked-sheet-head">
      {fixed ? (
      // 只有一档：把手不展开，不当按钮（读屏不念、Tab 不进），只留给手指往下拖走。
      <div className="eqb-docked-sheet-handle" data-fixed="" aria-hidden
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}>
        <span className="eqb-docked-sheet-grip" aria-hidden />
      </div>
      ) : (
      <button type="button" className="eqb-docked-sheet-handle" aria-label={`${label}：${HANDLE_LABEL[snap]}`}
        aria-expanded={snap !== 'peek'}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onClick={(event) => {
          // 指针点按在 pointerup 里已经处理；这里只管键盘（回车、空格触发的 click，detail 是 0）。
          if (event.detail !== 0) return
          if (drag.current && !drag.current.settling) resetDrag()
          onSnapChange(nextSnap(snap))
        }}>
        <span className="eqb-docked-sheet-grip" aria-hidden />
        {hint && <span className="eqb-docked-sheet-hint" aria-hidden>{hint}</span>}
      </button>
      )}
      {snap !== 'peek' && !fixed && <button type="button" className="eqb-docked-sheet-close" aria-label={`收起${label}`}
        onClick={() => onSnapChange('peek')}>
        <ChevronDown size={20} aria-hidden />
      </button>}
    </div>
    {peek && <div className="eqb-docked-sheet-peek">{peek}</div>}
    <div className="eqb-docked-sheet-body" inert={snap === 'peek'} aria-hidden={snap === 'peek' || undefined}>
      {children}
    </div>
  </section>
}
