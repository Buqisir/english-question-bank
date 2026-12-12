/**
 * I14 Grammar-Fill Analysis Panel — right pad card for one focused blank.
 *
 * Layout (per locked decisions in plan.md, cloze-panel-polish info layering):
 *   Always-visible:
 *     - Header: 第 N 题 + blankType tag (有提示词 / 无提示词, chip) + hint (if given)
 *               + 考点 labelZh (chip)
 *     - 答案: answer badge
 *     - 代入: reason
 *     - Non-finite badge: ordinary syntactic role (成分中文) when present
 *   Collapsed by default — NAMED folds only, no anonymous「展开细节」drawer
 *   (owner decision 2026-07-08: every fold says what it holds):
 *     - 证据定位 (shared FoldSection, was native <details>): evidence rows as clickable buttons with
 *       data-pi-evidence-id, data-pi-evidence-kind="support",
 *       data-pi-question-id (no option-side branch — grammar fill has no options)
 *   Not rendered: teachingNote (restates 代入; owner cut 2026-07-08 — data kept)
 *
 * Mirrors ClozeAnalysisPanel.tsx pattern for harness integration.
 */

import type { ReactNode } from 'react'
import type {
  GrammarFillBlankAnalysisView,
  GrammarFillGroupView,
} from './grammarFillAnalysisSurfaceAdapter.ts'
import { ROLE_LABELS } from './grammarFillAnalysisSurfaceAdapter.ts'
import { ObjectiveTeachingContent } from './ObjectiveTeachingContent.tsx'
import { DisclosureIcon } from '../../icons/MotionIcons'
import { Chip } from '../../shared-ui/Chip.tsx'
import { FoldSection } from '../../shared-ui/FoldSection.tsx'
import { ButtonLink } from '../../shared-ui/Button.tsx'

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
  groupView: GrammarFillGroupView | null
  onSelectEvidence: (evidenceId: string) => void
}

export function GrammarFillAnalysisPanel({
  analysis,
  hasActiveQuestion,
  activeEvidenceId,
  groupView,
  onSelectEvidence,
}: GrammarFillAnalysisPanelProps): ReactNode {
  return (
    <div className="pi-gf-panel">
      {groupView && (
        // Same intro-collapse behavior as ClozeAnalysisPanel: open in the
        // empty state, one collapsed line once a blank is focused.
        <FoldSection className="pi-gf-group-overview" open={!hasActiveQuestion} summaryClassName="pi-gf-group-overview-summary"
          summary={(open) => <><DisclosureIcon kind="branch" size={12} expanded={open} />文章简介</>}>
          <p className="pi-gf-group-overview-text">{groupView.overview}</p>
        </FoldSection>
      )}
      <ObjectiveTeachingContent content={groupView?.teachingContent ?? null} />

      {!hasActiveQuestion && (
        <div className="pi-ps-analysis-empty">
          <p>选一道题看讲评</p>
        </div>
      )}

      {hasActiveQuestion && !analysis && (
        <div className="pi-ps-analysis-empty pi-ps-analysis-empty--unpublished">
          <p>解析未发布</p>
        </div>
      )}

      {hasActiveQuestion && analysis && (
        <div className="pi-gf-blank-card" data-pi-question-id={analysis.questionId}>
          {/* Header */}
          {/* 题头、证据定位里的小签都是状态标记，用 shared-ui/Chip（胶囊第二轮，2026-11-14）；类名只当钩子。 */}
          <div className="pi-gf-blank-header">
            <span className="pi-gf-blank-no">第 {analysis.blankNo} 题</span>
            <Chip className="pi-gf-tag pi-gf-tag--type">
              {analysis.blankType === 'given' ? '有提示词' : '无提示词'}
            </Chip>
            {analysis.blankType === 'given' && analysis.hint && (
              <Chip className="pi-gf-blank-hint">提示词：{analysis.hint}</Chip>
            )}
            <Chip className="pi-gf-tag pi-gf-tag--facet">{analysis.labelZh}</Chip>
          </div>

          {/* Answer */}
          <div className="pi-gf-answer">
            <h4 className="pi-gf-section-title">答案</h4>
            <span className="pi-gf-answer-badge">{analysis.answer}</span>
          </div>

          {/* 代入 */}
          <div className="pi-gf-reason">
            <h4 className="pi-gf-section-title">代入</h4>
            <p className="pi-gf-reason-text">{analysis.reason}</p>
          </div>

          <div className="pi-gf-same-facet">
            <ButtonLink href={sameFacetHref(analysis.facetKey, analysis.route)} size="sm">同考点的空</ButtonLink>
          </div>

          {/* Ordinary syntactic role, without a personal solving-path badge. */}
          {analysis.role && (
            <div className="pi-gf-nonfinite-badges">
              <Chip className="pi-gf-badge pi-gf-badge--role">
                {ROLE_LABELS[analysis.role] ?? analysis.role}
              </Chip>
            </div>
          )}

          {/* 证据定位 — NAMED fold, same idiom as 文章简介 (owner
              decision 2026-07-08: no anonymous「展开细节」drawer). All rows
              are passage-side (grammar fill has no options); the fold's real
              value is the click-to-highlight interaction. */}
          {analysis.evidenceRows.length > 0 && (
            <FoldSection className="pi-gf-evidence-fold" key={`ev-${analysis.questionId}`} summaryClassName="pi-gf-evidence-summary"
              summary={(open) => <><DisclosureIcon kind="branch" size={12} expanded={open} />证据定位</>}>
              <div className="pi-gf-evidence-block">
                {analysis.evidenceRows.map((row) => (
                    <button
                      key={row.evidenceId}
                      type="button"
                      className={
                        row.evidenceId === activeEvidenceId
                          ? 'pi-gf-evidence pi-gf-evidence--selected'
                          : 'pi-gf-evidence'
                      }
                      data-pi-evidence-id={row.evidenceId}
                      data-pi-evidence-kind="support"
                      data-pi-question-id={analysis.questionId}
                      aria-pressed={row.evidenceId === activeEvidenceId}
                      onClick={() => onSelectEvidence(row.evidenceId)}
                    >
                      <Chip className="pi-gf-evidence-type-label">{row.typeLabel}</Chip>
                      <blockquote className="pi-gf-evidence-quote">{row.signalText}</blockquote>
                      {row.relation && (
                        <p className="pi-gf-evidence-relation">{row.relation}</p>
                      )}
                    </button>
                  ))}
              </div>
            </FoldSection>
          )}

          {/* 解题提示 (teachingNote) is deliberately NOT rendered for
              grammar fill — it restates 代入 in different words every
              time (owner decision 2026-07-08). Historical source files may
              retain it; the active adapter does not. */}
        </div>
      )}
    </div>
  )
}
