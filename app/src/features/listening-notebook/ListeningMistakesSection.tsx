import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Chip, ChipToggle } from '../../shared-ui/Chip'
import { EmptyState } from '../../shared-ui/EmptyState'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import { Row, RowChevron, RowList } from '../../shared-ui/Row'
import { RowListSkeleton } from '../../shared-ui/RowListSkeleton'
import { SkeletonGate } from '../../shared-ui/Skeleton'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy'
import { Button } from '../../shared-ui/Button'
import { Check } from '../../icons'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { notebookErrorCopy, readMistakeMaterial, readMistakes, type MistakeGroup, type MistakeItem, type ReadyEntry, type SharedNotebookEntry } from './api'
import { NotebookWorkspace } from './NotebookPractice'
import { MistakeSkillsOverview } from './MistakeSkillsOverview'
import { practiceUnits, type AnswerState } from './practiceUnits'
import { DICTATION_CAUSE_HINTS, DICTATION_CAUSES, type DictationCause } from '../../../../shared/listening-rec/dictation.mjs'
import { shortPaperTitle } from '../../../../shared/paper-title/shortPaperTitle.mjs'
import { usePhone } from './phone/historyLayer'
import './listeningNotebook.css'
import './phone/listeningPhone.css'

/**
 * 我的错题（Spec「听力题本 · 听后训练与相似推荐 Spec v2」第二刀，Owner 2026-12-08「开干」）：
 * 每道题只看最近一次作答，还错着的按掉进的坑分组，常掉的坑排前面。点开一道直接回到当时的解析对照，
 * 下面给「同坑新题」；不强制重做，学生自己点「重做这段」做对了，这道就不在这里了。
 * 错因（第三刀）：错了以后听写过证据句的题带错因，列表上面按错因筛，第二层还是按坑分。
 *
 * 这是「我的错题」页（features/mistakes/MistakesPage，地址 ?view=mistakes）里的听力分区：
 * 以后错题是全题型一页，每种题型一个分区，页面只管顶栏和标题（听力题本规划 D，2026-12-10）。
 */

type Data = { total: number; groups: MistakeGroup[]; mastered?: MistakeItem[]; readAt: number }
/** 一行 = 同一段材料里、掉进同一类坑的错题（和题本页「一段材料一行」一致）；点开进这段材料。 */
type MistakeRow = { key: string; items: MistakeItem[] }
type Opened = { row: MistakeRow; group: MistakeGroup; fresh?: boolean } & ({ status: 'loading' | 'error' } | { status: 'ready'; entries: ReadyEntry[] })

const materialKey = (item: MistakeItem) => `${item.paperId}|${item.segmentId}`

function mistakeRows(items: readonly MistakeItem[]): MistakeRow[] {
  const rows = new Map<string, MistakeItem[]>()
  for (const item of items) rows.set(materialKey(item), [...rows.get(materialKey(item)) ?? [], item])
  return [...rows].map(([key, group]) => ({ key, items: group.toSorted((a, b) => a.questionNo - b.questionNo) }))
}

function questionNumbers(items: readonly MistakeItem[]) {
  const numbers = items.map(item => item.questionNo)
  return numbers.length > 1 && numbers.every((no, index) => no === numbers[0] + index)
    ? `${numbers[0]}–${numbers.at(-1)}` : numbers.join('、')
}

/** 隔几天再做一遍记得更牢（间隔练习）：错后满一天就到期。 */
const dueToday = ({ items }: MistakeRow, now: number) => items.some(item => now - Date.parse(item.attemptedAt) >= 20 * 3600 * 1000)

function rowTitle({ items }: MistakeRow) {
  return items.length > 1 ? `第 ${questionNumbers(items)} 题 · 错 ${items.length} 题`
    : [`第 ${items[0].questionNo} 题`, items[0].stemType?.label].filter(Boolean).join(' · ')
}

function rowChoice({ items }: MistakeRow) {
  if (items.every(item => item.marked)) {
    const chosen = items.map(item => item.choice).filter(Boolean)
    return chosen.length ? `考试时选了 ${chosen.join('、')}` : '考试错题'
  }
  return `选了 ${items.map(item => item.choice ?? '—').join('、')}`
}

const rowCauses = ({ items }: MistakeRow) =>
  [...new Map(items.flatMap(item => item.cause ? [[item.cause.id, item.cause] as const] : [])).values()]

const paperName = (item: MistakeItem) => item.paperTitle ? shortPaperTitle(item.paperId, item.paperTitle) : item.paperId

