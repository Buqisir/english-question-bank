// 讲义台右侧「站内资源」（BUB-535 第 3 步）：题组、单句语法填空、本篇生词，点一下插到选中块后面。
// 插进去的是资源块：原题引用 + 文本快照（handoutResources.ts）。
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { ChipToggle } from '../../shared-ui/Chip.tsx'
import { SelectField, TextField } from '../../shared-ui/Field.tsx'
import { grammarFacetLabel } from '../../../../shared/grammar-single-blank/labels.mjs'
import { grammarSourceLine } from '../../../../shared/grammar-single-blank/sourceLine.mjs'
import { handoutSnapHash, type HandoutResBlock } from '../../../../shared/handout/handoutRecipe.mjs'
import { fetchGrammarFacets, fetchGrammarItemsOfFacet, type GrammarBlankItem, type GrammarFacetCount } from '../../services/grammarSingleBlank'
import { fetchPaperVocabulary, type PaperVocabularyItem } from '../../services/paperDictionary'
import { buildBlankBlock, fetchExampleItems, paperShortName, wordGloss, wordsSnap, type ExampleQuestion, type ExampleQuestionGroup } from './handoutResources'
import { byCoverage, coverageTag, groupName, usePaperCoverage, usePublishedPapers, type AnalysisCoverage, type HandoutPaperRef } from './handoutPapers'
import type { SiteKey } from './handoutCatalog.ts'

type Tab = SiteKey | 'questions'

/** 给例题卡选的题：单句语法填空一道，或题组里的一道小题（阅读、完形）。 */
export type ExamplePick =
  | { kind: 'blank'; item: GrammarBlankItem }
  | { kind: 'question'; paperId: string; group: ExampleQuestionGroup; item: ExampleQuestion }

const SECTION_SHORT: Record<string, string> = {
  reading: '阅读', seven_choices: '七选五', cloze: '完形', grammar_cloze: '语法填空', writing: '写作', listening: '听力',
}

export function HandoutResourcePanel({ initialTab = 'group', onInsert, onInsertGroup, onError, onPickExample }: {
  /** 从「加」或斜杠菜单点进来时先开哪一栏（外壳换 key 重开）。 */
  initialTab?: Tab
  onInsert: (blocks: HandoutResBlock[]) => void
  /** 插题组：外壳按清单把答案、解析、导读、生词一起带进来（加一道站内的题带一串）。 */
  onInsertGroup: (groupId: string) => Promise<void>
  onError: (message: string) => void
  /** 给例题卡选题：只留「单句语法填空」「题组里的小题」两栏，每行的按钮是「放进例题」，点了一道放进那张卡。 */
  onPickExample?: (pick: ExamplePick) => Promise<void>
}) {
  const [tab, setTab] = useState<Tab>(initialTab)
  const { papers: listed, loading, failed } = usePublishedPapers()
  // 卷子筛选里有解析的排前面，没解析的带短标（规划 12-19）。
  const { coverage, examples } = usePaperCoverage(listed)
  const papers = useMemo(() => byCoverage(listed, coverage), [listed, coverage])
  return (
    <div className="handout-res">
      <div className="handout-kind-chips" role="group" aria-label="资源种类">
        {!onPickExample && <ChipToggle pressed={tab === 'group'} onClick={() => setTab('group')}>题组</ChipToggle>}
        <ChipToggle pressed={tab === 'blank'} onClick={() => setTab('blank')}>单句语法填空</ChipToggle>
        {onPickExample && <ChipToggle pressed={tab === 'questions'} onClick={() => setTab('questions')}>题组里的小题</ChipToggle>}
        {!onPickExample && <ChipToggle pressed={tab === 'words'} onClick={() => setTab('words')}>本篇生词</ChipToggle>}
      </div>
      {failed && <p className="handout-res-note">站内资源没取到，请检查网络后再打开。</p>}
      {loading && <p className="handout-res-note">正在取站内资源…</p>}
      {!loading && !failed && tab === 'group' && <GroupTab papers={papers} coverage={coverage} onInsertGroup={onInsertGroup} onError={onError} />}
      {!loading && !failed && tab === 'blank' && <BlankTab onInsert={onInsert} onError={onError} onPick={onPickExample && (item => onPickExample({ kind: 'blank', item }))} />}
      {!loading && !failed && tab === 'questions' && onPickExample && <QuestionsTab papers={papers} coverage={coverage} examples={examples} onPick={onPickExample} onError={onError} />}
      {!loading && !failed && tab === 'words' && <WordsTab papers={papers} coverage={coverage} onInsert={onInsert} onError={onError} />}
    </div>
  )
}

function paperOption(paper: HandoutPaperRef, coverage: AnalysisCoverage | undefined) {
  const tag = coverageTag(coverage)
  return `${paperShortName(paper.paperId, paper.title)}${tag ? `\u3000${tag}` : ''}`
}

