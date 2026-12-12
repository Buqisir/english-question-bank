/**
 * 走位（FLIP）引擎：全站过渡二期（BUB-500，方案 R4「留下的走过去」、R5「一起动的同时动」）。
 *
 * 做法：改版面之前记下要看的元素在屏上的位置（`measure`），React 把新版面画进 DOM 以后（layout effect 里，画到屏上之前）
 * 调 `playFlip`：每个元素先用 `translate` 挪回原来看得见的位置，再在同一个时长、同一条曲线里回到 0。
 * 用 Web Animations 不用 CSS 过渡：中途再触发时先读出当前看得见的位置、取消旧动画，从当前位置接着走，不跳回起点或终点。
 * 只动独立的 `translate` 属性，不碰元素自己的 `transform`。
 *
 * 规矩（规划线程 12-12 定）：
 *  - 一次操作只用一个时长：按这次看得见的位移里最大的那个选档（64px 以内「移动」，以上「大位移」，超过一屏整次不走位）。
 *    收起、合上用各档的 -exit（快一档）。
 *  - 改之前或改之后有一头在视口里就走；两头都在视口外的不挂动画（长列表别给几百行挂变换）。
 *  - 嵌套的元素按「自己的位移减去最近一个在走的祖先的位移」走，叠起来正好是自己的位移。
 *  - `anchor`（被点的那一行）：同一帧把滚动补回去，让它位移 0；补不够的部分让它和别的东西一起走。
 *  - 开了「减少动态效果」或键盘触发（`instant`）：不走位，直接到。
 * 时长和曲线读 motion.css 的角色变量，读不到就不演（不写数字兜底）。
 */

export const SMALL_TRAVEL_MAX_PX = 64
export const FLIP_ANIMATION_ID = 'eqb-flip'

export type MotionTiming = { duration: number; easing: string }
export type FlipBand = 'auto' | 'small'

type Box = { top: number; left: number; bottom: number; right: number }
export type FlipPositions = Map<Element, Box>

/** 读一条动效角色（「时长 曲线」）；读不到返回 null。 */
export function readMotionRole(name: string, from: Element = document.documentElement): MotionTiming | null {
  const raw = getComputedStyle(from).getPropertyValue(name).trim()
  const match = /^([\d.]+)(ms|s)\s+(.+)$/.exec(raw)
  if (!match) return null
  const duration = Number(match[1]) * (match[2] === 's' ? 1000 : 1)
  return Number.isFinite(duration) ? { duration, easing: match[3].trim() } : null
}

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 按距离选档。返回 null = 这次不走位（减少动态效果、超过一屏、读不到 token）。 */
export function travelTiming(distance: number, options: { band?: FlipBand; exit?: boolean; atLeastLarge?: boolean } = {}): MotionTiming | null {
  if (prefersReducedMotion()) return null
  const { band = 'auto', exit = false, atLeastLarge = false } = options
  if (band === 'small') return readMotionRole(exit ? '--motion-travel-exit' : '--motion-travel')
  if (distance > window.innerHeight) return null
  const large = atLeastLarge || distance > SMALL_TRAVEL_MAX_PX
  return readMotionRole(`--motion-travel${large ? '-large' : ''}${exit ? '-exit' : ''}`)
}

function boxOf(element: Element): Box {
  const rect = element.getBoundingClientRect()
  return { top: rect.top, left: rect.left, bottom: rect.bottom, right: rect.right }
}

/** 量屏上看得见的位置（含正在走的位移）。 */
export function measure(elements: Iterable<Element>): FlipPositions {
  const positions: FlipPositions = new Map()
  for (const element of elements) positions.set(element, boxOf(element))
  return positions
}

/**
 * 会因为 origins 变高变矮而挪动的元素：从每个 origin 往上到 scope，每一层后面的兄弟；
 * `withPreceding` 再加上前面的兄弟（补滚动时它们在屏上会一起挪）。按文档顺序。
 */
