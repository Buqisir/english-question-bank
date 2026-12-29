import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ChevronDown } from '../../icons'
import { Button } from '../../shared-ui/Button'
import { EmptyState } from '../../shared-ui/EmptyState'
import { armFlip } from '../../shared-ui/flip.ts'
import { Fold } from '../../shared-ui/Fold'
import { FoldSection } from '../../shared-ui/FoldSection'
import { InfoButton } from '../../shared-ui/InfoButton'
import { PeerDots } from '../../shared-ui/PeerDots'
import { RangeStrip, RangeStripLegend } from '../../shared-ui/RangeStrip'
import { SegmentBar, SegmentBarLegend } from '../../shared-ui/SegmentBar'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import { Surface } from '../../shared-ui/Surface'
import { fetchPaperVocabReport, type PaperVocabReport, type VocabCompareItem, type VocabMetric, type VocabReportPassage } from '../../services/paperDictionary'
import { errorText } from '../shared/errorCopy.ts'
import { offWordsAmongPeers } from '../shared/offWords.ts'
import { OffWordsInfo } from '../shared/OffWordsInfo.tsx'
import { baseRelation } from '../paper-browse/selection/vocabMarks.ts'
import './paperVocabReport.css'
import { METRICS, legendSegments, metricValue, outOfRange, outText, passageLabel, reportSections, segmentsOf, yearsText, type OutItem, type ReportItem, type ReportSection } from './vocabReportModel'

/**
 * 词汇报告（BUB-634，版式 Owner 2026-12-23 定）。次序：结论 → 整卷几个大数字 → 每篇一行 → 点开看这一篇的词，点词跳回原句。
 * 只摆事实：同一题位的真题从多少到多少，这一份在哪里；不打总分，不说规不规范。界线、分档、参照哪几份卷都由接口给。
 * 打印出来是另排的一张 A4（ReportPrintSheet），屏幕上看不见。
 */

const ROW_METRICS: VocabMetric[] = ['words', 'choices', 'sentence']
/** 出界的超过这么多条，手机上略微出界的先收起。 */
const FOLD_SLIGHT_AFTER = 6
const DERIVED_SHOWN = 10
/** 明显出界的超过这么多条：两组上下放，每组自己分两栏。 */
const LONG_LIST = 8
const isNarrow = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches

/** 一篇的超纲词：几个，多于多少真题。 */
function OffWords({ value, item, unit }: { value: number; item?: VocabCompareItem; unit: boolean }) {
  const among = offWordsAmongPeers(item)
  return <span className="paper-report-off-cell"><b>{value}</b>{unit && <small>个</small>}{among && <span className="paper-report-small">{among}</span>}</span>
}

function Metric({ metric, passage, item, unit = true, size, label }: { metric: VocabMetric; passage: Pick<VocabReportPassage, 'status' | 'stat'>; item?: VocabCompareItem; unit?: boolean; size?: 'lg'; label?: string }) {
  const value = metricValue(passage, metric)
  const view = METRICS[metric]
  if (value === null) return <span className="paper-report-none">{metric === 'derived' || metric === 'offWords' ? '词还没核完' : <><span aria-hidden="true">—</span><span className="visually-hidden">{view.label}：没有</span></>}</span>
  if (metric === 'offWords') return <OffWords value={value} item={item} unit={unit} />
  return <RangeStrip label={label ?? view.label} value={value} digits={view.digits} unit={view.unit} hideUnit={!unit && view.unit !== '%'} gapUnit={view.gapUnit ?? view.unit} range={item} place={item} size={size} />
}

/** 正文词数远少于真题：多半是表格、海报没录进来，数照给，不比。 */
function TextGap({ report: { compare }, passage }: { report: PaperVocabReport; passage: VocabReportPassage }) {
  return compare?.incomplete.includes(passage.family) ? <span className="paper-report-small">正文没录全，先不比</span> : null
}

/** 打印那张 A4 放不下时可以省的三组，先省熟词生义，再省超纲词，最后省略微出界；明显出界和每篇的数不省。 */
const DROP_ORDER = ['slight', 'off', 'senses'] as const
/** 超纲词再多，熟词生义也先留这么多条（三栏两行）。 */
const SENSES_FIRST = 6
type DropGroup = (typeof DROP_ORDER)[number]
const DropNote = ({ group, children }: { group: DropGroup; children: ReactNode }) => <p className="paper-report-small" data-drop-note={group}>{children}</p>

