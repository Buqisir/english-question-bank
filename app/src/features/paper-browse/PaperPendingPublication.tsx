import { useEffect, useState } from 'react'
import { Notice } from '../../shared-ui/Notice.tsx'
import { request, writeReview, ReviewRequestError } from '../ops-review/reviewClient.ts'
import { notifyPaperPublicationChange } from './paperPublicationNotice.ts'
import { errorText } from '../shared/errorCopy'

// 已公开卷的新版待转正（docs/cuts/agent-soft-publish/spec.md S2/S3，Owner 2026-12-07）。
// Agent 返修后送的新 Candidate 不动公开版；Owner 在整卷页顶上看到一条，点「看新版」进现有预览，
// 在预览里点「转正」走现有的 Owner 公开发布。共用 Notice 一次只放一个键，所以两处各一个键。
// S7：公开页还给 Owner 一条「回滚到上一版」，调用现有单卷回滚服务（Owner 会话 + 同源）。

type PendingPublication = {
  paperId: string
  pending: boolean
  publishable: boolean
  unresolvedIssueCount: number
  currentPublication: { versionName?: string; visibility?: string } | null
  rollbackTarget: { versionName: string; createdAt: string | null } | null
  candidate: { revisionId: string; revisionNumber: number; finalizedAt: string | null
    bundleDigest: string; rendererBuildId: string } | null
}

type PromoteState =
  | { kind: 'idle' } | { kind: 'armed' } | { kind: 'busy' }
  | { kind: 'done'; message: string } | { kind: 'error'; message: string }

function paperUrl(paperId: string, reviewRevision?: string) {
  return `/?${new URLSearchParams({ view: 'paper-browse', paperId, ...(reviewRevision ? { reviewRevision } : {}) })}`
}

function finalizedText(finalizedAt: string | null) {
  if (!finalizedAt) return ''
  const date = new Date(finalizedAt)
  if (Number.isNaN(date.getTime())) return ''
  return `，${date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })} 送审`
}

function blockedReason(state: PendingPublication) {
  if (state.unresolvedIssueCount > 0) return `还有 ${state.unresolvedIssueCount} 个问题没解决，解决后才能转正`
  return '这一版要重新核验后才能转正，请让 Agent 重新送审'
}

type RollbackResult = { status?: string; reason?: string; reservationRetained?: boolean }
type RollbackState = PromoteState | { kind: 'unknown'; operationId: string }

// 只有服务端明确说「没动」（入场前被拒、not_committed）才说公开版没变、可重试；
// 其他失败（结果未知、5xx、响应丢失）一律按结果待核对处理，不让 Owner 重试。
function rollbackUnchanged(failure: unknown) {
  return failure instanceof ReviewRequestError && [400, 401, 403, 409].includes(failure.status ?? 0)
    && !String(failure.code ?? '').endsWith('_UNKNOWN')
}

function PaperRollback({ paperId, current, target }: { paperId: string; current: string; target: string }) {
  const [state, setState] = useState<RollbackState>({ kind: 'idle' })
  async function rollback() {
    if (state.kind === 'busy') return
    if (state.kind !== 'armed') { setState({ kind: 'armed' }); return }
    setState({ kind: 'busy' })
    // 每次点击一个新操作号：上一次若已退成功，当前版已不是 current，服务端会拒绝，不会退两次。
    let operationId = ''
    try {
      operationId = crypto.randomUUID()
      const result = await writeReview<RollbackResult>(
        `/api/import-reviews/papers/${encodeURIComponent(paperId)}/rollbacks/${operationId}`,
        { expectedVersion: current, targetVersion: target, confirm: true })
      if (result.status === 'committed') {
        notifyPaperPublicationChange(paperId)
        setState({ kind: 'done', message: result.reservationRetained
          ? `已回滚到 ${target}，收尾还在核对。操作编号 ${operationId}` : `已回滚，老师现在看到的是 ${target}` })
      } else if (result.status === 'not_committed') {
        setState({ kind: 'error', message: result.reason ? `没有退回（${result.reason}）` : '没有退回' })
      } else {
        notifyPaperPublicationChange(paperId)
        setState({ kind: 'unknown', operationId })
      }
    } catch (failure) {
      if (!operationId || rollbackUnchanged(failure)) {
        const precondition = failure instanceof ReviewRequestError && failure.status === 409 && !failure.code
        setState({ kind: 'error', message: precondition ? `公开版已不是 ${current}，或目标版缺题组，刷新后再看`
          : failure instanceof ReviewRequestError ? failure.message : errorText(failure) })
      } else {
        notifyPaperPublicationChange(paperId)
        setState({ kind: 'unknown', operationId })
      }
    }
  }
  if (state.kind === 'done') {
    return <Notice kind="success" className="paper-review-notice"
      action={{ label: '刷新', onClick: () => window.location.assign(paperUrl(paperId)) }}>{state.message}</Notice>
  }
  if (state.kind === 'unknown') {
    return <Notice kind="info" className="paper-review-notice" detail={`操作编号 ${state.operationId}，告诉 Agent 可以帮你查`}
      action={{ label: '刷新', onClick: () => window.location.assign(paperUrl(paperId)) }}>回滚结果还在核对，先别重试，稍后刷新看公开版</Notice>
  }
  if (state.kind === 'error') {
    return <Notice kind="error" className="paper-review-notice" detail={state.message}
      action={{ label: '重试回滚', onClick: () => setState({ kind: 'armed' }) }}>回滚没成功，公开版没变</Notice>
  }
  const armed = state.kind === 'armed'
  return <Notice kind="info" className="paper-review-notice"
    action={{ label: armed ? '确认回滚' : '回滚', busy: state.kind === 'busy', onClick: () => void rollback() }}>
    {armed ? `回滚到 ${target}？再点一次确认` : `可回滚到上一公开版 ${target}`}
  </Notice>
}

