/**
 * 词条页「在卷子里」：这个词在哪些卷、哪些篇出现过（獭獭词典第 2 期）。
 *
 * 和词频线程的「含这个词的篇章」合成一节（2026-12-10 两线程与规划线程定）：界面在这里，数据接口
 * GET /entries/:id/passages 由词频线程写。一篇（题组）一行：第一处命中的对齐句、出处、本篇几处、加入草稿卷；
 * 同篇多处折在行里，展开逐句。每句点出处都回到卷子并标出那个词（focusWord.ts）。
 * 筛选三排：来源、题型、义项，开关上带篇数，0 篇的不出（CQPweb 的按文本类别分布、Datasette 的分面）。
 */
import { useEffect, useState, type ReactNode } from 'react'
import { DisclosureIcon } from '../../icons/MotionIcons'
import { Button } from '../../shared-ui/Button'
import { Chip, ChipToggle } from '../../shared-ui/Chip'
import { DraftAddButton } from '../../shared-ui/DraftAddButton'
import { Notice } from '../../shared-ui/Notice'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import { SourceLine, SourceLineList } from '../../shared-ui/SourceLine'
import type { QuestionGroupCard } from '../../domain/questionBank'
import {
  fetchOtterPassages, type OtterEntry, type OtterGroupType, type OtterPassage, type OtterPassageSentence, type OtterPassagesResponse,
} from '../../services/paperDictionary'
import { errorText } from '../shared/errorCopy'
import { exampleWordSpan } from './ExampleSentence'
import { GROUP_TYPE_LABELS, GROUP_TYPE_ORDER } from './otterLabels'

const FIRST_PAGE = 8

function formsOf(entry: OtterEntry) {
  return [entry.headword, ...entry.variants, ...entry.forms.map(item => item.form)]
}

/** 这句里那个词的句内 code point 区间。 */
function sentenceSpan(sentence: OtterPassageSentence, forms: string[]) {
  return exampleWordSpan({ exampleId: '', text: sentence.sentenceText, highlightRanges: sentence.highlightRanges ?? undefined,
    source: { paperId: '', label: '', groupId: '', locator: {} } }, forms)
}

/** 回到卷子并标出这个词的地址（参数口径见 focusWord.ts）。 */
export function passageSentenceHref(item: OtterPassage, sentence: OtterPassageSentence, span: [number, number] | null) {
  const params = new URLSearchParams({ view: 'paper-browse', paperId: item.paperId, focusGroupId: item.groupId })
  if (sentence.paragraphId) params.set('focusParagraphId', sentence.paragraphId)
  if (sentence.questionId) params.set('questionId', sentence.questionId.split('#')[0])
  if (sentence.paragraphId && sentence.sentence && span) {
    params.set('focusSentence', String(sentence.sentence))
    params.set('focusStart', String(span[0]))
    params.set('focusEnd', String(span[1]))
    params.set('focusWord', [...sentence.sentenceText].slice(span[0], span[1]).join(''))
  }
  return `?${params}`
}

type Source = 'all' | 'real' | 'mock'