function OutList({ title, items, drop }: { title?: string; items: OutItem[]; drop?: DropGroup }) {
  return (
    <div>
      {title && <h3>{title}<span>{items.length}</span></h3>}
      <ul>{items.map(out => <li key={out.key} data-drop={drop}>
        <i className="eqb-range-mark" data-side={out.item.side} data-clear={out.item.clear ? '' : undefined} aria-hidden="true" />
        <span><b>{out.place}</b> {outText(out)}</span>
      </li>)}</ul>
    </div>
  )
}

function Conclusion({ report, foldable = false, slightLeft = 0 }: { report: PaperVocabReport; foldable?: boolean; /** 打印时没放下的略微出界几项。 */ slightLeft?: number }) {
  const { compare } = report
  const { clear, slight } = useMemo(() => outOfRange(report), [report])
  const [narrow] = useState(isNarrow)
  if (!compare) return <p className="paper-report-edge">还没有同类的真题可以比，只列出这一份的数。</p>
  const { peers, basis } = compare
  return <>
    <p className="paper-report-lead"><b>{compare.total}</b> 项里 <b>{compare.inside}</b> 项在真题区间内</p>
    {peers && <p className="paper-report-peers">真题互相比，通常 {compare.total} 项里 {peers.low === peers.high ? peers.low : `${peers.low}–${peers.high}`} 项在区间内，最少的一份 {peers.least} 项</p>}
    {clear.length + slight.length > 0 && <div className="paper-report-outs" data-long={clear.length > LONG_LIST ? '' : undefined}>
      {clear.length > 0 && <OutList title="明显出界" items={clear} />}
      {slight.length > 0 && (foldable && narrow && clear.length + slight.length > FOLD_SLIGHT_AFTER
        ? <FoldSection summaryClassName="paper-report-fold" summary={open => <>略微出界 {slight.length} 项<ChevronDown size={16} aria-hidden="true" data-open={open ? '' : undefined} /></>}><OutList items={slight} /></FoldSection>
        : <div><OutList title="略微出界" items={slight} drop="slight" />{!foldable && <DropNote group="slight">还有 {slightLeft} 项见网页</DropNote>}</div>)}
    </div>}
    {compare.incomplete.length > 0 && <p className="paper-report-edge">正文没录全：{compare.incomplete.map(passageLabel).join('、')}。整卷的数只列出来，不和真题比。</p>}
    <p className="paper-report-edge">只说篇幅和用词，不说设问和答案质量。真题区间：{yearsText(basis)}{basis.self ? '其余' : ''} {basis.papers} 份真题在同一题位的最低到最高。</p>
  </>
}

/** 整卷的超纲词单占一行：超纲词特别多的模拟卷，一打开就看得见（Owner 2026-12-28）。 */
function OffBand({ report: { compare, paper } }: { report: PaperVocabReport }) {
  const item = compare?.paper.offWords
  const among = offWordsAmongPeers(item)
  return (
    <div className="paper-report-off">
      <div>
        <h3>整卷超纲词<OffWordsInfo whole basis={compare && item ? { ...compare.basis, papers: item.papers } : null} /></h3>
        {paper.status === 'ready'
          ? <p><b>{paper.stat.offWords}</b> 个{among && <>，<strong>{among}</strong></>}</p>
          : <p className="paper-report-none">词还没核完</p>}
      </div>
      {item?.values && <PeerDots value={item.value} values={item.values} place={item} caption={`${item.papers} 份真题，一份一点`} mark={`这份卷 ${item.value} 个`} />}
    </div>
  )
}

