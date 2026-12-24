import type { ReactNode } from 'react'
import { STEM_TYPES } from '../../../../../shared/listening-rec/taxonomy.mjs'
import { ChevronRight, Headphones, Plus, RotateCcw } from '../../../icons'
import { Button, ButtonLink } from '../../../shared-ui/Button'
import { DeskHeadphones, DeskNotebook } from '../../../shared-ui/deskObjects/DeskObjects'
import { deskLayers } from '../../../shared-ui/deskObjects/layers.ts'
import { UnitTrack } from '../../../shared-ui/UnitTrack'
import { replayHref, todayHref, type Today } from '../../listening-today/api'
import { notebookHref, type Notebook, type SkillCell } from '../api'
import { mistakesHref } from '../mistakesRoute'
import { clockText } from './clockText.ts'
import type { Starter } from './starter'

const plainClick = (event: React.MouseEvent) => !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button)

function todayLine(today: Today) {
  const left = today.items.filter(item => !item.done)
  return left.map(item => item.kind === 'fresh' ? '新材料 1 段' : item.kind === 'dictation' ? `听写 ${item.target - item.doneCount} 句` : '重听 1 段').join('，')
}

/** 手机上的听力首页：今天练什么、想练哪种题、我的题本，从上到下一条线。 */
export function ListeningHome({ notebooks, today, mistakes, canReplay, skills, starter, onStart, renderMenu, onOpen, onOpenMistakes, onCreate, onFind }: {
  notebooks: readonly Notebook[]
  today: Today | null
  mistakes: number | null
  canReplay: boolean
  skills: readonly SkillCell[]
  /** 还没做过任何一段时先听的短对话；有它就不出今日听力。 */
  starter: Starter | null
  onStart: () => void
  renderMenu: (notebook: Notebook) => ReactNode
  onOpen: (id: string) => void
  onOpenMistakes: () => void
  onCreate: (trigger: HTMLElement) => void
  onFind: (stem: string) => void
}) {
  const known = skills.filter(cell => Object.hasOwn(STEM_TYPES, cell.key)).slice(0, 3)
  const rest = Object.keys(STEM_TYPES).filter(id => !known.some(cell => cell.key === id))
  const tiles = [...known.map(cell => ({ id: cell.key, note: `做对 ${cell.seen - cell.wrong}/${cell.seen}` })),
    ...rest.map(id => ({ id, note: '还没练' }))].slice(0, 4)
  const started = today && today.remaining < today.total
  return <>
    {starter && <section className="lphone-today" aria-labelledby="lphone-starter">
      <div className="lphone-today-text">
        <h3 id="lphone-starter">先听一段短对话</h3>
        <p>{clockText(starter.seconds)}，{starter.entries.length} 道题</p>
      </div>
      <DeskHeadphones />
      <Button tone="primary" size="pill" onClick={onStart}>开始练</Button>
    </section>}
    {!starter && today && <section className="lphone-today" aria-labelledby="lphone-today">
      <div className="lphone-today-text">
        <h3 id="lphone-today">今日听力</h3>
        <p>{today.remaining ? todayLine(today) : '今天的三项做完了。想再听，就挑一本题本。'}</p>
      </div>
      <DeskHeadphones />
      {today.remaining > 0 && <ButtonLink tone="primary" size="pill" href={`${todayHref()}&start=1`}>{started ? `接着练，还剩 ${today.remaining} 项` : '开始练'}</ButtonLink>}
    </section>}

    {(!!mistakes || canReplay) && <div className="lphone-pair">
      {!!mistakes && <a className="lphone-tile" href={mistakesHref()} onClick={event => { if (plainClick(event)) { event.preventDefault(); onOpenMistakes() } }}>
        <RotateCcw size={20} /><b>我的错题</b><span>还有 {mistakes} 道没练会</span></a>}
      {canReplay && <a className="lphone-tile" href={replayHref()}><Headphones size={20} /><b>连着听</b><span>走路、坐车时听</span></a>}
    </div>}

    <section className="lphone-section" aria-labelledby="lphone-find">
      <header><h3 id="lphone-find">想练哪种题</h3>
        <Button tone="subtle" onClick={() => onFind(tiles[0].id)}>全部 {Object.keys(STEM_TYPES).length} 种</Button></header>
      <div className="lphone-kinds">
        {tiles.map(tile => <button key={tile.id} type="button" className="lphone-kind" onClick={() => onFind(tile.id)}>
          <b>{STEM_TYPES[tile.id as keyof typeof STEM_TYPES]}</b><span>{tile.note}</span><ChevronRight size={16} aria-hidden="true" /></button>)}
      </div>
    </section>

    <section className="lphone-section" aria-labelledby="lphone-shelf">
      <header><h3 id="lphone-shelf">我的题本</h3></header>
      {!notebooks.length ? <Button tone="strong" size="lg" icon={<Plus size={18} />} className="lphone-first-book" onClick={event => onCreate(event.currentTarget)}>新建题本</Button>
        : <ul className="lphone-shelf">
        {notebooks.map(notebook => {
          const progress = notebook.progress
          return <li key={notebook.id} data-notebook-id={notebook.id} data-desk-lift>
            <a href={notebookHref(notebook.id)} aria-label={notebook.name}
              onClick={event => { if (plainClick(event)) { event.preventDefault(); onOpen(notebook.id) } }}>
              <DeskNotebook title={notebook.name} layers={deskLayers(notebook.itemCount)} />
              {progress && progress.units > 0 && <UnitTrack marks={progress.marks} />}
              <span className="lphone-book-note">{!progress || !progress.units ? `${notebook.itemCount} 题`
                : !progress.practised ? `${progress.units} 段，还没开始`
                : progress.practised < progress.units ? `练到 ${progress.practised}/${progress.units} 段` : `${progress.units} 段都练过`}</span>
            </a>
            {renderMenu(notebook)}
          </li>
        })}
        <li>
          <button type="button" className="lphone-new-book" onClick={event => onCreate(event.currentTarget)}>
            <span className="lphone-new-book-cover"><Plus size={24} /></span>
            <span className="lphone-book-note">新建题本</span>
          </button>
        </li>
      </ul>}
    </section>
  </>
}