export function neighboursOf(origins: Element[], scope: Element, withPreceding = false): Element[] {
  const found = new Set<Element>()
  const chain = new Set<Element>()
  for (const origin of origins) {
    let node: Element | null = origin
    while (node && node !== scope && node !== document.documentElement) {
      chain.add(node)
      node = node.parentElement
    }
  }
  for (const node of chain) {
    for (let sibling = node.nextElementSibling; sibling; sibling = sibling.nextElementSibling) found.add(sibling)
    if (withPreceding) for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) found.add(sibling)
  }
  for (const node of chain) found.delete(node)
  // 固定定位的浮件（右下角的草稿卷按钮这类）不随版面挪：它在屏上的位置只跟视口走。展开让页面出现滚动条时视口变窄，
  // 它会横跳几像素——那是浏览器本来的样子，不能当成「被让开」演一遍（Owner 12-12：点的时候草稿卷按钮一直在闪）。
  for (const node of [...found]) if (getComputedStyle(node).position === 'fixed') found.delete(node)
  // 补滚动时 origin 自己（被点的行）也可能要走（滚动补不够）。有几个 origin 时挂在它往上、不含别的 origin 的最外一层上（比如整个列表项），
  // 这样「下面那一行」量到的就是真在走的那个元素（折叠块的裁切跟着它的上沿）。
  if (withPreceding) {
    for (const origin of origins) {
      let lifted: Element = origin
      // 只有一个 origin 时就动它自己（往上提会提到整页）。
      for (let parent = origins.length > 1 ? origin.parentElement : null; parent && parent !== scope && chain.has(parent); parent = parent.parentElement) {
        if (origins.some((other) => other !== origin && parent!.contains(other))) break
        lifted = parent
      }
      found.add(lifted)
    }
  }
  return [...found].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
}

function runningFlip(element: Element): Animation | undefined {
  return element.getAnimations().find((animation) => animation.id === FLIP_ANIMATION_ID)
}

/** 收掉还在走的位移（回到排好的位置）。 */
export function cancelFlips(elements: Iterable<Element>): void {
  for (const element of elements) runningFlip(element)?.cancel()
}

export type FlipSession = {
  /** 这次的时长；null = 没走位（直接到）。 */
  timing: MotionTiming | null
  instant: boolean
  exit: boolean
  animations: Animation[]
  startedAt: number
  /** 这次所有动画共用的起点（document.timeline 时间）：显式写死，各家浏览器都同一帧起步（WebKit 不一定自己对齐）。 */
  timelineStart: CSSNumberish | null
  /** arm 时开着的折叠块（Fold 外层）原来在屏上的位置和宽：收起时内容脱离版面、留在原处要用。 */
  foldBoxes: Map<Element, Box & { width: number }>
  /** 这次用的是不是「大位移」档。 */
  large: boolean
  /** arm 时 origins 所在的板（data-surface="board"）和当时看得见的高度：板跟着变高变矮时，底边要跟着下面的行走。 */
  surfaces: Map<HTMLElement, number>
}

let lastSession: FlipSession | null = null

/** 同一次提交里（layout effect 之后的微任务里）拿到刚开始的这次走位，折叠块用它对齐裁切。 */
export function currentFlipSession(): FlipSession | null {
  if (!lastSession) return null
  return performance.now() - lastSession.startedAt < 100 ? lastSession : null
}

export type PlayFlipOptions = {
  band?: FlipBand
  /** 收起、合上：用快一档的 -exit。 */
  exit?: boolean
  /** 键盘触发：不走位。 */
  instant?: boolean
  /** 被点的那一个：补滚动让它不动。before 里要有它。 */
  anchor?: Element | null
  /** 给每个开始走的元素打标记（草稿卷左栏的 data-flip）。 */
  onStart?: (element: Element) => void
  onFinish?: (element: Element) => void
}

function intersectsViewport(box: Box, viewportHeight: number, viewportWidth: number): boolean {
  return box.bottom > 0 && box.top < viewportHeight && box.right > 0 && box.left < viewportWidth
}