function GroupTab({ papers, onInsertGroup, onError, coverage }: { papers: HandoutPaperRef[]; coverage: Map<string, AnalysisCoverage>; onInsertGroup: (groupId: string) => Promise<void>; onError: (message: string) => void }) {
  const [paperId, setPaperId] = useState('')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const q = query.trim().toLowerCase()
  const rows = papers.filter(paper => !paperId || paper.paperId === paperId).flatMap(paper => paper.groups.map(card => ({ paper, card })))
    .filter(({ card }) => !q || [groupName(card), card.summary, card.section, ...(card.tags ?? [])].some(text => (text ?? '').toLowerCase().includes(q)))
  const insert = async (groupId: string) => {
    setBusy(groupId)
    try { await onInsertGroup(groupId) } catch { onError('这组题没取到，请稍后再试') } finally { setBusy(null) }
  }
  return (
    <>
      <SelectField label="卷子" size="sm" value={paperId} onChange={event => setPaperId(event.target.value)}
        options={[{ value: '', label: `全部（${papers.length} 份）` }, ...papers.map(paper => ({ value: paper.paperId, label: paperOption(paper, coverage.get(paper.paperId)) }))]} />
      <TextField label="找题组" hideLabel size="sm" placeholder="篇名、话题、题型" value={query} onChange={event => setQuery(event.target.value)} />
      <ul className="handout-res-list" aria-label="题组">
        {rows.map(({ paper, card }) => (
          <li key={card.id} className="handout-res-item">
            <div className="handout-res-text">
              <span className="handout-res-name">{groupName(card)}</span>
              <span className="handout-res-meta">{`${paperShortName(paper.paperId, paper.title)} · ${SECTION_SHORT[card.groupType] ?? card.section} ${card.questionCount ? ` · ${card.questionCount} 题` : ''}`}</span>
            </div>
            <Button tone="subtle" size="sm" busy={busy === card.id} disabled={!!busy} onClick={() => void insert(card.id)}>插入</Button>
          </li>
        ))}
        {!rows.length && <li className="handout-res-note">没有对得上的题组。</li>}
      </ul>
    </>
  )
}

/** 例题卡第二步：先点一组阅读或完形，再点组里的小题放进例题卡。做不成卡的小题（取不到定位段、要看全文的）不出现。 */
function QuestionsTab({ papers, coverage, examples, onPick, onError }: { papers: HandoutPaperRef[]; coverage: Map<string, AnalysisCoverage>; examples: Map<string, number>; onPick: (pick: ExamplePick) => Promise<void>; onError: (message: string) => void }) {
  const [paperId, setPaperId] = useState('')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<{ paperId: string; groupId: string; name: string } | null>(null)
  const [group, setGroup] = useState<ExampleQuestionGroup | null | 'loading'>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const q = query.trim().toLowerCase()
  const rows = papers.filter(paper => !paperId || paper.paperId === paperId)
    .flatMap(paper => paper.groups.filter(card => card.groupType === 'reading' || card.groupType === 'cloze').map(card => ({ paper, card })))
    .filter(({ card }) => !q || [groupName(card), card.summary, card.section, ...(card.tags ?? [])].some(text => (text ?? '').toLowerCase().includes(q)))
  const show = (paper: HandoutPaperRef, groupId: string, name: string) => {
    setOpen({ paperId: paper.paperId, groupId, name })
    setGroup('loading')
    fetchExampleItems(paper.paperId).then((got) => {
      setGroup(got?.groups.find(entry => entry.groupId === groupId) ?? null)
      if (!got) onError('这组题没取到，请稍后再试')
    })
  }
  if (open) {
    const items = group && group !== 'loading' ? group.items : []
    return (
      <>
        <div className="handout-res-back">
          <Button tone="subtle" size="sm" icon={<ArrowLeft size={14} aria-hidden="true" />} onClick={() => { setOpen(null); setGroup(null) }}>换一组</Button>
          <span className="handout-res-name">{open.name}</span>
        </div>
        <ul className="handout-res-list" aria-label="小题">
          {group === 'loading' && <li className="handout-res-note">正在取小题…</li>}
          {group !== 'loading' && !items.length && <li className="handout-res-note">这一组没有能做成例题卡的小题。</li>}
          {group && group !== 'loading' && items.map(item => (
            <li key={item.questionId} className="handout-res-item">
              <span className="handout-res-text">
                <span className="handout-res-stem">{group.groupType === 'reading' ? `${item.no}. ${item.preview}` : item.preview}</span>
                <span className="handout-res-meta">{[`第 ${item.no} 题`, item.kindLabel].filter(Boolean).join(' · ')}</span>
              </span>
              <Button tone="subtle" size="sm" busy={busy === item.questionId} disabled={!!busy} onClick={() => {
                setBusy(item.questionId)
                onPick({ kind: 'question', paperId: open.paperId, group, item }).catch(() => onError('题没取到，请稍后再试')).finally(() => setBusy(null))
              }}>放进例题</Button>
            </li>
          ))}
        </ul>
      </>
    )
  }
  return (
    <>
      <SelectField label="卷子" size="sm" value={paperId} onChange={event => setPaperId(event.target.value)}
        options={[{ value: '', label: `全部（${papers.length} 份）` }, ...papers.map(paper => ({ value: paper.paperId, label: paperOption(paper, coverage.get(paper.paperId)) }))]} />
      <TextField label="找题组" hideLabel size="sm" placeholder="篇名、话题" value={query} onChange={event => setQuery(event.target.value)} />
      <ul className="handout-res-list" aria-label="阅读和完形题组">
        {rows.map(({ paper, card }) => {
          // 一道能放的题都没有（多半是这份卷没解析）：置灰、不能点开，行尾写「无解析」。
          const empty = examples.get(card.id) === 0
          return (
            <li key={card.id} className="handout-res-item" data-empty={empty || undefined} aria-disabled={empty || undefined}>
              <div className="handout-res-text">
                <span className="handout-res-name">{groupName(card)}</span>
                <span className="handout-res-meta">{`${paperShortName(paper.paperId, paper.title)} · ${SECTION_SHORT[card.groupType] ?? card.section}${card.questionCount ? ` · ${card.questionCount} 题` : ''}`}</span>
              </div>
              {empty
                ? <span className="handout-res-tag">无解析</span>
                : <Button tone="subtle" size="sm" onClick={() => show(paper, card.id, groupName(card))}>看小题</Button>}
            </li>
          )
        })}
        {!rows.length && <li className="handout-res-note">没有对得上的题组。</li>}
      </ul>
    </>
  )
}

