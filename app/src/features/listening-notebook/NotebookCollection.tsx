import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useCurrentUser } from '../../auth/AuthGate'
import { refreshSession } from '../../auth/session'
import { Button } from '../../shared-ui/Button'
import { Dialog } from '../../shared-ui/Dialog'
import { EmptyState } from '../../shared-ui/EmptyState'
import { TextField } from '../../shared-ui/Field'
import { Menu } from '../../shared-ui/Menu'
import { Notice } from '../../shared-ui/Notice'
import { Row, RowList } from '../../shared-ui/Row'
import { planFocusAfterRemoval } from '../../shared-ui/focusAfterRemoval'
import { createNotebook, deleteNotebook, listNotebooks, NotebookError, notebookErrorCopy, notebookHref, renameNotebook, validNotebookName, type Notebook } from './api'
import './listeningNotebook.css'

type Edit = { kind: 'create' } | { kind: 'rename' | 'delete'; notebook: Notebook }

export function NotebookCollection({ onOpen }: { onOpen: (id: string) => void }) {
  const userId = useCurrentUser()?.id
  const [notebooks, setNotebooks] = useState<Notebook[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [edit, setEdit] = useState<Edit | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const returnFocus = useRef<() => HTMLElement | null>(() => null)
  const writing = useRef(false)
  const mountedUser = useRef<string | undefined>(undefined)
  const listRefresh = useRef<{ request: () => void; pause: () => void; resume: () => void } | null>(null)
  const refreshNotebookSession = useCallback(() => {
    setNotebooks(null)
    refreshSession()
  }, [])

  useLayoutEffect(() => {
    mountedUser.current = userId
    return () => { mountedUser.current = undefined }
  }, [userId])

  useEffect(() => {
    if (!userId) return
    let inFlight: AbortController | null = null
    let paused = false
    let needsRead = true
    const visible = () => document.visibilityState === 'visible'
    let wasAway = !visible() || !document.hasFocus()

    function read() {
      if (!needsRead || paused || inFlight || !visible()) return
      needsRead = false
      const controller = new AbortController()
      inFlight = controller
      void listNotebooks(controller.signal).then(result => {
        if (controller.signal.aborted || mountedUser.current !== userId) return
        if (!result.userId) throw new Error('Notebook list response is missing its user id')
        if (result.userId !== userId) {
          needsRead = false
          refreshNotebookSession()
          return
        }
        setNotebooks(result.notebooks)
        setLoadError('')
      }).catch(reason => {
        if (controller.signal.aborted || mountedUser.current !== userId) return
        if (reason instanceof NotebookError && reason.status === 401) {
          needsRead = false
          refreshNotebookSession()
          return
        }
        setLoadError(notebookErrorCopy(reason, '读取题本'))
      }).finally(() => {
        if (inFlight !== controller) return
        inFlight = null
        read()
      })
    }

    const request = () => {
      needsRead = true
      read()
    }
    const markAway = () => { wasAway = true }
    const onReturn = () => {
      if (!visible() || !document.hasFocus() || !wasAway) return
      // A tab change can fire both focus and visibilitychange for the same return.
      wasAway = false
      request()
    }
    const onVisibility = () => {
      if (visible()) onReturn()
      else markAway()
    }
    listRefresh.current = {
      request,
      pause: () => {
        paused = true
        if (!inFlight) return
        // A response started before an edit must never replace the post-write list.
        inFlight.abort()
        inFlight = null
        needsRead = true
      },
      resume: () => {
        paused = false
        read()
      },
    }
    window.addEventListener('blur', markAway)
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onVisibility)
    read()
    return () => {
      window.removeEventListener('blur', markAway)
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onVisibility)
      inFlight?.abort()
      inFlight = null
      listRefresh.current = null
    }
  }, [refreshNotebookSession, userId])

  function openEdit(next: Edit, trigger: HTMLElement | null) {
    listRefresh.current?.pause()
    returnFocus.current = () => trigger?.isConnected ? trigger : heading.current
    setName(next.kind === 'rename' ? next.notebook.name : '')
    setError('')
    setEdit(next)
  }

  function closeEdit() {
    if (writing.current) return
    setEdit(null)
    listRefresh.current?.resume()
  }

  async function save() {
    if (!userId || !edit || writing.current || (edit.kind !== 'delete' && !validNotebookName(name))) return
    writing.current = true
    setBusy(true)
    setError('')
    let saved = false
    try {
      if (edit.kind === 'delete') {
        const trigger = returnFocus.current()
        const nextFocus = trigger && planFocusAfterRemoval(trigger, {
          item: '[data-notebook-id]', key: 'data-notebook-id', control: '.notebook-menu-trigger',
          fallback: () => heading.current,
        })
        await deleteNotebook(edit.notebook.id)
        if (mountedUser.current !== userId) return
        if (nextFocus) returnFocus.current = nextFocus
        setNotebooks(items => items?.filter(item => item.id !== edit.notebook.id) ?? null)
      } else {
        const { notebook } = edit.kind === 'create' ? await createNotebook(name, userId) : await renameNotebook(edit.notebook.id, name)
        if (mountedUser.current !== userId) return
        setNotebooks(items => [notebook, ...(items ?? []).filter(item => item.id !== notebook.id)])
      }
      saved = true
    } catch (reason) {
      if (mountedUser.current !== userId) return
      if (reason instanceof NotebookError && (reason.status === 401 || reason.code === 'LISTENING_NOTEBOOK_ACTOR_CHANGED')) {
        refreshNotebookSession()
      } else {
        setError(notebookErrorCopy(reason, edit.kind === 'delete' ? '删除题本' : '保存题本'))
      }
    } finally {
      if (mountedUser.current === userId) {
        writing.current = false
        setBusy(false)
        if (saved) closeEdit()
      }
    }
  }

  const deleting = edit?.kind === 'delete'
  return <main className="notebook-collection" aria-labelledby="notebook-collection-heading">
    <div className="notebook-heading">
      <h2 id="notebook-collection-heading" ref={heading} tabIndex={-1}>听力题本</h2>
      {!!notebooks?.length && <Button tone="primary" onClick={event => openEdit({ kind: 'create' }, event.currentTarget)}>新建题本</Button>}
    </div>
    {loadError ? <Notice kind="error" action={{ label: '重试', onClick: () => {
      setLoadError('')
      listRefresh.current?.request()
    } }}>{loadError}</Notice> : !notebooks && <Notice kind="waiting">正在读取听力题本</Notice>}
    {notebooks?.length === 0 && <EmptyState illustration="board-list" action={{
      label: '新建题本', onClick: () => openEdit({ kind: 'create' }, document.activeElement as HTMLElement | null),
    }}>还没有听力题本。新建一本后，可以从整卷加入听力题。</EmptyState>}
    {!!notebooks?.length && <RowList aria-labelledby="notebook-collection-heading">
      {notebooks.map(notebook => <Row key={notebook.id} data-notebook-id={notebook.id} action={{
        kind: 'link', href: notebookHref(notebook.id), label: notebook.name, onNavigate: () => onOpen(notebook.id),
      }}>
        <span className="notebook-row-title">{notebook.name}</span>
        <span className="notebook-muted">{notebook.itemCount} 题</span>
        <Menu label={`${notebook.name}的更多操作`} triggerClassName="notebook-menu-trigger" gapClick={false} items={[
          { key: 'rename', label: '重命名', restoreFocus: false, onSelect: (_, trigger) => openEdit({ kind: 'rename', notebook }, trigger) },
          { key: 'delete', label: '删除题本', tone: 'danger', restoreFocus: false, onSelect: (_, trigger) => openEdit({ kind: 'delete', notebook }, trigger) },
        ]} />
      </Row>)}
    </RowList>}
    <Dialog
      open={edit !== null} onClose={closeEdit} busy={busy} size={deleting ? 'sm' : 'md'}
      tone={deleting ? 'alert' : 'dialog'} returnFocus={() => returnFocus.current()}
      title={deleting ? `删除「${edit.notebook.name}」？` : edit?.kind === 'rename' ? '重命名题本' : '新建题本'}
      description={deleting ? (edit.notebook.itemCount ? `题本及其中的 ${edit.notebook.itemCount} 道题将永久删除。` : '题本将永久删除。') : undefined}
      cancel={{ label: '取消' }}
      confirm={{ label: deleting ? '删除题本' : edit?.kind === 'rename' ? '保存名称' : '创建题本',
        busy, disabled: !deleting && !validNotebookName(name) }}
      onSubmit={event => { event.preventDefault(); void save() }}
    >
      {!deleting && <TextField label="题本名称" value={name}
        error={name.trim() && !validNotebookName(name) ? '题本名称最多 100 个字符。' : undefined}
        disabled={busy} onChange={event => setName(event.target.value)} />}
      {error && <Notice kind="error" danger>{error}</Notice>}
    </Dialog>
  </main>
}
