import type { ReactNode } from 'react'
import { ArrowRight, Check } from '../../icons'
import { FluidHoverList } from '../../components/FluidHoverList'
import type { PaperAssetQuestionAnalysisView } from './paperAssetSurfaceAdapter.ts'
import { ObjectiveTeachingContent } from './ObjectiveTeachingContent.tsx'
import type { ObjectiveTeachingView } from './objectiveTeachingContentAdapter.ts'
import type { LocationParaphrase } from '../../domain/paperAsset.ts'

type QuoteMark = { text: string; kind: 'cue' | 'answer' }

/** 不分大小写找第一处，找不到给 -1。 */
function findLoose(haystack: string, needle: string): number {
  const direct = haystack.indexOf(needle)
  return direct >= 0 ? direct : haystack.toLowerCase().indexOf(needle.toLowerCase())
}

/** 题干定位在原文里落在哪几个词：有 targetCue 用它；没有时（题干和原文写法相同）用题干那几个词。 */
function locateCue(pair: LocationParaphrase): string | null {
  if (pair.sourceRole !== 'stem') return null
  const cue = pair.targetCue?.trim() || pair.sourceText.trim()
  const at = findLoose(pair.targetText, cue)
  return at >= 0 ? pair.targetText.slice(at, at + cue.length) : null
}

/**
 * BUB-522（Owner 2026-12-17）：答案依据只引一次原文，定位用的词和答案所在那段在引文里标出来
 * （定位词画线、答案那段加粗），下面就不再整句重复原文。标不上的词不标，不猜位置。
 */
function renderMarkedQuote(quote: string, marks: QuoteMark[]): ReactNode {
  const spans: Array<{ start: number; end: number; kind: QuoteMark['kind'] }> = []
  for (const mark of marks) {
    const text = mark.text.trim()
    if (!text) continue
    const start = findLoose(quote, text)
    if (start < 0) continue
    const end = start + text.length
    if (spans.some((span) => start < span.end && end > span.start)) continue
    spans.push({ start, end, kind: mark.kind })
  }
  if (spans.length === 0) return quote
  spans.sort((a, b) => a.start - b.start)
  const parts: ReactNode[] = []
  let at = 0
  for (const span of spans) {
    if (span.start > at) parts.push(quote.slice(at, span.start))
    const text = quote.slice(span.start, span.end)
    parts.push(span.kind === 'cue'
      ? <span key={span.start} className="pi-ps-analysis-quote-cue">{text}</span>
      : <strong key={span.start} className="pi-ps-analysis-quote-answer">{text}</strong>)
    at = span.end
  }
  if (at < quote.length) parts.push(quote.slice(at))
  return parts
}

export type PaperAssetAnalysisPanelProps = {
  teachingContent?: ObjectiveTeachingView | null
  analysis: PaperAssetQuestionAnalysisView | null
  hasActiveQuestion: boolean
  activeOptionLabel: string | null
  activeEvidenceId: string | null
  onSelectOption: (optionLabel: string, evidenceId: string | null) => void
  onSelectEvidence: (evidenceId: string) => void
}

/**
 * C6a-4 right panel for reviewed paper-asset analysis.
 *
 * This panel consumes only `reading-choice-analysis-v1.json`. When the
 * selected question exists on the paper but the reviewed analysis slice does
 * not contain it, the panel shows "解析未发布" instead of inventing an
 * answer-key explanation or falling back to legacy sidecars.
 */