export function EntryOccurrences({ entry, groupById }: {
  entry: OtterEntry
  /** 题组卡片（带草稿卷成员状态）；不给就不出加入草稿卷键（比如手机抽屉里）。 */
  groupById?: ReadonlyMap<string, QuestionGroupCard>
}) {
  const [source, setSource] = useState<Source>('all')
  const [type, setType] = useState<OtterGroupType | null>(null)
  const [senseId, setSenseId] = useState<string | null>(null)
  const [data, setData] = useState<OtterPassagesResponse | null>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [more, setMore] = useState(false)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    const controller = new AbortController()
    fetchOtterPassages(entry.entryId, { source, type, senseId }, controller.signal).then(result => {
      setData(result)
      setError('')
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(errorText(reason, { subject: '这个词的出处' }))
    })
    return () => controller.abort()
  }, [entry.entryId, source, type, senseId, attempt])

  const heading = <h3>在卷子里{data ? <span className="otter-occurrences-count"> {data.total}</span> : null}</h3>
  if (error) {
    return <section aria-label="在卷子里" className="otter-senses otter-occurrences">{heading}
      <Notice kind="error" action={{ label: '重试', onClick: () => { setError(''); setAttempt(n => n + 1) } }}>{error}</Notice>
    </section>
  }
  if (data === undefined) {
    return <section aria-label="在卷子里" className="otter-senses otter-occurrences">{heading}
      <SkeletonGate pending label="正在找这个词的出处" skeleton={<><Skeleton height={12} /><Skeleton width="72%" height={12} /></>} />
    </section>
  }
  if (!data || (data.total === 0 && source === 'all' && !type && !senseId)) return null

  const forms = formsOf(entry)
  const reset = () => { setMore(false); setExpanded(new Set()) }
  const types = GROUP_TYPE_ORDER.filter(key => (data.facets.type[key] ?? 0) > 0 || key === type)
  const senses = entry.senses.filter(sense => (data.facets.senses[sense.senseId] ?? 0) > 0 || sense.senseId === senseId)
  const shown = more ? data.items : data.items.slice(0, FIRST_PAGE)
  const toggle = (groupId: string) => {
    const next = new Set(expanded)
    if (next.has(groupId)) next.delete(groupId)
    else next.add(groupId)
    setExpanded(next)
  }
  const filterRow = (label: string, chips: ReactNode) => (
    <div className="otter-occurrence-filters" role="group" aria-label={label}>{chips}</div>
  )

  return (
    <section aria-label="在卷子里" className="otter-senses otter-occurrences">
      {heading}
      {filterRow('来源', (['all', 'real', 'mock'] as const).map(key => {
        const count = key === 'all' ? data.facets.source.real + data.facets.source.mock : data.facets.source[key]
        if (key !== 'all' && !count && source !== key) return null
        return <ChipToggle key={key} pressed={source === key} onClick={() => { setSource(key); reset() }}>
          {{ all: '全部', real: '真题', mock: '模拟' }[key]} {count}
        </ChipToggle>
      }))}
      {types.length > 1 && filterRow('题型', <>
        <ChipToggle pressed={type === null} onClick={() => { setType(null); reset() }}>全部题型</ChipToggle>
        {types.map(key => <ChipToggle key={key} pressed={type === key} onClick={() => { setType(type === key ? null : key); reset() }}>
          {GROUP_TYPE_LABELS[key]} {data.facets.type[key] ?? 0}
        </ChipToggle>)}
      </>)}
      {senses.length > 1 && filterRow('义项', <>
        <ChipToggle pressed={senseId === null} onClick={() => { setSenseId(null); reset() }}>全部意思</ChipToggle>
        {senses.map(sense => <ChipToggle key={sense.senseId} pressed={senseId === sense.senseId}
          title={`${sense.pos} ${sense.glossZh}`}
          onClick={() => { setSenseId(senseId === sense.senseId ? null : sense.senseId); reset() }}>
          {sense.glossZh.split(/[，,；;]/)[0]} {data.facets.senses[sense.senseId] ?? 0}
        </ChipToggle>)}
      </>)}
      {data.items.length === 0 ? <p className="otter-occurrences-empty">这个筛选下没有出处</p> : (
        <SourceLineList label="出处">
          {shown.flatMap(item => {
            const [first, ...rest] = item.sentences
            if (!first) return []
            const open = expanded.has(item.groupId)
            const card = groupById?.get(item.groupId)
            const label = [item.paperLabel, item.sectionLabel].filter(Boolean).join(' · ')
            const firstSpan = sentenceSpan(first, forms)
            const rows = [
              <SourceLine key={item.groupId} text={first.sentenceText} span={firstSpan} label={label}
                href={passageSentenceHref(item, first, firstSpan)}
                tag={<>
                  <Chip>{item.source === 'real' ? '真题' : '模拟'}</Chip>
                  {item.tested && <Chip>考点</Chip>}
                </>}
                actions={<>
                  {item.hits > 1 && <Button size="sm" aria-expanded={open} onClick={() => toggle(item.groupId)}
                    icon={<DisclosureIcon size={12} expanded={open} />}>本篇 {item.hits} 处</Button>}
                  {card && <DraftAddButton target={card} compact size="sm" />}
                </>} />,
            ]
            if (open) {
              for (const [index, sentence] of rest.entries()) {
                const span = sentenceSpan(sentence, forms)
                rows.push(<SourceLine key={`${item.groupId}:${index}`} text={sentence.sentenceText} span={span}
                  layout="sentence" label="回到原句" href={passageSentenceHref(item, sentence, span)} />)
              }
            }
            return rows
          })}
        </SourceLineList>
      )}
      {data.items.length > FIRST_PAGE && <Button size="sm" aria-expanded={more}
        icon={<DisclosureIcon size={12} expanded={more} />} onClick={() => setMore(!more)}>
        {more ? '收起' : `更多篇章 ${data.items.length - FIRST_PAGE}`}
      </Button>}
    </section>
  )
}