export function ListeningMistakesSection({ userId, onReturnContentReady, openFirst, onEmpty, headingRef, onOpenedChange }: {
  userId: string | undefined
  /** 从整卷页「记错题」的「去听一遍」过来：读完列表直接打开这道。 */
  openFirst?: { paperId: string; questionId: string }
  onReturnContentReady?: (state: 'pending' | 'ready' | 'unavailable') => void
  /** 还没有错题时的「去听力题本」。 */
  onEmpty: () => void
  /** 点开一道后焦点回到页面标题。 */
  headingRef: RefObject<HTMLElement | null>
  /** 点开 / 收起一道题：页面据此把顶栏返回和「回到错题列表」接到 close 上（null 是在列表上）。 */
  onOpenedChange: (close: (() => void) | null) => void
}) {
  const phone = usePhone()
  const [data, setData] = useState<Data | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [opened, setOpened] = useState<Opened | null>(null)
  const [cause, setCause] = useState<DictationCause | null>(null)
  /** 弱点概览的「只看这类错题」：按设问类型筛。 */
  const [stem, setStem] = useState<{ id: string; label: string } | null>(null)
  const alive = useRef(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  const [answers] = useState(() => new Map<string, AnswerState>())
  const listFocus = useRef<string | null>(null)
  const registerAudio = useCallback((node: HTMLAudioElement | null) => {
    if (audio.current !== node) audio.current?.pause()
    audio.current = node
  }, [])

  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false; audio.current?.pause() }
  }, [])

  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    readMistakes(controller.signal).then(result => setData({ ...result, readAt: Date.now() }))
      .catch(error => { if (!controller.signal.aborted) setLoadError(notebookErrorCopy(error, '读取错题')) })
    return () => controller.abort()
  }, [userId, attempt])

  const pending = Boolean(userId) && !data && !loadError
  const waitPhase = useDelayedBusy(pending)
  const waiting = pending || waitPhase === 'waiting'
  useEffect(() => {
    onReturnContentReady?.(waiting ? 'pending' : data ? 'ready' : 'unavailable')
  }, [data, onReturnContentReady, waiting])

  // 回到列表时，焦点回到刚才点开的那一行。
  useEffect(() => {
    if (opened || !listFocus.current) return
    document.querySelector<HTMLElement>(`[data-mistake="${CSS.escape(listFocus.current)}"] button`)?.focus()
    listFocus.current = null
  }, [opened])

  const answerKey = (entry: SharedNotebookEntry) => `eqb:listening-mistakes:${JSON.stringify([userId, entry.source.paperId, entry.source.questionId, entry.publication.publicationDigest])}`

  async function open(row: MistakeRow, group: MistakeGroup, fresh = false) {
    const [item] = row.items
    audio.current?.pause()
    listFocus.current = row.key
    setOpened({ row, group, fresh, status: 'loading' })
    window.scrollTo({ top: 0 })
    try {
      const entries = await readMistakeMaterial(item)
      if (!alive.current) return
      // 在网站上做错的：回到当时的选择，直接进解析对照。考完自己记的、或卷子重发过（选项字母可能变了）：先盲听作答。
      // 一行有几道错题时，每道按它自己那次作答（有的是网站上做错的、有的是考完自己记的）；同段没错的题按领头那道的那次。
      for (const entry of entries) {
        const mine = row.items.find(other => other.questionId === entry.source.questionId) ?? item
        if (fresh) {
          answers.set(answerKey(entry), { choice: null, checked: false })
          continue
        }
        if (mine.marked || entry.publication.sourceAssetVersion !== mine.sourceAssetVersion) continue
        const label = mine.segmentChoices[entry.source.questionId]
        if (label === undefined) continue
        const optionId = entry.question.options.find(option => option.label === label)?.optionId ?? null
        answers.set(answerKey(entry), { choice: optionId, checked: true })
      }
      void ensurePaperFonts(entries).catch(() => {})
      setOpened(current => current?.row === row ? { row, group, fresh, status: 'ready', entries } : current)
      headingRef.current?.focus()
    } catch {
      if (alive.current) setOpened(current => current?.row === row ? { row, group, status: 'error' } : current)
    }
  }

  // 「去听一遍」：列表读到后打开那一道，只打开一次。
  const pendingOpen = useRef(openFirst)
  useEffect(() => {
    const target = pendingOpen.current
    if (!data || !target) return
    pendingOpen.current = undefined
    for (const group of data.groups) {
      const row = mistakeRows(group.items).find(({ items }) =>
        items.some(entry => entry.paperId === target.paperId && entry.questionId === target.questionId))
      if (row) { queueMicrotask(() => void open(row, group)); return }
    }
  })

  function close() {
    audio.current?.pause()
    setOpened(null)
    // 重做做对了的题，回到列表时就不在了。
    setAttempt(value => value + 1)
  }

  // 页面的顶栏返回和「回到错题列表」跟着点开的这道走。
  const isOpen = opened !== null
  const closeRef = useRef(close)
  useLayoutEffect(() => { closeRef.current = close })
  useEffect(() => { onOpenedChange(isOpen ? () => closeRef.current() : null) }, [isOpen, onOpenedChange])

  const units = opened?.status === 'ready' ? practiceUnits(opened.entries) : []
  const allItems = data?.groups.flatMap(group => group.items) ?? []
  const mistakesByStem = new Map<string, number>()
  for (const item of allItems) if (item.stemType) mistakesByStem.set(item.stemType.id, (mistakesByStem.get(item.stemType.id) ?? 0) + 1)
  // 重做做对了、这类一道都不剩时，筛选自动失效（不留一张空列表）。
  const activeStem = stem && (mistakesByStem.get(stem.id) ?? 0) > 0 ? stem : null
  const stemItems = activeStem ? allItems.filter(item => item.stemType?.id === activeStem.id) : allItems
  // 错因的计数跟着设问类型筛选走；这一类里没有的错因不出胶囊，选着的错因没了也就不算（不留空列表）。
  const causes = Object.entries(DICTATION_CAUSES)
    .map(([id, label]) => ({ id: id as DictationCause, label, count: stemItems.filter(item => item.cause?.id === id).length }))
    .filter(item => item.count > 0)
  const activeCause = cause && causes.some(item => item.id === cause) ? cause : null
  // 手机：错过之后隔了一天以上的，今天从头再听一遍（不给看上次的答案）。
  const dueRows = (data?.groups ?? []).flatMap(group => mistakeRows(group.items).map(row => ({ group, row })))
    .filter(({ row }) => dueToday(row, data!.readAt))
  const today = dueRows.slice(0, 3)
  const openedAt = opened ? dueRows.findIndex(item => item.row.key === opened.row.key) : -1
  const nextDue = openedAt >= 0 ? today[openedAt + 1] : undefined
  const shownGroups = (data?.groups ?? [])
    .map(group => ({ ...group, items: group.items.filter(item =>
      (!activeCause || item.cause?.id === activeCause) && (!activeStem || item.stemType?.id === activeStem.id)) }))
    .filter(group => group.items.length > 0)
  function clearStem() {
    setStem(null)
    // 移除筛选的键随之消失，焦点放回弱点概览的展开键，不掉到页面最上头。
    queueMicrotask(() => document.querySelector<HTMLElement>('.mistake-skills-toggle')?.focus())
  }

  return <>
      {!userId && <Notice kind="info">登录后可以看我的错题</Notice>}
      {opened ? <>
        {!opened.fresh && <p className="mistake-opened-meta">
          {rowCauses(opened.row).map(item => <Chip key={item.id}>{item.label}</Chip>)}
          {opened.group.trap && <Chip>{opened.group.trap.label}</Chip>}
          <span>{[`错的是第 ${questionNumbers(opened.row.items)} 题`, opened.row.items.every(item => item.marked) && rowChoice(opened.row) !== '考试错题' && rowChoice(opened.row)].filter(Boolean).join(' · ')}</span>
        </p>}
        {opened.status === 'loading' ? <Notice kind="waiting">正在打开这道题</Notice>
          : opened.status === 'error' ? <Notice kind="error" action={{ label: '重试', onClick: () => void open(opened.row, opened.group) }}>这道题暂时打不开。</Notice>
          : units[0] && <NotebookWorkspace key={opened.row.key + (opened.fresh ? ':fresh' : '')} single units={units} current={units[0]} memory={answers}
            finish={!phone ? undefined : nextDue ? { label: '下一道错题', onClick: () => void open(nextDue.row, nextDue.group, true) } : { label: '回到错题列表', onClick: close }}
            answerKeyFor={answerKey} onChoose={() => {}} onAudio={registerAudio}
            similar={{ userId, focus: opened.group.trap && opened.group.trap.id !== 'other' ? 'trap' : 'similar' }} />}
      </> : waiting ? <SkeletonGate pending={pending} phase={waitPhase} label="正在读取错题" skeleton={<RowListSkeleton rows={4} detail />} />
      : loadError ? <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: () => { setLoadError(''); setAttempt(value => value + 1) } }}>{loadError}</EmptyState>
      : data && (data.total === 0
        ? <EmptyState scene="mistakes" action={{ label: '去听力题本', onClick: onEmpty }}>还没有错题。</EmptyState>
        : <>
        {phone && dueRows.length > 0 && <section className="lphone-today lphone-due" aria-labelledby="lphone-due">
          <div className="lphone-today-text"><h3 id="lphone-due">今天重练 {today.length} 段</h3>
            <p>先遮住答案再听一遍，隔几天做对了才算真会。</p></div>
          <Button tone="primary" size="pill" onClick={() => void open(dueRows[0].row, dueRows[0].group, true)}>开始重练</Button>
        </section>}
        <MistakeSkillsOverview mistakesByStem={mistakesByStem} onOnly={id => {
          const label = allItems.find(item => item.stemType?.id === id)?.stemType?.label
          if (label) setStem({ id, label })
        }} />
        {(activeStem || causes.length > 0) && <div className="mistake-filters">
          {/* 已选筛选点了是「移除这个筛选」，是动作，照 DESIGN.md 胶囊一节归 Button（先例：ConciergeDesk 已激活筛选）。 */}
          {activeStem && <Button tone="strong" size="sm" className="mistake-stem-filter" onClick={clearStem}
            aria-label={`只看${activeStem.label} ${stemItems.length} 道，移除这个筛选`}>
            只看{activeStem.label} {stemItems.length} 道<span aria-hidden="true"> ×</span>
          </Button>}
          {causes.length > 0 && <div className="mistake-causes" role="group" aria-label="按错因看">
            <ChipToggle pressed={activeCause === null} onClick={() => setCause(null)}>全部 {stemItems.length}</ChipToggle>
            {causes.map(item => <ChipToggle key={item.id} pressed={activeCause === item.id}
              onClick={() => setCause(value => value === item.id ? null : item.id)}>{item.label} {item.count}</ChipToggle>)}
            <InfoButton question="错因从哪来？" topic="错因">
              <p>题错了以后，在解析里点「听写这句」把证据原句写下来，对照后就知道是哪种错。</p>
              {causes.map(item => <p key={item.id}><b>{item.label}</b>：{DICTATION_CAUSE_HINTS[item.id]}</p>)}
            </InfoButton>
          </div>}
        </div>}
        {shownGroups.map(group => <section key={group.trap?.id ?? 'unlabelled'} className="mistake-group"
          aria-labelledby={`mistake-group-${group.trap?.id ?? 'unlabelled'}`}>
          <header className="mistake-group-head">
            <h2 id={`mistake-group-${group.trap?.id ?? 'unlabelled'}`}>{group.trap?.label ?? '未分类'} · {group.items.length} 道</h2>
            {group.trap && <InfoButton question="这类坑是什么？" topic={group.trap.label}><p>{group.trap.hint}</p></InfoButton>}
          </header>
          <RowList aria-labelledby={`mistake-group-${group.trap?.id ?? 'unlabelled'}`}>
            {mistakeRows(group.items).map(row => <Row key={row.key} data-mistake={row.key} action={{
              kind: 'button', label: `${rowTitle(row)} ${paperName(row.items[0])}`, onClick: () => void open(row, group),
            }}>
              <div className="notebook-row-title">
                <span>{rowTitle(row)}</span>
                <span className="notebook-muted">{paperName(row.items[0])}</span>
              </div>
              {rowCauses(row).map(item => <Chip key={item.id}>{item.label}</Chip>)}
              <span className="notebook-muted mistake-row-choice">{rowChoice(row)}</span>
              <RowChevron />
            </Row>)}
          </RowList>
        </section>)}
        {phone && !!data.mastered?.length && <section className="mistake-group" aria-labelledby="mistake-mastered">
          <header className="mistake-group-head"><h2 id="mistake-mastered">练会了 · {data.mastered.length} 道</h2></header>
          <RowList aria-labelledby="mistake-mastered">{data.mastered.map(item => <Row key={`${item.paperId}|${item.questionId}`} data-mistake="">
            <div className="notebook-row-title"><span>{rowTitle({ key: '', items: [item] })}</span><span className="notebook-muted">{paperName(item)}</span></div>
            <span className="notebook-muted lphone-mastered"><Check size={16} aria-hidden="true" />隔天做对了</span></Row>)}</RowList>
        </section>}
        </>)}
  </>
}
