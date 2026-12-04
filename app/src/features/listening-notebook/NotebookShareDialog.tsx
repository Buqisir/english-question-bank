import { useId, useLayoutEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { useClipboardCopy } from '../../hooks/useClipboardCopy'
import { Button } from '../../shared-ui/Button'
import { Dialog } from '../../shared-ui/Dialog'
import { TextField } from '../../shared-ui/Field'
import { Notice } from '../../shared-ui/Notice'
import { createNotebookShare, emptyNotebookShareReason, NotebookError, notebookErrorCopy, notebookShareUrl, revokeNotebookShare } from './api'

export function NotebookShareDialog({
  notebookId, notebookName, shareId, hasItems, itemWriteBusy,
  beginShareCreation, finishShareCreation, onShareChange, onShareEmpty, onNotebookUnavailable, emptyReturnFocus,
}: {
  notebookId: string
  notebookName: string
  shareId: string | null
  hasItems: boolean
  itemWriteBusy: boolean
  beginShareCreation: () => boolean
  finishShareCreation: () => void
  onShareChange: (shareId: string | null) => void
  onShareEmpty: () => void
  onNotebookUnavailable: (status: 401 | 404) => void
  emptyReturnFocus: () => HTMLElement | null
}) {
  const [mode, setMode] = useState<'share' | 'revoke' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revoked, setRevoked] = useState(false)
  const [returnToRevoke, setReturnToRevoke] = useState(false)
  const alive = useRef(false)
  const pending = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const copyButton = useRef<HTMLButtonElement>(null)
  const revokeButton = useRef<HTMLButtonElement>(null)
  const clipboard = useClipboardCopy()
  const emptyReasonId = useId()
  const shareUrl = shareId ? notebookShareUrl(shareId) : ''
  const revoking = mode === 'revoke'
  const emptyUnshared = !shareId && !hasItems
  const creationBlocked = !revoking && (emptyUnshared || itemWriteBusy)

  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  function openShare() {
    if (emptyUnshared) return
    setRevoked(false)
    setError('')
    setReturnToRevoke(false)
    clipboard.reset()
    setMode('share')
  }

  function close() {
    if (revoking) {
      setReturnToRevoke(true)
      setError('')
      setMode('share')
    } else {
      setMode(null)
    }
  }

  async function save() {
    if (pending.current || creationBlocked) return
    if (!revoking && !beginShareCreation()) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = revoking ? await revokeNotebookShare(notebookId) : await createNotebookShare(notebookId)
      if (!alive.current) return
      onShareChange(result.shareId)
      if (revoking) {
        clipboard.reset()
        setRevoked(true)
        setMode(null)
      }
    } catch (reason) {
      if (!alive.current) return
      if (reason instanceof NotebookError && (reason.status === 401 || reason.status === 404)) {
        onNotebookUnavailable(reason.status)
        return
      }
      if (reason instanceof NotebookError && reason.code === 'LISTENING_NOTEBOOK_EMPTY') onShareEmpty()
      setError(reason instanceof NotebookError && reason.code === 'LISTENING_NOTEBOOK_SHARE_UNAVAILABLE'
        ? '整本题本暂不可分享。' : notebookErrorCopy(reason, revoking ? '撤销分享' : '创建分享'))
    } finally {
      pending.current = false
      if (!revoking) finishShareCreation()
      if (alive.current) setBusy(false)
    }
  }

  return <>
    <div className="notebook-share-control">
      <Button ref={trigger} tone="strong" aria-haspopup="dialog" onClick={openShare}
        disabled={emptyUnshared} aria-describedby={emptyUnshared ? emptyReasonId : undefined}>
        {shareId ? '管理分享' : '分享题本'}
      </Button>
      {emptyUnshared && <span id={emptyReasonId} className="notebook-muted">{emptyNotebookShareReason}</span>}
    </div>
    <span className="visually-hidden" role="status">{revoked ? '已撤销分享' : ''}</span>
    <Dialog open={mode !== null} onClose={close} busy={busy} tone={revoking ? 'alert' : 'dialog'}
      title={revoking ? `撤销「${notebookName}」的分享？` : '分享题本'}
      description={revoking ? '撤销后，旧链接和二维码将失效。'
        : shareUrl ? '持有链接的人可以直接练习。'
          : emptyUnshared ? (error ? undefined : emptyNotebookShareReason) : '题本里的题目须全部来自公开来源。'}
      initialFocus={!revoking && shareUrl ? (returnToRevoke ? revokeButton : copyButton) : undefined}
      returnFocus={() => trigger.current?.disabled ? emptyReturnFocus() : trigger.current}
      cancel={{ label: revoking || !shareUrl ? '取消' : '关闭' }}
      confirm={revoking || !shareUrl ? {
        label: revoking ? '撤销分享' : '创建分享', busy, disabled: creationBlocked, onClick: () => void save(),
      } : undefined}
      bodyClassName="notebook-dialog-fields">
      {!revoking && shareUrl && <>
        <TextField label="分享链接" value={shareUrl} readOnly />
        <QRCodeSVG className="notebook-share-qr" value={shareUrl} size={152} level="M" marginSize={4}
          title="分享题本二维码" role="img" />
        <div className="notebook-controls">
          <Button ref={copyButton} tone="strong" busy={clipboard.state === 'pending'}
            onClick={() => void clipboard.copy(shareUrl)}>复制链接</Button>
          <Button ref={revokeButton} tone="danger" onClick={() => {
            clipboard.reset()
            setError('')
            setMode('revoke')
          }}>撤销分享</Button>
        </div>
        {clipboard.copied && <Notice kind="success">链接已复制</Notice>}
        {clipboard.error && <Notice kind="error">{clipboard.error}</Notice>}
      </>}
      {error && <Notice kind="error">{error}</Notice>}
    </Dialog>
  </>
}