export function PaperAssetAnalysisPanel({
  teachingContent,
  analysis,
  hasActiveQuestion,
  activeOptionLabel,
  activeEvidenceId,
  onSelectOption,
  onSelectEvidence,
}: PaperAssetAnalysisPanelProps): ReactNode {
  if (!hasActiveQuestion) {
    return (
      <div className="pi-ps-analysis-empty">
        <ObjectiveTeachingContent content={teachingContent ?? null} />
        <p>选一道题看讲评</p>
      </div>
    )
  }

  if (!analysis) {
    return (
      <div className="pi-ps-analysis-empty pi-ps-analysis-empty--unpublished">
        <ObjectiveTeachingContent content={teachingContent ?? null} />
        <p>解析未发布</p>
      </div>
    )
  }

  const activeLabel = analysis.options.some((option) => option.label === activeOptionLabel)
    ? activeOptionLabel
    : analysis.answer
  const supportQuotes = analysis.supportEvidenceRows.map((row) => row.quote)
  const quoteCovers = (text: string): boolean => supportQuotes.some((quote) => findLoose(quote, text.trim()) >= 0)
  const stemPairs = analysis.locationParaphrases.filter((pair) => pair.sourceRole === 'stem')
  const optionPairs = analysis.locationParaphrases.filter((pair) => pair.sourceRole !== 'stem')
  const quoteMarks: QuoteMark[] = analysis.locationParaphrases.flatMap((pair): QuoteMark[] => {
    const cue = locateCue(pair)
    return [
      ...(cue ? [{ text: cue, kind: 'cue' as const }] : []),
      ...(pair.answerText ? [{ text: pair.answerText, kind: 'answer' as const }] : []),
    ]
  })

  return (
    <div className="pi-ps-analysis" data-pi-question-id={analysis.questionId}>
      <ObjectiveTeachingContent content={teachingContent ?? null} />
      <div className="pi-ps-analysis-header">
        <span className="pi-ps-analysis-type">{analysis.skillLabel}</span>
      </div>
      <div className="pi-ps-analysis-stem">
        <p>{analysis.stem}</p>
        <p className="pi-ps-analysis-stem-zh">{analysis.stemTranslationZh}</p>
      </div>
      <FluidHoverList
        as="ul"
        axis="y"
        itemSelector=".pi-ps-analysis-option-row"
        className="pi-ps-analysis-options pi-ps-analysis-options--accordion"
      >
        {analysis.options.map((option) => {
          const isActive = option.label === activeLabel
          const isCorrect = option.status === 'correct'
          const nextEvidenceId = isCorrect
            ? analysis.supportEvidenceId
            : option.trapEvidenceRows[0]?.evidenceId ?? null
          const hasUnsupportedNoLine =
            option.trapPrimaryType === 'unsupportedClaim' && option.trapEvidenceRows.length === 0
          // r2-trap-audit 摘牌门控 (显示决定就在这个消费方里做，adapter 只透传
          // `trapSuspension` 原始字段，plan.md 契约面约束): `badge` 隐类型标签+
          // 兼有/细分，解释与证据行照旧；`row` 整个「干扰解析」区块不显——
          // 宁缺勿假，不留一个空 h4。
          const trapSuspensionLevel = option.trapSuspension?.level ?? null
          const hideTypeBadgeAndMeta = trapSuspensionLevel === 'badge' || trapSuspensionLevel === 'row'
          const hideTrapDetailEntirely = trapSuspensionLevel === 'row'

          return (
            <li
              key={option.label}
              className={[
                'pi-ps-analysis-option-section',
                isCorrect ? 'pi-ps-analysis-option-section--correct' : 'pi-ps-analysis-option-section--wrong',
                isActive ? 'pi-ps-analysis-option-section--active' : '',
              ].filter(Boolean).join(' ')}
              data-pi-option-label={option.label}
            >
              <button
                type="button"
                className="pi-ps-analysis-option-row"
                aria-expanded={isActive}
                aria-pressed={isActive}
                onClick={() => onSelectOption(option.label, nextEvidenceId)}
              >
                <span className="pi-ps-analysis-option-label">{option.label}.</span>
                <span className="pi-ps-analysis-option-body">
                  <span className="pi-ps-analysis-option-content">{option.text}</span>
                  {option.translationZh && (
                    <span className="pi-ps-analysis-option-zh">{option.translationZh}</span>
                  )}
                </span>
                {isCorrect ? (
                  <span className="pi-ps-analysis-option-badge pi-ps-analysis-option-badge--correct">
                    <Check aria-hidden="true" size={16} />
                  </span>
                ) : !hideTypeBadgeAndMeta && option.trapLabel ? (
                  <span className="pi-ps-analysis-option-badge pi-ps-analysis-option-badge--trap">
                    {option.trapLabel}
                  </span>
                ) : null}
              </button>

              {isActive && (
                <div className="pi-ps-analysis-option-detail">
                  {isCorrect ? (
                    <>
                      <h4>答案依据</h4>
                      {analysis.supportEvidenceRows.map((row) => (
                        <button
                          key={row.evidenceId}
                          type="button"
                          className={
                            row.evidenceId === activeEvidenceId
                              ? 'pi-ps-analysis-evidence pi-ps-analysis-evidence--selected'
                              : 'pi-ps-analysis-evidence'
                          }
                          data-pi-evidence-id={row.evidenceId}
                          data-pi-evidence-kind="support"
                          data-pi-question-id={analysis.questionId}
                          aria-pressed={row.evidenceId === activeEvidenceId}
                          onClick={() => onSelectEvidence(row.evidenceId)}
                        >
                          <blockquote>{renderMarkedQuote(row.quote, quoteMarks)}</blockquote>
                        </button>
                      ))}
                      {analysis.seeFigure.map((text) => (
                        <p key={text} className="pi-ps-analysis-explanation">{text}</p>
                      ))}
                      {stemPairs.length > 0 && (
                        <div className="pi-ps-analysis-synonym">
                          <h4>怎么定位</h4>
                          <ul className="pi-ps-analysis-paraphrases">
                            {stemPairs.map((item, index) => {
                              const cue = locateCue(item)
                              // 题干和原文用词不同才有 targetCue，画「题干 X → 原文 Y」；用词相同就是原词复现，不再写两遍。
                              const reworded = Boolean(cue && item.targetCue)
                              return (
                                <li key={`${item.sourceText}-${index}`}>
                                  <span className="pi-ps-analysis-locate-line">
                                    <span className="pi-ps-analysis-locate-role">题干</span>
                                    <span className="pi-ps-analysis-pair-source">{item.sourceText}</span>
                                    {item.sourceZh && <span className="pi-ps-analysis-locate-zh">{item.sourceZh}</span>}
                                    {reworded ? (
                                      <>
                                        <ArrowRight size={14} aria-hidden="true" />
                                        <span className="pi-ps-analysis-locate-role">原文</span>
                                        <span className="pi-ps-analysis-locate-cue">{cue}</span>
                                        {item.targetCueZh && <span className="pi-ps-analysis-locate-zh">{item.targetCueZh}</span>}
                                      </>
                                    ) : cue && <span className="pi-ps-analysis-locate-role">原词复现</span>}
                                  </span>
                                  {item.targetText && (!cue || !quoteCovers(item.targetText)) && (
                                    <span className="pi-ps-analysis-pair-target">
                                      <ArrowRight size={16} aria-hidden="true" />
                                      <span>{cue ? renderMarkedQuote(item.targetText, [{ text: cue, kind: 'cue' }]) : item.targetText}</span>
                                    </span>
                                  )}
                                  {item.note && <p>{item.note}</p>}
                                </li>
                              )
                            })}
                          </ul>
                        </div>
                      )}
                      {optionPairs.length > 0 && (
                        <div className="pi-ps-analysis-synonym">
                          <h4>为什么选 {option.label}</h4>
                          <ul className="pi-ps-analysis-paraphrases pi-ps-analysis-paraphrases--why">
                            {optionPairs.map((item, index) => (
                              <li key={`${item.sourceText}-${index}`}>
                                {item.targetText && (!item.note || !quoteCovers(item.targetText)) && (
                                  <>
                                    <span className="pi-ps-analysis-pair-source">{item.sourceText}</span>
                                    <span className="pi-ps-analysis-pair-target">
                                      <ArrowRight size={16} aria-hidden="true" />
                                      <span>{item.targetText}</span>
                                    </span>
                                  </>
                                )}
                                {item.note && <p>{item.note}</p>}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </>
                  ) : hideTrapDetailEntirely ? null : (
                    <>
                      <h4>干扰解析</h4>
                      <div className="pi-ps-analysis-trap-meta">
                        {!hideTypeBadgeAndMeta && option.trapSecondaryLabel && <span>兼有：{option.trapSecondaryLabel}</span>}
                        {!hideTypeBadgeAndMeta && option.trapSubtype && <span>细分：{option.trapSubtype}</span>}
                      </div>
                      {option.trapExplanation && (
                        <p className="pi-ps-analysis-explanation">{option.trapExplanation}</p>
                      )}
                      {option.trapEvidenceRows.map((row) => (
                        <button
                          key={row.evidenceId}
                          type="button"
                          className={
                            row.evidenceId === activeEvidenceId
                              ? 'pi-ps-analysis-distractor pi-ps-analysis-distractor--selected'
                              : 'pi-ps-analysis-distractor'
                          }
                          data-pi-evidence-id={row.evidenceId}
                          data-pi-evidence-kind="trap"
                          data-pi-question-id={analysis.questionId}
                          aria-pressed={row.evidenceId === activeEvidenceId}
                          onClick={() => onSelectEvidence(row.evidenceId)}
                        >
                          <blockquote className="pi-ps-analysis-distractor-quote">
                            {row.quote}
                          </blockquote>
                        </button>
                      ))}
                      {hasUnsupportedNoLine && (
                        <p className="pi-ps-analysis-no-line">
                          原文未提及。此选项不连接原文证据线。
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </FluidHoverList>
      {analysis.questionFocus && (
        <div className="pi-ps-analysis-question-focus">
          <h4>考点</h4>
          <p>{analysis.questionFocus}</p>
        </div>
      )}
    </div>
  )
}
