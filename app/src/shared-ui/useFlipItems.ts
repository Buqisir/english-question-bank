import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { cancelFlips, playFlip, FLIP_ANIMATION_ID, type FlipBand, type FlipPositions } from './flip.ts'

/**
 * 走位钩子：列表里的行换顺序、删、撤销删时「走过去」，不在一帧里换位（全站过渡二期 BUB-500 由草稿卷左栏的
 * useFlipRows 升级成共享的；草稿卷左栏 Owner 2026-11-20 定的手感不变）。
 *
 * 用法：改之前 `arm()` 记下每一行在屏上的位置（按 keyAttribute 认人，不随顺序变）；React 把新顺序画进 DOM 以后
 * （`trigger` 变了那一次的 layout effect），每行从原来看得见的位置走到新位置（shared-ui/flip.ts，Web Animations 的 translate）。
 * 新出来的行（撤销删）只淡入：打 `data-flip='enter'`，淡入写在调用处的 CSS。删掉的行直接没了，下面的行走上来。
 * 走的时候行上有 `data-flip='move'`。
 *
 * 只有用户自己动了才演：调用处在改顺序的那一下前面 `arm()`。首次读、重新读、服务器回来同样的顺序都不 arm，不演。
 * arm 了却没等到改动（比如服务器回来的顺序没变），1 秒后这次记录作废。
 * 走到一半又动了：从现在看得见的位置接着走。
 *
 * `band`：'small'（默认）一律用「移动」档 --motion-travel，草稿卷左栏就是这样（轨迹和原来一样）；
 * 'auto' 按距离选档（64px 以上大位移，超过一屏不走）。
 *
 * `followerSelector`：跟着某一行走的另一块（左栏当前格的白底板，在容器的父元素里找）和它跟的那一行（`leaderSelector`，
 * 在容器里用 matches 认）。白底板自己用 transform 定位，走位只动独立的 translate，不打架。
 */
export type FlipItemsOptions = {
  itemSelector: string
  keyAttribute: string
  followerSelector?: string
  leaderSelector?: string
  band?: FlipBand
}

type Snapshot = { boxes: Map<string, DOMRect>; at: number }
const ARM_TTL_MS = 1000

export function useFlipItems<C extends HTMLElement>(
  trigger: unknown,
  options: FlipItemsOptions,
): { containerRef: RefObject<C | null>; arm: () => void } {
  const { itemSelector, keyAttribute, followerSelector, leaderSelector, band = 'small' } = options
  const containerRef = useRef<C>(null)
  const snapshotRef = useRef<Snapshot | null>(null)

  const rows = useCallback((container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>(itemSelector)), [itemSelector])
  const followerOf = useCallback(
    (container: HTMLElement) => (followerSelector ? container.parentElement?.querySelector<HTMLElement>(followerSelector) ?? null : null),
    [followerSelector],
  )

  const arm = useCallback(() => {
    const container = containerRef.current
    if (!container) return
    // 量的是屏上看得见的位置（含正在走的位移）：上一次还没走完就又动了，从它现在在的地方接着走。
    const boxes = new Map<string, DOMRect>()
    for (const row of rows(container)) {
      const key = row.getAttribute(keyAttribute)
      if (key !== null) boxes.set(key, row.getBoundingClientRect())
    }
    snapshotRef.current = { boxes, at: performance.now() }
  }, [rows, keyAttribute])

  useLayoutEffect(() => {
    const snapshot = snapshotRef.current
    const container = containerRef.current
    if (!snapshot || !container) return
    snapshotRef.current = null
    if (performance.now() - snapshot.at > ARM_TTL_MS) return

    const tail = followerOf(container)
    // 白底板的「原来看得见的位置」：它跟的那一行原来在哪儿，它就在哪儿（这一拍它自己还没量到新位置）。
    if (tail) cancelFlips([tail])
    const before: FlipPositions = new Map()
    let leader: HTMLElement | null = null
    for (const row of rows(container)) {
      const key = row.getAttribute(keyAttribute)
      const box = key === null ? undefined : snapshot.boxes.get(key)
      if (!box) {
        // 新出来的行（撤销删）：只淡入。
        row.dataset.flip = 'enter'
        const onEnd = (event: AnimationEvent) => {
          if (event.target !== row) return
          row.removeEventListener('animationend', onEnd)
          if (row.dataset.flip === 'enter') delete row.dataset.flip
        }
        row.addEventListener('animationend', onEnd)
        continue
      }
      before.set(row, { top: box.top, left: box.left, bottom: box.bottom, right: box.right })
      if (leaderSelector && row.matches(leaderSelector)) leader = row
    }
    // 领头那一行在走之前的位移（还在半路时它离新位置多远），白底板照着同样走。
    const leaderFrom = leader ? before.get(leader) : undefined
    const leaderShift = leader && leaderFrom ? leaderFrom.top - (cancelFlips([leader]), leader.getBoundingClientRect().top) : 0
    const session = playFlip(before, {
      band,
      onStart: (element) => { (element as HTMLElement).dataset.flip = 'move' },
      onFinish: (element) => { if ((element as HTMLElement).dataset.flip === 'move') delete (element as HTMLElement).dataset.flip },
    })
    if (tail && session.timing && Math.abs(leaderShift) >= 0.5) {
      tail.dataset.flip = 'move'
      const animation = tail.animate([{ translate: `0px ${leaderShift}px` }, { translate: '0px 0px' }], {
        duration: session.timing.duration, easing: session.timing.easing, id: FLIP_ANIMATION_ID,
      })
      animation.startTime = session.timelineStart
      const done = () => { if (tail.dataset.flip === 'move') delete tail.dataset.flip }
      animation.addEventListener('finish', done, { once: true })
      animation.addEventListener('cancel', done, { once: true })
    }
  }, [trigger, rows, keyAttribute, leaderSelector, followerOf, band])

  return { containerRef, arm }
}