/** 版面已经改好（layout effect 里调）：让 before 里还在页面上的元素从原来的位置走过来。 */
export function playFlip(
  before: FlipPositions,
  options: PlayFlipOptions = {},
  foldBoxes: FlipSession['foldBoxes'] = new Map(),
  surfaces: FlipSession['surfaces'] = new Map(),
): FlipSession {
  const { band = 'auto', exit = false, instant = false, anchor = null, onStart, onFinish } = options
  const session: FlipSession = { timing: null, instant, exit, animations: [], startedAt: performance.now(), foldBoxes, surfaces, large: false, timelineStart: document.timeline.currentTime }
  // 上一次大位移还没走完就又点了（展开到一半再点）：剩下的路可能不到 64px，但仍按大位移档走回去，
  // 不然换成「移动」档的短时长，往回那一下会比走出去快一截，看着像弹回去。
  const previous = lastSession
  const interruptsLarge = Boolean(previous?.large && previous.timing && performance.now() - previous.startedAt < previous.timing.duration)
  for (const board of surfaces.keys()) endStretch(board)
  lastSession = session
  const elements = [...before.keys()].filter((element) => element.isConnected)
  cancelFlips(elements)

  // 被点的那一行不动：同一帧把滚动补回去。浏览器的滚动锚定可能已经补过，所以按「现在」量，不按算出来的变化量补。
  const anchorBefore = anchor ? before.get(anchor) : undefined
  if (anchor && anchorBefore && anchor.isConnected) {
    const drift = anchor.getBoundingClientRect().top - anchorBefore.top
    if (Math.abs(drift) >= 0.5) window.scrollTo({ top: window.scrollY + drift, behavior: 'instant' })
  }

  const viewportHeight = window.innerHeight
  const viewportWidth = window.innerWidth
  type Move = { element: Element; dx: number; dy: number; visible: boolean }
  const moves: Move[] = []
  for (const element of elements) {
    const from = before.get(element)!
    const to = boxOf(element)
    const dx = from.left - to.left
    const dy = from.top - to.top
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
    moves.push({ element, dx, dy, visible: intersectsViewport(from, viewportHeight, viewportWidth) || intersectsViewport(to, viewportHeight, viewportWidth) })
  }
  const visible = moves.filter((move) => move.visible)
  if (instant || visible.length === 0) return session
  const distance = Math.max(...visible.map((move) => Math.hypot(move.dx, move.dy)))
  const timing = travelTiming(distance, { band, exit, atLeastLarge: interruptsLarge })
  if (!timing) return session
  session.timing = timing
  session.large = band === 'auto' && (interruptsLarge || distance > SMALL_TRAVEL_MAX_PX)

  // 嵌套：减去最近一个在走的祖先已经带着的位移。
  const animated = new Map<Element, { dx: number; dy: number }>()
  for (const move of visible) {
    let dx = move.dx
    let dy = move.dy
    for (let parent = move.element.parentElement; parent; parent = parent.parentElement) {
      const carried = animated.get(parent)
      if (carried) {
        dx -= carried.dx
        dy -= carried.dy
        break
      }
    }
    animated.set(move.element, { dx: move.dx, dy: move.dy })
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
    const animation = move.element.animate(
      [{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }],
      { duration: timing.duration, easing: timing.easing, id: FLIP_ANIMATION_ID },
    )
    animation.id = FLIP_ANIMATION_ID
    animation.startTime = session.timelineStart
    session.animations.push(animation)
    onStart?.(move.element)
    const element = move.element
    const finish = () => onFinish?.(element)
    animation.addEventListener('finish', finish, { once: true })
    animation.addEventListener('cancel', finish, { once: true })
  }
  for (const [board, fromHeight] of surfaces) stretchSurface(session, board, fromHeight, viewportHeight)
  return session
}

// ── 板跟着走 ──
// 卷行在板（Surface board：白底、1px 圈、圆角、overflow: hidden 把行裁成圆角）里展开收起时，板的高度在版面上一帧就变了：
// 展开时白底和底边一帧到底、下面的板从上面滑过它；收起时板一帧缩回去，正在收的内容和板里下面的行被它裁掉（看起来一帧没了）。
// 走位期间板自己不画底和圈、不裁，改由垫在它下面的「替身」画：上沿（上圆角）、身子（白底和左右两条边，纵向拉伸）、
// 底边帽（下圆角带圈，跟着走）。只用 translate 和 scale，和行的走位一样交给合成器，同一个时长、曲线、起点，
// 底边每一帧都在「原高度 → 新高度」按进度的位置上，和下面走上来/走下去的行保持原来的距离。走完撤掉替身、还原样式。
// 板里的东西不会超出这条底边（下面的行和它一起走，折叠块自己裁到下一行上沿），所以走位期间不用板来裁。

type Stretch = { ghost: HTMLElement; restore: () => void; animations: Animation[] }
const stretches = new WeakMap<HTMLElement, Stretch>()
/** 身子的基准高度：拉伸用 scale，从这个高度按比例拉。 */
const STRETCH_BASE_PX = 100