function stemText(item: GrammarBlankItem) {
  return `${item.stem.before}____${item.stem.hint ? ` (${item.stem.hint})` : ''}${item.stem.after}`.trim()
}

function BlankTab({ onInsert, onError, onPick }: { onInsert: (blocks: HandoutResBlock[]) => void; onError: (message: string) => void; onPick?: (item: GrammarBlankItem) => Promise<void> }) {
  const [pickBusy, setPickBusy] = useState<string | null>(null)
  const [facets, setFacets] = useState<GrammarFacetCount[] | null>(null)
  const [facet, setFacet] = useState('')
  const [items, setItems] = useState<GrammarBlankItem[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    fetchGrammarFacets().then((list) => {
      if (!live) return
      const sorted = list.filter(entry => entry.count > 0).sort((a, b) => b.count - a.count)
      setFacets(sorted)
      setFacet(current => current || sorted[0]?.facetKey || '')
    }).catch(() => { if (live) setFacets([]) })
    return () => { live = false }
  }, [])
  useEffect(() => {
    if (!facet) return
    const controller = new AbortController()
    fetchGrammarItemsOfFacet(facet, controller.signal).then((list) => {
      setItems(list)
      setPicked(new Set())
    }).catch(() => { if (!controller.signal.aborted) setItems([]) })
    return () => controller.abort()
  }, [facet])
  if (facets === null) return <p className="handout-res-note">正在取考点…</p>
  if (!facets.length) return <p className="handout-res-note">语法单空题库还没有能用的题。</p>
  const chosen = (items ?? []).filter(item => picked.has(item.itemId))
  const insert = async () => {
    setBusy(true)
    try {
      onInsert([await buildBlankBlock(chosen)])
      setPicked(new Set())
    } catch { onError('题没取到，请稍后再试') } finally { setBusy(false) }
  }
  return (
    <>
      <SelectField label="考点" size="sm" value={facet} onChange={(event) => { setItems(null); setFacet(event.target.value) }}
        options={facets.map(entry => ({ value: entry.facetKey, label: `${grammarFacetLabel(entry.facetKey)}（${entry.count}）` }))} />
      <ul className="handout-res-list" aria-label="单句语法填空">
        {items === null && <li className="handout-res-note">正在取题…</li>}
        {onPick && (items ?? []).map(item => (
          <li key={item.itemId} className="handout-res-item">
            <span className="handout-res-text">
              <span className="handout-res-stem">{stemText(item)}</span>
              <span className="handout-res-meta">{grammarSourceLine(item.sources)}</span>
            </span>
            <Button tone="subtle" size="sm" busy={pickBusy === item.itemId} disabled={!!pickBusy} onClick={() => {
              setPickBusy(item.itemId)
              onPick(item).catch(() => onError('题没取到，请稍后再试')).finally(() => setPickBusy(null))
            }}>放进例题</Button>
          </li>
        ))}
        {!onPick && (items ?? []).map(item => (
          <li key={item.itemId} className="handout-res-item">
            <Checkbox checked={picked.has(item.itemId)} onChange={() => setPicked((current) => {
              const next = new Set(current)
              if (next.has(item.itemId)) next.delete(item.itemId)
              else next.add(item.itemId)
              return next
            })}>
              <span className="handout-res-text">
                <span className="handout-res-stem">{stemText(item)}</span>
                <span className="handout-res-meta">{grammarSourceLine(item.sources)}</span>
              </span>
            </Checkbox>
          </li>
        ))}
      </ul>
      {!onPick && <div className="handout-res-foot">
        <Button tone="strong" size="sm" disabled={!chosen.length} busy={busy} onClick={() => void insert()}>
          {chosen.length ? `插入所选 ${chosen.length} 道` : '勾选要插的题'}
        </Button>
      </div>}
    </>
  )
}

