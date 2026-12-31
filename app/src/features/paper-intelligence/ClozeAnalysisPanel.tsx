/** I9 完形单空讲评面板（整卷页讲评栏）。版式说明见下面 ClozeAnalysisPanel 的注释。 */

import type { ReactNode } from 'react'
import type { ClozeBlankAnalysisView } from './clozeAnalysisSurfaceAdapter.ts'
import { LectureEvidenceQuote, LectureOptionCards } from './LectureOptionCards.tsx'

/** 词性的中文叫法；数据里英文全称和缩写都有，没对上的原样显示。 */
const POS_ZH: Record<string, string> = {
  verb: '动词', 'v.': '动词',
  noun: '名词', 'n.': '名词',
  adjective: '形容词', 'adj.': '形容词',
  adverb: '副词', 'adv.': '副词',
  preposition: '介词', 'prep.': '介词',
  conjunction: '连词', 'conj.': '连词',
  pronoun: '代词', 'pron.': '代词',
  phrase: '短语',
}

export type ClozeAnalysisPanelProps = {
  /** The blank currently focused (null = none selected yet). */
  analysis: ClozeBlankAnalysisView | null
  hasActiveQuestion: boolean
  /** 展开的选项；没给时展开正确项。 */
  activeOptionLabel: string | null
  activeEvidenceId: string | null
  onSelectOption: (optionLabel: string, evidenceId: string | null) => void
  onSelectEvidence: (evidenceId: string) => void
}

/**
 * 完形单空讲评（2026-12-21 跟阅读统一）：考点一行 → A–D 选项卡（对的打勾）→ 点开对的看「答案依据 / 为什么选」，
 * 点开错的看「干扰解析」。整篇材料（简介、篇章结构、译文、长难句）在讲评栏「整篇」里，这里不再重复。
 * teachingNote 仍不显示（和理由重复，Owner 2026-07-08）。
 */
export function ClozeAnalysisPanel({
  analysis,
  hasActiveQuestion,
  activeOptionLabel,
  activeEvidenceId,
  onSelectOption,
  onSelectEvidence,
}: ClozeAnalysisPanelProps): ReactNode {
  if (!hasActiveQuestion) {
    return <div className="pi-ps-analysis-empty"><p>选一道题看讲评</p></div>
  }
  if (!analysis) {
    return <div className="pi-ps-analysis-empty pi-ps-analysis-empty--unpublished"><p>解析未发布</p></div>
  }
  const correctLabel = analysis.correctFit.optionLabel ?? null
  const labels = Object.keys(analysis.optionTextByLabel).sort()
  const activeLabel = activeOptionLabel && labels.includes(activeOptionLabel) ? activeOptionLabel : correctLabel
  const glossByLabel = new Map(analysis.distractorGlosses.map((gloss) => [gloss.optionLabel, gloss]))
  const passageRows = analysis.evidenceRows.filter((row) => !row.isOptionSide)
  const optionRows = analysis.evidenceRows.filter((row) => row.isOptionSide)
  const firstPassageEvidence = passageRows[0]?.evidenceId ?? null
  const posLabel = POS_ZH[analysis.pos.trim().toLowerCase()] ?? analysis.pos
  const typeLine = [posLabel, analysis.signatureLabel].filter(Boolean).join(' · ')

  const correctDetail = (
    <>
      {passageRows.length > 0 && (
        <>
          <h4>答案依据</h4>
          {passageRows.map((row) => (
            <div key={row.evidenceId} className="pi-cloze-evidence-row">
              <LectureEvidenceQuote
                evidenceId={row.evidenceId}
                questionId={analysis.questionId}
                active={row.evidenceId === activeEvidenceId}
                onSelect={onSelectEvidence}
              >
                {row.signalText}
              </LectureEvidenceQuote>
              {row.relation && <p className="pi-ps-analysis-explanation">{row.relation}</p>}
            </div>
          ))}
        </>
      )}
      {optionRows.length > 0 && (
        <div className="pi-ps-analysis-synonym">
          <h4>选项里的线索</h4>
          {optionRows.map((row) => (
            <div key={row.evidenceId} className="pi-cloze-evidence-option" data-evidence-type={row.type}>
              <span className="pi-cloze-evidence-option-text">
                {renderOptionTextWithMark(row.signalText, getOptionTextForSignal(row.signalText, analysis.optionTextByLabel))}
              </span>
              {row.relation && <p className="pi-ps-analysis-explanation">{row.relation}</p>}
            </div>
          ))}
        </div>
      )}
      {analysis.correctFit.reason && (
        <div className="pi-ps-analysis-synonym">
          <h4>为什么选 {correctLabel}</h4>
          <p className="pi-ps-analysis-explanation">{analysis.correctFit.reason}</p>
        </div>
      )}
    </>
  )

  return (
    <div className="pi-ps-analysis pi-cloze-panel" data-pi-question-id={analysis.questionId}>
      <div className="pi-ps-analysis-header">
        <span className="pi-ps-analysis-type">{typeLine}</span>
      </div>
      <LectureOptionCards
        activeLabel={activeLabel}
        onSelect={(label) => onSelectOption(label, label === correctLabel ? firstPassageEvidence : null)}
        cards={labels.map((label) => {
          const correct = label === correctLabel
          const gloss = glossByLabel.get(label)
          return {
            label,
            text: analysis.optionTextByLabel[label],
            correct,
            detail: correct
              ? correctDetail
              : gloss?.meaning
                ? <><h4>干扰解析</h4><p className="pi-ps-analysis-explanation">{gloss.meaning}</p></>
                : null,
          }
        })}
      />
    </div>
  )
}

/**
 * Find which option text contains the signal text and return a marked version.
 * Falls back to rendering the signal text directly if not found in any option.
 */
function getOptionTextForSignal(
  signalText: string,
  optionTextByLabel: Record<string, string>,
): string {
  for (const text of Object.values(optionTextByLabel)) {
    if (text.includes(signalText)) return text
  }
  return signalText
}

/**
 * Render an option text string with the signal text highlighted via <mark>.
 * Mirrors `renderOptionTextWithSignals` from SevenChoicesAnalysisPanel.tsx.
 */
function renderOptionTextWithMark(signalText: string, optionText: string): ReactNode {
  if (!signalText) return optionText
  const start = optionText.indexOf(signalText)
  if (start === -1) return optionText
  const parts: ReactNode[] = []
  if (start > 0) parts.push(optionText.slice(0, start))
  parts.push(
    <mark key="signal" className="pi-cloze-option-signal">
      {optionText.slice(start, start + signalText.length)}
    </mark>,
  )
  if (start + signalText.length < optionText.length) {
    parts.push(optionText.slice(start + signalText.length))
  }
  return parts
}
