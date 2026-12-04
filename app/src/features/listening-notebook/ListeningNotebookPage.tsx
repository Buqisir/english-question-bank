import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { refreshSession } from '../../auth/session'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { EmptyState } from '../../shared-ui/EmptyState'
import { Menu } from '../../shared-ui/Menu'
import { Notice, type NoticeAction } from '../../shared-ui/Notice'
import { Toast } from '../../shared-ui/Toast'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { moveNotebookItem, NotebookError, notebookErrorCopy, readNotebook, removeNotebookItem, restoreNotebookItem, type NotebookEntry } from './api'
import { NotebookWorkspace, type AnswerState } from './NotebookPractice'
import { NotebookShareDialog } from './NotebookShareDialog'
import './listeningNotebook.css'

type Data = Awaited<ReturnType<typeof readNotebook>>
type Operation = 'up' | 'down' | 'remove' | 'restore'
type Problem = { text: string; action?: NoticeAction; blocksWrites?: boolean }

export function ListeningNotebookPage({ notebookId, userId, shellNav, onBack, onBrowse, onReturnContentReady }: {
  notebookId: string
  userId: string | undefined
  shellNav: AppTopbarNav
  onBack: () => void
  onBrowse: () => void
  onReturnContentReady?: (state: 'pending' | 'ready' | 'unavailable') => void
}) {
  const [data, setData] = useState<Data | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState<{ id: string; operation: Operation } | null>(null)
  const [removed, setRemoved] = useState<string | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [attempt, setAttempt] = useState(0)
  const alive = useRef(false)
  const writePending = useRef(false)
  const emptyShareRevision = useRef(0)
  const heading = useRef<HTMLHeadingElement>(null)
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

  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false; audio.current?.pause() }
  }, [])

  useEffect(() => {
    if (!userId || !notebookId) return
    let current = true
    readNotebook(notebookId).then(result => {
      if (!current || !alive.current) return
      setData(result)
      void ensurePaperFonts(result.items).catch(() => {})
    }).catch(error => {
      if (!current || !alive.current) return
      if (error instanceof NotebookError && error.status === 401) refreshSession()
      else setProblem({ text: notebookErrorCopy(error, '读取题本'), action: { label: '重试', onClick: retryRead } })
    })
    return () => { current = false }
  }, [notebookId, userId, attempt, retryRead])

  useEffect(() => {
    onReturnContentReady?.(data ? 'ready' : problem || !userId || !notebookId ? 'unavailable' : 'pending')
  }, [data, notebookId, onReturnContentReady, problem, userId])

  const items = data?.items ?? []
  const current = items.find(item => item.id === selected) ?? items[0]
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

  function handleShareEmpty() {
    emptyShareRevision.current += 1
    audio.current?.pause()
    setSelected(null)
    setData(value => value && { notebook: { ...value.notebook, itemCount: 0 }, items: [] })
  }

  async function mutate(id: string, operation: Operation) {
    if (!data || !alive.current || writePending.current || problem?.blocksWrites) return
    writePending.current = true
    const revision = emptyShareRevision.current
    if (operation === 'remove' && current?.id === id) audio.current?.pause()
    setBusy({ id, operation })
    setProblem(null)
    const affectedIndex = items.findIndex(item => item.id === id)
    try {
      let updateItems: (current: NotebookEntry[]) => NotebookEntry[]
      if (operation === 'remove') {
        await removeNotebookItem(notebookId, id)
        updateItems = current => current.filter(item => item.id !== id)
      } else if (operation === 'restore') {
        const { item } = await restoreNotebookItem(notebookId, id)
        // An empty share refusal supersedes restores that were already in flight.
        if (!alive.current || revision !== emptyShareRevision.current) return
        updateItems = current => [...current.filter(existing => existing.id !== item.id), item].sort((a, b) => a.position - b.position)
        void ensurePaperFonts(item).catch(() => {})
      } else {
        const { positions } = await moveNotebookItem(notebookId, id, operation)
        const byId = new Map(items.map(item => [item.id, item]))
        if (positions.some(position => !byId.has(position.id))) {
          if (alive.current) retryRead()
          return
        }
        const nextItems = positions.map(position => ({ ...byId.get(position.id)!, position: position.position }))
          .sort((a, b) => a.position - b.position)
        // A concurrent share refusal may already have cleared this item snapshot.
        updateItems = current => current === items ? nextItems : current
      }
      if (!alive.current) return
      setData(value => {
        if (!value) return value
        const nextItems = updateItems(value.items)
        return { notebook: { ...value.notebook, itemCount: nextItems.length }, items: nextItems }
      })
      if (operation === 'remove') {
        const neighbor = items[affectedIndex + 1] ?? items[affectedIndex - 1]
        setSelected(value => {
          const selectedId = items.find(item => item.id === value)?.id ?? items[0]?.id
          return selectedId === id ? neighbor?.id ?? null : value
        })
        setRemoved(id)
      } else if (operation === 'restore') {
        setRemoved(value => value === id ? null : value)
      }
    } catch (error) {
      if (!alive.current) return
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
        setProblem({ text, action: { label: '重试', onClick: () => void mutate(id, operation) } })
      }
    } finally {
      writePending.current = false
      if (alive.current) setBusy(null)
    }
  }

  const answerKey = current && current.availability !== 'unavailable'
    ? `eqb:listening-notebook:${JSON.stringify([userId, notebookId, current.id, current.publication.publicationDigest])}`
    : ''

  return <div className="notebook-page">
    <AppTopbar {...shellNav} pageTitle="听力题本" onBack={onBrowse} onOpenMySpace={onBack} />
    <main className="notebook-shell">
      <div className="notebook-heading">
        <h1 ref={heading} tabIndex={-1}>{data?.notebook.name ?? '听力题本'}</h1>
        {data && <NotebookShareDialog notebookId={notebookId} notebookName={data.notebook.name}
          hasItems={items.length > 0}
          onShareEmpty={handleShareEmpty} emptyReturnFocus={() => heading.current}
          onNotebookUnavailable={handleNotebookUnavailable}
          shareId={data.notebook.shareId ?? null} onShareChange={shareId => {
            if (shareId === null) audio.current?.pause()
            setData(value => value && { ...value, notebook: { ...value.notebook, shareId } })
          }} />}
      </div>
      {problem && <Notice kind="error" action={problem.action}>{problem.text}</Notice>}
      {!userId ? <Notice kind="info">登录后可以打开听力题本</Notice>
        : !notebookId ? <Notice kind="error">缺少题本编号，请从个人空间重新打开。</Notice>
        : !data && !problem && <Notice kind="waiting">正在读取题本</Notice>}
      {data && !items.length && <EmptyState illustration="board-list" action={{ label: '去选听力题', onClick: onBrowse }}>
        题本里还没有题。打开一份整卷，就可以加入听力题。
      </EmptyState>}
      {current && <NotebookWorkspace items={items} current={current} answerKey={answerKey} memory={answers.current}
        onChoose={choose} onAudio={registerAudio} audioBlocked={busy?.operation === 'remove' && busy.id === current.id}
        renderItemActions={(id, title, row) => <Menu label={`${title}的更多操作`} gapClick={false} items={[
          { key: 'up', label: '上移', disabled: writesDisabled || row === 0, onSelect: () => void mutate(id, 'up') },
          { key: 'down', label: '下移', disabled: writesDisabled || row === items.length - 1, onSelect: () => void mutate(id, 'down') },
          { key: 'remove', label: '移出题本', tone: 'danger', disabled: writesDisabled, onSelect: () => void mutate(id, 'remove') },
        ]} />} />}
    </main>
    <Toast message={removed ? '已移出听力题' : null} token={removed} duration={6000} onClose={() => setRemoved(null)}
      action={data && removed && !problem?.blocksWrites ? { label: '撤销', busy: busy?.operation === 'restore', onClick: () => void mutate(removed, 'restore') } : undefined} />
  </div>
}
