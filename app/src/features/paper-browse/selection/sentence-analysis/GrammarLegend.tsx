import { useMemo } from 'react'
import { legendLabel, legendPart, legendRolesIn, sentenceLegendRoles } from './sentencePresentation'
import { TRIANGLE, underlinePaths } from './underlines'
import type { GrammarFilter, LineKind } from './underlines'
import type { SentenceAnalysisV1 } from '../../../../../../shared/sentence-analysis/types.d.mts'

function SampleLine({ kind }: { kind: LineKind | 'connector' }) {
  if (kind === 'connector') return <svg className="sa-legend-stroke" data-kind={kind} width="30" height="9" viewBox="-17 2 50 12" aria-hidden="true">
    <path d={TRIANGLE} />
  </svg>
  return <svg className="sa-legend-stroke" data-kind={kind} width="30" height="9" viewBox="0 0 30 9" aria-hidden="true">
    {underlinePaths(kind, 1, 29, 2).map((path, index) => <path key={index} d={path.d} strokeDasharray={path.dash} />)}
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
  /** 整句：图例列哪几项只看它，进内部、收短都不增不减，旁边的讲解才不挪。 */
  sentence: SentenceAnalysisV1
  /** 眼前剩下的词（收短后比整句少）：决定哪几项变淡。 */
  analysis: SentenceAnalysisV1
  scopeId: string | null
  selected: GrammarFilter | null
  /** 句子里点中的成分。 */
  focused: string | null
  onSelect: (role: GrammarFilter) => void
}) {
  const inSentence = useMemo(() => sentenceLegendRoles(sentence), [sentence])
  const here = legendRolesIn(analysis, scopeId)
  const current = legendPart(analysis.units.find(unit => unit.id === focused))
  if (!inSentence.size) return null
  return <div className="sa-legend" data-focused={current ? '' : undefined} role="group" aria-label="句子成分图例">
    {inSentence.has('trunk') && <button className="sa-legend-item sa-legend-trunk" type="button" aria-label="查看主语和谓语"
      title={here.has('trunk') ? '同时查看主语和谓语，再次点击取消' : '这一层未标出主语和谓语'} disabled={!here.has('trunk')}
      aria-pressed={selected === 'trunk'} onClick={() => onSelect('trunk')}>
      <span className="sa-legend-pair">
        <LegendPart label="主语" kind="subject" current={current} />
        <LegendPart label="谓语" kind="predicate" current={current} />
      </span>
    </button>}
    {(['object', 'complement', 'attributive', 'adverbial', 'connector'] as const).filter(role => inSentence.has(role)).map(role => {
      const present = here.has(role)
      const label = legendLabel(sentence, role)
      return <button className="sa-legend-item" type="button" key={role} aria-label={`查看${label}`}
        title={present ? `查看${label}，再次点击取消` : `这一层未标出${label}`}
        aria-pressed={selected === role} disabled={!present} onClick={() => onSelect(role)}>
        <LegendPart label={label} kind={role} current={current} />
      </button>
    })}
  </div>
}
