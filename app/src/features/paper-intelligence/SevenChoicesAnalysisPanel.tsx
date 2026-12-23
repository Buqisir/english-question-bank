/** 七选五单题讲评面板（整卷页讲评栏）。版式说明见下面 SevenChoicesAnalysisPanel 的注释。 */

import type { ReactNode } from 'react'
import { ArrowRight } from '../../icons'
import type {
  SevenChoicesChainView,
  SevenChoicesMechanismSignal,
  SevenChoicesOptionView,
} from './sevenChoicesSurfaceAdapter.ts'
import { LectureOptionCards } from './LectureOptionCards.tsx'

type Props = {
  options: SevenChoicesOptionView[]
  /** 当前这道题的衔接链；没选题或没解析时 null。 */
  chain: SevenChoicesChainView | null
  hasActiveQuestion: boolean
  /** 展开的选项；没给时展开正确项。 */
  activeOptionLabel: string | null
  onSelectOption: (optionLabel: string) => void
  /** 投屏先藏后显：这道空的答案还藏着时为 true。别的空的选项卡不能标「第 N 题」，否则一次漏出别的答案。 */
  answerHidden?: (questionId: string) => boolean
}

/**
 * 七选五单题讲评（2026-12-21 跟阅读统一，取代原来「A–G 选项池 + 全部显示/隐藏」）：
 * 考点一行（位置 · 作用 · 衔接手段）→ A–G 七张选项卡，对的打勾、被别的空用掉的标「第 N 题」→
 * 点开对的看「为什么选 / 怎么定位（匹配线索）/ 衔接信号」，点开别的空的答案看它为什么属于那个空。
 * 整篇材料在讲评栏「整篇」里。讲题提示仍不显示（Owner 2026-07-09）。
 */
export function SevenChoicesAnalysisPanel({
  options,
  chain,
  hasActiveQuestion,
  activeOptionLabel,
  onSelectOption,
  answerHidden,
}: Props): ReactNode {
  if (!hasActiveQuestion) {
    return <div className="pi-ps-analysis-empty"><p>选一道题看讲评</p></div>
  }
  if (!chain) {
    return <div className="pi-ps-analysis-empty pi-ps-analysis-empty--unpublished"><p>解析未发布</p></div>
  }
  const correctLabel = chain.correctOptionLabel
  const activeLabel = activeOptionLabel && options.some((option) => option.label === activeOptionLabel)
    ? activeOptionLabel
    : correctLabel
  const typeLine = [chain.positionLabel, chain.roleLabel, chain.primaryMechanismLabel].filter(Boolean).join(' · ')
  const correctDetail = (
    <>
      {chain.fitSummary && (
        <>
          <h4>为什么选 {correctLabel}</h4>
          <p className="pi-ps-analysis-explanation">{chain.fitSummary}</p>
        </>
      )}
      {chain.matchedClues.length > 0 && (
        <div className="pi-ps-analysis-synonym">
          <h4>怎么定位</h4>
          <ul className="pi-ps-analysis-paraphrases">
            {chain.matchedClues.map((clue, index) => (
              <li key={`${chain.questionId}-match-${index}`}>
                <span className="pi-ps-analysis-locate-line">
                  <span className="pi-ps-analysis-locate-role">原文</span>
                  <span className="pi-ps-analysis-pair-source">{clue.contextSide}</span>
                  <ArrowRight size={14} aria-hidden="true" />
                  <span className="pi-ps-analysis-locate-role">选项</span>
                  <span className="pi-ps-analysis-pair-source">{clue.optionSide}</span>
                </span>
                {clue.relation && <p>{clue.relation}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {chain.allSignals.length > 0 && (
        <div className="pi-ps-analysis-synonym">
          <h4>衔接信号</h4>
          <ul className="pi-ps-analysis-paraphrases">
            {chain.allSignals.map((signal, index) => (
              <li key={`${chain.questionId}-signal-${index}`}>
                <span className="pi-ps-analysis-pair-source">{signal.signalText}</span>
                {signal.relation && <p>{signal.relation}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
  return (
    <div className="pi-ps-analysis pi-seven-lecture" data-pi-question-id={chain.questionId}>
      <div className="pi-ps-analysis-header">
        <span className="pi-ps-analysis-type">{typeLine}</span>
      </div>
      <LectureOptionCards
        activeLabel={activeLabel}
        onSelect={onSelectOption}
        cards={options.map((option) => {
          const correct = option.label === correctLabel
          const other = !correct && option.chain && !answerHidden?.(option.chain.questionId) ? option.chain : null
          return {
            label: option.label,
            text: correct ? renderOptionTextWithSignals(option.text, chain.optionSignals) : option.text,
            correct,
            badge: other ? `第 ${other.questionNo} 题` : null,
            detail: correct
              ? correctDetail
              : other?.fitSummary
                ? <><h4>第 {other.questionNo} 题的答案</h4><p className="pi-ps-analysis-explanation">{other.fitSummary}</p></>
                : null,
            attrs: correct ? { 'data-seven-color': String(chain.colorIndex) } : undefined,
          }
        })}
      />
    </div>
  )
}

function renderOptionTextWithSignals(
  text: string,
  signals: SevenChoicesMechanismSignal[],
): ReactNode {
  const signalTexts = signals.map((signal) => signal.signalText).filter(Boolean)
  if (signalTexts.length === 0) return text

  const matches = signalTexts
    .flatMap((signalText) => {
      const start = text.indexOf(signalText)
      return start === -1 ? [] : [{ start, end: start + signalText.length }]
    })
    .sort((a, b) => a.start - b.start)

  if (matches.length === 0) return text
  const parts: ReactNode[] = []
  let cursor = 0
  matches.forEach((match, index) => {
    if (match.start < cursor) return
    if (match.start > cursor) parts.push(text.slice(cursor, match.start))
    parts.push(
      <mark key={`${match.start}-${index}`} className="pi-seven-option-signal">
        {text.slice(match.start, match.end)}
      </mark>,
    )
    cursor = match.end
  })
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}
