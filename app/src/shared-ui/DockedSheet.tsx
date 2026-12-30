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
 * 可选参数（草稿卷手机端「操作面板」，2026-12-10 规划线程同意；不传时和原来逐像素一致）：
 * - snaps：允许停的档位。只给 ['peek'] 时面板就是「按内容高度」的一块（比如选中一组后的操作），把手不展开、
 *   不当按钮（读屏不念、Tab 不进），但仍可按住往下拖。
 * - onDismiss：给了就能「拖走」——在最低那一档再往下拖过一段（DISMISS_DRAG，或面板高的 35%，取小）或往下甩，
 *   面板滑出屏幕后调它；调用处负责卸掉面板。轻碰、拖一点点不关，弹回原档。焦点在面板里按 Esc 也调它（不再收到 peek）。
 * - onClose + closeLabel（整卷页讲评，BUB-739，2026-12-28）：给了就在把手那一行最右边多一个「×」，三档都在，「收起」箭头挪到它左边；
 *   两个键各 44px，不叠。「×」是整个关掉（调用处卸掉面板），箭头只是收到一行。不影响拖动和 Esc。
 *
 * 只给窄屏用：宽屏上调用处自己排成两栏，不渲染它。高度变化用全站动效角色「成块移动」（motion.css 的
 * --motion-travel），系统设了「减少动态效果」时直接到位。底部让出手机的安全区。
 *
 * 第一次挂上（全站过渡三期 BUB-505，2026-12-12）：从屏幕底边升起，不再一帧到位。只动 translate（交给合成器），
 * 影子跟着面板一起走（起点多压下去一截，影子也藏在屏幕外，不提前冒出来）。时长曲线读 dockedSheet.css 的
 * --eqb-docked-sheet-rise（默认 = 抽屉出场 --motion-reveal-drawer；Owner 2026-12-23 用手机
 * 比过三档后认可默认的 220）。升到一半按住把手就从当前位置跟手拖，不跳回；轻点照常换档，升起接着走完。
 * 减少动态效果：不升起，原地淡入（--motion-reveal）。
 *
 * 卸掉时（BUB-505 第二轮，Fable 12-12 10:40 PT）：不一帧消失。React 卸掉面板的那一刻，原地留一个看得见、摸不到的替身
 * （克隆，aria-hidden + inert，去掉 id），按同一条曲线沉到底边下面再拿掉（减少动态效果时 120ms 淡出）。同一次提交里
 * 又挂上了一块新面板（比如草稿卷「换篇」接替操作面板），替身就不沉，垫在新面板后面原地等它升完再拿掉，中间不露出后面的页面；
 * 新面板比它矮、盖不住它时（关掉全屏的换篇、回到操作面板），反过来：新面板不升，原地不动，它沉下去把新面板让出来。
 * 层级一律用各自落定时的 z-index（替身照抄原件的），不在动的时候另改。
 * 沉到一半又挂上新面板：新面板从替身现在的位置接着升，不回到底边重来。
 *
 * 换档（BUB-505 第二轮）：收起档是按内容的高度（auto），CSS 的高度过渡演不了，原来收起 ↔ 半屏一帧跳。现在一律用
 * translate 演（FLIP）：先把面板撑到新旧两档里高的那个，再从旧的顶边移到新的顶边，走完换回按档的高度。
 */

import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { ChevronDown, X } from '../icons'
import { prefersReducedMotion, readMotionRole } from './flip'
import './dockedSheet.css'

export type DockedSheetSnap = 'peek' | 'half' | 'full'

const ORDER: DockedSheetSnap[] = ['peek', 'half', 'full']
/** 拖过这么多像素才算拖，不然还是点。 */
const DRAG_SLOP = 6
/** 松手时速度超过它（像素/毫秒）算「甩」，朝甩的方向走一档。 */
const FLING_SPEED = 0.5
/** 给了 onDismiss 时，在最低档再往下拖过这么多像素（或面板高的 35%，取小）松手就关。 */
const DISMISS_DRAG = 64

