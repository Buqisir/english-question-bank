/**
 * 词条页「在卷子里」：这个词在哪些卷、哪些篇出现过（獭獭词典第 2 期）。
 *
 * 和词频线程的「含这个词的篇章」合成一节（2026-12-10 两线程与规划线程定）：界面在这里，数据接口
 * GET /entries/:id/passages 由词频线程写。一篇（题组）一行：第一处命中的对齐句、出处、本篇几处、加入草稿卷；
 * 同篇多处折在行里，展开逐句。每句点出处都回到卷子并标出那个词（focusWord.ts）。
 * 筛选一排：来源摊开，题型、意思各一个下拉，都带篇数，0 篇的不出（CQPweb 的按文本类别分布、Datasette 的分面）。
 */
import { useEffect, useState } from 'react'
import { DisclosureIcon } from '../../icons/MotionIcons'
import { Button, ButtonLink } from '../../shared-ui/Button'
import { Chip, ChipToggle } from '../../shared-ui/Chip'
import { Menu } from '../../shared-ui/Menu'
import { ChevronDown } from '../../icons'
import { DraftAddButton } from '../../shared-ui/DraftAddButton'
import { Notice } from '../../shared-ui/Notice'
import { SkeletonOver } from '../../shared-ui/Skeleton'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { SourceLine, SourceLineList } from '../../shared-ui/SourceLine'
import type { QuestionGroupCard } from '../../domain/questionBank'
import {
  fetchOtterPassages, type OtterEntry, type OtterGroupType, type OtterPassageSentence, type OtterPassagesResponse,
} from '../../services/paperDictionary'
import { errorText } from '../shared/errorCopy'
import { exampleWordSpan, passageSentenceHref } from './sourceHref'
import { GROUP_TYPE_LABELS, GROUP_TYPE_ORDER } from './otterLabels'
import { ScrollRow } from '../../shared-ui/ScrollRow.tsx'

const FIRST_PAGE = 8

function formsOf(entry: OtterEntry) {
  return [entry.headword, ...entry.variants, ...entry.forms.map(item => item.form)]
}

/** 这句里那个词的句内 code point 区间。 */
function sentenceSpan(sentence: OtterPassageSentence, forms: string[]) {
  return exampleWordSpan({ exampleId: '', text: sentence.sentenceText, highlightRanges: sentence.highlightRanges ?? undefined,
    source: { paperId: '', label: '', groupId: '', locator: {} } }, forms)
}

/** 完形的选项：句子给的是空所在的原句，选项本身写在后面。 */
function OptionWord({ sentence }: { sentence: OtterPassageSentence }) {
  return <span className="otter-occurrence-option">选项 <span lang="en">{sentence.sentenceText}</span></span>
}

type Source = 'all' | 'real' | 'mock'

/**
 * 出处还没回来时的灰块（全站过渡一期 R3「占位不变形」，BUB-499）：照真列表的几何画，并且一挂上就占好位置，
 * 只是过 300ms 门槛才看得见（和 SkeletonOver 同一个做法）。原来是两行灰条，数据回来列表一下长出约 300px，
 * 把下面的「相关短语」、词的用法顶下去。行数照词条自带的频次估：出处最多先列 FIRST_PAGE 篇，多了还有一个「更多篇章」键。
 */
function OccurrencesSkeleton({ entry }: { entry: OtterEntry }) {
  const phase = useDelayedBusy(true)
  const counts = entry.frequency?.counts
  const hits = counts ? counts.real + counts.mock : entry.counts.gaokao + entry.counts.mock
  const rows = Math.min(FIRST_PAGE, hits)
  const typeRow = counts ? Object.values(counts.byType).filter(Boolean).length > 1 : rows > 1
  const senseRow = entry.senses.filter(sense => sense.counts.gaokao + sense.counts.mock > 0).length > 1
  // 垫底的是同款控件和一句同样长短的字（SkeletonOver）：胶囊、行高、手机上的折行都和真的一样，不另抄高度。
  const chips = (labels: string[]) => <ScrollRow className="otter-occurrence-filters">
    {labels.map((label, index) => <SkeletonOver key={index} className="otter-occurrences-skeleton-chip">
      <ChipToggle pressed={false} onClick={() => {}}>{label}</ChipToggle>
    </SkeletonOver>)}
  </ScrollRow>
  return (
    <div className="eqb-skeleton-region otter-occurrences-skeleton" role="status" aria-busy="true"
      data-reserved={phase === 'waiting' ? undefined : ''}>
      <span className="visually-hidden">正在找这个词的出处</span>
      <div aria-hidden="true" className="otter-occurrences">
        {chips(['全部 00', '真题 00', '模拟 00', ...(typeRow ? ['题型'] : []), ...(senseRow ? ['意思'] : [])])}
        {rows > 0 && <div className="eqb-source-lines">
          {Array.from({ length: rows }, (_, index) => <div key={index} className="eqb-source-line" data-layout="kwic">
            <p className="eqb-source-line-text"><SkeletonOver>{SKELETON_SENTENCES[index % SKELETON_SENTENCES.length]}</SkeletonOver></p>
            <span className="eqb-source-line-source"><SkeletonOver className="otter-occurrences-skeleton-chip">
              <ButtonLink size="sm" href="#" tabIndex={-1}>2024 新高考 I 卷 · 阅读 C</ButtonLink>
            </SkeletonOver></span>
          </div>)}
        </div>}
        {hits > FIRST_PAGE && <SkeletonOver className="otter-occurrences-skeleton-chip">
          <Button size="sm">更多篇章 00</Button>
        </SkeletonOver>}
      </div>
    </div>
  )
}

