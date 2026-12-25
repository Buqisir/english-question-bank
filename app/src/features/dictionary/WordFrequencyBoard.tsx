import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from '../../icons'
import { Button } from '../../shared-ui/Button'
import { ChipToggle } from '../../shared-ui/Chip'
import { EmptyState } from '../../shared-ui/EmptyState'
import { FrequencyBars } from '../../shared-ui/FrequencyBars'
import { Menu } from '../../shared-ui/Menu'
import { Notice } from '../../shared-ui/Notice'
import { Row, RowChevron, RowList } from '../../shared-ui/Row'
import { SearchField } from '../../shared-ui/SearchField'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import {
  fetchOtterFrequency,
  type OtterFrequencyItem,
  type OtterFrequencyPage,
  type OtterFrequencySort,
  type OtterGroupType,
  type OtterLevelFilter,
} from '../../services/paperDictionary'
import { errorText } from '../shared/errorCopy'
import { GROUP_TYPE_LABELS, GROUP_TYPE_ORDER, LEVEL_FILTERS, LEVEL_LABELS, wordHref } from './otterLabels'
import { ScrollRow } from '../../shared-ui/ScrollRow.tsx'
import './wordFrequency.css'

const PAGE = 50

// 默认按「出现过的真题卷数」排：按次数排会把只在一篇文章里反复出现的话题词（volunteer、AI）顶到最前
// （规划线程验收，2026-12-10；前 50 对比见线程）。
// 模拟次数没按文章去重，换底座前不给按它排（规划线程 2026-12-10）。
const SORT_LABELS: Record<Exclude<OtterFrequencySort, 'alpha' | 'mock'>, string> = {
  papers: '出现的真题卷数',
  real: '真题次数',
  recent: '近五年真题次数',
}

type BoardQuery = { sort: OtterFrequencySort; level: OtterLevelFilter; type: OtterGroupType | null; q: string }

function readQuery(): BoardQuery {
  const params = new URLSearchParams(window.location.search)
  const sort = params.get('sort') as OtterFrequencySort | null
  const level = params.get('level') as OtterLevelFilter | null
  const type = params.get('type') as OtterGroupType | null
  return {
    sort: sort && sort in SORT_LABELS ? sort : 'papers',
    level: level && LEVEL_FILTERS.some(item => item.key === level) ? level : 'senior',
    type: type && GROUP_TYPE_ORDER.includes(type) ? type : null,
    q: params.get('q') ?? '',
  }
}

function writeQuery(query: BoardQuery) {
  const url = new URL(window.location.href)
  for (const [key, value, fallback] of [['sort', query.sort, 'papers'], ['level', query.level, 'senior'],
    ['type', query.type, null], ['q', query.q.trim(), '']] as const) {
    if (value && value !== fallback) url.searchParams.set(key, value)
    else url.searchParams.delete(key)
  }
  window.history.replaceState(window.history.state, '', url)
}

/**
 * 真题词频看板（獭獭词典第一档，2026-12-10）。
 *
 * 一行一个词：名次、词、近五年真题次数（大字）、逐年频次条、出现的真题卷数、模拟题次数。点行进词条页。
 * 借鉴（调研见线程回复）：Voyant Tools「Corpus Terms」每行一条走势小图；Datasette 的分面和可排序列、筛选写进地址；
 * Lute v3 的词表按状态筛。默认只看高中词（必修 + 选择性必修），初中词和短语各是一个开关：
 * 不然排在前面的全是 the、make、help，老师备课用不上（Owner 要「有意义的」词表，2026-12-10）。
 */
