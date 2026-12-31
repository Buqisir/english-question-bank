import { useEffect, useState } from 'react'
import { Notice } from '../../shared-ui/Notice.tsx'
import { request, writeReview, ReviewRequestError } from '../ops-review/reviewClient.ts'
import { notifyPaperPublicationChange } from './paperPublicationNotice.ts'
import { errorText } from '../shared/errorCopy'
import { writeOutcome } from '../shared/writeOutcome.ts'
import { PUBLICATION_NOT_DONE_CODES } from '../ops-review/publicationNotDone.ts'
import { dayTimeLabel } from '../../domain/dateLabel.ts'

// 已公开卷的新版待转正（docs/cuts/agent-soft-publish/spec.md S2/S3，Owner 2026-12-07）。
// Agent 返修后送的新 Candidate 不动公开版；Owner 在整卷页顶上看到一条，点「看新版」进现有预览，
// 在预览里点「转正」走现有的 Owner 公开发布。共用 Notice 一次只放一个键，所以两处各一个键。
// S7：公开页还给 Owner 一条「回滚到上一版」，调用现有单卷回滚服务（Owner 会话 + 同源）。
// 首次公开的卷没有上一版可退，Owner 从卷操作菜单「撤回为软发布」：老师看不到，Owner 照常可见；
// 入口收进菜单不常驻，撤回后的「已撤回」状态常显（Owner 2026-12-10）。

export type PendingPublication = {
  paperId: string
  pending: boolean
  publishable: boolean
  unresolvedIssueCount: number
  currentPublication: { versionName?: string; visibility?: string } | null
  rollbackTarget: { versionName: string; createdAt: string | null } | null
  withdrawn?: { versionName: string; createdAt: string } | null
  candidate: { revisionId: string; revisionNumber: number; finalizedAt: string | null
    bundleDigest: string; rendererBuildId: string } | null
}

type PromoteState =
  | { kind: 'idle' } | { kind: 'armed' } | { kind: 'busy' }
  | { kind: 'done'; message: string } | { kind: 'error'; message: string }
  | { kind: 'unknown'; operationId?: string }

function paperUrl(paperId: string, reviewRevision?: string) {
  return `/?${new URLSearchParams({ view: 'paper-browse', paperId, ...(reviewRevision ? { reviewRevision } : {}) })}`
}

function finalizedText(finalizedAt: string | null) {
  if (!finalizedAt) return ''
  const time = dayTimeLabel(finalizedAt)
  return time && `，${time} 送审`
}

function blockedReason(state: PendingPublication) {
  if (state.unresolvedIssueCount > 0) return `还有 ${state.unresolvedIssueCount} 个问题没解决，解决后才能转正`
  return '这一版要重新核验后才能转正，请让 Agent 重新送审'
}

type RollbackResult = { status?: string; reason?: string; reservationRetained?: boolean }

// 回滚、转正、撤回没成时都走这里（BUB-630）：只有服务端明确说「没动」（writeOutcome 答 refused）才说公开版没变、可重试；
// 其他失败（结果未知、5xx、响应丢失）一律按结果待核对处理，不让 Owner 重试，并让别处存着的旧卷面作废。
// 例外：发布槽位正被占着（BUSY）时，这次确实没动手，但占着的可能正是上一次丢了回信的那次，说「公开版没变」没有依据；
// 也按待核对处理，编号用服务器带回来的那个（占着槽位的操作），不用这次点击自己的。
const SLOT_BUSY_CODE = 'IMPORT_REVIEW_PROMOTION_BUSY'

function failedState(paperId: string, failure: unknown, operationId?: string): PromoteState {
  if (failure instanceof ReviewRequestError && failure.code === SLOT_BUSY_CODE) {
    notifyPaperPublicationChange(paperId)
    return { kind: 'unknown', operationId: failure.operationId }
  }
  if (writeOutcome(failure, { notDone: PUBLICATION_NOT_DONE_CODES }) === 'refused') {
    return { kind: 'error', message: failure instanceof ReviewRequestError ? failure.message : errorText(failure) }
  }
  notifyPaperPublicationChange(paperId)
  return { kind: 'unknown', operationId: operationId || (failure instanceof ReviewRequestError ? failure.operationId : undefined) }
}

function OutcomeUnknownNotice({ paperId, task, operationId }: { paperId: string; task: string; operationId?: string }) {
  return <Notice kind="info" className="paper-review-notice"
    detail={operationId ? `操作编号 ${operationId}，告诉 Agent 可以帮你查` : undefined}
    action={{ label: '刷新', onClick: () => window.location.assign(paperUrl(paperId)) }}>
    {`${task}结果还在核对，先别重试，稍后刷新看公开版`}
  </Notice>
}

