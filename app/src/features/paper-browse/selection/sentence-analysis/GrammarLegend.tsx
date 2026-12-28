import { useMemo } from 'react'
import { legendItems, legendLabel, legendPart, legendRolesIn } from './sentencePresentation'
import { TRIANGLE, underlinePaths } from './underlines'
import type { GrammarFilter, LineKind } from './underlines'
import type { SentenceAnalysisV1 } from '../../../../../../shared/sentence-analysis/types.d.mts'

function SampleLine({ kind }: { kind: LineKind | 'connector' }) {
  if (kind === 'connector') return <svg className="sa-legend-stroke" data-kind={kind} width="30" height="9" viewBox="-17 2 50 12" aria-hidden="true">
    <path d={TRIANGLE} />
  </svg>
  return <svg className="sa-legend-stroke" data-kind={kind} width="30" height="9" viewBox="0 0 30 9" aria-hidden="true">
    {underlinePaths(kind, 1, 29, 2).map((path, index) => <path key={index} data-ink={path.ink ? '' : undefined} d={path.d} />)}
  </svg>
}

/** 「宾语／表语」共用一种线：点中其中一种，只亮它的名字。 */
function LegendPart({ label, kind, current }: { label: string; kind: LineKind | 'connector'; current: string | null }) {
  const names = label.split('／')
  const on = current !== null && names.includes(current)
  return <span className="sa-legend-part" data-current={on ? '' : undefined}>
    <span>{names.map((name, index) => <span key={name} data-other={on && name !== current ? '' : undefined}>{index ? '／' : ''}{name}</span>)}</span>
    <SampleLine kind={kind} />
  </span>
}

export function GrammarLegend({ sentence, analysis, scopeId, selected, focused, onSelect }: {
  /** 整句：图例列哪几项只看它和眼前这一层，收短不增不减。 */
  sentence: SentenceAnalysisV1
  /** 眼前剩下的词（收短后比整句少）：决定哪几项变淡。 */
  analysis: SentenceAnalysisV1
  scopeId: string | null
  selected: GrammarFilter | null
  /** 句子里点中的成分。 */
  focused: string | null
  onSelect: (role: GrammarFilter) => void
}) {
  const items = useMemo(() => legendItems(sentence, scopeId), [sentence, scopeId])
  const here = legendRolesIn(analysis, scopeId)
  const names = items.filter(item => item.shown).flatMap(({ role }) => role === 'trunk' ? ['主语', '谓语'] : legendLabel(sentence, role, scopeId).split('／'))
  // 点了里层的胶囊，它那种线图例上还没有：名字就在胶囊上，图例不动。
  const part = legendPart(analysis.units.find(unit => unit.id === focused))
  const current = part && names.includes(part) ? part : null
  if (!items.length) return null
  return <div className="sa-legend" data-focused={current ? '' : undefined} role="group" aria-label="句子成分图例">
    {items.map(({ role, shown }) => {
      const present = here.has(role)
      // 还没轮到的项不显示，量讲解区时才占位，进到哪一层讲解都放得下（detailSpace.ts）。
      const later = shown ? undefined : ''
      if (role === 'trunk') return <button className="sa-legend-item sa-legend-trunk" type="button" key={role} aria-label="查看主语和谓语" data-later={later}
        title={present ? '同时查看主语和谓语，再次点击取消' : '这一层未标出主语和谓语'} disabled={!present}
        aria-pressed={selected === 'trunk'} onClick={() => onSelect('trunk')}>
        <span className="sa-legend-pair">
          <LegendPart label="主语" kind="subject" current={current} />
          <LegendPart label="谓语" kind="predicate" current={current} />
        </span>
      </button>
      const label = legendLabel(sentence, role, shown ? scopeId : undefined)
      return <button className="sa-legend-item" type="button" key={role} aria-label={`查看${label}`} data-later={later}
        title={present ? `查看${label}，再次点击取消` : `这一层未标出${label}`}
        aria-pressed={selected === role} disabled={!present} onClick={() => onSelect(role)}>
        <LegendPart label={label} kind={role} current={current} />
        {role === 'object' && <span className="sa-legend-room" aria-hidden="true">{legendLabel(sentence, role)}</span>}
      </button>
    })}
  </div>
}