export function PaperPendingPublication({ paperId, reviewRevision }: { paperId: string; reviewRevision?: string }) {
  const [state, setState] = useState<PendingPublication | null>(null)
  const [promote, setPromote] = useState<PromoteState>({ kind: 'idle' })
  const rollbackTarget = state?.rollbackTarget
  const currentVersion = state?.currentPublication?.versionName
  const rollback = !reviewRevision && rollbackTarget && currentVersion
    ? <PaperRollback paperId={paperId} current={currentVersion} target={rollbackTarget.versionName} /> : null

  useEffect(() => {
    const controller = new AbortController()
    void request<PendingPublication>(`/api/import-reviews/papers/${encodeURIComponent(paperId)}/pending-publication`,
      { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted && result.paperId === paperId) setState(result) })
      // 读不到就不出这一条：它只是提醒，不挡看卷。
      .catch(() => { if (!controller.signal.aborted) setState(null) })
    return () => controller.abort()
  }, [paperId])

  if (promote.kind === 'done') {
    return <Notice kind="success" className="paper-review-notice"
      action={{ label: '回到公开版', onClick: () => window.location.assign(paperUrl(paperId)) }}>{promote.message}</Notice>
  }
  const candidate = state?.pending ? state.candidate : null
  if (!state || !candidate) return rollback

  if (reviewRevision !== candidate.revisionId) {
    return <>
      <Notice kind="info" className="paper-review-notice"
        action={{ label: '看新版', onClick: () => window.location.assign(paperUrl(paperId, candidate.revisionId)) }}>
        {`有新版待转正：第 ${candidate.revisionNumber} 次送审${finalizedText(candidate.finalizedAt)}`}
      </Notice>
      {rollback}
    </>
  }

  if (!state.publishable) {
    return <Notice kind="info" className="paper-review-notice" detail={blockedReason(state)}>
      {`你在看待转正的新版（第 ${candidate.revisionNumber} 次送审）`}
    </Notice>
  }

  async function publish() {
    if (!candidate || promote.kind === 'busy') return
    if (promote.kind !== 'armed') { setPromote({ kind: 'armed' }); return }
    setPromote({ kind: 'busy' })
    try {
      const result = await writeReview<{ status?: string; operationId?: string }>(
        `/api/import-reviews/papers/${encodeURIComponent(paperId)}/revisions/${encodeURIComponent(candidate.revisionId)}/publish`,
        { intent: 'publish', targetVisibility: 'public', bundleDigest: candidate.bundleDigest, rendererBuildId: candidate.rendererBuildId })
      notifyPaperPublicationChange(paperId)
      setPromote({ kind: 'done', message: result.status === 'published'
        ? '已转正，公开页已换成这一版'
        : `转正请求已提交，稍后刷新公开页核实${result.operationId ? `。操作编号 ${result.operationId}` : ''}` })
    } catch (failure) {
      setPromote({ kind: 'error', message: failure instanceof ReviewRequestError ? failure.message : errorText(failure) })
    }
  }

  if (promote.kind === 'error') {
    return <Notice kind="error" className="paper-review-notice" detail={promote.message}
      action={{ label: '重试转正', onClick: () => { setPromote({ kind: 'armed' }) } }}>转正没成功，公开版没变</Notice>
  }
  const armed = promote.kind === 'armed'
  return <Notice kind="info" className="paper-review-notice"
    action={{ label: armed ? '确认转正' : '转正', busy: promote.kind === 'busy', onClick: () => void publish() }}>
    {armed ? '转正后公开页会换成这一版，再点一次确认' : `你在看待转正的新版（第 ${candidate.revisionNumber} 次送审）`}
  </Notice>
}
