/**
 * 词条页「在卷子里」：这个词在哪些卷、哪些题出现过（獭獭词典第 2 期）。
 *
 * 正式数据来自出现索引 listEntryOccurrences（otter-index-contract-v1 §5），带全量出处和筛选面。
 * 索引上线前（ready=false）退回词条里的例句，只能列出判过义、选作例句的那几处。
 */
import { useMemo, useState } from 'react'
import { Chip, ChipToggle } from '../../shared-ui/Chip'
import { SourceLine, SourceLineList } from '../../shared-ui/SourceLine'
import type { OtterEntry } from '../../services/paperDictionary'
import { exampleSourceHref, exampleWordSpan } from './ExampleSentence'

export type OccurrenceRow = {
  key: string
  text: string
  span: [number, number] | null
  label: string
  href: string
  tier: 'gaokao' | 'mock'
  year: number | null
  senseId: string | null
}

/** 索引上线前的退路：从词条例句拼出处列表。 */
export function occurrencesFromExamples(entry: OtterEntry): OccurrenceRow[] {
  const forms = [entry.headword, ...entry.variants, ...entry.forms.map(item => item.form)]
  const rows = entry.senses.flatMap(sense => sense.examples.map(example => ({
    key: example.exampleId,
    text: example.text,
    span: exampleWordSpan(example, forms),
    label: example.source.label,
    href: exampleSourceHref(example, forms),
    tier: (example as { tier?: string }).tier === 'gaokao' ? 'gaokao' as const : 'mock' as const,
    year: Number(/^(\d{4})/.exec(example.source.label)?.[1]) || null,
    senseId: sense.senseId,
  })))
  return rows.sort((a, b) => (a.tier === b.tier ? 0 : a.tier === 'gaokao' ? -1 : 1) || (b.year ?? 0) - (a.year ?? 0))
}

type Tier = 'all' | 'gaokao' | 'mock'

export function EntryOccurrences({ entry }: { entry: OtterEntry }) {
  const rows = useMemo(() => occurrencesFromExamples(entry), [entry])
  const [tier, setTier] = useState<Tier>('all')
  const [senseId, setSenseId] = useState<string | null>(null)
  const senses = entry.senses.filter(sense => rows.some(row => row.senseId === sense.senseId))
  const byTier = rows.filter(row => tier === 'all' || row.tier === tier)
  const shown = byTier.filter(row => !senseId || row.senseId === senseId)
  if (rows.length === 0) return null
  const count = (value: Tier) => rows.filter(row => value === 'all' || row.tier === value).length
  return (
    <section aria-label="在卷子里" className="otter-senses otter-occurrences">
      <h3>在卷子里</h3>
      <div className="otter-occurrence-filters" role="group" aria-label="筛选出处">
        {(['all', 'gaokao', 'mock'] as const).map(value => (
          <ChipToggle key={value} pressed={tier === value} onClick={() => setTier(value)}>
            {{ all: '全部', gaokao: '真题', mock: '模拟' }[value]} {count(value)}
          </ChipToggle>
        ))}
        {senses.length > 1 && <span className="otter-occurrence-divider" aria-hidden />}
        {senses.length > 1 && senses.map((sense, index) => (
          <ChipToggle key={sense.senseId} pressed={senseId === sense.senseId}
            onClick={() => setSenseId(senseId === sense.senseId ? null : sense.senseId)}>
            {index + 1}. {sense.glossZh.split(/[，,；;]/)[0]}
          </ChipToggle>
        ))}
      </div>
      <SourceLineList label="出处">
        {shown.map(row => (
          <SourceLine key={row.key} text={row.text} span={row.span} href={row.href}
            tag={row.tier === 'gaokao' ? <Chip>真题</Chip> : undefined}
            label={row.label.replace(/^\d{4}\s*/, row.year ? `${row.year} ` : '')} />
        ))}
      </SourceLineList>
    </section>
  )
}