function Tiles({ report, print = false }: { report: PaperVocabReport; print?: boolean }) {
  const { compare, paper } = report
  const load = paper.stat.readingLoad
  return <>
    {!print && <OffBand report={report} />}
    <dl className="paper-report-tiles">
      {/* 纸上地方紧：不画点，和别的大数字排一排，省下的给超纲词的词表。 */}
      {print && <div><dt>整卷超纲词</dt><dd>{paper.status === 'ready' ? <><span className="paper-report-number">{paper.stat.offWords}<small>个</small></span><span className="paper-report-small">{offWordsAmongPeers(compare?.paper.offWords)}</span></> : <span className="paper-report-none">词还没核完</span>}</dd></div>}
      <div><dt>四篇阅读总词数</dt><dd>{load ? <RangeStrip size="lg" label="四篇阅读总词数" value={load} unit="词" range={compare?.paper.load} place={compare?.paper.load} /> : <span className="paper-report-none">{compare?.incomplete.some(family => family.startsWith('reading-')) ? '有阅读正文没录全' : '没有四篇阅读'}</span>}</dd></div>
      {([['sentence', '整卷平均句长'], ['derived', '派生合成占比']] as const).map(([metric, label]) => (
        <div key={metric}><dt>{label}</dt><dd><Metric size="lg" metric={metric} label={label} passage={paper} item={compare?.paper[metric]} /></dd></div>
      ))}
      <div><dt>熟词生义</dt><dd>{paper.status === 'ready'
        ? compare?.senses === undefined && paper.stat.pendingSenses > 0
          ? <span className="paper-report-none">已找到 {paper.stat.unfamiliar} 处，还有 {paper.stat.pendingSenses} 处的意思没核{compare && '，先不比'}</span>
          : <><span className="paper-report-number">{paper.stat.unfamiliar}<small>处</small></span>{compare?.senses !== undefined && <span className="paper-report-small">真题平均 {compare.senses} 处</span>}</>
        : <span className="paper-report-none">词还没核完</span>}</dd></div>
    </dl>
  </>
}

function Composition({ passage }: { passage: VocabReportPassage }) {
  if (passage.status !== 'ready') return <div className="paper-report-mix"><SegmentBar label="词汇构成" segments={[]} /><span className="paper-report-small">还有 {passage.stat.pendingWords} 个词没核，先不出占比</span></div>
  const { stat: { pct: { senior, derived }, offWords } } = passage
  return (
    <div className="paper-report-mix">
      <SegmentBar label="词汇构成" segments={segmentsOf(passage.stat)} />
      <span className="paper-report-small paper-report-shares" aria-hidden="true"><span>高中 {senior.toFixed(1)}%</span><span>派生 {derived.toFixed(1)}%</span><span data-off={offWords > 0 ? '' : undefined}>超纲 {offWords} 个</span></span>
    </div>
  )
}

function WordSource({ item }: { item: ReportItem }) {
  if (!item.base) return null
  return baseRelation(item.word, item.base) === 'kin'
    ? <span className="paper-report-base">和 <span lang="en">{item.base}</span> 同族</span>
    : <span className="paper-report-base"><span aria-hidden="true">← </span><span className="visually-hidden">来自 </span><span lang="en">{item.base}</span></span>
}

function WordSection({ section }: { section: ReportSection }) {
  const [all, setAll] = useState(false)
  const items = section.key === 'derived' && !all && section.items.length > DERIVED_SHOWN + 2 ? section.items.slice(0, DERIVED_SHOWN) : section.items
  return (
    <section className="paper-report-section">
      <h3>{section.label}<span>{section.count}</span></h3>
      {section.key === 'senses'
        ? <ul className="paper-report-senses">{items.map(item => <li key={item.key}>
            <a href={item.href} lang="en">{item.word}</a>
            <span>{item.here}</span>
            {item.taught && <small>{item.taught}</small>}
            {item.quote && <q lang="en">{item.quote[0]}<mark>{item.word}</mark>{item.quote[1]}</q>}
          </li>)}</ul>
        : <ul className="paper-report-words" data-kind={section.key}>
            {items.map(item => <li key={item.key}><a href={item.href} lang="en">{item.word}</a>{item.more.map(form => <Fragment key={form.word}><i aria-hidden="true">/</i><a href={form.href} lang="en">{form.word}</a></Fragment>)}<WordSource item={item} /></li>)}
            {items.length < section.items.length && <li><Button tone="subtle" size="sm" onClick={() => setAll(true)}>还有 {section.items.length - items.length} 个</Button></li>}
          </ul>}
    </section>
  )
}

