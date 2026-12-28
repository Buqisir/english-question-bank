// 放映（规格第 1 节第 6 条）：进入时请求浏览器全屏，浏览器不给就留在页面内全屏。
// 点一下、空格、→、PageDown 先按步显示本页答案（讲解卡、箭头讲到下一项时收起），再进下一页；←、PageUp 退回；
// Esc 退出：浏览器全屏时 Esc 先由浏览器退出全屏，fullscreenchange 里跟着关放映，两边同步。
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { hiddenAtStep, revealSteps } from '../../../../shared/deck/recipe.mjs'
import type { DeckPage } from '../../../../shared/deck/recipe.d.mts'
import DeckSlideView from './openmaic/DeckSlideView.tsx'

export type DeckSlideshowProps = {
  pages: DeckPage[]
  startIndex: number
  /** 退出时停在第几页。 */
  onClose: (index: number) => void
}

export function DeckSlideshow({ pages, startIndex, onClose }: DeckSlideshowProps) {
  const [index, setIndex] = useState(() => Math.min(Math.max(startIndex, 0), pages.length - 1))
  const [step, setStep] = useState(0)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const returnFocus = useRef<Element | null>(null)
  const indexRef = useRef(index)
  const onCloseRef = useRef(onClose)
  const enteredRef = useRef(false)
  useEffect(() => { indexRef.current = index; onCloseRef.current = onClose })
  const page = pages[index]
  const steps = revealSteps(page)
  const hidden = hiddenAtStep(page, step)

  const forward = () => {
    if (step < steps.length) { setStep(step + 1); return }
    if (index < pages.length - 1) { setIndex(index + 1); setStep(0) }
  }
  const back = () => {
    if (step > 0) { setStep(step - 1); return }
    if (index > 0) { setIndex(index - 1); setStep(revealSteps(pages[index - 1]).length) }
  }

  useEffect(() => {
    returnFocus.current = document.activeElement
    rootRef.current?.focus()
    const root = document.documentElement
    const overflow = root.style.overflow
    root.style.overflow = 'hidden'
    return () => {
      root.style.overflow = overflow
      if (returnFocus.current instanceof HTMLElement) returnFocus.current.focus()
    }
  }, [])

  useEffect(() => {
    const node = rootRef.current
    if (!node || typeof node.requestFullscreen !== 'function') return
    // 记在 ref 上：开发模式下 effect 会跑两遍，进全屏的事件可能在第二遍挂监听之前就来了。
    const onChange = () => {
      if (document.fullscreenElement === node) { enteredRef.current = true; return }
      if (enteredRef.current) { enteredRef.current = false; onCloseRef.current(indexRef.current) }
    }
    document.addEventListener('fullscreenchange', onChange)
    // 进入成功以请求的结果为准（进全屏的事件可能晚于很快的退出），这样马上退出也能跟着关。
    if (document.fullscreenElement === node) enteredRef.current = true
    else node.requestFullscreen().then(() => { enteredRef.current = true }, () => { /* 浏览器不给全屏：留在页面内全屏 */ })
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      if (document.fullscreenElement === node) void document.exitFullscreen().catch(() => {})
    }
  }, [])

  return createPortal(
    <div
      ref={rootRef}
      className="deck-show"
      role="dialog"
      aria-modal="true"
      aria-label="放映"
      tabIndex={-1}
      data-deck-show-page={index + 1}
      data-deck-show-step={step}
      onClick={forward}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); onClose(index) }
        else if ([' ', 'ArrowRight', 'ArrowDown', 'PageDown', 'Enter'].includes(event.key)) { event.preventDefault(); forward() }
        else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(event.key)) { event.preventDefault(); back() }
      }}
    >
      <div className="deck-show-frame">
        <DeckSlideView slide={page.slide} hiddenElementIds={hidden} />
      </div>
      <span className="deck-show-count" aria-live="polite">{index + 1} / {pages.length}</span>
    </div>,
    document.body,
  )
}
