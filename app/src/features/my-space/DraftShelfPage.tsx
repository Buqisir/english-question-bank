/**
 * 草稿卷列表（个人空间方案第一期 N3）：把所有在用的草稿卷列出来，可以继续组卷、改名、删除。
 * 原来只能从首页「接着做」回到最近一份。列表只读题数（GET /api/my-space/drafts），不读题目内容。
 * 共用构件：RowList / Row（整行打开草稿卷）、Menu（改名、删除）、Dialog、TextField、EmptyState、Notice、Skeleton。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { BoardList, Pencil, Trash } from '../../icons'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { Row, RowList } from '../../shared-ui/Row.tsx'
import { Menu } from '../../shared-ui/Menu.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { TextField } from '../../shared-ui/Field.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { Notice, type NoticeKind } from '../../shared-ui/Notice.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { pageNavigationStartedAt } from '../../components/pageShellMotion.ts'
import { relativeTimeLabel } from '../../concierge/recentlyOpened.ts'
import { updateDraftPaper } from '../../services/draftPapers.ts'
import { deleteDraftPaper, fetchDraftShelf, type DraftShelfItem } from '../../services/mySpaceOverview.ts'
import { describeError } from '../shared/errorCopy'
import { mySpaceCopy as copy } from './mySpaceCopy.ts'
import { MySpaceBackLink } from './MySpaceBackLink.tsx'
import './MySpaceHome.css'

export type DraftShelfPageProps = {
  shellNav: AppTopbarNav
  onBack: () => void
  onOpenHome: () => void
  onOpenDraft: (draftPaperId: string) => void
  onFindQuestions: () => void
  /** 改名或删掉的是当前草稿卷时通知外层，让顶栏题数和题卡上的「已在草稿卷」跟着变。 */
  onCurrentDraftChanged?: () => void
}

type Load = { state: 'loading' } | { state: 'loaded'; drafts: DraftShelfItem[] } | { state: 'error'; message: string }
type Action = { kind: 'rename' | 'delete'; draft: DraftShelfItem; trigger: HTMLButtonElement | null }