/** 每道题四个选项各几个词：单个特别长的选项在这里看得见。真题区间是整篇的平均，单道题不拿去比（真题里也常有一道题高出一截）。 */
function QuestionChoices({ passage }: { passage: VocabReportPassage }) {
  if (!passage.questions?.length) return null
  return (
    <section className="paper-report-section">
      <h3>每道题的选项词数</h3>
      <ul className="paper-report-questions">{passage.questions.map(({ number, lengths }, at) => {
        const average = lengths.reduce((sum, length) => sum + length, 0) / lengths.length
        return <li key={number ?? at}>
          <b>{number ? `第 ${number} 题` : `第 ${at + 1} 小题`}</b>
          <span className="paper-report-columns" aria-hidden="true">{lengths.map((length, option) => <span key={option}>
            <i style={{ height: Math.min(54, length * 3) }} />{'ABCDEFG'[option]}<small>{length}</small>
          </span>)}</span>
          <span className="visually-hidden">选项各 {lengths.join('、')} 词</span>
          <span className="paper-report-small">平均 {average.toFixed(1)}</span>
        </li>
      })}</ul>
    </section>
  )
}

function PassageDetail({ passage, report, version }: { passage: VocabReportPassage; report: PaperVocabReport; version: string | null }) {
  const compared = report.compare?.slots[passage.family]
  const sections = useMemo(() => reportSections({ paperId: report.paperId, version }, [passage]), [passage, report.paperId, version])
  return (
    <div className="paper-report-detail">
      <dl className="paper-report-metrics">
        <div><dt>FK（参考）</dt><dd className="paper-report-fk">{passage.stat.fk?.toFixed(1) ?? '—'}</dd></div>
        {(['derived', 'offWords'] as const).map(metric => <div key={metric}><dt>{METRICS[metric].label}</dt><dd><Metric metric={metric} passage={passage} item={compared?.[metric]} /></dd></div>)}
      </dl>
      {sections.map(section => <WordSection key={section.key} section={section} />)}
      {passage.stat.pendingSenses > 0 && <p className="paper-report-small">熟词生义还有 {passage.stat.pendingSenses} 处的意思没核</p>}
      <QuestionChoices passage={passage} />
    </div>
  )
}

function PassageRow({ passage, report, version, open, onToggle }: { passage: VocabReportPassage; report: PaperVocabReport; version: string | null; open: boolean; onToggle: () => void }) {
  const rowRef = useRef<HTMLLIElement>(null)
  const id = useId()
  const compared = report.compare?.slots[passage.family]
  const toggle = (event: MouseEvent) => {
    if (rowRef.current) armFlip({ origins: [rowRef.current], instant: event.detail === 0, exit: open })
    onToggle()
  }
  return (
    <li ref={rowRef} className="paper-report-passage" data-family={passage.family}>
      <div className="paper-report-row">
        <button type="button" className="paper-report-toggle" aria-expanded={open} aria-controls={id} onClick={toggle}>
          {passageLabel(passage.family)}<ChevronDown size={16} aria-hidden="true" data-open={open ? '' : undefined} />
        </button>
        <Composition passage={passage} />
        {ROW_METRICS.map(metric => <div key={metric} className="paper-report-cell">
          <span className="paper-report-cell-label" aria-hidden="true">{METRICS[metric].label}</span>
          <Metric metric={metric} passage={passage} item={compared?.[metric]} unit={false} />
          {metric === 'words' && <TextGap report={report} passage={passage} />}
        </div>)}
      </div>
      <Fold open={open} id={id}><PassageDetail passage={passage} report={report} version={version} /></Fold>
    </li>
  )
}

const shortPlace = (place: string) => place.replace(/^阅读 |填空$|^读后/gu, '')
const today = () => new Date().toLocaleDateString('sv')

/**
 * 打印的那一张 A4：表头、结论、大数字、每篇一行（多两列占比和 FK）、超纲词、熟词生义。
 * 平时按 A4 的宽在屏幕外排好、量好：放不下时照 DROP_ORDER 从尾巴省，写「还有 N 处见网页」，不缩字。
 */
