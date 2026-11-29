import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { Button } from '../../shared-ui/Button'
import { EmptyState } from '../../shared-ui/EmptyState'
import { Menu } from '../../shared-ui/Menu'
import { Notice, type NoticeAction } from '../../shared-ui/Notice'
import { Row, RowList } from '../../shared-ui/Row'
import { Surface } from '../../shared-ui/Surface'
import { Toast } from '../../shared-ui/Toast'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { moveNotebookItem, NotebookError, notebookErrorCopy, readNotebook, removeNotebookItem, restoreNotebookItem, type NotebookEntry } from './api'
import { NotebookPractice } from './NotebookPractice'
import './listeningNotebook.css'

type Data = Awaited<ReturnType<typeof readNotebook>>
type Operation = 'up' | 'down' | 'remove' | 'restore'
type Problem = { text: string; action?: NoticeAction }

function entryTitle(item: NotebookEntry) {
  return item.availability === 'unavailable' ? '原题暂不可用' : `第 ${item.question.questionNo} 题`
}

export function ListeningNotebookPage({ notebookId, userId, shellNav, onBack, onBrowse }: {
  notebookId: string
  userId: string | undefined
  shellNav: AppTopbarNav
  onBack: () => void
  onBrowse: () => void
}) {
  const [data, setData] = useState<Data | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState<{ id: string; operation: Operation } | null>(null)
  const [removed, setRemoved] = useState<string | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [attempt, setAttempt] = useState(0)
  const alive = useRef(false)
  const writePending = useRef(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  const answers = useRef(new Map<string, { choice: string | null; checked: boolean }>())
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
      if (!current) return
      setData(result)
      void ensurePaperFonts(result.items).catch(() => {})
    }).catch(error => {
      if (current) setProblem({ text: notebookErrorCopy(error, '读取题本'), action: { label: '重试', onClick: retryRead } })
    })
    return () => { current = false }
  }, [notebookId, userId, attempt, retryRead])

  const items = data?.items ?? []
  const current = items.find(item => item.id === selected) ?? items[0]
  const index = items.findIndex(item => item.id === current?.id)

  function choose(id: string) {
    if (current?.id === id) return
    audio.current?.pause()
    setSelected(id)
  }

  async function mutate(id: string, operation: Operation) {
    if (!data || !alive.current || writePending.current) return
    writePending.current = true
    if (operation === 'remove' && current?.id === id) audio.current?.pause()
    setBusy({ id, operation })
    setProblem(null)
    const affectedIndex = items.findIndex(item => item.id === id)
    try {
      let nextItems: NotebookEntry[]
      if (operation === 'remove') {
        await removeNotebookItem(notebookId, id)
        nextItems = items.filter(item => item.id !== id)
      } else if (operation === 'restore') {
        const { item } = await restoreNotebookItem(notebookId, id)
        nextItems = [...items.filter(existing => existing.id !== item.id), item].sort((a, b) => a.position - b.position)
        void ensurePaperFonts(item).catch(() => {})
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
      setData({ notebook: data.notebook, items: nextItems })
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
      const action = operation === 'remove' ? '移出题目' : operation === 'restore' ? '撤销移出' : '移动题目'
      const text = notebookErrorCopy(error, action)
      if (error instanceof NotebookError && error.code === 'LISTENING_NOTEBOOK_ITEM_ALREADY_ADDED') {
        setRemoved(null)
        setProblem({ text, action: { label: '刷新题本', onClick: retryRead } })
      } else {
        setProblem({ text, action: error instanceof NotebookError && error.status === 404
          ? { label: '刷新题本', onClick: retryRead }
          : { label: '重试', onClick: () => void mutate(id, operation) } })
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
      <h1>{data?.notebook.name ?? '听力题本'}</h1>
      {problem && <Notice kind="error" action={problem.action}>{problem.text}</Notice>}
      {!userId ? <Notice kind="info">登录后可以打开听力题本</Notice>
        : !notebookId ? <Notice kind="error">缺少题本编号，请从个人空间重新打开。</Notice>
        : !data && !problem && <Notice kind="waiting">正在读取题本</Notice>}
      {data && !items.length && <EmptyState illustration="board-list" action={{ label: '去选听力题', onClick: onBrowse }}>
        题本里还没有题。打开一份整卷，就可以加入听力题。
      </EmptyState>}
      {current && <div className="notebook-workspace">
        <nav aria-label="题单">
          <div className="notebook-heading">
            <h2>题单</h2>
            <span className="notebook-muted">{items.length} 题</span>
          </div>
          <RowList className="notebook-question-list" gapClick={false}>
            {items.map((item, row) => <Row key={item.id} aria-current={item.id === current.id ? 'true' : undefined}
              data-notebook-item={item.id} action={{ kind: 'button', label: entryTitle(item),
                onClick: () => choose(item.id), controls: 'listening-practice' }}>
              <div className="notebook-row-title">
                <span>{entryTitle(item)}</span>
                {item.availability !== 'unavailable' && item.paperTitle && <span className="notebook-muted">{item.paperTitle}</span>}
              </div>
              <Menu label={`${entryTitle(item)}的更多操作`} gapClick={false} items={[
                { key: 'up', label: '上移', disabled: !!busy || row === 0, onSelect: () => void mutate(item.id, 'up') },
                { key: 'down', label: '下移', disabled: !!busy || row === items.length - 1, onSelect: () => void mutate(item.id, 'down') },
                { key: 'remove', label: '移出题本', tone: 'danger', disabled: !!busy, onSelect: () => void mutate(item.id, 'remove') },
              ]} />
            </Row>)}
          </RowList>
        </nav>
        <Surface as="section" variant="board" padding="md" className="notebook-practice" id="listening-practice" aria-labelledby="notebook-question">
          <div>
            <h2 id="notebook-question">{entryTitle(current)}</h2>
            {current.availability !== 'unavailable' && current.paperTitle && <p className="notebook-muted">{current.paperTitle}</p>}
          </div>
          {current.availability !== 'unavailable' && <NotebookPractice key={`${answerKey}:${current.availability}`} memory={answers.current}
            answerKey={answerKey} entry={current} onAudio={registerAudio}
            audioBlocked={busy?.operation === 'remove' && busy.id === current.id} />}
          <div className="notebook-controls notebook-turn">
            <Button tone="strong" disabled={index <= 0} onClick={() => choose(items[index - 1].id)}>上一题</Button>
            <Button tone="strong" disabled={index >= items.length - 1} onClick={() => choose(items[index + 1].id)}>下一题</Button>
          </div>
        </Surface>
      </div>}
    </main>
    <Toast message={removed ? '已移出听力题' : null} token={removed} duration={6000} onClose={() => setRemoved(null)}
      action={removed ? { label: '撤销', busy: busy?.operation === 'restore', onClick: () => void mutate(removed, 'restore') } : undefined} />
  </div>
}
