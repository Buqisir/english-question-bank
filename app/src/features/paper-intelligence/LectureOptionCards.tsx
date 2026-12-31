import type { ReactNode } from 'react'
import { Check } from '../../icons'
import { FluidHoverList } from '../../components/FluidHoverList'

/**
 * 讲评栏单题的选项卡（2026-12-21 Owner「完形、七选五、语法填空跟阅读统一」）。
 * 和阅读 PaperAssetAnalysisPanel 的选项卡同一套标记和类名（pi-ps-analysis-option-*）：
 * 一项一张卡，对的打勾、错的右边一个小签，点开的那张在卡下展开讲解。
 */
export type LectureOptionCard = {
  label: string
  text: ReactNode
  zh?: string | null
  correct: boolean
  /** 右边的小签（错因、「第 38 题」等）；对的那张固定打勾，不看这个。 */
  badge?: ReactNode
  /** 展开后卡下的讲解；没有就点不开。 */
  detail?: ReactNode
  /** 卡上的额外属性（如 data-seven-color），只当钩子。 */
  attrs?: Record<string, string | undefined>
}

export function LectureOptionCards({ cards, activeLabel, onSelect, labelSuffix = '.', fixed = false }: {
  cards: LectureOptionCard[]
  activeLabel: string | null
  onSelect: (label: string) => void
  labelSuffix?: string
  /** 卡固定开着、不能点（语法填空只有一张答案卡）：卡头不是按钮，也不挂悬停滑块。 */
  fixed?: boolean
}): ReactNode {
  const items = cards.map((card) => {
        const open = card.label === activeLabel && Boolean(card.detail)
        // 没有讲解的卡（七选五多余项、缺干扰解析的完形选项）点了也没东西可看，不做成按钮，免得点了把正确项收起。
        const clickable = !fixed && Boolean(card.detail)
        const head = (
          <>
            <span className="pi-ps-analysis-option-label">{card.label}{labelSuffix}</span>
            <span className="pi-ps-analysis-option-body">
              <span className="pi-ps-analysis-option-content">{card.text}</span>
              {card.zh && <span className="pi-ps-analysis-option-zh">{card.zh}</span>}
            </span>
            {card.correct ? (
              <span className="pi-ps-analysis-option-badge pi-ps-analysis-option-badge--correct">
                <Check aria-hidden="true" size={16} />
              </span>
            ) : card.badge ? (
              <span className="pi-ps-analysis-option-badge pi-ps-analysis-option-badge--trap">{card.badge}</span>
            ) : null}
          </>
        )
        return (
          <li
            key={card.label}
            className={[
              'pi-ps-analysis-option-section',
              card.correct ? 'pi-ps-analysis-option-section--correct' : 'pi-ps-analysis-option-section--wrong',
              open ? 'pi-ps-analysis-option-section--active' : '',
            ].filter(Boolean).join(' ')}
            data-pi-option-label={card.label}
            {...card.attrs}
          >
            {clickable ? (
              <button
                type="button"
                className="pi-ps-analysis-option-row"
                aria-expanded={open}
                onClick={() => onSelect(card.label)}
              >
                {head}
              </button>
            ) : (
              <div className="pi-ps-analysis-option-row pi-ps-analysis-option-row--static">{head}</div>
            )}
            {open && <div className="pi-ps-analysis-option-detail">{card.detail}</div>}
          </li>
        )
      })
  if (fixed) return <ul className="pi-ps-analysis-options pi-ps-analysis-options--accordion">{items}</ul>
  return (
    <FluidHoverList
      as="ul"
      axis="y"
      itemSelector="button.pi-ps-analysis-option-row"
      className="pi-ps-analysis-options pi-ps-analysis-options--accordion"
    >
      {items}
    </FluidHoverList>
  )
}

/** 答案依据的一条原文引文（可点，点了卷面那句高亮、跨栏连线）。 */
export function LectureEvidenceQuote({ evidenceId, questionId, active, onSelect, children }: {
  evidenceId: string
  questionId: string
  active: boolean
  onSelect: (evidenceId: string) => void
  children: ReactNode
}): ReactNode {
  return (
    <button
      type="button"
      className={active ? 'pi-ps-analysis-evidence pi-ps-analysis-evidence--selected' : 'pi-ps-analysis-evidence'}
      data-pi-evidence-id={evidenceId}
      data-pi-evidence-kind="support"
      data-pi-question-id={questionId}
      aria-pressed={active}
      onClick={() => onSelect(evidenceId)}
    >
      <blockquote>{children}</blockquote>
    </button>
  )
}
