/**
 * ContentSwap —— 同一块地方换内容（全站过渡方案「换内容小工具」，BUB-498 D1–D7 Owner 2026-12-11 同意新建）。
 *
 * swapKey 一变：旧内容的替身原地淡出（--motion-dismiss），快淡完时新内容原地淡入（--motion-reveal-panel，不挪：
 * 跨栏动线这类东西在换上那一帧量新内容的位置，挪着进来会量偏），两段只在都很淡的时候搭一点
 * （Material「fade through」；两段文字都清楚时叠着淡变会重影）。
 * 第一次挂上、swapKey 从 null 变来或变成 null 不演。
 *
 * 做法：getSnapshotBeforeUpdate 在 React 改 DOM 之前把看得见的旧内容克隆一份（替身：aria-hidden、inert、不接指针），
 * 改完以后同一帧把替身叠回原来的屏幕位置。真内容一直是新的：读屏、键盘、检查脚本、跨栏动线量到的都是新题，
 * 只是先看不见。onSwap 在这一帧调用（比如把滚动拉回去），替身按滚动差补回去，屏上看着不动。
 * 演到一半又换：替身还在就接着它当前的透明度淡完；新内容正在淡入就把它当前的样子克隆成替身。
 */
import { Component, createRef, type ReactNode } from 'react'
import { readMotionRole } from './flip.ts'
import './contentSwap.css'

export type ContentSwapProps = {
  swapKey: string | null
  className?: string
  /** 换上去的这一帧调用（旧内容已经由替身盖着）。 */
  onSwap?: () => void
  children: ReactNode
}

type Snapshot = {
  ghost: HTMLElement
  /** 替身起步透明度（接着上一次没演完的）。 */
  opacity: number
  /** 换之前外框在屏上的上边和左边（放大后的屏幕像素）。 */
  top: number
  left: number
  reused: boolean
}

function cssZoom(element: Element): number {
  const zoom = (element as Element & { currentCSSZoom?: number }).currentCSSZoom
  return typeof zoom === 'number' && zoom > 0 ? zoom : 1
}

export class ContentSwap extends Component<ContentSwapProps> {
  private rootRef = createRef<HTMLDivElement>()
  private liveRef = createRef<HTMLDivElement>()
  private ghost: HTMLElement | null = null
  private ghostAnimation: Animation | null = null
  private liveAnimation: Animation | null = null

  getSnapshotBeforeUpdate(prev: ContentSwapProps): Snapshot | null {
    const { swapKey } = this.props
    const root = this.rootRef.current
    const live = this.liveRef.current
    if (!root || !live || prev.swapKey === swapKey || prev.swapKey == null || swapKey == null) return null
    const rect = root.getBoundingClientRect()
    // 替身还盖着（新内容还没露出来）：留着它，接着淡；还没起步的新内容淡入作废，换完重排。
    if (this.ghost) {
      this.liveAnimation?.cancel()
      this.liveAnimation = null
      const opacity = Number(getComputedStyle(this.ghost).opacity)
      this.ghostAnimation?.cancel()
      // 替身是按旧位置补过的，位置照它现在的算。
      const ghostRect = this.ghost.getBoundingClientRect()
      return { ghost: this.ghost, opacity: Number.isFinite(opacity) ? opacity : 1, top: ghostRect.top, left: ghostRect.left, reused: true }
    }
    const opacity = Number(getComputedStyle(live).opacity)
    this.liveAnimation?.cancel()
    const ghost = live.cloneNode(true) as HTMLElement
    ghost.removeAttribute('style')
    ghost.className = 'eqb-content-swap__ghost'
    ghost.setAttribute('aria-hidden', 'true')
    ghost.setAttribute('inert', '')
    for (const node of ghost.querySelectorAll('[id]')) node.removeAttribute('id')
    ghost.style.width = `${live.getBoundingClientRect().width / cssZoom(live)}px`
    return { ghost, opacity: Number.isFinite(opacity) ? opacity : 1, top: rect.top, left: rect.left, reused: false }
  }

  componentDidUpdate(_prev: ContentSwapProps, _state: unknown, snapshot: Snapshot | null): void {
    if (!snapshot) return
    const root = this.rootRef.current
    const live = this.liveRef.current
    if (!root || !live) return
    this.props.onSwap?.()
    const dismiss = readMotionRole('--motion-dismiss', root)
    const reveal = readMotionRole('--motion-reveal-panel', root)
    const { ghost } = snapshot
    if (!snapshot.reused) root.appendChild(ghost)
    root.setAttribute('data-swapping', '')
    if (!dismiss || !reveal) {
      this.dropGhost()
      ghost.remove()
      root.removeAttribute('data-swapping')
      return
    }
    // 外框挪了多少（onSwap 改了滚动），替身反着补回去，屏上不动。
    ghost.style.translate = '0 0'
    const after = root.getBoundingClientRect()
    const zoom = cssZoom(root)
    const dx = (snapshot.left - after.left) / zoom
    const dy = (snapshot.top - after.top) / zoom
    const outMs = dismiss.duration * Math.max(0.25, snapshot.opacity)
    ghost.style.translate = `${dx}px ${dy}px`
    this.ghost = ghost
    this.ghostAnimation = ghost.animate(
      [{ opacity: snapshot.opacity }, { opacity: 0 }],
      { duration: outMs, easing: dismiss.easing, fill: 'forwards' },
    )
    this.ghostAnimation.onfinish = () => this.dropGhost()
    const liveAnimation = live.animate(
      // 只淡不挪：新内容一挂上就在落定的位置，跨栏动线这类在换上那一帧量位置的东西量到的就是最终位置。
      [{ opacity: 0 }, { opacity: 1 }],
      // 替身淡到快没了（ease-out 走到六成时间约剩一成五）新内容就起步，中间不留整块空白的帧。
      { duration: reveal.duration, delay: outMs * 0.6, easing: reveal.easing, fill: 'backwards' },
    )
    this.liveAnimation = liveAnimation
    liveAnimation.onfinish = () => {
      if (this.liveAnimation !== liveAnimation) return
      this.liveAnimation = null
      this.rootRef.current?.removeAttribute('data-swapping')
    }
  }

  componentWillUnmount(): void {
    this.dropGhost()
    this.liveAnimation?.cancel()
  }

  private dropGhost(): void {
    this.ghostAnimation?.cancel()
    this.ghostAnimation = null
    this.ghost?.remove()
    this.ghost = null
  }

  render(): ReactNode {
    const { className, children } = this.props
    return (
      <div ref={this.rootRef} className={`eqb-content-swap${className ? ` ${className}` : ''}`}>
        <div ref={this.liveRef} className="eqb-content-swap__live">{children}</div>
      </div>
    )
  }
}
