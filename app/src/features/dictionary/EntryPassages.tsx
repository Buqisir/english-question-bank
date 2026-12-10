import { useEffect, useState } from 'react'
import { DisclosureIcon } from '../../icons/MotionIcons'
import { Button, ButtonLink } from '../../shared-ui/Button'
import { ChipToggle } from '../../shared-ui/Chip'
import { DraftAddButton } from '../../shared-ui/DraftAddButton'
import { FrequencyBars } from '../../shared-ui/FrequencyBars'
import { Notice } from '../../shared-ui/Notice'
import { Row, RowList } from '../../shared-ui/Row'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import type { QuestionGroupCard } from '../../domain/questionBank'
import { fetchOtterPassages, type OtterGroupType, type OtterPassage, type OtterPassagesResponse } from '../../services/paperDictionary'
import { errorText } from '../shared/errorCopy'
import { GROUP_TYPE_LABELS, GROUP_TYPE_ORDER } from './otterLabels'
import './entryPassages.css'

const FIRST_PAGE = 8

function passageHref(item: OtterPassage) {
  const params = new URLSearchParams({ view: 'paper-browse', paperId: item.paperId, focusGroupId: item.groupId })
  const { paragraphId, questionId } = item.example?.locator ?? {}
  if (paragraphId) params.set('focusParagraphId', paragraphId)
  if (questionId) params.set('questionId', questionId.split('#')[0])
  return `?${params}`
}

