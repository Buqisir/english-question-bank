/**
 * 字帖列表（字帖二期：个人空间「我的东西」的字帖板点进来）。列出这个账号存过的全部字帖，
 * 整行打开编辑器；「⋯」里改名、复制一份、删除。接口 /api/workshop/documents?tool=copybook 只给标题和时间，不读配方。
 * 写法照草稿卷列表（DraftShelfPage）：共用 RowList / Row、Menu、Dialog、TextField、EmptyState、Notice、Skeleton，
 * 页题上方 MySpaceBackLink 回个人空间首页，不另写构件。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { Copy, PaperLined, Pencil, Plus, Trash } from '../../icons'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { Row, RowList } from '../../shared-ui/Row.tsx'
import { Menu } from '../../shared-ui/Menu.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { TextField } from '../../shared-ui/Field.tsx'
import { ButtonLink } from '../../shared-ui/Button.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { Notice, type NoticeKind } from '../../shared-ui/Notice.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { relativeTimeLabel } from '../../concierge/recentlyOpened.ts'
import {
  clampCopybookTitle, deleteCopybookDocument, duplicateCopybookDocument, fetchCopybookShelf, renameCopybookDocument,
  type CopybookShelfItem,
} from '../../services/copybookShelf.ts'
import { onCopybookSaved } from '../../services/copybookSaver.ts'
import { describeError } from '../shared/errorCopy'
import { mySpaceCopy as copy } from './mySpaceCopy.ts'
import { MySpaceBackLink } from './MySpaceBackLink.tsx'
import './MySpaceHome.css'

export type CopybookShelfPageProps = {
  shellNav: AppTopbarNav
  onBack: () => void
  onOpenHome: () => void
  onOpenCopybook: (documentId: string) => void
  onNewCopybook: () => void
}

type Load = { state: 'loading' } | { state: 'loaded'; items: CopybookShelfItem[] } | { state: 'error'; message: string }
type Action = { kind: 'rename' | 'delete'; item: CopybookShelfItem; trigger: HTMLButtonElement | null }

const editorHref = (id?: string) => (id ? `?view=copybook&documentId=${encodeURIComponent(id)}` : '?view=copybook')

function CopybookShelfSkeleton(): ReactNode {
  return (
    <RowList className="my-space-draft-list" aria-hidden="true" itemSelector=".none">
      {[160, 120, 140].map(width => (
        <Row key={width} padding="home" className="my-space-line">
          <Skeleton width={16} height={16} />
          <span className="my-space-line-text"><Skeleton inline width={width} height={12} /></span>
          <Skeleton width={48} height={12} />
        </Row>
      ))}
    </RowList>
  )
}

export function CopybookShelfPage({ shellNav, onBack, onOpenHome, onOpenCopybook, onNewCopybook }: CopybookShelfPageProps): ReactNode {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [message, setMessage] = useState<{ kind: NoticeKind; text: string } | null>(null)
  const [action, setAction] = useState<Action | null>(null)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [copying, setCopying] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const headingRef = useRef<HTMLHeadingElement>(null)
  // 对话框关上时焦点去哪：改名回「⋯」键；删除回列表标题（那一行没了）。对话框关时读这里，不读当时的 action。
  const returnTarget = useRef<HTMLElement | null>(null)

  const read = useCallback(() => fetchCopybookShelf().then(items => setLoad({ state: 'loaded', items }),
    error => setLoad({ state: 'error', message: describeError('读取字帖', error) })), [])
  useEffect(() => {
    void read()
    return onCopybookSaved(() => { void read() })
  }, [read])
  const reload = () => {
    setLoad({ state: 'loading' })
    void read()
  }

  const pending = load.state === 'loading'
  const phase = useDelayedBusy(pending)
  const waiting = pending || phase === 'waiting'
  useLayoutEffect(() => { if (!waiting && load.state === 'loaded') headingRef.current?.removeAttribute('tabindex') }, [waiting, load.state])

  const focusHeading = () => {
    headingRef.current?.setAttribute('tabindex', '-1')
    headingRef.current?.focus()
  }

  const close = () => {
    if (busy) return
    setAction(null)
    setActionError('')
  }

  const submit = async () => {
    if (!action || busy) return
    const next = clampCopybookTitle(title)
    if (action.kind === 'rename' && !next) return
    setBusy(true)
    setActionError('')
    try {
      if (action.kind === 'rename') {
        const saved = await renameCopybookDocument(action.item.id, next)
        setLoad(current => current.state !== 'loaded' ? current : {
          state: 'loaded',
          items: current.items.map(item => item.id === saved.id ? { ...item, title: saved.title, revision: saved.revision, updatedAt: saved.updatedAt } : item),
        })
        setMessage({ kind: 'success', text: copy.copybookRenamed })
      } else {
        await deleteCopybookDocument(action.item.id)
        setLoad(current => current.state !== 'loaded' ? current : {
          state: 'loaded', items: current.items.filter(item => item.id !== action.item.id),
        })
        setMessage({ kind: 'success', text: copy.copybookDeleted })
        // 删掉的那一行没了，焦点回到列表标题（对话框开着时背后是 inert 的，由对话框关上时移过去）。
        headingRef.current?.setAttribute('tabindex', '-1')
        returnTarget.current = headingRef.current
      }
      setAction(null)
    } catch (error) {
      setActionError(describeError(action.kind === 'rename' ? '改名' : '删除字帖', error))
    } finally {
      setBusy(false)
    }
  }

  // 复制不用确认框：直接存一份新的放在最上面，提示里写新名字。
  const duplicate = async (item: CopybookShelfItem) => {
    if (copying) return
    setCopying(item.id)
    setMessage(null)
    try {
      const created = await duplicateCopybookDocument(item.id)
      setLoad(current => current.state !== 'loaded' ? current : {
        state: 'loaded',
        items: [{ id: created.id, title: created.title, revision: created.revision, updatedAt: created.updatedAt }, ...current.items.filter(each => each.id !== created.id)],
      })
      setMessage({ kind: 'success', text: copy.copybookCopied(created.title) })
    } catch (error) {
      setMessage({ kind: 'error', text: describeError('复制字帖', error) })
    } finally {
      setCopying(null)
      focusHeading()
    }
  }

  const items = load.state === 'loaded' ? load.items : []
  const onNewClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onNewCopybook()
  }

  return (
    <div className="my-space-page my-space-home">
      <AppTopbar {...shellNav} onBack={onBack} pageWidth="wide" />
      <main {...pageColumnProps('wide', 'my-space-home-shell')} aria-labelledby="copybook-shelf-title">
        <div className="my-space-heading my-space-heading--with-action">
          <MySpaceBackLink onOpenHome={onOpenHome} />
          <div className="my-space-heading-row">
            <div>
              <h1 id="copybook-shelf-title" ref={headingRef}>{copy.copybookShelfTitle}</h1>
              {load.state === 'loaded' && items.length > 0 && <p>{copy.copybookShelfCount(items.length)}</p>}
            </div>
            {load.state === 'loaded' && items.length > 0 && (
              <ButtonLink tone="subtle" href={editorHref()} icon={<Plus size={16} />} onClick={onNewClick}>{copy.copybookNew}</ButtonLink>
            )}
          </div>
        </div>

        {message && <Notice kind={message.kind} className="my-space-home-notice">{message.text}</Notice>}

        {waiting && <SkeletonGate pending={pending} phase={phase} label="正在读取字帖" skeleton={<CopybookShelfSkeleton />} />}
        {!waiting && load.state === 'error' && (
          <Notice kind="error" className="my-space-home-notice" action={{ label: copy.retry, onClick: reload }}>{load.message}</Notice>
        )}
        {!waiting && load.state === 'loaded' && items.length === 0 && (
          <EmptyState illustration="board-list" action={{ label: copy.copybookNew, onClick: onNewCopybook }}>{copy.copybookShelfEmpty}</EmptyState>
        )}
        {!waiting && items.length > 0 && (
          <RowList className="my-space-draft-list" aria-label={copy.copybookShelfTitle} aria-busy={copying ? true : undefined}>
            {items.map(item => (
              <Row key={item.id} padding="home" className="my-space-line my-space-draft-row"
                action={{ kind: 'link', label: `${copy.copybookOpen}：${item.title}`, href: editorHref(item.id), onNavigate: () => onOpenCopybook(item.id) }}>
                <span className="my-space-line-icon" aria-hidden="true"><PaperLined size={16} /></span>
                <span className="my-space-line-text">
                  <span className="my-space-line-title">{item.title}</span>
                  {/* 窄屏行尾的时间收起，改在标题下一行小字显示（规划线程 12-10 验收意见）。 */}
                  {item.updatedAt && <span className="my-space-line-meta my-space-line-time-below" aria-hidden="true">{relativeTimeLabel(item.updatedAt)}</span>}
                </span>
                <span className="my-space-line-aside">
                  {item.updatedAt && <span className="my-space-line-time">{relativeTimeLabel(item.updatedAt)}</span>}
                  <Menu
                    label={`更多操作：${item.title}`}
                    triggerSize="lg"
                    gapClick={false}
                    items={[
                      { key: 'rename', label: copy.copybookRename, icon: <Pencil size={16} />, restoreFocus: false,
                        onSelect: (_event, trigger) => { returnTarget.current = trigger ?? null; setTitle(item.title); setMessage(null); setAction({ kind: 'rename', item, trigger: trigger ?? null }) } },
                      { key: 'copy', label: copy.copybookCopy, icon: <Copy size={16} />, disabled: Boolean(copying), restoreFocus: false,
                        onSelect: () => { void duplicate(item) } },
                      { key: 'delete', label: copy.copybookDelete, icon: <Trash size={16} />, tone: 'danger', restoreFocus: false,
                        onSelect: (_event, trigger) => { returnTarget.current = trigger ?? null; setMessage(null); setAction({ kind: 'delete', item, trigger: trigger ?? null }) } },
                    ]}
                  />
                </span>
              </Row>
            ))}
          </RowList>
        )}
      </main>

      <Dialog
        tone={action?.kind === 'delete' ? 'alert' : 'dialog'}
        open={action !== null}
        onClose={close}
        busy={busy}
        title={action?.kind === 'delete' ? copy.copybookDelete : copy.copybookRename}
        description={action?.kind === 'delete' ? copy.copybookDeleteConfirm(action.item.title) : undefined}
        returnFocus={() => returnTarget.current}
        cancel={{ label: copy.cancel }}
        confirm={{ label: action?.kind === 'delete' ? copy.delete : copy.save, busy,
          disabled: action?.kind === 'rename' && !clampCopybookTitle(title),
          ...(action?.kind === 'delete' && { onClick: () => void submit() }) }}
        onSubmit={action?.kind === 'rename' ? (event) => { event.preventDefault(); void submit() } : undefined}
      >
        {action?.kind === 'rename' && (
          <TextField label={copy.copybookTitleLabel} size="lg" value={title} readOnly={busy}
            onChange={event => { setTitle(event.target.value); setActionError('') }} />
        )}
        {actionError && <Notice kind="error">{actionError}</Notice>}
      </Dialog>
    </div>
  )
}