function DraftShelfSkeleton(): ReactNode {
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

export function DraftShelfPage({ shellNav, onBack, onOpenHome, onOpenDraft, onFindQuestions, onCurrentDraftChanged }: DraftShelfPageProps): ReactNode {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [message, setMessage] = useState<{ kind: NoticeKind; text: string } | null>(null)
  const [action, setAction] = useState<Action | null>(null)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const headingRef = useRef<HTMLHeadingElement>(null)

  const read = useCallback(() => fetchDraftShelf().then(drafts => setLoad({ state: 'loaded', drafts }),
    error => setLoad({ state: 'error', message: describeError('读取草稿卷', error) })), [])
  useEffect(() => { void read() }, [read])
  const reload = () => {
    setLoad({ state: 'loading' })
    void read()
  }

  const pending = load.state === 'loading'
  const phase = useDelayedBusy(pending, { pendingSince: pageNavigationStartedAt(), minVisibleFromMount: true })
  const waiting = pending || phase === 'waiting'
  useLayoutEffect(() => { if (!waiting && load.state === 'loaded') headingRef.current?.removeAttribute('tabindex') }, [waiting, load.state])

  const close = () => {
    if (busy) return
    setAction(null)
    setActionError('')
  }

  const submit = async () => {
    if (!action || busy) return
    setBusy(true)
    setActionError('')
    try {
      if (action.kind === 'rename') {
        const next = title.trim().replace(/\s+/g, ' ')
        const saved = await updateDraftPaper(action.draft.id, { title: next })
        setLoad(current => current.state !== 'loaded' ? current : {
          state: 'loaded', drafts: current.drafts.map(item => item.id === action.draft.id ? { ...item, title: saved.title } : item),
        })
        setMessage({ kind: 'success', text: copy.draftRenamed })
      } else {
        await deleteDraftPaper(action.draft.id)
        setLoad(current => current.state !== 'loaded' ? current : {
          state: 'loaded', drafts: current.drafts.filter(item => item.id !== action.draft.id),
        })
        setMessage({ kind: 'success', text: copy.draftDeleted })
        // 删掉的那一行没了，焦点回到列表标题。
        headingRef.current?.setAttribute('tabindex', '-1')
        headingRef.current?.focus()
      }
      if (action.draft.isCurrent) onCurrentDraftChanged?.()
      setAction(null)
    } catch (error) {
      setActionError(describeError(action.kind === 'rename' ? '改名' : '删除草稿卷', error))
    } finally {
      setBusy(false)
    }
  }

  const drafts = load.state === 'loaded' ? load.drafts : []

  return (
    <div className="my-space-page my-space-home">
      <AppTopbar {...shellNav} onBack={onBack} pageWidth="wide" />
      <main {...pageColumnProps('wide', 'my-space-home-shell')} aria-labelledby="draft-shelf-title">
        <div className="my-space-heading">
          <MySpaceBackLink onOpenHome={onOpenHome} />
          <h1 id="draft-shelf-title" ref={headingRef}>{copy.draftShelfTitle}</h1>
          {load.state === 'loaded' && drafts.length > 0 && <p>{copy.draftShelfCount(drafts.length)}</p>}
        </div>

        {message && <Notice kind={message.kind} className="my-space-home-notice">{message.text}</Notice>}

        {waiting && <SkeletonGate pending={pending} phase={phase} label="正在读取草稿卷" skeleton={<DraftShelfSkeleton />} />}
        {!waiting && load.state === 'error' && (
          <Notice kind="error" className="my-space-home-notice" action={{ label: copy.retry, onClick: reload }}>{load.message}</Notice>
        )}
        {!waiting && load.state === 'loaded' && drafts.length === 0 && (
          <EmptyState illustration="board-list" action={{ label: copy.emptyAction, onClick: onFindQuestions }}>{copy.draftShelfEmpty}</EmptyState>
        )}
        {!waiting && drafts.length > 0 && (
          <RowList className="my-space-draft-list" aria-label={copy.draftShelfTitle}>
            {drafts.map(draft => {
              const meta = copy.draftItems(draft.itemCount)
              return (
                <Row key={draft.id} padding="home" className="my-space-line my-space-draft-row"
                  action={{ kind: 'link', label: `${copy.draftContinue}：${draft.title}，${meta}`,
                    href: `?view=draft-paper&draftPaperId=${encodeURIComponent(draft.id)}`, onNavigate: () => onOpenDraft(draft.id) }}>
                  <span className="my-space-line-icon" aria-hidden="true"><BoardList size={16} /></span>
                  <span className="my-space-line-text">
                    <span className="my-space-line-title">{draft.title}</span>
                    <span className="my-space-line-meta">{meta}</span>
                    {draft.isCurrent && <span className="my-space-line-meta">{copy.draftCurrent}</span>}
                  </span>
                  <span className="my-space-line-aside">
                    {draft.updatedAt && <span className="my-space-line-time">{relativeTimeLabel(draft.updatedAt)}</span>}
                    <Menu
                      label={`更多操作：${draft.title}`}
                      triggerSize="lg"
                      gapClick={false}
                      items={[
                        { key: 'rename', label: copy.draftRename, icon: <Pencil size={16} />, restoreFocus: false,
                          onSelect: (_event, trigger) => { setTitle(draft.title); setMessage(null); setAction({ kind: 'rename', draft, trigger: trigger ?? null }) } },
                        { key: 'delete', label: copy.draftDelete, icon: <Trash size={16} />, tone: 'danger', restoreFocus: false,
                          onSelect: (_event, trigger) => { setMessage(null); setAction({ kind: 'delete', draft, trigger: trigger ?? null }) } },
                      ]}
                    />
                  </span>
                </Row>
              )
            })}
          </RowList>
        )}
      </main>

      <Dialog
        tone={action?.kind === 'delete' ? 'alert' : 'dialog'}
        open={action !== null}
        onClose={close}
        busy={busy}
        title={action?.kind === 'delete' ? copy.draftDelete : copy.draftRename}
        description={action?.kind === 'delete' ? copy.draftDeleteConfirm(action.draft.title) : undefined}
        returnFocus={() => (action?.kind === 'rename' ? action.trigger : null)}
        cancel={{ label: copy.cancel }}
        confirm={{ label: action?.kind === 'delete' ? copy.delete : copy.save, busy,
          ...(action?.kind === 'delete' && { onClick: () => void submit() }) }}
        onSubmit={action?.kind === 'rename' ? (event) => { event.preventDefault(); void submit() } : undefined}
      >
        {action?.kind === 'rename' && (
          <TextField label={copy.draftTitleLabel} size="lg" value={title} readOnly={busy} onChange={event => { setTitle(event.target.value); setActionError('') }} />
        )}
        {actionError && <Notice kind="error">{actionError}</Notice>}
      </Dialog>
    </div>
  )
}