/** 板现在看得见的高度（正在跟着走的按替身底边量）。 */
export function visibleSurfaceHeight(board: HTMLElement): number {
  const stretch = stretches.get(board)
  if (stretch) {
    const cap = stretch.ghost.lastElementChild
    if (cap) return cap.getBoundingClientRect().bottom - stretch.ghost.getBoundingClientRect().top
  }
  return board.getBoundingClientRect().height
}

function endStretch(board: HTMLElement): void {
  const stretch = stretches.get(board)
  if (!stretch) return
  stretches.delete(board)
  for (const animation of stretch.animations) animation.cancel()
  stretch.ghost.remove()
  stretch.restore()
}

/** 板的那一圈（box-shadow: 0 0 0 Npx 颜色）：颜色和粗细。没有圈返回 null。 */
function ringOf(boxShadow: string): { color: string; width: number } | null {
  if (!boxShadow || boxShadow === 'none') return null
  const color = /(rgba?\([^)]*\)|#[0-9a-f]{3,8})/i.exec(boxShadow)?.[1]
  const lengths = boxShadow.replace(/(rgba?\([^)]*\)|#[0-9a-f]{3,8})/gi, '').match(/-?[\d.]+px/g)?.map(Number.parseFloat) ?? []
  const width = lengths.length >= 4 ? lengths[3] : 0
  return color && width > 0 ? { color, width } : null
}

function stretchSurface(session: FlipSession, board: HTMLElement, fromHeight: number, viewportHeight: number): void {
  const timing = session.timing
  const parent = board.parentElement
  if (!timing || session.instant || !board.isConnected || !parent) return
  const rect = board.getBoundingClientRect()
  const toHeight = rect.height
  if (Math.abs(toHeight - fromHeight) < 0.5) return
  if (rect.top > viewportHeight || rect.top + Math.max(fromHeight, toHeight) < 0) return
  const style = getComputedStyle(board)
  const radius = Math.min(Number.parseFloat(style.borderTopLeftRadius) || 0, fromHeight / 2, toHeight / 2)
  const ring = ringOf(style.boxShadow)
  const shadow = ring ? `0 0 0 ${ring.width}px ${ring.color}` : 'none'
  const sides = ring ? `-${ring.width}px 0 0 0 ${ring.color}, ${ring.width}px 0 0 0 ${ring.color}` : 'none'
  const reach = ring ? ring.width + 1 : 0

  // 临时改的内联样式，走完原样还回去。
  const saved: Array<[HTMLElement, string, string]> = []
  const set = (element: HTMLElement, property: string, value: string) => {
    saved.push([element, property, element.style.getPropertyValue(property)])
    element.style.setProperty(property, value)
  }
  if (getComputedStyle(parent).position === 'static') set(parent, 'position', 'relative')
  if (style.position === 'static') set(board, 'position', 'relative')
  const parentRect = parent.getBoundingClientRect()

  const piece = (css: Partial<CSSStyleDeclaration>) => {
    const element = document.createElement('div')
    Object.assign(element.style, { position: 'absolute', left: '0', right: '0', top: '0', background: style.backgroundColor }, css)
    return element
  }
  const ghost = document.createElement('div')
  ghost.setAttribute('aria-hidden', 'true')
  ghost.dataset.flipSurface = ''
  Object.assign(ghost.style, {
    position: 'absolute', pointerEvents: 'none', margin: '0',
    top: `${rect.top - parentRect.top - parent.clientTop}px`, left: `${rect.left - parentRect.left - parent.clientLeft}px`,
    width: `${rect.width}px`, height: '0px',
  })
  // 三块各多盖 1px，免得拉伸后的小数像素露缝。
  const top = piece({ height: `${radius + 1}px`, borderRadius: `${radius}px ${radius}px 0 0`, boxShadow: shadow, clipPath: `inset(-${reach}px -${reach}px 0px -${reach}px)` })
  const body = piece({ top: `${radius}px`, height: `${STRETCH_BASE_PX}px`, boxShadow: sides, transformOrigin: '0 0' })
  const cap = piece({ height: `${radius + 1}px`, borderRadius: `0 0 ${radius}px ${radius}px`, boxShadow: shadow, clipPath: `inset(0px -${reach}px -${reach}px -${reach}px)` })
  ghost.append(top, body, cap)
  parent.insertBefore(ghost, board)

  set(board, 'background', 'transparent')
  set(board, 'box-shadow', 'none')
  set(board, 'overflow', 'visible')

  const options: KeyframeAnimationOptions = { duration: timing.duration, easing: timing.easing, fill: 'forwards' }
  const bodyScale = (height: number) => Math.max(0, height - 2 * radius) / STRETCH_BASE_PX
  const animations = [
    body.animate([{ scale: `1 ${bodyScale(fromHeight)}` }, { scale: `1 ${bodyScale(toHeight)}` }], options),
    cap.animate([{ translate: `0px ${fromHeight - radius - 1}px` }, { translate: `0px ${toHeight - radius - 1}px` }], options),
  ]
  for (const animation of animations) animation.startTime = session.timelineStart
  const restore = () => {
    for (const [element, property, value] of saved.reverse()) {
      if (value) element.style.setProperty(property, value)
      else element.style.removeProperty(property)
    }
  }
  stretches.set(board, { ghost, restore, animations })
  animations[0].addEventListener('finish', () => { if (stretches.get(board)?.ghost === ghost) endStretch(board) }, { once: true })
}

/** 这次走位在 progress（0 = 起点，1 = 终点）时，元素在屏上的位置。用来让裁切和走位的行严丝合缝。 */
export function boxAtProgress(session: FlipSession, element: Element, progress: 0 | 1): Box {
  const saved = session.animations.map((animation) => animation.currentTime)
  const time = progress === 0 ? 0 : (session.timing?.duration ?? 0)
  for (const animation of session.animations) animation.currentTime = time
  const box = boxOf(element)
  session.animations.forEach((animation, index) => { animation.currentTime = saved[index] })
  return box
}

// ── 先记下、后走位 ──
// 改版面的那一下（点击处理里）调 `armFlip`，记下会挪动的元素；版面改好以后，第一个开合的折叠块（`Fold`）
// 在自己的 layout effect 里接走这次记录并演（`takeArmedFlip`）。没人接（比如点了以后什么都没变），1 秒后作废，
// 免得后面一次和用户无关的重画被当成用户的动作演出来。

type Armed = { before: FlipPositions; options: PlayFlipOptions; at: number; foldBoxes: FlipSession['foldBoxes']; surfaces: FlipSession['surfaces'] }
let armed: Armed | null = null
const ARM_TTL_MS = 1000

export type ArmFlipOptions = Omit<PlayFlipOptions, 'onStart' | 'onFinish'> & {
  /** 要变高变矮的东西（折叠块所在的行）。它们后面（补滚动时连前面）的元素会走位。 */
  origins: Element[]
}

export function armFlip(options: ArmFlipOptions): void {
  const { origins, ...play } = options
  const live = origins.filter((origin) => origin.isConnected)
  if (live.length === 0) { armed = null; return }
  const targets = neighboursOf(live, document.body, Boolean(play.anchor))
  const foldBoxes: FlipSession['foldBoxes'] = new Map()
  for (const origin of live) {
    const folds = [origin, ...origin.querySelectorAll('.eqb-fold[data-state="open"]')].filter((node) => node.matches('.eqb-fold[data-state="open"]'))
    for (const fold of folds) {
      // 展开到一半的折叠块外层正往上挪着做裁切（Fold.tsx animateReveal），内容其实在挪之前的位置：记那个位置。
      const lift = fold instanceof HTMLElement && fold.dataset.revealing !== undefined
        ? -(Number.parseFloat(getComputedStyle(fold).translate.split(/\s+/)[1] ?? '0') || 0)
        : 0
      const box = boxOf(fold)
      foldBoxes.set(fold, { top: box.top + lift, bottom: box.bottom + lift, left: box.left, right: box.right, width: box.right - box.left })
    }
  }
  const surfaces: FlipSession['surfaces'] = new Map()
  for (const origin of live) {
    const board = origin.closest<HTMLElement>('[data-surface="board"]')
    if (board && !surfaces.has(board)) surfaces.set(board, visibleSurfaceHeight(board))
  }
  armed = { before: measure(play.anchor && !targets.includes(play.anchor) ? [...targets, play.anchor] : targets), options: play, at: performance.now(), foldBoxes, surfaces }
}

/** 版面改好以后（layout effect 里）：有新记录就演，返回这次的走位；这一拍已经演过的，返回那一次。 */
export function takeArmedFlip(): FlipSession | null {
  const pending = armed
  armed = null
  if (pending && performance.now() - pending.at <= ARM_TTL_MS) return playFlip(pending.before, pending.options, pending.foldBoxes, pending.surfaces)
  return currentFlipSession()
}