/** 卸掉的面板留下的替身。pending：刚卸，这一次提交里还没人接；covered：垫在新面板后面等它升完；sinking：正在沉。 */
type Ghost = { node: HTMLElement; source: HTMLElement; mode: 'pending' | 'covered' | 'sinking'; animation: Animation | null }
const ghosts = new Set<Ghost>()
/** 已经被手指拖走、滑出屏幕的面板：卸掉时不留替身，不再沉一遍。 */
const slidOut = new WeakSet<HTMLElement>()

function translateY(node: Element): number {
  const parts = getComputedStyle(node).translate.split(/\s+/)
  const y = Number.parseFloat(parts[1] ?? '0')
  return Number.isFinite(y) ? y : 0
}

function dropGhost(ghost: Ghost) {
  ghosts.delete(ghost)
  ghost.animation?.cancel()
  ghost.node.remove()
}

/** 面板要卸掉了（节点还在页面上）：原地留一个替身，等这次提交结束再决定沉下去还是垫在新面板后面。 */
function leaveGhost(node: HTMLElement) {
  if (!node.isConnected || slidOut.has(node) || typeof node.animate !== 'function') return
  const rect = node.getBoundingClientRect()
  // 已经整块在屏幕外（拖走滑出去了）或者看不见：没什么可演的。
  if (rect.height < 1 || rect.top >= window.innerHeight - 1) return
  const style = getComputedStyle(node)
  const y = translateY(node)
  const opacity = style.opacity
  const zIndex = style.zIndex
  const ghost = node.cloneNode(true) as HTMLElement
  ghost.classList.add('eqb-docked-sheet--ghost')
  ghost.removeAttribute('aria-labelledby')
  ghost.setAttribute('aria-hidden', 'true')
  ghost.inert = true
  for (const key of ['dragging', 'settling', 'snapping']) delete ghost.dataset[key]
  // 替身不许和真东西重名：id 会让 aria 关系、getElementById 找错人；单选框同名会把真的那组的选中抢走。
  for (const el of [ghost, ...ghost.querySelectorAll<HTMLElement>('[id], [name]')]) {
    el.removeAttribute('id')
    el.removeAttribute('name')
  }
  ghost.style.height = `${rect.height}px`
  ghost.style.translate = `0 ${y}px`
  ghost.style.opacity = opacity
  // 替身留在原件自己的那一层：原件在底部标签后面的仍在后面，在前面的仍在前面。
  ghost.style.zIndex = zIndex
  const from = node.querySelectorAll<HTMLElement>('*')
  const to = ghost.querySelectorAll<HTMLElement>('*')
  // 先换掉画面和播放再放进页面：放进去才换，iframe 已经开始加载了。
  from.forEach((el, index) => { if (to[index]) freezeMedia(el, to[index]) })
  node.after(ghost)
  // 克隆不带滚动位置：把面板里滚过的区域对上，替身第一帧和原来的一模一样。
  from.forEach((el, index) => { if (to[index] && el.scrollTop > 0) to[index].scrollTop = el.scrollTop })
  const entry: Ghost = { node: ghost, source: node, mode: 'pending', animation: null }
  ghosts.add(entry)
  queueMicrotask(() => {
    if (entry.mode !== 'pending') return
    // 原来的面板还在页面上：不是真卸掉（开发时 StrictMode 的假卸载）。
    if (entry.source.isConnected) { dropGhost(entry); return }
    sinkGhost(entry)
  })
}

/**
 * 克隆不会带上画面和播放：canvas 是空的、video 是黑的、iframe 会重新加载、audio/video 会重新去取文件。
 * 替身里一律换成「这一刻的样子」：canvas 照原样画一张；video 画当前帧（跨域画不了就留同尺寸的空块）；iframe 换成同尺寸的空块；
 * audio 去掉来源不再加载。原件随 React 卸载离开页面，浏览器会自己停掉它的播放。
 */
