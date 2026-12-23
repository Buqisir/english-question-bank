/**
 * 手机卷面的双指缩放和双击放大（草稿卷手机端，2026-12-10）。
 *
 * 浏览器自带的双指缩放会把整个页面（顶栏、底部标签一起）放大，PDF.js 因此在触屏上关掉了它（mozilla/pdf.js PR 12212）。
 * 这里在卷面上自己接：纸栏和卷面 iframe 里设 touch-action: pan-x pan-y（只许一指滚动，浏览器不再缩整页、不再双击放大），
 * 两指按下时记下两指中点和距离，移动时只给纸栏一个 CSS 变换跟手（不重排卷面），松手才把比例交给工作台的缩放（setZoom），
 * 重排后把两指中点下的那一点挪回手指下面。双击在「适合页宽」和「看得清正文」（适合页宽的 2 倍）之间切，以双击处为中心；
 * 双击交给工作台走一段换档走位（BUB-508，onZoom 带上双击处），双指松手不演（手指已经把纸带到位了）。
 *
 * 卷面是同源的 srcDoc iframe：手指落在纸上时触摸事件发在 iframe 的文档里，坐标是 iframe 自己的（没乘缩放），
 * 换算成外面的坐标：iframe 框左上 + 坐标 × 现在的缩放。纸外的桌面（纸栏两边、纸下）由纸栏自己接。
 * 缩放动作是连续手势里的跟手，不是「有用才动」里的过渡动效；减少动态效果时照常跟手（跟手不是动画）。
 *
 * 只有干净的点按才算点（12-10 规划线程验收）：返回的 gateTap 包住卷面上的「点」——手指按下到抬起挪过 10px、
 * 双指缩放收手、双击缩放都不算点。单击马上算（now：选中框立刻出来），300ms 内没来第二下再 confirm（升操作面板）；
 * 来了第二下就是双击：undo 撤掉刚才那一下，去缩放。鼠标、键盘来的点 now + confirm 一起立刻算。
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

export type PaperZoomAnchor = {
  /** 外面窗口里的坐标：缩放后这一点仍在手指下。 */
  clientX: number
  clientY: number
  /** 这一点在卷面上的原始坐标（没乘缩放，相对 iframe 左上）。 */
  nativeX: number
  nativeY: number
}

type Options = {
  enabled: boolean
  colRef: RefObject<HTMLElement | null>
  /** 眼前这张卷面的 iframe（每次重排会换一个）。 */
  getFrame: () => HTMLIFrameElement | null
  /** 换了卷面时变一下，好给新 iframe 的文档挂监听。 */
  frameKey: unknown
  scale: number
  fitScale: number
  minScale: number
  maxScale: number
  /** 交给工作台：null = 回到适合页宽。focus：双击的位置（屏幕坐标），工作台按换档走位、把这一点留在原处；双指捏不给（跟手，松手时这里自己把中点放回手指下）。 */
  onZoom: (scale: number | null, focus?: { clientX: number; clientY: number }) => void
}

const DOUBLE_TAP_MS = 300
const DOUBLE_TAP_SLOP = 30
const TAP_SLOP = 10
/** 触摸抬起后多久之内来的 click 算这次触摸的。 */
const TOUCH_CLICK_WINDOW_MS = 800

type Gesture = { kind: 'tap' | 'drag' | 'pinch' | 'double', t: number }