function ReportPrintSheet({ title, report, passages }: { title: string; report: PaperVocabReport; passages: VocabReportPassage[] }) {
  const sheetRef = useRef<HTMLDivElement>(null)
  const sections = useMemo(() => reportSections({ paperId: report.paperId, version: null }, passages), [passages, report.paperId])
  const off = sections.find(section => section.key === 'off')
  const senses = sections.find(section => section.key === 'senses')
  // 每组放下了几条；量之前按全放下算。
  const [kept, setKept] = useState<Record<DropGroup, number>>({ slight: Infinity, off: Infinity, senses: Infinity })
  useLayoutEffect(() => {
    let live = true
    const measure = () => {
      const sheet = sheetRef.current
      if (!live || !sheet) return
      const groups = DROP_ORDER.map(group => ({ group, items: [...sheet.querySelectorAll<HTMLElement>(`[data-drop="${group}"]`)], note: sheet.querySelector<HTMLElement>(`[data-drop-note="${group}"]`) }))
      const total = groups.reduce((sum, { items }) => sum + items.length, 0)
      const share = (count: number) => {
        let left = count
        const take = (most: number) => {
          const taken = Math.min(left, Math.max(0, most))
          left -= taken
          return taken
        }
        const [slight, offWords, senses] = groups.map(({ items }) => items.length)
        const slightKept = take(slight)
        const first = take(Math.min(senses, SENSES_FIRST))
        const offKept = take(offWords)
        return [slightKept, offKept, first + take(senses - first)]
      }
      const fits = (count: number) => {
        share(count).forEach((take, at) => {
          const { items, note } = groups[at]
          items.forEach((item, index) => { item.hidden = index >= take })
          if (note) note.hidden = take >= items.length
        })
        return sheet.scrollHeight <= sheet.clientHeight
      }
      sheet.removeAttribute('data-spill')
      let low = 0
      let high = total
      while (low < high) {
        const middle = Math.ceil((low + high) / 2)
        if (fits(middle)) low = middle
        else high = middle - 1
      }
      // 三组全省了还放不下（明显出界特别多）：让它印到第二张，不裁掉。
      sheet.toggleAttribute('data-spill', !fits(low))
      const [slight, offWords, senseItems] = share(low)
      setKept({ slight, off: offWords, senses: senseItems })
    }
    measure()
    void document.fonts?.ready.then(measure)
    return () => { live = false }
  }, [report, title])
  const slightTotal = useMemo(() => outOfRange(report).slight.length, [report])
  const { compare } = report
  return (
    <div className="paper-report-print" aria-hidden="true" inert>
      <div className="paper-report-sheet" ref={sheetRef}>
        <header><strong>{title}</strong><span>词汇报告</span><span>獭石 · {today()}{compare && ` · 真题依据 ${yearsText(compare.basis)}`}</span></header>
        <Conclusion report={report} slightLeft={Math.max(0, slightTotal - kept.slight)} />
        <Tiles report={report} print />
        <table>
          <thead><tr><th>篇</th><th>词汇构成</th>{([...ROW_METRICS, 'derived', 'offWords'] as VocabMetric[]).map(metric => <th key={metric}>{METRICS[metric].label}</th>)}</tr></thead>
          <tbody>{passages.map(passage => <tr key={passage.groupId}>
            <th>{passageLabel(passage.family)}</th>
            <td><SegmentBar label="词汇构成" segments={passage.status === 'ready' ? segmentsOf(passage.stat) : []} /></td>
            {([...ROW_METRICS, 'derived', 'offWords'] as VocabMetric[]).map(metric => <td key={metric}>
              <Metric metric={metric} passage={passage} unit={false} item={compare?.slots[passage.family]?.[metric]} />
              {metric === 'words' && <TextGap report={report} passage={passage} />}
              {metric === 'sentence' && passage.stat.fk !== null && <span className="paper-report-print-fk">FK {passage.stat.fk.toFixed(1)}</span>}
            </td>)}
          </tr>)}</tbody>
        </table>
        <div className="paper-report-legends"><SegmentBarLegend segments={legendSegments(false)} /><RangeStripLegend /></div>
        {off && <><h3>超纲词<span>{off.count}</span></h3><p className="paper-report-print-off">{off.items.map(item => <span key={item.key} data-drop="off"><b lang="en">{[item.word, ...item.more.map(form => form.word)].join(' / ')}</b> {item.places.map(shortPlace).join('、')}</span>)}</p>
          <DropNote group="off">还有 {Math.max(0, off.items.length - kept.off)} 个见网页</DropNote></>}
        {senses && <><h3>熟词生义<span>{senses.count} 处</span></h3>
          <ul className="paper-report-print-senses">{senses.items.map(item => <li key={item.key} data-drop="senses"><b lang="en">{item.word}</b> {item.here} <span>{item.places.map(shortPlace).join('、')}</span></li>)}</ul>
          <DropNote group="senses">还有 {senses.items.slice(kept.senses).reduce((sum, item) => sum + item.spots, 0)} 处见网页</DropNote></>}
      </div>
    </div>
  )
}