function visibleWords(items: PaperVocabularyItem[], groupId: string) {
  return items.filter(item => !item.functionWord && (!groupId || item.example?.groupId === groupId))
}

/** 默认勾上：词表自己标了默认选的，最多 30 个。 */
function defaultPicks(items: PaperVocabularyItem[], groupId: string) {
  return new Set(visibleWords(items, groupId).filter(item => item.defaultSelected && wordGloss(item)).slice(0, 30).map(item => item.entryId))
}

function WordsTab({ papers, coverage, onInsert }: { papers: HandoutPaperRef[]; coverage: Map<string, AnalysisCoverage>; onInsert: (blocks: HandoutResBlock[]) => void; onError: (message: string) => void }) {
  const [paperId, setPaperId] = useState(papers[0]?.paperId ?? '')
  const [groupId, setGroupId] = useState('')
  const [items, setItems] = useState<PaperVocabularyItem[] | null>(null)
  const [missing, setMissing] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const paper = papers.find(entry => entry.paperId === paperId) ?? null
  useEffect(() => {
    if (!paperId) return
    const controller = new AbortController()
    fetchPaperVocabulary(paperId, null, controller.signal).then((data) => {
      setItems(data?.items ?? [])
      setMissing(!data)
      setPicked(defaultPicks(data?.items ?? [], ''))
    }).catch(() => { if (!controller.signal.aborted) { setItems([]); setMissing(true) } })
    return () => controller.abort()
  }, [paperId])
  const shown = useMemo(() => visibleWords(items ?? [], groupId), [items, groupId])
  const chosen = shown.filter(item => picked.has(item.entryId))
  const insert = () => {
    if (!paper) return
    const group = paper.groups.find(card => card.id === groupId)
    const title = group ? `本篇生词 · ${groupName(group)}` : '本卷生词'
    const snap = wordsSnap(chosen, title, paperShortName(paper.paperId, paper.title))
    const ids = chosen.map(item => item.entryId).filter(id => /^[A-Za-z0-9._:-]{1,160}$/.test(id))
    onInsert([{ id: '', type: 'res', kind: 'words', ref: { ids, paperId: paper.paperId, ...(groupId ? { facets: [groupId] } : {}), hash: handoutSnapHash(snap) }, snap }])
  }
  return (
    <>
      <SelectField label="卷子" size="sm" value={paperId} onChange={(event) => { setItems(null); setGroupId(''); setPaperId(event.target.value) }}
        options={papers.map(entry => ({ value: entry.paperId, label: paperOption(entry, coverage.get(entry.paperId)) }))} />
      <SelectField label="范围" size="sm" value={groupId} onChange={(event) => { setGroupId(event.target.value); setPicked(defaultPicks(items ?? [], event.target.value)) }}
        options={[{ value: '', label: '全卷' }, ...(paper?.groups ?? []).map(card => ({ value: card.id, label: groupName(card) }))]} />
      <ul className="handout-res-list" aria-label="生词">
        {items === null && <li className="handout-res-note">正在取词表…</li>}
        {missing && <li className="handout-res-note">这份卷还没有词表。</li>}
        {shown.map(item => (
          <li key={item.entryId} className="handout-res-item">
            <Checkbox checked={picked.has(item.entryId)} onChange={() => setPicked((current) => {
              const next = new Set(current)
              if (next.has(item.entryId)) next.delete(item.entryId)
              else next.add(item.entryId)
              return next
            })}>
              <span className="handout-res-text">
                <span className="handout-res-name">{item.headword}</span>
                <span className="handout-res-meta">{wordGloss(item) || '（暂无释义）'}</span>
              </span>
            </Checkbox>
          </li>
        ))}
      </ul>
      <div className="handout-res-foot">
        <Button tone="strong" size="sm" disabled={!chosen.length} onClick={insert}>
          {chosen.length ? `插入所选 ${chosen.length} 个词` : '勾选要插的词'}
        </Button>
      </div>
    </>
  )
}