export function useMobilePaperZoom({ enabled, colRef, getFrame, frameKey, scale, fitScale, minScale, maxScale, onZoom }: Options) {
  const live = useRef({ scale, fitScale, minScale, maxScale, onZoom, getFrame })
  useLayoutEffect(() => {
    live.current = { scale, fitScale, minScale, maxScale, onZoom, getFrame }
  })
  const pendingAnchor = useRef<PaperZoomAnchor | null>(null)
  // 最近一次触摸手势是什么、什么时候抬的手（performance.now）；单击后等着看是不是双击的那个定时器。
  const lastGesture = useRef<Gesture | null>(null)
  const pendingTap = useRef<{ timer: number, undo: () => void } | null>(null)
  const cancelPendingTap = (undo = false) => {
    const pending = pendingTap.current
    pendingTap.current = null
    if (!pending) return
    window.clearTimeout(pending.timer)
    if (undo) pending.undo()
  }
  const enabledRef = useRef(enabled)
  useLayoutEffect(() => {
    enabledRef.current = enabled
    if (!enabled) cancelPendingTap()
  })
  useEffect(() => cancelPendingTap, [])
  /** 刚抬手的触摸还没被一次 click 认领：手指点到能 Tab 的组时浏览器先给焦点，这个焦点不当选中。 */
  const touchRecent = () => {
    const gesture = lastGesture.current
    return enabledRef.current && !!gesture && performance.now() - gesture.t <= TOUCH_CLICK_WINDOW_MS
  }
  /** 卷面上的一次「点」交给它：干净的单击马上 now、过 300ms 没成双击再 confirm；成了双击就 undo；拖动、捏不算点。 */
  const gateTap = ({ now, confirm, undo }: { now: () => void, confirm: () => void, undo: () => void }) => {
    const gesture = lastGesture.current
    if (!enabledRef.current || !gesture || performance.now() - gesture.t > TOUCH_CLICK_WINDOW_MS) { now(); confirm(); return }
    lastGesture.current = null
    if (gesture.kind !== 'tap') return
    cancelPendingTap()
    now()
    const timer = window.setTimeout(() => {
      pendingTap.current = null
      confirm()
    }, DOUBLE_TAP_MS)
    pendingTap.current = { timer, undo }
  }

  // 缩放落定、卷面按新比例排好后：把锚点挪回手指下（横向滚纸栏，竖向滚整页）。
  useLayoutEffect(() => {
    const anchor = pendingAnchor.current
    const col = colRef.current
    const frame = getFrame()
    if (!anchor || !col || !frame) return
    pendingAnchor.current = null
    const rect = frame.getBoundingClientRect()
    const nowX = rect.left + anchor.nativeX * scale
    const nowY = rect.top + anchor.nativeY * scale
    if (col.scrollWidth > col.clientWidth) col.scrollLeft += nowX - anchor.clientX
    window.scrollBy({ left: 0, top: nowY - anchor.clientY, behavior: 'instant' })
  }, [scale, colRef, getFrame])

  useEffect(() => {
    if (!enabled) return
    const col = colRef.current
    if (!col) return
    const frame = live.current.getFrame()
    const doc = frame?.contentDocument ?? null

    let pinch: { d0: number, cx: number, cy: number, origin: PaperZoomAnchor, ratio: number, colLeft: number, colTop: number } | null = null
    let tapStart: { x: number, y: number, t: number } | null = null
    let lastTap: { x: number, y: number, t: number } | null = null
    let moved = false

    // 外面窗口坐标：iframe 里的触点要换算。比例按 iframe 眼下实际画出来的大小算（捏着的时候纸栏多套了一层跟手的变换）。
    const toClient = (touch: Touch, fromFrame: boolean) => {
      if (!fromFrame) return { x: touch.clientX, y: touch.clientY }
      const current = live.current.getFrame()
      if (!current || !current.offsetWidth) return { x: touch.clientX, y: touch.clientY }
      const rect = current.getBoundingClientRect()
      const s = rect.width / current.offsetWidth
      return { x: rect.left + touch.clientX * s, y: rect.top + touch.clientY * s }
    }
    const anchorAt = (x: number, y: number): PaperZoomAnchor | null => {
      const current = live.current.getFrame()
      if (!current) return null
      const rect = current.getBoundingClientRect()
      const s = live.current.scale
      return { clientX: x, clientY: y, nativeX: (x - rect.left) / s, nativeY: (y - rect.top) / s }
    }
    const clamp = (value: number) => Math.min(live.current.maxScale, Math.max(live.current.fitScale, value))
    const commit = (target: number, anchor: PaperZoomAnchor | null, animate = false) => {
      const { fitScale: fit, scale: now } = live.current
      const next = clamp(target)
      if (Math.abs(next - now) < 0.005) return
      const value = Math.abs(next - fit) < 0.02 ? null : Math.round(next * 100) / 100
      if (animate && anchor) { live.current.onZoom(value, { clientX: anchor.clientX, clientY: anchor.clientY }); return }
      pendingAnchor.current = anchor
      live.current.onZoom(value)
    }
    const clearPreview = () => {
      col.style.transform = ''
      col.style.transformOrigin = ''
      delete col.dataset.pinching
    }

    const onStart = (fromFrame: boolean) => (event: TouchEvent) => {
      if (event.touches.length === 2) {
        const a = toClient(event.touches[0], fromFrame)
        const b = toClient(event.touches[1], fromFrame)
        const cx = (a.x + b.x) / 2
        const cy = (a.y + b.y) / 2
        const origin = anchorAt(cx, cy)
        if (!origin) return
        const colRect = col.getBoundingClientRect()
        pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx, cy, origin, ratio: 1, colLeft: colRect.left, colTop: colRect.top }
        tapStart = null
        lastTap = null
        if (event.cancelable) event.preventDefault()
        return
      }
      if (event.touches.length === 1) {
        const p = toClient(event.touches[0], fromFrame)
        tapStart = { x: p.x, y: p.y, t: event.timeStamp }
        moved = false
      }
    }
    const onMove = (fromFrame: boolean) => (event: TouchEvent) => {
      if (pinch && event.touches.length >= 2) {
        if (event.cancelable) event.preventDefault()
        const a = toClient(event.touches[0], fromFrame)
        const b = toClient(event.touches[1], fromFrame)
        const { scale: now } = live.current
        // 跟手的比例按最终会落到的范围夹住，松手时不会再「弹」一下。
        const ratio = clamp(now * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0) / now
        pinch.ratio = ratio
        const mx = (a.x + b.x) / 2 - pinch.cx
        const my = (a.y + b.y) / 2 - pinch.cy
        col.dataset.pinching = ''
        col.style.transformOrigin = `${pinch.cx - pinch.colLeft}px ${pinch.cy - pinch.colTop}px`
        col.style.transform = `translate(${mx}px, ${my}px) scale(${ratio})`
        return
      }
      if (tapStart && event.touches.length === 1) {
        const p = toClient(event.touches[0], fromFrame)
        if (Math.hypot(p.x - tapStart.x, p.y - tapStart.y) > TAP_SLOP) moved = true
      }
    }
    const mark = (kind: Gesture['kind']) => { lastGesture.current = { kind, t: performance.now() } }
    const onEnd = (event: TouchEvent) => {
      if (pinch) {
        if (event.touches.length >= 2) return
        const done = pinch
        pinch = null
        clearPreview()
        mark('pinch')
        commit(live.current.scale * done.ratio, done.origin)
        return
      }
      // 捏完剩下那根手指抬起，或拖了一段：都不是点。
      if (!tapStart || moved || event.touches.length > 0) {
        if (!lastGesture.current || lastGesture.current.kind !== 'pinch' || performance.now() - lastGesture.current.t > TOUCH_CLICK_WINDOW_MS) mark('drag')
        tapStart = null
        return
      }
      const tap = { x: tapStart.x, y: tapStart.y, t: event.timeStamp }
      tapStart = null
      if (lastTap && tap.t - lastTap.t < DOUBLE_TAP_MS && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < DOUBLE_TAP_SLOP) {
        lastTap = null
        // 双击的第一下已经算了一次点：撤掉它，这一下也不算点。
        cancelPendingTap(true)
        mark('double')
        const { scale: now, fitScale: fit } = live.current
        const readable = Math.min(live.current.maxScale, fit * 2)
        commit(now > fit * 1.05 ? fit : readable, anchorAt(tap.x, tap.y), true)
        if (event.cancelable) event.preventDefault()
        return
      }
      lastTap = tap
      mark('tap')
    }
    const onCancel = () => {
      pinch = null
      tapStart = null
      clearPreview()
    }
    // iOS Safari 自己的缩放手势（gesturestart）也拦下：卷面上只用我们的。
    const stopGesture = (event: Event) => event.preventDefault()

    const targets: Array<[EventTarget, boolean]> = [[col, false]]
    if (doc) {
      targets.push([doc, true])
      doc.documentElement.style.touchAction = 'pan-x pan-y'
    }
    const off: Array<() => void> = []
    for (const [target, fromFrame] of targets) {
      const start = onStart(fromFrame) as EventListener
      const move = onMove(fromFrame) as EventListener
      const end = onEnd as EventListener
      target.addEventListener('touchstart', start, { passive: false })
      target.addEventListener('touchmove', move, { passive: false })
      target.addEventListener('touchend', end, { passive: false })
      target.addEventListener('touchcancel', onCancel)
      target.addEventListener('gesturestart', stopGesture)
      off.push(() => {
        target.removeEventListener('touchstart', start)
        target.removeEventListener('touchmove', move)
        target.removeEventListener('touchend', end)
        target.removeEventListener('touchcancel', onCancel)
        target.removeEventListener('gesturestart', stopGesture)
      })
    }
    return () => {
      off.forEach((fn) => fn())
      clearPreview()
    }
  }, [enabled, colRef, frameKey])
  return { gateTap, touchRecent }
}