export function PaperVocabReportView({ paperId, version, title, scopeKnown, onReady, onTitle }: { paperId: string; version: string | null; title: string; scopeKnown: boolean; onReady?: (ready: boolean) => void; onTitle?: (paper: { paperId: string; title: string }) => void }) {
  const [attempt, setAttempt] = useState(0)
  const requestKey = `${paperId}|${version ?? ''}|${attempt}`
  const [result, setResult] = useState<{ key: string; data?: PaperVocabReport | null; error?: string }>({ key: '' })
  // 点开的是哪一篇写进地址：从卷面「⋯ 本篇词汇」直接到这一篇，跳回卷子再返回也还开着。
  const [opened, setOpened] = useState(() => new URLSearchParams(window.location.search).get('passage'))
  const listRef = useRef<HTMLOListElement>(null)
  const arrived = useRef(opened)
  useEffect(() => {
    const controller = new AbortController()
    fetchPaperVocabReport(paperId, version, controller.signal)
      .then(data => setResult({ key: requestKey, data }))
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, error: errorText(reason, { subject: '词汇报告' }) })
      })
    return () => controller.abort()
  }, [paperId, version, requestKey])
  const current = result.key === requestKey ? result : null
  const report = current?.data
  const passages = useMemo(() => report?.passages.filter(passage => passage.status !== 'none') ?? [], [report])
  const ready = passages.length > 0
  useEffect(() => {
    onReady?.(ready)
    return () => onReady?.(false)
  }, [onReady, ready])
  // 报告先到时，页头和打印那张先用报告带来的卷名。
  useEffect(() => {
    if (report?.shortTitle) onTitle?.({ paperId, title: report.shortTitle })
  }, [onTitle, paperId, report])
  useEffect(() => {
    if (!ready || !arrived.current) return
    listRef.current?.querySelector(`[data-family="${CSS.escape(arrived.current)}"]`)?.scrollIntoView({ block: 'start' })
    arrived.current = null
  }, [ready])

  if (current?.error) return <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: () => setAttempt(n => n + 1) }}>{`${current.error}。`}</EmptyState>
  // 没有报告时，等词表那边说清这份卷收不收，再说「稍后再来看」。
  if (!current || (!ready && !scopeKnown)) return <SkeletonGate pending label="正在整理词汇报告" skeleton={<><Skeleton height={180} /><Skeleton height={120} /><Skeleton height={320} /></>} />
  if (!report || !ready) return <EmptyState>这份卷还没核过词汇，稍后再来看</EmptyState>

  const toggle = (family: string) => {
    const next = opened === family ? null : family
    const url = new URL(window.location.href)
    if (next) url.searchParams.set('passage', next)
    else url.searchParams.delete('passage')
    window.history.replaceState(window.history.state, '', url)
    setOpened(next)
  }
  const waiting = passages.some(passage => passage.status === 'ready' && passage.stat.pct.pending > 0)
  return <>
    <div className="paper-report">
      <Surface padding="md" className="paper-report-conclusion"><Conclusion report={report} foldable /></Surface>
      <Surface><Tiles report={report} /></Surface>
      <div className="paper-report-legends">
        <div><span className="paper-report-legend-name"><b>词汇构成</b>
          <InfoButton question="这些数怎么算？" topic="词汇报告的算法">
            初中词按 2022 义教课标，高中词按课标 3000 和 3100，由它们加词缀或拼合成的算派生合成；两版都没有、文中也没解释的算超纲；色条按出现次数算占比，超纲词另数个数。人名、网址、缩写不进占比，但算进词数；四篇阅读总词数含题干和选项。FK 按句长和音节估算，约等于英语母语学生几年级能读，只供参考。
          </InfoButton></span>
          <SegmentBarLegend segments={legendSegments(waiting)} /></div>
        {report.compare && <div><b>真题区间</b><RangeStripLegend /></div>}
      </div>
      <Surface>
        <div className="paper-report-row paper-report-headings" aria-hidden="true"><span>篇</span><span>词汇构成</span>{ROW_METRICS.map(metric => <span key={metric}>{METRICS[metric].label}</span>)}</div>
        <ol className="paper-report-passages" ref={listRef}>{passages.map(passage => <PassageRow key={passage.groupId} passage={passage} report={report} version={version}
          open={opened === passage.family} onToggle={() => toggle(passage.family)} />)}</ol>
      </Surface>
    </div>
    <ReportPrintSheet title={title} report={report} passages={passages} />
  </>
}