function Snippet({ text, ranges, headword }: { text: string; ranges?: [number, number][]; headword: string }) {
  if (!ranges?.length) {
    // 没有存位置的例句：按词头加常见词尾找第一处加粗（addressed、addressing），找不到就不加粗。
    const stem = headword.replace(/e$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = new RegExp(`(?<![\\p{L}])${stem}\\p{L}*`, 'iu').exec(text)
    if (!match || /\s/.test(headword)) return <p lang="en" className="otter-passage-snippet">{text}</p>
    return <p lang="en" className="otter-passage-snippet">
      {text.slice(0, match.index)}<strong>{match[0]}</strong>{text.slice(match.index + match[0].length)}
    </p>
  }
  const points = [...text]
  const slice = (start: number, end?: number) => points.slice(start, end).join('')
  return <p lang="en" className="otter-passage-snippet">
    {ranges.map(([start, end], index) => (
      <span key={start}>{slice(ranges[index - 1]?.[1] ?? 0, start)}<strong>{slice(start, end)}</strong></span>
    ))}
    {slice(ranges.at(-1)![1])}
  </p>
}

/**
 * 词条页下半截：这个词在真题里的分量（一行数字 + 逐年频次条 + 题型分布），和「含这个词的篇章」列表，
 * 每篇一行，行尾是共用的加入草稿卷键（DraftAddButton）。
 * 筛选照 CQPweb 的「按文本类别分布」和 Datasette 的分面：来源、题型各一排开关，开关上带篇数，0 篇的不出。
 */
export function EntryPassages({ entryId, groupById, frequencyHref }: {
  entryId: string
  groupById: ReadonlyMap<string, QuestionGroupCard>
  frequencyHref: string
}) {
  const [source, setSource] = useState<'all' | 'real' | 'mock'>('all')
  const [type, setType] = useState<OtterGroupType | null>(null)
  const [data, setData] = useState<OtterPassagesResponse | null>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    fetchOtterPassages(entryId, { source, type }, controller.signal).then(result => {
      setData(result)
      setError('')
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(errorText(reason, { subject: '这个词的出处' }))
    })
    return () => controller.abort()
  }, [entryId, source, type, attempt])

  if (error) {
    return <Notice kind="error" action={{ label: '重试', onClick: () => { setError(''); setAttempt(n => n + 1) } }}>{error}</Notice>
  }
  if (data === undefined) {
    return <SkeletonGate pending label="正在找含这个词的篇章" skeleton={<><Skeleton height={12} /><Skeleton width="72%" height={12} /></>} />
  }
  if (!data || (data.total === 0 && source === 'all' && !type)) return null

  const { counts, facets } = data
  const recent = data.recentFrom ? data.years.filter(year => year >= data.recentFrom!) : []
  const types = GROUP_TYPE_ORDER.filter(key => (facets.type[key] ?? 0) > 0 || key === type)
  const shown = open ? data.items : data.items.slice(0, FIRST_PAGE)
  const typeBreakdown = GROUP_TYPE_ORDER.filter(key => (counts.byType[key] ?? 0) > 0)
    .map(key => `${GROUP_TYPE_LABELS[key]} ${counts.byType[key]}`)

  return <>
    {counts.real > 0 && <section aria-label="真题里的分量" className="otter-senses otter-weight">
      <h3>真题里的分量</h3>
      <div className="otter-weight-row">
        <p className="otter-weight-facts">
          <span><span><b>{counts.recent}</b> 次</span><small>近五年真题</small></span>
          <span><span><b>{counts.papers}</b> / {data.realPapers} 卷</span><small>真题卷里出现过</small></span>
          {counts.mock > 0 && <span><span><b>{counts.mock}</b> 次</span><small>模拟题</small></span>}
        </p>
        <FrequencyBars size="md" years={data.years} values={counts.byYear} label="真题逐年次数" />
        <span className="otter-weight-years" aria-hidden="true">{data.years[0]}–{data.years.at(-1)}</span>
      </div>
      {typeBreakdown.length > 0 && <p className="otter-weight-types">真题题型：{typeBreakdown.join(' · ')}</p>}
      {recent.length > 0 && <ButtonLink size="sm" href={frequencyHref} className="otter-weight-board">看真题词频看板</ButtonLink>}
    </section>}

    <section aria-label="含这个词的篇章" className="otter-senses otter-passages">
      <h3>含这个词的篇章 <span className="otter-passages-count">{data.total}</span></h3>
      <div className="otter-passages-filters" role="group" aria-label="来源">
        {(['all', 'real', 'mock'] as const).map(key => {
          const count = key === 'all' ? facets.source.real + facets.source.mock : facets.source[key]
          if (key !== 'all' && !count && source !== key) return null
          return <ChipToggle key={key} pressed={source === key} onClick={() => { setSource(key); setOpen(false) }}>
            {{ all: '全部', real: '真题', mock: '模拟' }[key]} {count}
          </ChipToggle>
        })}
      </div>
      {types.length > 1 && <div className="otter-passages-filters" role="group" aria-label="题型">
        <ChipToggle pressed={type === null} onClick={() => { setType(null); setOpen(false) }}>全部题型</ChipToggle>
        {types.map(key => <ChipToggle key={key} pressed={type === key}
          onClick={() => { setType(type === key ? null : key); setOpen(false) }}>
          {GROUP_TYPE_LABELS[key]} {facets.type[key] ?? 0}
        </ChipToggle>)}
      </div>}
      {data.items.length === 0 ? <p className="otter-passages-empty">这个筛选下没有篇章</p> : <RowList className="otter-passages-list" board={false}>
        {shown.map(item => {
          const card = groupById.get(item.groupId)
          const title = [item.paperLabel, item.sectionLabel].filter(Boolean).join(' · ')
          return <Row key={item.groupId} padding="paper" className="otter-passage-row" action={{
            kind: 'link', label: `${title}，打开整卷并定位到这篇`, href: passageHref(item),
          }}>
            <div className="otter-passage-body">
              <p className="otter-passage-title">
                <span>{title}</span>
                {card?.passageTitle && /\s|[^\x00-\x7f]/.test(card.passageTitle) && <span className="otter-passage-topic">{card.passageTitle}</span>}
              </p>
              {item.example && <Snippet text={item.example.text} ranges={item.example.highlightRanges} headword={data.headword} />}
            </div>
            <div className="otter-passage-side">
              {item.hits > 1 && <span className="otter-passage-hits">{item.hits} 处</span>}
              {card && <DraftAddButton target={card} compact size="sm" />}
            </div>
          </Row>
        })}
      </RowList>}
      {data.items.length > FIRST_PAGE && <Button size="sm" aria-expanded={open}
        icon={<DisclosureIcon size={12} expanded={open} />} onClick={() => setOpen(!open)}>
        {open ? '收起' : `更多篇章 ${data.items.length - FIRST_PAGE}`}
      </Button>}
    </section>
  </>
}