function PaperRollback({ paperId, current, target }: { paperId: string; current: string; target: string }) {
  const [state, setState] = useState<PromoteState>({ kind: 'idle' })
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
      if (!operationId) {
        // 编号都没生成，请求没有发出去。
        setState({ kind: 'error', message: errorText(failure) })
        return
      }
      const next = failedState(paperId, failure, operationId)
      const precondition = failure instanceof ReviewRequestError && failure.status === 409 && !failure.code
      setState(next.kind === 'error' && precondition
        ? { kind: 'error', message: `公开版已不是 ${current}，或目标版缺题组，刷新后再看` } : next)
    }
  }
  if (state.kind === 'done') {
    return <Notice kind="success" className="paper-review-notice"
      action={{ label: '刷新', onClick: () => window.location.assign(paperUrl(paperId)) }}>{state.message}</Notice>
  }
  if (state.kind === 'unknown') {
    return <OutcomeUnknownNotice paperId={paperId} task="回滚" operationId={state.operationId} />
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

// 撤回在服务器上只改一行记录，但回信可能丢，改完后的收尾也可能报错，所以一样要分清「没成」和「说不准」。
function PaperWithdraw({ paperId, current }: { paperId: string; current: string }) {
  // 从卷操作菜单进来就是已选好要撤回，这里只差一次确认。
  const [state, setState] = useState<PromoteState>({ kind: 'armed' })
  async function withdraw() {
    if (state.kind !== 'armed') return
    setState({ kind: 'busy' })
    try {
      await writeReview(`/api/import-reviews/papers/${encodeURIComponent(paperId)}/withdraw`,
        { expectedVersion: current, confirm: true })
      notifyPaperPublicationChange(paperId)
      setState({ kind: 'done', message: '已撤回，老师现在看不到这张卷' })
    } catch (failure) {
      setState(failedState(paperId, failure))
    }
  }
  if (state.kind === 'done') {
    return <Notice kind="success" className="paper-review-notice"
      action={{ label: '刷新', onClick: () => window.location.assign(paperUrl(paperId)) }}>{state.message}</Notice>
  }
  if (state.kind === 'unknown') return <OutcomeUnknownNotice paperId={paperId} task="撤回" operationId={state.operationId} />
  if (state.kind === 'error') {
    return <Notice kind="error" className="paper-review-notice" detail={state.message}
      action={{ label: '重试撤回', onClick: () => setState({ kind: 'armed' }) }}>撤回没成功，公开版没变</Notice>
  }
  return <Notice kind="info" className="paper-review-notice"
    action={{ label: '确认撤回', busy: state.kind === 'busy', onClick: () => void withdraw() }}>
    {`撤回 ${current}？老师将看不到`}
  </Notice>
}

/** 卷页读一次待转正状态，提示条和卷操作菜单共用。只给 Owner，接口 403/读不到就是 null。 */
/** scope 换了（换卷、换公开版）就重读；没有 scope（不是 Owner 在看）就不读。 */
export function usePendingPublication(paperId: string, scope: string | null) {
  const [state, setState] = useState<PendingPublication | null>(null)
  useEffect(() => {
    if (!scope) return
    const controller = new AbortController()
    void request<PendingPublication>(`/api/import-reviews/papers/${encodeURIComponent(paperId)}/pending-publication`,
      { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted && result.paperId === paperId) setState(result) })
      // 读不到就不出这一条：它只是提醒，不挡看卷。
      .catch(() => { if (!controller.signal.aborted) setState(null) })
    return () => { controller.abort(); setState(null) }
  }, [paperId, scope])
  return state
}

/** 首次公开、正在看公开版时才能撤回（有上一公开版的走回滚）。 */
export function canWithdrawPublication(state: PendingPublication | null, reviewRevision?: string) {
  return Boolean(!reviewRevision && state?.currentPublication?.visibility === 'public'
    && state.currentPublication.versionName && !state.rollbackTarget)
}

export function PaperPendingPublication({ paperId, reviewRevision, state, withdrawing }: {
  paperId: string; reviewRevision?: string; state: PendingPublication | null; withdrawing: boolean
}) {
  const [promote, setPromote] = useState<PromoteState>({ kind: 'idle' })
  const rollbackTarget = state?.rollbackTarget
  const currentVersion = state?.currentPublication?.versionName
  const publicVersion = state?.currentPublication?.visibility === 'public' ? currentVersion : undefined
  const rollback = reviewRevision ? null
    : rollbackTarget && publicVersion ? <PaperRollback paperId={paperId} current={publicVersion} target={rollbackTarget.versionName} />
    : withdrawing && publicVersion && canWithdrawPublication(state) ? <PaperWithdraw paperId={paperId} current={publicVersion} />
    : state?.withdrawn ? <Notice kind="info" className="paper-review-notice">
      {`${state.withdrawn.versionName} 已撤回，老师看不到`}</Notice>
    : null


  if (promote.kind === 'done') {
    return <Notice kind="success" className="paper-review-notice"
      action={{ label: '回到公开版', onClick: () => window.location.assign(paperUrl(paperId)) }}>{promote.message}</Notice>
  }
  if (promote.kind === 'unknown') return <OutcomeUnknownNotice paperId={paperId} task="转正" operationId={promote.operationId} />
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
      setPromote(failedState(paperId, failure))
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