// 出处灰块垫底的字：电脑上一行截断（和真出处一样），手机上折成两行左右（真出处多是一句十来个词）。
const SKELETON_SENTENCES = [
  'Here are some tips to help students improve their reading speed.',
  'There is no better way to make progress than to practise daily.',
  'Many young people believe that hard work is the key to success.',
  'The new library has already become popular with local families.',
]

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

  // 换了筛选、新结果还没回来时，旧列表置淡并标忙（不闪成灰块）。
  const filterKey = `${entry.entryId}|${source}|${type}|${senseId}`
  const [loadedKey, setLoadedKey] = useState('')
  const stale = data !== undefined && loadedKey !== filterKey

  useEffect(() => {
    const controller = new AbortController()
    fetchOtterPassages(entry.entryId, { source, type, senseId }, controller.signal).then(result => {
      setData(result)
      setLoadedKey(`${entry.entryId}|${source}|${type}|${senseId}`)
      setError('')
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(errorText(reason, { subject: '这个词的出处' }))
    })
    return () => controller.abort()
  }, [entry.entryId, source, type, senseId, attempt])

  const settling = Boolean(data && (data.updating || data.pending))
  const unseen = Boolean(data && data.total === 0 && data.realPapers === 0)
  const heading = <h3>在卷子里{data && !settling && !unseen ? <span className="otter-occurrences-count"> {data.total} 篇</span> : null}</h3>
  if (error) {
    return <section aria-label="在卷子里" className="otter-senses otter-occurrences">{heading}
      <Notice kind="error" action={{ label: '重试', onClick: () => { setError(''); setAttempt(n => n + 1) } }}>{error}</Notice>
    </section>
  }
  if (data === undefined) {
    return <section aria-label="在卷子里" className="otter-senses otter-occurrences">{heading}
      <OccurrencesSkeleton entry={entry} />
    </section>
  }
  if (!data) return null
  // 底座这个词正在更新（几十秒）：别当成没有出处。
  if (settling) {
    return <section aria-label="在卷子里" className="otter-senses otter-occurrences">{heading}
      <p className="otter-occurrences-empty">更新中，稍后刷新</p>
    </section>
  }
  if (data.total === 0 && source === 'all' && !type && !senseId) {
    // 读者一份真题卷都看不到（学生视角、真题还没公开）：说「整理中」，不整块藏掉；看得到真题却没出处才真没有。
    if (data.realPapers !== 0) return null
    return <section aria-label="在卷子里" className="otter-senses otter-occurrences">{heading}
      <p className="otter-occurrences-empty">真题出处整理中</p>
    </section>
  }

  const forms = formsOf(entry)
  const reset = () => { setMore(false); setExpanded(new Set()) }
  const types = GROUP_TYPE_ORDER.filter(key => (data.facets.type[key] ?? 0) > 0 || key === type)
  const senses = entry.senses.filter(sense => (data.facets.senses[sense.senseId] ?? 0) > 0 || sense.senseId === senseId)
  // 下拉里只写第一个意思；有重名的写全，免得分不出是哪个。
  const brief = (sense: OtterEntry['senses'][number]) => sense.glossZh.split(/[，,；;]/)[0]
  const senseName = (sense: OtterEntry['senses'][number]) => senses.filter(other => brief(other) === brief(sense)).length > 1
    ? `${sense.pos} ${sense.glossZh}` : brief(sense)
  const shown = more ? data.items : data.items.slice(0, FIRST_PAGE)
  const toggle = (groupId: string) => {
    const next = new Set(expanded)
    if (next.has(groupId)) next.delete(groupId)
    else next.add(groupId)
    setExpanded(next)
  }
  // 来源常用，摊开；题型、意思各收成一个下拉，免得三排键把第一句挤到下面去（BUB-786）。
  const picker = (label: string, all: string, current: string | null, options: { key: string; text: string; count: number }[], pick: (key: string | null) => void) => (
    <Menu label={label} align="start" focusChecked triggerText={options.find(option => option.key === current)?.text ?? label}
      triggerIcon={<ChevronDown size={12} aria-hidden />} triggerTone={current === null ? 'subtle' : 'strong'} triggerClassName="otter-occurrence-picker"
      items={[{ key: 'all', label: all, checked: current === null, onSelect: () => { pick(null); reset() } },
        ...options.map(option => ({ key: option.key, label: `${option.text} ${option.count}`, checked: option.key === current,
          onSelect: () => { pick(option.key); reset() } }))]} />
  )

  return (
    <section aria-label="在卷子里" className="otter-senses otter-occurrences" aria-busy={stale || undefined} data-stale={stale || undefined}>
      {heading}
      <ScrollRow className="otter-occurrence-filters" role="group" aria-label="筛选出处">
        {(['all', 'real', 'mock'] as const).map(key => {
          const count = key === 'all' ? data.facets.source.real + data.facets.source.mock : data.facets.source[key]
          if (key !== 'all' && !count && source !== key) return null
          return <ChipToggle key={key} pressed={source === key} onClick={() => { setSource(key); reset() }}>
            {{ all: '全部', real: '真题', mock: '模拟' }[key]} {count}
          </ChipToggle>
        })}
        {types.length > 1 && picker('题型', '全部题型', type, types.map(key => ({ key, text: GROUP_TYPE_LABELS[key], count: data.facets.type[key] ?? 0 })),
          key => setType(key as OtterGroupType | null))}
        {senses.length > 1 && picker('意思', '全部意思', senseId, senses.map(sense => ({ key: sense.senseId, text: senseName(sense), count: data.facets.senses[sense.senseId] ?? 0 })),
          setSenseId)}
      </ScrollRow>
      {data.items.length === 0 ? <p className="otter-occurrences-empty">这个筛选下没有出处</p> : (
        <SourceLineList label="出处">
          {shown.flatMap((item, index) => {
            const [first, ...rest] = item.sentences
            if (!first) return []
            const open = expanded.has(item.groupId)
            const card = groupById?.get(item.groupId)
            const label = [item.paperLabel, item.sectionLabel].filter(Boolean).join(' · ')
            const firstSpan = sentenceSpan(first, forms)
            // 真题在前、模拟在后：各起一个小标题，不在每一条上重复（BUB-786）。筛过来源就不用分了。
            const starts = source === 'all' && item.source !== shown[index - 1]?.source
            const rows = [
              ...(starts ? [<div key={item.source} role="listitem" className="otter-occurrences-group"><h4>
                {item.source === 'real' ? '真题' : '模拟卷'} <span className="otter-occurrences-count">{data.bySource[item.source]} 篇</span>
              </h4></div>] : []),
              <SourceLine key={item.groupId} text={first.blank?.text ?? first.sentenceText} span={first.blank ? first.blank.ranges[0] : firstSpan} label={label}
                href={item.linkable === false ? null : passageSentenceHref(item, first, firstSpan)}
                actions={<>
                  {first.blank ? <OptionWord sentence={first} />
                    : item.tested && <Chip>考点</Chip>}
                  {item.hits > 1 && <Button size="sm" aria-expanded={open} onClick={() => toggle(item.groupId)}
                    icon={<DisclosureIcon size={12} expanded={open} />}>本篇 {item.hits} 处</Button>}
                  {card && <DraftAddButton target={card} compact size="sm" />}
                </>} />,
            ]
            if (open) {
              for (const [index, sentence] of rest.entries()) {
                const span = sentenceSpan(sentence, forms)
                rows.push(<SourceLine key={`${item.groupId}:${index}`} text={sentence.blank?.text ?? sentence.sentenceText} span={sentence.blank ? sentence.blank.ranges[0] : span}
                  layout="sentence" label="回到原句" actions={sentence.blank ? <OptionWord sentence={sentence} /> : undefined}
                  href={item.linkable === false ? null : passageSentenceHref(item, sentence, span)} />)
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