export function WordFrequencyBoard({ onOpenWord }: { onOpenWord: (entryId: string) => void }) {
  const [query, setQuery] = useState<BoardQuery>(readQuery)
  const [draft, setDraft] = useState(query.q)
  const [page, setPage] = useState<OtterFrequencyPage | null>(null)
  const [items, setItems] = useState<OtterFrequencyItem[]>([])
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const requestKey = JSON.stringify([query, attempt])
  const [settledKey, setSettledKey] = useState<string | null>(null)
  const loading = settledKey !== requestKey
  const more = useRef<AbortController>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    writeQuery(query)
    const controller = new AbortController()
    more.current?.abort()
    more.current = null
    fetchOtterFrequency({ ...query, limit: PAGE }, controller.signal).then(result => {
      setPage(result)
      setItems(result.items)
      setError('')
      setSettledKey(requestKey)
    }).catch((reason: unknown) => {
      if (controller.signal.aborted) return
      setError(errorText(reason, { subject: '真题词频' }))
      setSettledKey(requestKey)
    })
    return () => controller.abort()
  }, [query, requestKey])

  // 搜词边打边筛：停 250ms 再请求。
  useEffect(() => {
    if (draft === query.q) return
    const timer = window.setTimeout(() => setQuery(current => ({ ...current, q: draft })), 250)
    return () => window.clearTimeout(timer)
  }, [draft, query.q])

  // 「再看」一次只发一个；筛选一换，新查询先取消它，旧结果不会接到新列表后面。
  // 只认这一组筛选下发出的「再看」：筛选一换，忙的样子自然消失。
  const [moreKey, setMoreKey] = useState<string | null>(null)
  const moreBusy = moreKey === requestKey
  function loadMore() {
    if (!page || more.current) return
    const controller = new AbortController()
    more.current = controller
    setMoreKey(requestKey)
    fetchOtterFrequency({ ...query, offset: items.length, limit: PAGE }, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        setItems(current => {
          const seen = new Set(current.map(item => item.entryId))
          return [...current, ...result.items.filter(item => !seen.has(item.entryId))]
        })
      })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(errorText(reason, { subject: '真题词频' })) })
      .finally(() => {
        if (more.current !== controller) return
        more.current = null
        setMoreKey(null)
      })
  }

  const update = (patch: Partial<BoardQuery>) => setQuery(current => ({ ...current, ...patch }))
  const years = page?.years ?? []
  const max = Math.max(1, ...items.flatMap(item => years.map(year => item.counts.byYear[year] ?? 0)))
  const levelChoices = LEVEL_FILTERS.filter(item => item.key === query.level
    || item.levels.some(level => (page?.levels[level] ?? 0) > 0))
  const sortKey = query.sort === 'alpha' || query.sort === 'mock' ? 'papers' : query.sort
  const searching = query.q.trim() !== ''

  // 读生产词典索引以后（2026-12 规划定）：索引在更新时整页先不出数；学生只看得到已公开的卷，
  // 一份可见真题都没有时不摆一排 0 和「0/37」，只说出处还在整理。员工照常看。
  const updating = Boolean(page?.pending || page?.updating)
  if (page && !error && (updating || page.realPapers === 0)) {
    return (
      <div className="word-frequency">
        <header className="word-frequency-head"><h1>真题词频</h1></header>
        {updating
          ? <EmptyState action={{ label: '刷新', onClick: () => setAttempt(n => n + 1) }}>更新中，稍后刷新</EmptyState>
          : <EmptyState>真题出处整理中</EmptyState>}
      </div>
    )
  }

  return (
    <div className="word-frequency">
      <header className="word-frequency-head">
        <h1>真题词频</h1>
        {page && <p>{page.realPapers} 份高考真题{years.length ? ` · ${years[0]}–${years.at(-1)}` : ''}</p>}
      </header>

      <div className="word-frequency-controls">
        <SearchField tier="compact" label="在词频看板里找词" placeholder="找一个词" submitLabel="找"
          inputRef={input} value={draft} onValueChange={setDraft} maxLength={64} spellCheck={false}
          submitDisabled={!draft.trim()}
          onClear={() => { setDraft(''); update({ q: '' }); input.current?.focus() }}
          onSubmit={event => { event.preventDefault(); update({ q: draft }) }} />
        <ScrollRow className="word-frequency-filters" role="group" aria-label="词的范围">
          {levelChoices.map(item => (
            <ChipToggle key={item.key} pressed={query.level === item.key} disabled={searching}
              onClick={() => update({ level: item.key })}>{item.label}</ChipToggle>
          ))}
        </ScrollRow>
        <ScrollRow className="word-frequency-filters" role="group" aria-label="题型">
          <ChipToggle pressed={query.type === null} onClick={() => update({ type: null })}>全部题型</ChipToggle>
          {GROUP_TYPE_ORDER.filter(key => key !== 'errorCorrection').map(key => (
            <ChipToggle key={key} pressed={query.type === key} onClick={() => update({ type: query.type === key ? null : key })}>
              {GROUP_TYPE_LABELS[key]}
            </ChipToggle>
          ))}
        </ScrollRow>
      </div>

      <div className="word-frequency-bar">
        <span className="word-frequency-total" role="status">
          {page ? `${page.total} 个${searching ? '匹配的' : ''}${query.level === 'phrase' && !searching ? '短语' : '词'}` : ''}
        </span>
        <Menu label="排序" align="end" focusChecked
          renderTrigger={trigger => <Button {...trigger} size="sm" tone="quiet" className="word-frequency-sort">
            按{query.type ? `${GROUP_TYPE_LABELS[query.type]}里的次数` : SORT_LABELS[sortKey]} <ChevronDown size={12} aria-hidden="true" />
          </Button>}
          items={(Object.keys(SORT_LABELS) as (keyof typeof SORT_LABELS)[]).map(key => ({
            key, label: SORT_LABELS[key], checked: sortKey === key, onSelect: () => update({ sort: key }),
          }))} />
      </div>

      {error && <Notice kind="error" action={{ label: '重试', onClick: () => { setError(''); setAttempt(n => n + 1) } }}>{error}</Notice>}
      {loading && !page && <SkeletonGate pending label="正在算真题词频"
        skeleton={<>{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={16} />)}</>} />}

      {page && items.length === 0 && !loading && <Notice kind="info">{searching ? '看板里没有这个词' : '这个范围里还没有真题词'}</Notice>}

      {items.length > 0 && <RowList className="word-frequency-list" data-loading={loading ? '' : undefined}>
        <li className="word-frequency-columns" aria-hidden="true">
          <span>#</span><span>词</span><span>{query.type ? GROUP_TYPE_LABELS[query.type] : '真题卷'}</span>
          <span>{years.length ? `${years[0]}–${years.at(-1)}` : ''}</span><span>真题次数</span><span>模拟</span><span />
        </li>
        {items.map(item => (
          <Row key={item.entryId} padding="dense" size="sm" className="word-frequency-row"
            action={{ kind: 'link', label: `${item.headword}，出现在 ${item.counts.papers} 份真题卷、共 ${item.counts.real} 次，打开词条`,
              href: wordHref(item.entryId), onNavigate: () => onOpenWord(item.entryId) }}>
            <span className="word-frequency-rank">{item.rank}</span>
            <span className="word-frequency-word">
              <span lang="en">{item.headword}</span>
              {(query.level === 'senior' || searching) && item.level !== 'phrase' && LEVEL_LABELS[item.level] && <small>{LEVEL_LABELS[item.level]}</small>}
            </span>
            <span className="word-frequency-recent">
              <b>{query.type ? item.counts.byType[query.type] ?? 0 : item.counts.papers}</b>
              <small>{query.type ? `${GROUP_TYPE_LABELS[query.type]}里 次` : `/ ${page?.realPapers ?? ''} 卷`}</small>
            </span>
            <FrequencyBars years={years} values={item.counts.byYear} max={max} label={`${item.headword} 真题逐年次数`} />
            <span className="word-frequency-papers">{item.counts.real}<small> 次</small></span>
            <span className="word-frequency-mock">{item.counts.mock}<small> 次</small></span>
            <RowChevron />
          </Row>
        ))}
      </RowList>}

      {page && !loading && items.length < page.total && <Button size="sm" className="word-frequency-more" onClick={loadMore} busy={moreBusy}>
        再看 {Math.min(PAGE, page.total - items.length)} 个
      </Button>}
    </div>
  )
}
