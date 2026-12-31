/** I14 语法填空单空讲评面板（整卷页讲评栏）。版式说明见下面 GrammarFillAnalysisPanel 的注释。 */

import type { ReactNode } from 'react'
import type { GrammarFillBlankAnalysisView } from './grammarFillAnalysisSurfaceAdapter.ts'
import { ROLE_LABELS } from './grammarFillAnalysisSurfaceAdapter.ts'
import { LectureEvidenceQuote, LectureOptionCards } from './LectureOptionCards.tsx'
import { ButtonLink } from '../../shared-ui/Button.tsx'
import { useGrammarBankOpen } from '../grammar-points/useGrammarBankOpen.ts'

/** 「同考点的空」：去找题页的语法考点视图，停在这个空的考点和判断路线上（语法单空题库入口一）。 */
function sameFacetHref(facetKey: string, route: string | null) {
  const params = new URLSearchParams({ view: 'grammar-points', facet: facetKey })
  if (route) params.set('route', route)
  return `/?${params}`
}

export type GrammarFillAnalysisPanelProps = {
  /** The blank currently focused (null = none selected yet). */
  analysis: GrammarFillBlankAnalysisView | null
  hasActiveQuestion: boolean
  activeEvidenceId: string | null
  onSelectEvidence: (evidenceId: string) => void
}

/**
 * 语法填空单空讲评（2026-12-21 跟阅读统一）：考点一行 → 提示词 → 一张答案卡（和阅读正确项同一张卡，常开）
 * 里面「答案依据 / 为什么填」→「同考点的空」。整篇材料在讲评栏「整篇」里。teachingNote 不显示（和代入重复）。
 */
export function GrammarFillAnalysisPanel({
  analysis,
  hasActiveQuestion,
  activeEvidenceId,
  onSelectEvidence,
}: GrammarFillAnalysisPanelProps): ReactNode {
  const bankOpen = useGrammarBankOpen(analysis !== null)
  if (!hasActiveQuestion) {
    return <div className="pi-ps-analysis-empty"><p>选一道题看讲评</p></div>
  }
  if (!analysis) {
    return <div className="pi-ps-analysis-empty pi-ps-analysis-empty--unpublished"><p>解析未发布</p></div>
  }
  const role = analysis.role ? ROLE_LABELS[analysis.role] ?? analysis.role : null
  const typeLine = [analysis.labelZh, role ? `作${role}` : null].filter(Boolean).join(' · ')
  const label = String(analysis.blankNo)
  return (
    <div className="pi-ps-analysis pi-gf-panel" data-pi-question-id={analysis.questionId}>
      <div className="pi-ps-analysis-header">
        <span className="pi-ps-analysis-type">{typeLine}</span>
      </div>
      <div className="pi-ps-analysis-stem">
        <p>{analysis.blankType === 'given' && analysis.hint ? <>提示词 <b lang="en">{analysis.hint}</b></> : '无提示词'}</p>
      </div>
      <LectureOptionCards
        fixed
        activeLabel={label}
        onSelect={() => {}}
        cards={[{
          label,
          text: <span lang="en">{analysis.answer}</span>,
          correct: true,
          detail: (
            <>
              {analysis.evidenceRows.length > 0 && (
                <>
                  <h4>答案依据</h4>
                  {analysis.evidenceRows.map((row) => (
                    <div key={row.evidenceId} className="pi-gf-evidence-row">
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
              {analysis.reason && (
                <div className="pi-ps-analysis-synonym">
                  <h4>为什么填 {analysis.answer}</h4>
                  <p className="pi-ps-analysis-explanation">{analysis.reason}</p>
                </div>
              )}
            </>
          ),
        }]}
      />
      {bankOpen && (
        <div className="pi-gf-same-facet">
          <ButtonLink href={sameFacetHref(analysis.facetKey, analysis.route)} size="sm">同考点的空</ButtonLink>
        </div>
      )}
    </div>
  )
}
