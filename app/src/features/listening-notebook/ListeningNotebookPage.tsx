import { PageName } from '../../components/PageName.tsx'
import { MySpaceBackLink } from '../my-space/MySpaceBackLink'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { refreshSession } from '../../auth/session'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { EmptyState } from '../../shared-ui/EmptyState'
import { Menu } from '../../shared-ui/Menu'
import { Notice, type NoticeAction } from '../../shared-ui/Notice'
import { PaperGroupSkeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import { surfaceProps } from '../../shared-ui/surfaceProps.ts'
import { Toast } from '../../shared-ui/Toast'
import { UnitTrack } from '../../shared-ui/UnitTrack'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { listNotebooks, moveNotebookItem, NotebookError, notebookErrorCopy, readNotebook, removeNotebookItem, reorderNotebookItems,
  restoreNotebookItem, transferNotebookItems, undoNotebookTransfer, validNotebookName, type NotebookEntry, type Notebook, type NotebookTransfer } from './api'
import { NotebookWorkspace } from './NotebookPractice'
import { practiceUnits, type AnswerState, type PracticeItem, type PracticeUnit } from './practiceUnits'
import { readUnitProgress, unitProgressOf, withCheck, type UnitProgress } from './unitProgress'
import { withUnsentChecks } from './unsentPractice'
import { onStudyOutboxSent, pendingRecords } from '../../services/studyOutbox.ts'
import { NotebookShareDialog } from './NotebookShareDialog'
import { applyNotebookAnswers, queueNotebookAnswer, readNotebookAnswers } from '../learner-resume/notebookAnswers'
import { Headphones } from '../../icons'
import { ButtonLink } from '../../shared-ui/Button'
import { replayHref } from '../listening-today/api'
import { Dialog } from '../../shared-ui/Dialog'
import { TextField } from '../../shared-ui/Field'
import { paperName } from '../../../../shared/paper-title/shortPaperTitle.mjs'
import { NotebookHome, type Tally } from './phone/NotebookHome'
import { PracticeScreen } from './phone/PracticeScreen'
import { useHistoryLayer, usePhone } from './phone/historyLayer'
import './listeningNotebook.css'
import './phone/listeningPhone.css'

const notebookAnswerKey = (userId: string | undefined, notebookId: string, itemId: string, digest: string) =>
  `eqb:listening-notebook:${JSON.stringify([userId, notebookId, itemId, digest])}`

type Data = Awaited<ReturnType<typeof readNotebook>>
type Operation = 'up' | 'down' | 'remove' | 'restore'
type Problem = { text: string; gone?: boolean; action?: NoticeAction; blocksWrites?: boolean }

type PageProps = {
  notebookId: string
  userId: string | undefined
  shellNav: AppTopbarNav
  onBack: () => void
  onBrowse: () => void
  onReturnContentReady?: (state: 'pending' | 'ready' | 'unavailable') => void
}

/** 自己的一本听力题本。「我的错题」有自己的地址（?view=mistakes，features/mistakes/MistakesPage）。 */
export function ListeningNotebookPage(props: PageProps) {
  return <NotebookPage {...props} />
}

function NotebookPage({ notebookId, userId, shellNav, onBack, onBrowse, onReturnContentReady }: PageProps) {
  const [data, setData] = useState<Data | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  // 手机：先到题本首页，点开一段再进做题（整屏，顶栏只剩退出和进度）。
  const phone = usePhone()
  const task = useHistoryLayer('notebook-practice')
  const [tally, setTally] = useState<Tally | null>(null)
  const [others, setOthers] = useState<Notebook[] | null>(null)
  /** 刚换走的几段：提示里能撤销。 */
  const [moved, setMoved] = useState<{ text: string; receipt: NotebookTransfer } | null>(null)
  const [undoing, setUndoing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [naming, setNaming] = useState<PracticeUnit[] | null>(null)
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState<{ ids: string[]; operation: Operation } | null>(null)
  const [removed, setRemoved] = useState<string[] | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [attempt, setAttempt] = useState(0)
  const alive = useRef(false)
  const writePending = useRef(false)
  /** 正在存的新顺序：连着拖几下时，只把最后的样子再存一次；别的写入排在它后面。 */
  const ordering = useRef<{ wanted: string[] | null; done: Promise<void> } | null>(null)
  const audio = useRef<HTMLAudioElement | null>(null)
  const answers = useRef(new Map<string, AnswerState>())
  const registerAudio = useCallback((node: HTMLAudioElement | null) => {
    if (audio.current !== node) audio.current?.pause()
    audio.current = node
  }, [])

  const retryRead = useCallback(() => {
    audio.current?.pause()
    setProblem(null)
    setData(null)
    setAttempt(value => value + 1)
  }, [])

  // 上层每次渲染都给新的 onBack，读题本的 effect 不跟着它重跑。
  const onBackRef = useRef(onBack)
  useLayoutEffect(() => { onBackRef.current = onBack })

  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false; audio.current?.pause() }
  }, [])

  useEffect(() => {
    if (!userId || !notebookId) return
    let current = true
    // 换设备不丢（个人空间 N5）：和读题本同时取服务器上没核对的作答；题本到了最多再等它 0.8 秒，
    // 慢网上不为它拖住页面，晚到的就不用了（本机那份照用）。
    const resume = new AbortController()
    const serverAnswers = readNotebookAnswers(notebookId, resume.signal)
    readNotebook(notebookId).then(async result => {
      const answers = await Promise.race([serverAnswers, new Promise<null>(done => setTimeout(() => done(null), 800))])
      if (!current || !alive.current) return
      if (answers) applyNotebookAnswers(notebookId, answers, (itemId, digest) => notebookAnswerKey(userId, notebookId, itemId, digest))
      setData(result)
      void ensurePaperFonts(result.items).catch(() => {})
    }).catch(error => {
      if (!current || !alive.current) return
      if (error instanceof NotebookError && error.status === 401) refreshSession()
      // 题本不存在（BUB-332）：说明并给「回到题本列表」，不给「重试」，再读也是没有。
      else if (error instanceof NotebookError && error.status === 404) {
        setProblem({ text: '这个题本不存在或已被删除。', gone: true, blocksWrites: true, action: { label: '回到题本列表', onClick: () => onBackRef.current() } })
      } else setProblem({ text: notebookErrorCopy(error, '读取题本'), action: { label: '重试', onClick: retryRead } })
    })
    return () => { current = false; resume.abort() }
  }, [notebookId, userId, attempt, retryRead])

  // 每段材料练过几次（服务器进度，换设备不丢）。读不到就不显示，不挡题本。
  const [progress, setProgress] = useState<Map<string, UnitProgress> | null>(null)
  // 断网时练的还在待发箱里：补传完再读一次。
  const [sentCount, setSentCount] = useState(0)
  useEffect(() => userId ? onStudyOutboxSent(userId, () => setSentCount(value => value + 1)) : undefined, [userId])
  const progressItems = useRef<PracticeItem[]>([])
  useLayoutEffect(() => { progressItems.current = data?.items ?? [] }, [data])
  const itemIds = data?.items.map(item => item.id).sort().join(',') ?? ''
  useEffect(() => {
    if (!userId || !notebookId || !itemIds) return
    const controller = new AbortController()
    void readUnitProgress(notebookId, controller.signal).then(result => {
      if (!result || controller.signal.aborted) return
      // 本机刚核对的不是在待发箱里，就是已经传到（传到后会再读一次），所以服务器的加上没传的就是全部。
      setProgress(withUnsentChecks(result, practiceUnits(progressItems.current), pendingRecords(userId)))
    })
    return () => controller.abort()
  }, [userId, notebookId, itemIds, sentCount])

  const pending = Boolean(userId && notebookId) && !data && !problem
  const waitPhase = useDelayedBusy(pending)
  const waiting = pending || waitPhase === 'waiting'
  useEffect(() => {
    onReturnContentReady?.(waiting ? 'pending' : data ? 'ready' : 'unavailable')
  }, [data, onReturnContentReady, waiting])

  useEffect(() => {
    if (!phone || !userId) return
    let current = true
    listNotebooks().then(result => { if (current) setOthers(result.notebooks.filter(book => book.id !== notebookId)) }).catch(() => {})
    return () => { current = false }
  }, [phone, userId, notebookId])

  const items = data?.items ?? []
  const units = practiceUnits(items)
  const current = units.find(unit => unit.items.some(item => item.id === selected)) ?? units[0]
  const writesDisabled = !!busy || !!problem?.blocksWrites

  function choose(id: string) {
    if (current?.id === id) return
    audio.current?.pause()
    setSelected(id)
  }

  function handleNotebookUnavailable(status: 401 | 404) {
    setRemoved(null)
    if (status === 404) {
      retryRead()
      return
    }
    audio.current?.pause()
    setData(null)
    setProblem(null)
    refreshSession()
  }

  async function mutate(ids: string[], operation: Operation) {
    await ordering.current?.done
    if (!data || !alive.current || writePending.current || problem?.blocksWrites) return
    writePending.current = true
    const [id] = ids
    if (operation === 'remove' && current?.items.some(item => ids.includes(item.id))) audio.current?.pause()
    setBusy({ ids, operation })
    setProblem(null)
    const affectedIndex = units.findIndex(unit => unit.items.some(item => item.id === id))
    // 一段材料几题一起移出、一起撤销；中途失败时已经做完的留着，提示里的「重试」接着做剩下的。
    let done: string[] = []
    const restored: NotebookEntry[] = []
    try {
      let nextItems: NotebookEntry[]
      if (operation === 'remove') {
        for (const target of ids) { await removeNotebookItem(notebookId, target); done = [...done, target] }
        nextItems = items.filter(item => !ids.includes(item.id))
      } else if (operation === 'restore') {
        for (const target of ids) { restored.push((await restoreNotebookItem(notebookId, target)).item); done = [...done, target] }
        nextItems = [...items.filter(existing => !restored.some(item => item.id === existing.id)), ...restored]
          .sort((a, b) => a.position - b.position)
        void ensurePaperFonts(restored).catch(() => {})
      } else {
        const { positions } = await moveNotebookItem(notebookId, id, operation)
        const byId = new Map(items.map(item => [item.id, item]))
        if (positions.some(position => !byId.has(position.id))) {
          if (alive.current) retryRead()
          return
        }
        nextItems = positions.map(position => ({ ...byId.get(position.id)!, position: position.position }))
          .sort((a, b) => a.position - b.position)
      }
      if (!alive.current) return
      setData(value => value && { notebook: value.notebook, items: nextItems })
      if (operation === 'remove') {
        const neighbor = units[affectedIndex + 1] ?? units[affectedIndex - 1]
        setSelected(value => {
          const selectedId = units.find(unit => unit.items.some(item => item.id === value))?.id ?? units[0]?.id
          return selectedId === units[affectedIndex]?.id ? neighbor?.id ?? null : value
        })
        setRemoved(ids)
      } else if (operation === 'restore') {
        setRemoved(value => value?.[0] === id ? null : value)
      }
    } catch (error) {
      if (!alive.current) return
      const remaining = ids.filter(target => !done.includes(target))
      if (done.length) {
        setData(value => value && { notebook: value.notebook, items: operation === 'remove'
          ? value.items.filter(item => !done.includes(item.id))
          : [...value.items, ...restored].sort((a, b) => a.position - b.position) })
      }
      if (error instanceof NotebookError && (error.status === 401 || error.status === 404)) {
        handleNotebookUnavailable(error.status)
        return
      }
      const action = operation === 'remove' ? '移出题目' : operation === 'restore' ? '撤销移出' : '移动题目'
      const text = notebookErrorCopy(error, action)
      if (error instanceof NotebookError && error.code === 'LISTENING_NOTEBOOK_ITEM_ALREADY_ADDED') {
        setRemoved(null)
        setProblem({ text, action: { label: '刷新题本', onClick: retryRead } })
      } else if (operation === 'up' || operation === 'down') {
        // The server may already have committed the swap without a response.
        setProblem({ text, blocksWrites: true, action: { label: '重试', onClick: retryRead } })
      } else {
        setProblem({ text, action: { label: '重试', onClick: () => void mutate(remaining, operation) } })
      }
    } finally {
      writePending.current = false
      if (alive.current) setBusy(null)
    }
  }

  /** 不换页面、不打断，重新读一遍这本题本。 */
  async function reload() {
    const result = await readNotebook(notebookId)
    if (!alive.current) return
    setData(result)
    void ensurePaperFonts(result.items).catch(() => {})
  }

  async function reorder(unitIds: string[]) {
    if (!data || problem?.blocksWrites || (writePending.current && !ordering.current)) return
    const byUnit = new Map(units.map(unit => [unit.id, unit]))
    // 位置照服务器的办法排：还是原来那几个数，换一下归谁；撤销移出时才插得回原处。
    const positions = items.map(item => item.position).sort((a, b) => a - b)
    const next = unitIds.flatMap(id => byUnit.get(id)?.items ?? []).map((item, index) => ({ ...item, position: positions[index] })) as NotebookEntry[]
    setData(value => value && { ...value, items: next })
    const wanted = next.map(item => item.id)
    if (ordering.current) { ordering.current.wanted = wanted; return }
    writePending.current = true
    const queue = { wanted: wanted as string[] | null, done: Promise.resolve() }
    ordering.current = queue
    queue.done = (async () => {
      try {
        while (queue.wanted) {
          const ids = queue.wanted
          queue.wanted = null
          await reorderNotebookItems(notebookId, ids)
        }
      } catch (error) {
        if (!alive.current) return
        // 服务器存没存上说不准，以重新读到的为准。
        const stale = error instanceof NotebookError && error.code === 'LISTENING_NOTEBOOK_ORDER_CONFLICT'
        try {
          await reload()
          if (stale) setNotice('题本刚在别处改过，已经换成最新的')
          else setProblem({ text: notebookErrorCopy(error, '移动题目') })
        } catch {
          setProblem({ text: notebookErrorCopy(error, '移动题目'), blocksWrites: true, action: { label: '重试', onClick: retryRead } })
        }
      } finally {
        ordering.current = null
        writePending.current = false
      }
    })()
    await queue.done
  }

  async function moveTo(to: { notebookId: string } | { name: string }, picked: PracticeUnit[]) {
    await ordering.current?.done
    if (!alive.current || writePending.current || problem?.blocksWrites) return
    const ids = picked.flatMap(unit => unit.items.map(item => item.id))
    writePending.current = true
    setBusy({ ids, operation: 'remove' })
    setProblem(null)
    try {
      const receipt = await transferNotebookItems(notebookId, ids, to)
      if (!alive.current) return
      setData(value => value && { ...value, items: value.items.filter(item => !ids.includes(item.id)) })
      setOthers(value => value && [receipt.notebook, ...value.filter(item => item.id !== receipt.notebook.id)])
      setMoved({ text: `${picked.length} 段换到了「${receipt.notebook.name}」`, receipt })
    } catch (error) {
      if (!alive.current) return
      if (error instanceof NotebookError && error.status === 401) handleNotebookUnavailable(401)
      else setProblem({ text: notebookErrorCopy(error, '移动题目'), blocksWrites: true, action: { label: '刷新题本', onClick: retryRead } })
    } finally {
      writePending.current = false
      if (alive.current) setBusy(null)
    }
  }

  async function undoMove(receipt: NotebookTransfer) {
    if (undoing) return
    setUndoing(true)
    try {
      const { deleted } = await undoNotebookTransfer(notebookId, receipt)
      await reload()
      if (!alive.current) return
      setOthers(value => value && (deleted ? value.filter(book => book.id !== receipt.notebook.id) : value))
      setMoved(null)
      listNotebooks().then(result => { if (alive.current) setOthers(result.notebooks.filter(book => book.id !== notebookId)) }).catch(() => {})
    } catch (error) {
      if (!alive.current) return
      setMoved(null)
      setProblem({ text: notebookErrorCopy(error, '撤销移出'), action: { label: '刷新题本', onClick: retryRead } })
    } finally {
      if (alive.current) setUndoing(false)
    }
  }

  /** 从头再听一遍：遮住上次的答案。作答记在内存里，盖过本机存的那份。 */
  function startOver(unitId: string) {
    for (const item of units.find(unit => unit.id === unitId)?.items ?? []) {
      if (item.availability !== 'unavailable') answers.current.set(notebookAnswerKey(userId, notebookId, item.id, item.publication.publicationDigest), { choice: null, checked: false })
    }
  }

  const unitChecked = (unit: PracticeUnit, attempts: { entry: { question: { answer: string | null } }; choice: string | null }[]) => {
    const wrongs = attempts.filter(({ entry, choice }) => entry.question.answer && choice !== entry.question.answer).length
    setTally(value => ({ units: (value?.units ?? 0) + 1, total: (value?.total ?? 0) + attempts.length, right: (value?.right ?? 0) + attempts.length - wrongs }))
    setProgress(previous => {
      if (!previous) return previous
      const next = withCheck(unitProgressOf(previous, unit), attempts.length, wrongs, new Date().toISOString())
      return new Map([...previous, ...unit.items.map(item => [item.id, next] as const)])
    })
  }

  const controls = data && <>
    {/* 伴听连播（听力题本后续规划 E 部分）：只放这本里做过题的材料。 */}
    {items.length > 0 && <ButtonLink tone="quiet" icon={<Headphones size={16} />} href={replayHref(notebookId)}>连着听</ButtonLink>}
    <NotebookShareDialog notebookId={notebookId} notebookName={data.notebook.name}
      onNotebookUnavailable={handleNotebookUnavailable}
      shareId={data.notebook.shareId ?? null} onShareChange={shareId => {
        if (shareId === null) audio.current?.pause()
        setData(value => value && { ...value, notebook: { ...value.notebook, shareId } })
      }} />
  </>

  const workspace = !waiting && current && <NotebookWorkspace units={units} current={current} memory={answers.current}
    answerKeyFor={item => notebookAnswerKey(userId, notebookId, item.id, item.publication.publicationDigest)}
    onAnswer={(item, answer) => queueNotebookAnswer(notebookId, item, answer)}
    onChoose={choose} onAudio={registerAudio}
    finish={phone ? { label: '回到题本', onClick: task.leave } : undefined}
    similar={{ userId, notebookId, onItemsAdded: (target, added) => {
      // 加到这本题本时，题单马上多出这段；加到别的题本不动这里。
      if (target !== notebookId || !alive.current) return
      setData(value => value && { ...value, items: [...value.items.filter(item => !added.some(next => next.id === item.id)), ...added]
        .sort((a, b) => a.position - b.position) })
      void ensurePaperFonts(added).catch(() => {})
    } }}
    progress={progress ?? undefined}
    onUnitChecked={unitChecked}
    audioBlocked={busy?.operation === 'remove' && current.items.some(item => busy.ids.includes(item.id))}
    renderUnitActions={(unit, row) => {
      const ids = unit.items.map(item => item.id)
      // 一段材料有几题时按整段移出（按材料收的规格第 6 节第 2 步）；整段上移下移以后再做，先只给单题的。
      const single = ids.length === 1
      return <Menu label={`${unit.title}的更多操作`} gapClick={false} items={[
        ...single ? [
          { key: 'up', label: '上移', disabled: writesDisabled || row === 0, onSelect: () => void mutate(ids, 'up') },
          { key: 'down', label: '下移', disabled: writesDisabled || row === units.length - 1, onSelect: () => void mutate(ids, 'down') },
        ] : [],
        { key: 'remove', label: single ? '移出题本' : '整段移出题本', tone: 'danger', disabled: writesDisabled,
          onSelect: () => void mutate(ids, 'remove') },
      ]} />
    }} />

  const lead = current?.items[0]
  if (phone && task.open && workspace && lead) {
    const at = units.indexOf(current)
    return <PracticeScreen onExit={() => { audio.current?.pause(); task.leave() }} title={current.title.split(' · ')[0].replace('段材料', '段')}
      detail={lead.availability !== 'unavailable' ? paperName(lead.source.paperId, lead.paperTitle) : undefined}
      progress={`${at + 1}/${units.length}`}
      track={<UnitTrack current={at} marks={units.map(unit => {
        const last = progress ? unitProgressOf(progress, unit) : undefined
        return !last?.sessions ? 'new' : last.lastWrongs ? 'wrong' : 'right'
      })} />}>{workspace}</PracticeScreen>
  }

  return <div className="notebook-page">
    <PageName name={data?.notebook.name} />
    <AppTopbar {...shellNav} pageTitle="听力题本" onBack={onBrowse} onOpenMySpace={onBack} mySpaceHref="/?view=my-space&spaceSection=listening-notebooks" onReturnToMySpace={onBack} pageWidth="wide" />
    <main {...pageColumnProps('wide', 'notebook-shell')}>
      {!(phone && current) && <div className="notebook-title-block">
        {shellNav.onOpenMySpace && <MySpaceBackLink onOpenHome={shellNav.onOpenMySpace} />}
      <div className="notebook-heading">
        <h1>{data?.notebook.name ?? '听力题本'}</h1>
        {data && <span className="notebook-controls">{controls}</span>}
      </div>
      </div>}
      {data && problem && <Notice kind="error" action={problem.action}>{problem.text}</Notice>}
      {!userId ? <Notice kind="info">登录后可以打开听力题本</Notice>
        : !notebookId ? <EmptyState scene="gone" role="alert" action={{ label: '回到题本列表', onClick: onBack }}>没找到这个题本。</EmptyState>
        : waiting ? <SkeletonGate pending={pending} phase={waitPhase} label="正在读取题本" skeleton={
          <div {...surfaceProps({ variant: 'sheet', padding: 'md' })} aria-hidden="true"><PaperGroupSkeleton /></div>} />
        : !data && problem && <EmptyState scene={problem.gone ? 'gone' : 'offline'} role="alert" action={problem.action}>{problem.text}</EmptyState>}
      {!waiting && data && !items.length && <EmptyState scene="listening" action={{ label: '去选听力题', onClick: onBrowse }}>
        题本里还没有题。
      </EmptyState>}
      {phone && !waiting && data && current ? <NotebookHome name={data.notebook.name} units={units} progress={progress} tally={tally} others={others}
        busy={writesDisabled} actions={controls} onOpen={(id, fresh) => { if (fresh) startOver(id); choose(id); task.enter() }}
        onReorder={ids => void reorder(ids)} onRemove={picked => void mutate(picked.flatMap(unit => unit.items.map(item => item.id)), 'remove')}
        onMoveTo={(book, picked) => void moveTo({ notebookId: book.id }, picked)} onCreateFor={picked => { setNewName(''); setNaming(picked) }} /> : workspace}
    </main>
    <Dialog open={naming !== null} onClose={() => setNaming(null)} title="新建题本" size="md" cancel={{ label: '取消' }}
      confirm={{ label: '创建并换过去', disabled: !validNotebookName(newName) }}
      onSubmit={event => {
        event.preventDefault()
        const picked = naming
        if (!picked || !validNotebookName(newName)) return
        setNaming(null)
        void moveTo({ name: newName.trim() }, picked)
      }}>
      <TextField label="题本名称" value={newName} onChange={event => setNewName(event.target.value)} />
    </Dialog>
    <Toast message={moved?.text ?? null} token={moved} duration={6000} onClose={() => setMoved(null)}
      action={moved ? { label: '撤销', busy: undoing, onClick: () => void undoMove(moved.receipt) } : undefined} />
    <Toast kind="info" message={notice} token={notice} duration={4000} onClose={() => setNotice(null)} />
    <Toast message={removed ? (removed.length > 1 ? `已移出这段材料（${removed.length} 题）` : '已移出听力题') : null}
      token={removed?.join('|') ?? null} duration={6000} onClose={() => setRemoved(null)}
      action={data && removed && !problem?.blocksWrites ? { label: '撤销', busy: busy?.operation === 'restore', onClick: () => void mutate(removed, 'restore') } : undefined} />
  </div>
}
