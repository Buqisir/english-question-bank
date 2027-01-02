/**
 * 回到顶部（BUB-803）：长列表页右下角的浮件，滚过两屏才出现，点了回页顶、焦点回到页面开头。
 * 和草稿卷键同在右下角时叠在它上面，不压住它（backToTop.css）。减少动态效果时直接跳。
 */
import { useEffect, useState } from 'react'
import { ArrowUp } from '../icons'
import { Button } from './Button.tsx'
import { programmaticFocusTarget } from './focusAfterRemoval.ts'
import './backToTop.css'

const SHOW_AFTER_SCREENS = 2

export function BackToTop() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    // 只在过线时改状态，滚动中不重画。
    const update = () => setShown(window.scrollY > window.innerHeight * SHOW_AFTER_SCREENS)
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [])
  if (!shown) return null
  return (
    <Button
      className="eqb-back-to-top"
      tone="strong"
      size="lg"
      label="回到顶部"
      title="回到顶部"
      icon={<ArrowUp size={16} aria-hidden="true" />}
      onClick={() => {
        // 键马上要消失：焦点先交给正文开头，不掉到页面最外层。
        programmaticFocusTarget(document.querySelector<HTMLElement>('main, [role="main"]'))?.focus({ preventScroll: true })
        const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        window.scrollTo({ top: 0, behavior: still ? 'instant' : 'smooth' })
      }}
    />
  )
}
