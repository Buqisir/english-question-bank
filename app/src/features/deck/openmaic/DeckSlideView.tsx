// 只读画一页（缩略图、放映、窄屏只读预览）：@openmaic/renderer 的 SlideCanvas。
// 不含编辑器代码；页面用 React.lazy 按需加载。
import { SlideCanvas } from '@openmaic/renderer'
import type { Slide } from '@openmaic/dsl'
import type { DeckSlide } from '../../../../../shared/deck/recipe.d.mts'
import './deck-editor.css'

export type DeckSlideViewProps = {
  slide: DeckSlide
  /** 不画的元素 id（藏答案）。 */
  hiddenElementIds?: readonly string[]
  className?: string
}

export default function DeckSlideView({ slide, hiddenElementIds, className }: DeckSlideViewProps) {
  const hidden = hiddenElementIds?.length ? new Set(hiddenElementIds) : null
  const shown = hidden ? { ...slide, elements: slide.elements.filter(element => !hidden.has(element.id)) } : slide
  return (
    <div className={['eqb-deck-scope', className].filter(Boolean).join(' ')}>
      <SlideCanvas slide={shown as unknown as Slide} />
    </div>
  )
}