function freezeMedia(original: Element, copy: Element) {
  if (original instanceof HTMLCanvasElement && copy instanceof HTMLCanvasElement) {
    try { copy.getContext('2d')?.drawImage(original, 0, 0) } catch { /* 画不了就留空 */ }
    return
  }
  if (original instanceof HTMLVideoElement || original instanceof HTMLIFrameElement) {
    const rect = original.getBoundingClientRect()
    const still = document.createElement('canvas')
    still.width = Math.max(1, Math.round(rect.width))
    still.height = Math.max(1, Math.round(rect.height))
    still.className = copy.className
    still.setAttribute('style', `${copy.getAttribute('style') ?? ''};width:${rect.width}px;height:${rect.height}px;display:block`)
    if (original instanceof HTMLVideoElement) {
      try { still.getContext('2d')?.drawImage(original, 0, 0, still.width, still.height) } catch { /* 跨域的帧画不了 */ }
    }
    if (copy instanceof HTMLMediaElement) stopLoading(copy)
    copy.replaceWith(still)
    return
  }
  if (copy instanceof HTMLAudioElement) stopLoading(copy)
}

function stopLoading(media: HTMLMediaElement) {
  media.preload = 'none'
  media.removeAttribute('src')
  media.querySelectorAll('source').forEach((source) => source.remove())
}

function sinkGhost(entry: Ghost) {
  const ghost = entry.node
  // 整棵树一起卸了（换页）：替身跟着父元素离开了页面，不用演。
  if (!ghost.isConnected) { dropGhost(entry); return }
  entry.mode = 'sinking'
  const reduced = prefersReducedMotion()
  const timing = readMotionRole(reduced ? '--motion-reveal' : '--eqb-docked-sheet-rise', ghost)
  if (!timing) { dropGhost(entry); return }
  const overshoot = Number.parseFloat(getComputedStyle(ghost).getPropertyValue('--eqb-docked-sheet-rise-overshoot')) || 0
  const height = ghost.getBoundingClientRect().height
  const opacity = Number.parseFloat(ghost.style.opacity) || 1
  const keyframes: Keyframe[] = reduced
    ? [{ opacity }, { opacity: 0 }]
    : [{ translate: ghost.style.translate || '0 0' }, { translate: `0 ${height + overshoot}px` }]
  const animation = ghost.animate(keyframes, { duration: timing.duration, easing: timing.easing, fill: 'forwards', id: 'eqb-docked-sheet-leave' })
  entry.animation = animation
  animation.addEventListener('finish', () => { if (ghosts.has(entry)) dropGhost(entry) }, { once: true })
}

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
  /** 给了就在把手那一行右边放「×」，点了调它；要和 closeLabel 一起给。 */
  onClose?: () => void
  /** 「×」的读屏名，比如「关闭讲评」。 */
  closeLabel?: string
  children?: ReactNode
}

