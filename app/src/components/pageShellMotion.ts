/**
 * 页面壳的两段动静（PageShell.tsx 的说明，BUB-499）：换页过渡在等（usePageShellWaiting）、新页正文淡入（fadeInPageContent）。
 */

import { startTransition, useEffect, useLayoutEffect, useState, useTransition } from 'react'
import { readMotionEase, readMotionMs } from '../shared-ui/waitDotsMotion.ts'

/**
 * 过渡在等：立刻给 <html> 挂 data-page-pending（光标）和 data-page-veil（旧页上盖薄纱），过了 --wait-show-delay
 * 揭掉薄纱、返回 true（该换成新页的壳了）。
 * 读不到 token 时不设门槛（照 useDelayedBusy 的做法，不写字面兜底）。
 */
export function usePageShellWaiting(pending: boolean): boolean {
  const [waiting, setWaiting] = useState(false)
  useLayoutEffect(() => {
    const root = document.documentElement
    if (pending) root.setAttribute('data-page-pending', '')
    else root.removeAttribute('data-page-pending')
    return () => root.removeAttribute('data-page-pending')
  }, [pending])
  // 旧页上盖一层视口大的薄纱（pageShell.css，Fable 第二轮定）：换成新页的壳以后就揭掉，壳上的等待点不被盖。
  const veiled = pending && !waiting
  useLayoutEffect(() => {
    const root = document.documentElement
    if (veiled) root.setAttribute('data-page-veil', '')
    else root.removeAttribute('data-page-veil')
    return () => root.removeAttribute('data-page-veil')
  }, [veiled])
  useEffect(() => {
    if (!pending) {
      // 过渡收尾时清掉；下一拍再改，不在 effect 里同步改状态。
      const frame = requestAnimationFrame(() => setWaiting(false))
      return () => cancelAnimationFrame(frame)
    }
    const timer = window.setTimeout(() => setWaiting(true), readMotionMs('--wait-show-delay') ?? 0)
    return () => window.clearTimeout(timer)
  }, [pending])
  return waiting && pending
}

/**
 * 这次换页从哪一刻开始（点击时的 performance.now()，Fable 收尾定）。新页挂上时第一段等待传给 useDelayedBusy 的
 * pendingSince：壳已经替它等过 300ms，挂上第一拍就出灰块，不再「壳的等待点 → 空 → 灰块」；热开时起点就是刚才的点击，
 * 门槛照旧从点击算。路由一换上（App 的 layout effect）就清掉：只给这次换页挂上的那一批页面用，之后挂上的照常从自己算。
 */
let navigationStartedAt: number | undefined
let navigationTarget: string | undefined

/** 同一个目标连点：起点留第一次的（壳的等待点就是从第一次算的）。 */
export function markPageNavigationStart(targetKey: string): void {
  if (navigationStartedAt !== undefined && navigationTarget === targetKey) return
  navigationStartedAt = performance.now()
  navigationTarget = targetKey
}

export function clearPageNavigationStart(): void {
  navigationStartedAt = undefined
  navigationTarget = undefined
}

export function pageNavigationStartedAt(): number | undefined {
  return navigationStartedAt
}

/**
 * 换页过渡的小仓库（Fable 验收：点击那一帧不该把旧页整页重画）。useTransition 的 isPending 放在 App 里，
 * 一点击就同步把整棵旧页重渲染一遍（4× 降速 150–190ms）。挪到旁边一个只返回 null 的 PageTransitionHost：
 * isPending 只改 <html> 上的属性；App 只在过了 300ms、该换新页的壳时才因为 shellTarget 重画。
 */
export type PageTransitionStore<T> = {
  start: (target: T, update: () => void) => void
  /** 同步换页（后退到同一块、详情、管理）时撤掉还挂着的新页壳：地址已经换回来了，不该还显示「正在打开」上一个目标。 */
  cancel: () => void
  subscribe: (listener: () => void) => () => void
  /** 过了 --wait-show-delay 还在等时是新页的目标，否则 null。 */
  getShellTarget: () => T | null
}

type PageTransitionInternals<T> = PageTransitionStore<T> & {
  attach: (start: (update: () => void) => void) => () => void
  setWaiting: (waiting: boolean) => void
}

export function createPageTransitionStore<T>(): PageTransitionStore<T> {
  let hostStart: ((update: () => void) => void) | null = null
  let target: T | null = null
  let waiting = false
  const listeners = new Set<() => void>()
  const store: PageTransitionInternals<T> = {
    start(next, update) {
      const changed = target !== next
      target = next
      // 壳已经出来时再点别处：立刻换成新目标的壳，不等过渡那次渲染。
      if (changed && waiting) notify()
      ;(hostStart ?? startTransition)(update)
    },
    cancel() {
      if (target === null) return
      target = null
      if (waiting) notify()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getShellTarget: () => (waiting ? target : null),
    attach(start) {
      hostStart = start
      return () => { if (hostStart === start) hostStart = null }
    },
    setWaiting(next) {
      if (waiting === next) return
      waiting = next
      notify()
    },
  }
  function notify() {
    for (const listener of listeners) listener()
  }
  return store
}

/** 只管过渡在等的那一小块：自己重渲染，不连带页面。和 App 并排挂（App.tsx 的 AppRoot）。 */
export function PageTransitionHost<T>({ store }: { store: PageTransitionStore<T> }): null {
  const [pending, start] = useTransition()
  const internals = store as PageTransitionInternals<T>
  useLayoutEffect(() => internals.attach(start), [internals, start])
  const waiting = usePageShellWaiting(pending)
  useLayoutEffect(() => { internals.setWaiting(waiting) }, [internals, waiting])
  return null
}

/**
 * 新页画出来时正文 120ms 淡入，不位移（D2）。只动正文（<main> 里顶栏以外的部分），顶栏不闪。
 * 用 Web Animations：不占页面自己的 animation / transition（卷行逐行出现、灰块呼吸照旧叠在上面）。
 */
export function fadeInPageContent(root: ParentNode = document): void {
  const duration = readMotionMs('--motion-fast')
  const easing = readMotionEase('--ease-out') ?? 'ease-out'
  if (!duration) return
  const targets: Element[] = []
  for (const main of root.querySelectorAll('main')) {
    if (main.closest('header') || main.hasAttribute('data-page-shell-placeholder')) continue
    if (main.querySelector('header.topbar')) {
      for (const child of main.children) if (!child.matches('header.topbar')) targets.push(child)
    } else targets.push(main)
  }
  // 长页不淡（Fable 验收第一轮）：给一万多像素高的容器做透明度动画，4× 降速下淡入期间的帧到 350ms 以上
  // （浏览页 250 套卷实测）。超过两屏高的正文直接出现。
  const limit = 2 * window.innerHeight
  for (const target of targets) {
    if (target.getBoundingClientRect().height > limit) continue
    target.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing })
  }
}
