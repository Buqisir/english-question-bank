// 整卷页的目录：各部分和题组的名字、当前题组的高亮块、已在草稿卷的剪刀。跟随在 usePaperRail.ts。
import type { ReactNode, RefObject } from 'react'
import { FluidHoverList } from '../../components/FluidHoverList'
import type { QuestionGroupCard } from '../../domain/questionBank'
import { Scissors } from '../../icons'
import type { WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import { canonicalRailLabel, railFullLabel, railShortLabel, type PaperRailParts } from './paperRailModel.ts'
import type { usePaperRail } from './usePaperRail.ts'

export function PaperRailPanel({ compact, railPanelRef, railActivePlate, railParts, effectiveActiveAnchor, questionGroupById, sheetReadingLabel, consumptionForGroup, scrollToAnchor }: {
  /** 讲评停靠时目录收窄。 */
  compact: boolean
  railPanelRef: RefObject<HTMLDivElement | null>
  railActivePlate: ReturnType<typeof usePaperRail>['railActivePlate']
  railParts: PaperRailParts
  effectiveActiveAnchor: string | null
  questionGroupById: Map<string, QuestionGroupCard>
  sheetReadingLabel: (groupId: string) => string | null
  consumptionForGroup: (groupId: string) => WholePaperConsumption | null
  scrollToAnchor: (anchor: string) => void
}): ReactNode {
  return (
    <div
      ref={railPanelRef}
      className={`paper-browse-rail-panel${
        compact ? ' paper-browse-rail-panel--compact' : ''
      }`}
    >
      {railActivePlate && (
        <span
          key={railActivePlate.revision}
          className={`paper-browse-rail-current paper-browse-rail-current--${railActivePlate.motion}`}
          aria-hidden="true"
          style={{
            width: `${railActivePlate.width}px`,
            height: `${railActivePlate.height}px`,
            transform: `translate(${railActivePlate.left}px, ${railActivePlate.top}px)`,
          }}
        />
      )}
      {railParts.map((part, partIndex) => (
        <div
          // A draft sheet can hold two writing parts from different
          // source papers with the same part id (BUB-325).
          key={`${part.anchor}:${partIndex}`}
          className={`paper-browse-rail-part${
            partIndex === 0 ? ' paper-browse-rail-part--first' : ''
          }`}
        >
          {part.name && (
            <button
              type="button"
              className="paper-browse-rail-part-head"
              aria-label={`${part.name}，前往本部分第一个题组`}
              onClick={() => scrollToAnchor(part.anchor)}
            >
              <span className="paper-browse-rail-part-name">{part.name}</span>
            </button>
          )}
          <FluidHoverList
            as="div"
            axis="y"
            itemSelector=".paper-browse-rail-group"
            className="paper-browse-rail-group-list"
            gapClick={false}
          >
            {part.groups.map((g) => {
              const isActive = g.anchor === effectiveActiveAnchor
              const card = questionGroupById.get(g.anchor)
              // Use the same task name in both rail widths, with
              // 「书面表达」 for the national-legacy application slot.
              const canonicalTitle = sheetReadingLabel(g.anchor) ?? canonicalRailLabel(consumptionForGroup(g.anchor), g.anchor)
              const fullTitle = canonicalTitle ?? railFullLabel(g.title, card)
              const displayTitle = railShortLabel(fullTitle)
              const inCurrentDraft = card?.draftPaperButtonState === 'in_current_draft'
              const ariaLabel = inCurrentDraft
                ? `${fullTitle}，已在草稿卷`
                : fullTitle
              return (
                <button
                  key={g.anchor}
                  type="button"
                  data-paper-browse-rail-anchor={g.anchor}
                  className={`paper-browse-rail-group${
                    isActive ? ' paper-browse-rail-group--active' : ''
                  }`}
                  aria-current={isActive ? 'true' : undefined}
                  aria-label={ariaLabel}
                  title={fullTitle}
                  onClick={() => scrollToAnchor(g.anchor)}
                >
                  <span className="paper-browse-rail-group-label">
                    <span className="paper-browse-rail-group-title">{displayTitle}</span>
                    {inCurrentDraft && (
                      <span
                        className="paper-browse-rail-scissors"
                        title="已在草稿卷"
                        aria-label="已在草稿卷"
                      >
                        <Scissors size={14} />
                      </span>
                    )}
                  </span>
                </button>
              )
            })}
          </FluidHoverList>
        </div>
      ))}
    </div>
  )
}
