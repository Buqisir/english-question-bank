import { useState, type ReactNode } from 'react'
import { paperName } from '../../../../../shared/paper-title/shortPaperTitle.mjs'
import { Check, Grip } from '../../../icons'
import { Button } from '../../../shared-ui/Button'
import { Checkbox } from '../../../shared-ui/Checkbox'
import { ChipToggle } from '../../../shared-ui/Chip'
import { DeskNotebook } from '../../../shared-ui/deskObjects/DeskObjects'
import { deskLayers } from '../../../shared-ui/deskObjects/layers.ts'
import { DockedSheet } from '../../../shared-ui/DockedSheet'
import { Row, RowChevron, RowList } from '../../../shared-ui/Row'
import { ScrollRow } from '../../../shared-ui/ScrollRow'
import { SortableList } from '../../../shared-ui/Sortable'
import { StickyActionBar } from '../../../shared-ui/StickyActionBar'
import { UnitTrack, type UnitMark } from '../../../shared-ui/UnitTrack'
import type { Notebook } from '../api'
import type { PracticeUnit } from '../practiceUnits'
import { unitProgressOf, type UnitProgress } from '../unitProgress'
import { clockText } from './clockText.ts'

export type Tally = { units: number; total: number; right: number }

const markOf = (last: UnitProgress | undefined): UnitMark => !last?.sessions ? 'new' : last.lastWrongs ? 'wrong' : 'right'

function describe(unit: PracticeUnit, mark: UnitMark) {
  const lead = unit.items[0]
  if (lead.availability === 'unavailable') return { title: unit.title, meta: [] }
  const seconds = lead.availability === 'ready' && lead.audio ? lead.audio.endSeconds - lead.audio.startSeconds : 0
  const clock = seconds ? clockText(seconds) : null
  const paper = paperName(lead.source.paperId, lead.paperTitle)
  // 练过的才写这段讲了什么：没练过就写，等于先把主旨题的答案告诉他。
  const summary = mark !== 'new' && lead.availability === 'ready' ? lead.material?.summaryZh : null
  const short = unit.title.replace('段材料', '段')
  return { title: summary ?? short, meta: [
    { key: 'no', text: summary && short.split(' · ').at(-1) }, { key: 'paper', text: paper }, { key: 'clock', text: clock },
  ].filter(item => item.text) }
}