export function DockedSheet({ label, snap, onSnapChange, peek, hints, className, snaps, onDismiss, onClose, closeLabel, children }: DockedSheetProps) {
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

  // 第一次挂上时的升起（或减少动态效果时的淡入），拖动开始时要停掉它、从它当前的位置接手。
  const entrance = useRef<Animation | null>(null)
  // 换档时的移动（FLIP），同上：拖动开始时停掉、从当前位置接手。
  const snapMotion = useRef<Animation | null>(null)
  // 上一次的档位，换档时临时换回去量旧高度用。
  const shownSnap = useRef(snap)

  /** 上一次处在收起档时量到的真实高度（把手 + 收起那一行），没量过就按一行播放条估。 */
  const peekHeight = useRef(0)

  /** 升起或换档还没走完的那一段（像素）：面板现在比定好的位置低多少。没在动就是 0。 */
  function entranceOffset(): number {
    const node = sheet.current
    const moving = [entrance.current, snapMotion.current].some((animation) => animation && animation.playState !== 'finished')
    if (!node || !moving) return 0
    return translateY(node)
  }
  /** 停掉换档的移动，换回按档的高度。 */
  function stopSnapMotion() {
    const node = sheet.current
    const animation = snapMotion.current
    snapMotion.current = null
    animation?.cancel()
    if (node) {
      node.style.height = ''
      delete node.dataset.snapping
    }
  }

  // 第一次挂上：从底边升起（减少动态效果时原地淡入）。在 layout effect 里起步，和挂上是同一帧，不会先闪一帧到位的面板。
  useLayoutEffect(() => {
    const node = sheet.current
    if (!node || typeof node.animate !== 'function') return
    const reduced = prefersReducedMotion()
    const timing = readMotionRole(reduced ? '--motion-reveal' : '--eqb-docked-sheet-rise', node)
    if (!timing) return
    // 起点：整块压到自己落脚处的下面，再多压一截（--eqb-docked-sheet-rise-overshoot），顶上的影子也看不见。
    // 升起、下沉都用面板自己落定时的层级（见 dockedSheet.css）：放在底部标签后面的面板就从标签后面长出来，放在前面的就从前面盖上来。
    // 换成像素再给动画：关键帧里的 var()、calc(100%) 不是每家都认。
    const overshoot = Number.parseFloat(getComputedStyle(node).getPropertyValue('--eqb-docked-sheet-rise-overshoot')) || 0
    const rect = node.getBoundingClientRect()
    let below = rect.height + overshoot
    // 卸掉的面板还留着替身（见 leaveGhost）：
    // - 同一次提交里刚卸的、新面板盖得住它：它垫在新面板后面原地不动，新面板升完再拿掉，中间不露出后面的页面；
    // - 同一次提交里刚卸的、新面板比它矮（关掉全屏的换篇、回到一行高的操作面板）：和打开反过来，新面板不升，
    //   直接在自己的位置垫在它下面，它沉下去把新面板让出来（一次只一个主动作，Fable 12-12 11:15 PT）；
    // - 正在沉的：新面板从它现在的顶边接着升（不回到底边重来），它马上拿掉。
    const covered: Ghost[] = []
    const over: Ghost[] = []
    for (const ghost of ghosts) {
      if (ghost.source === node) { dropGhost(ghost); continue }
      if (ghost.mode === 'pending') {
        if (ghost.node.getBoundingClientRect().top < rect.top - 1) {
          sinkGhost(ghost)
          over.push(ghost)
          continue
        }
        ghost.mode = 'covered'
        covered.push(ghost)
      } else if (ghost.mode === 'sinking') {
        if (!reduced) below = Math.min(below, Math.max(0, ghost.node.getBoundingClientRect().top - rect.top))
        dropGhost(ghost)
      }
    }
    if (over.length > 0) {
      // 原地不动，让替身（换篇这种在前面那层的面板）在前面沉下去把它让出来。
      return () => {
        leaveGhost(node)
        snapMotion.current?.cancel()
      }
    }
    const keyframes: Keyframe[] = reduced
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ translate: `0 ${below}px` }, { translate: '0 0' }]
    const animation = node.animate(keyframes, { duration: timing.duration, easing: timing.easing, id: 'eqb-docked-sheet-enter' })
    entrance.current = animation
    const clear = () => {
      if (entrance.current === animation) entrance.current = null
      covered.forEach((ghost) => { if (ghosts.has(ghost)) dropGhost(ghost) })
    }
    animation.addEventListener('finish', clear, { once: true })
    animation.addEventListener('cancel', clear, { once: true })
    return () => {
      // 卸掉：先留替身（读的是这一刻的位置和透明度），再停掉自己的动画。
      leaveGhost(node)
      animation.cancel()
      snapMotion.current?.cancel()
    }
  }, [])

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
    // 还在升起：先停在这一帧（真拖起来再接手，只是轻点就接着升）。
    if (entrance.current?.playState === 'running') entrance.current.pause()
    if (snapMotion.current?.playState === 'running') snapMotion.current.pause()
    drag.current = { id: event.pointerId, startY: event.clientY, startHeight: sheet.current.getBoundingClientRect().height - entranceOffset(),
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
      // 升到一半就拖：升起的动画到此为止，从现在看得见的高度（扣掉还没升上来的那段）接着跟手。
      // 在这里量，不在按下时量：pause() 要到下一帧才真停，按下那一刻量的会差一帧。
      if (entrance.current || snapMotion.current) {
        state.startHeight = node.getBoundingClientRect().height - entranceOffset()
        entrance.current?.cancel()
        entrance.current = null
        stopSnapMotion()
      }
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
      if (entrance.current?.playState === 'paused') entrance.current.play()
      if (snapMotion.current?.playState === 'paused') snapMotion.current.play()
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
        // 滑出去了：交给调用处卸掉。先不收拾位移——调用处的更新可能下一帧才生效（iPhone 的 WebKit 常这样），
        // 先收拾就会闪回原处一帧。过一会儿面板还在（调用处没卸）才回到原档。
        slidOut.add(node)
        onDismiss?.()
        window.setTimeout(() => {
          if (!node.isConnected || sheet.current !== node) return
          slidOut.delete(node)
          resetDrag()
        }, 300)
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
    const previous = shownSnap.current
    shownSnap.current = snap
    // 拖完松手定档（已经滑到位了）不再演换档。
    const fromDrag = Boolean(drag.current?.settling) || pendingReset.current
    // 收尾中档位被外部改了：不再等滑动结束，直接按新档位收尾，不然拖动标记会一直留着、把手按不动。
    if (drag.current?.settling) {
      stopSettling.current()
      resetDrag()
    } else if (pendingReset.current) resetDrag()
    const node = sheet.current
    if (!node) return
    if (!fromDrag && !drag.current && previous !== snap) playSnap(node, previous)
    if (snap === 'peek' && !snapMotion.current) peekHeight.current = node.getBoundingClientRect().height
    // 只在档位变时演；playSnap 读的都是 ref 和当时的 DOM，不随别的 props 变。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap])

  /** 换档：从旧档看得见的顶边移到新档的顶边（translate），不靠高度过渡——收起档是 auto 高，过渡演不了。 */
  function playSnap(node: HTMLElement, previous: DockedSheetSnap) {
    if (typeof node.animate !== 'function' || prefersReducedMotion()) { stopSnapMotion(); return }
    const timing = readMotionRole('--motion-reveal-drawer', node)
    if (!timing) return
    // 旧档现在看得见的高度：上一段换档还在走就按它现在的位置；否则把档位临时换回去量一次。
    let oldHeight: number
    if (snapMotion.current) {
      oldHeight = node.getBoundingClientRect().height - translateY(node)
      stopSnapMotion()
    } else {
      node.dataset.snap = previous
      oldHeight = node.getBoundingClientRect().height
      node.dataset.snap = snap
    }
    const newHeight = node.getBoundingClientRect().height
    if (Math.abs(newHeight - oldHeight) < 1) return
    // 升起还在走：顶边算进去，接着走，不另起一段。
    const lift = entrance.current ? translateY(node) : 0
    entrance.current?.cancel()
    const tall = Math.max(newHeight, oldHeight)
    node.style.height = `${tall}px`
    // 演的时候正文一直画着（收起档平常把正文藏掉，往下收的那一段里还要看得见它沉下去）。
    node.dataset.snapping = ''
    const animation = node.animate(
      [{ translate: `0 ${tall - oldHeight + lift}px` }, { translate: `0 ${tall - newHeight}px` }],
      // 停在终点（fill）直到 finish 里换回按档的高度，同一帧换，不会先闪一帧「撑高了却没下移」的样子。
      { duration: timing.duration, easing: timing.easing, fill: 'forwards', id: 'eqb-docked-sheet-snap' },
    )
    snapMotion.current = animation
    animation.addEventListener('finish', () => {
      if (snapMotion.current !== animation) return
      stopSnapMotion()
      if (latestSnap.current === 'peek') peekHeight.current = node.getBoundingClientRect().height
    }, { once: true })
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    // 面板里打开的菜单挂在 body 上，按键照样冒到这里：这一下只关菜单。
    if (event.target instanceof Element && event.target.closest('.eqb-menu')) return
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
    <div className="eqb-docked-sheet-head" data-closable={onClose ? '' : undefined}>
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
      {onClose && <button type="button" className="eqb-docked-sheet-close eqb-docked-sheet-exit" aria-label={closeLabel} onClick={onClose}>
        <X size={20} aria-hidden />
      </button>}
    </div>
    {peek && <div className="eqb-docked-sheet-peek">{peek}</div>}
    <div className="eqb-docked-sheet-body" inert={snap === 'peek'} aria-hidden={snap === 'peek' || undefined}>
      {children}
    </div>
  </section>
}