/** 手机上打开一本题本先到这里：练到哪、接着练哪段；整理也在这里做。 */
export function NotebookHome({ name, units, progress, tally, busy, actions, others, onOpen, onReorder, onRemove, onMoveTo, onCreateFor }: {
  name: string
  units: readonly PracticeUnit[]
  progress: ReadonlyMap<string, UnitProgress> | null
  /** 这次进来练了多少。 */
  tally: Tally | null
  busy: boolean
  actions: ReactNode
  /** 可以换过去的别的题本。 */
  others: readonly Notebook[] | null
  /** fresh：遮住上次的答案从头听；不带就回到上次停的地方（做过的先看讲评）。 */
  onOpen: (id: string, fresh?: boolean) => void
  onReorder: (unitIds: string[]) => void
  onRemove: (units: PracticeUnit[]) => void
  onMoveTo: (notebook: Notebook, units: PracticeUnit[]) => void
  onCreateFor: (units: PracticeUnit[]) => void
}) {
  const [editing, setEditing] = useState(false)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [moving, setMoving] = useState(false)
  const [only, setOnly] = useState<UnitMark | null>(null)
  const marks = units.map(unit => markOf(progress ? unitProgressOf(progress, unit) : undefined))
  const count = (mark: UnitMark) => marks.filter(item => item === mark).length
  // 接着练：先练没练过的；都练过了就回到上次有错的。
  const next = marks.indexOf('new') >= 0 ? marks.indexOf('new') : marks.indexOf('wrong') >= 0 ? marks.indexOf('wrong') : 0
  const done = count('new') === 0
  const picked = units.filter(unit => chosen.has(unit.id))
  const questions = units.reduce((sum, unit) => sum + unit.items.length, 0)
  const filter = only && count(only) ? only : null
  const shown = units.filter((_, index) => !filter || marks[index] === filter)
  const stopEditing = () => { setEditing(false); setChosen(new Set()); setMoving(false) }
  const toggle = (id: string) => setChosen(value => {
    const nextSet = new Set(value)
    if (!nextSet.delete(id)) nextSet.add(id)
    return nextSet
  })
  const text = (unit: PracticeUnit, mark: UnitMark) => {
    const { title, meta } = describe(unit, mark)
    return <span className="lphone-unit-text"><span className="lphone-unit-title">{title}</span>{/* 放不下只截卷名，题号和时长留全。 */}
      {meta.length > 0 && <span className="lphone-unit-meta notebook-muted">{meta.map(item => <span key={item.key} data-part={item.key}>{item.text}</span>)}</span>}</span>
  }

  return <div className="lphone lphone-book" data-editing={editing || undefined}>
    <header className="lphone-book-head">
      <DeskNotebook title={name} layers={deskLayers(questions)} />
      <div>
        <h1>{name}</h1>
        <p className="notebook-muted">{units.length} 段 · {questions} 题</p>
        <UnitTrack marks={marks} current={done ? undefined : next} />
        <p className="notebook-muted">{tally ? `这次练了 ${tally.units} 段，${tally.total} 题对了 ${tally.right} 题`
          : count('new') === units.length ? '还没开始' : done ? (count('wrong') ? `都练过了，${count('wrong')} 段上次有错` : '都练过了，上次全对')
          : `练到 ${units.length - count('new')}/${units.length} 段`}</p>
      </div>
    </header>
    {!editing && <div className="lphone-book-actions">{actions}</div>}
    <div className="lphone-list-head">
      {editing ? <Checkbox checked={picked.length === units.length} indeterminate={picked.length > 0 && picked.length < units.length}
        onChange={() => setChosen(picked.length === units.length ? new Set() : new Set(units.map(unit => unit.id)))}>
        {picked.length ? `选了 ${picked.length} 段` : '全选'}</Checkbox>
        : <ScrollRow className="lphone-list-filters" role="group" aria-label="筛选">
          <ChipToggle pressed={!filter} onClick={() => setOnly(null)}>全部 {units.length}</ChipToggle>
          {count('new') > 0 && <ChipToggle pressed={filter === 'new'} onClick={() => setOnly('new')}>没练过 {count('new')}</ChipToggle>}
          {count('wrong') > 0 && <ChipToggle pressed={filter === 'wrong'} onClick={() => setOnly('wrong')}>有错 {count('wrong')}</ChipToggle>}
        </ScrollRow>}
      <Button tone="strong" onClick={() => editing ? stopEditing() : (setOnly(null), setEditing(true))}>{editing ? '完成' : '整理'}</Button>
    </div>

    {editing ? <div className="eqb-surface lphone-units" data-surface="board" data-padding="none">
      <SortableList items={units.map(unit => unit.id)} getLabel={id => units.find(unit => unit.id === id)?.title ?? id} disabled={busy}
        onMove={(id, to) => {
          const ids = units.map(unit => unit.id).filter(item => item !== id)
          ids.splice(to, 0, id)
          onReorder(ids)
        }}
        renderItem={(id, { handleProps }) => {
          const index = units.findIndex(unit => unit.id === id)
          const unit = units[index]
          return <div className="lphone-unit" data-chosen={chosen.has(id) || undefined}>
            <Checkbox checked={chosen.has(id)} onChange={() => toggle(id)}>{text(unit, marks[index])}</Checkbox>
            <button type="button" className="lphone-grip" aria-label={`拖动${unit.title}`} {...handleProps}><Grip size={20} /></button>
          </div>
        }} />
    </div> : <RowList className="lphone-units" aria-label="题本里的材料">
      {shown.map(unit => {
        const index = units.indexOf(unit)
        const mark = marks[index]
        const wrongs = progress ? unitProgressOf(progress, unit)?.lastWrongs : 0
        return <Row key={unit.id} className="lphone-unit" data-notebook-item={unit.id}
          action={{ kind: 'button', label: unit.title, onClick: () => onOpen(unit.id) }}>
          <span className="lphone-unit-mark" data-mark={mark}>{mark === 'right' ? <Check size={16} aria-label="上次全对" /> : index + 1}</span>
          {text(unit, mark)}
          {mark === 'wrong' && <span className="lphone-unit-wrong">错 {wrongs} 题</span>}
          <RowChevron />
        </Row>
      })}
    </RowList>}

    {editing ? <StickyActionBar className="lphone-bar lphone-bar--edit">
      <Button size="lg" tone="strong" disabled={!picked.length || busy} onClick={() => {
        onReorder([...picked, ...units.filter(unit => !chosen.has(unit.id))].map(unit => unit.id)); setChosen(new Set()) }}>移到最前</Button>
      <Button size="lg" tone="strong" disabled={!picked.length || busy} onClick={() => setMoving(true)}>换到别的题本</Button>
      <Button size="lg" tone="strong" disabled={!picked.length || busy} onClick={() => { onRemove(picked); setChosen(new Set()) }}>移出</Button>
    </StickyActionBar> : <StickyActionBar className="lphone-bar">
      <Button size="pill" tone="primary" onClick={() => onOpen(units[next].id, done)}>
        {count('new') === units.length ? '开始练' : done ? (count('wrong') ? '重练有错的一段' : '从头再练') : `接着练第 ${next + 1} 段`}</Button>
    </StickyActionBar>}

    {moving && <DockedSheet label="换到别的题本" snap="peek" snaps={['peek']} onSnapChange={() => {}} onDismiss={() => setMoving(false)}
      className="lphone-move"
      peek={<div className="lphone-move-list">
        <h3>把这 {picked.length} 段换到</h3>
        <ul>{others?.map(book => <li key={book.id}><button type="button" onClick={() => { setMoving(false); onMoveTo(book, picked); setChosen(new Set()) }}>
          <span>{book.name}</span><span className="notebook-muted">{book.itemCount} 题</span></button></li>)}</ul>
        <div><Button size="lg" tone="strong" onClick={() => { setMoving(false); onCreateFor(picked); setChosen(new Set()) }}>新建题本</Button>
          <Button size="lg" tone="subtle" onClick={() => setMoving(false)}>取消</Button></div>
      </div>}>{null}</DockedSheet>}
  </div>
}
