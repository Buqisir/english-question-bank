import { useEffect, useState } from 'react'
import { Notice } from '../../shared-ui/Notice.tsx'
import { request, writeReview, ReviewRequestError } from '../ops-review/reviewClient.ts'
import { notifyPaperPublicationChange } from './paperPublicationNotice.ts'
import { errorText } from '../shared/errorCopy'

// 已公开卷的新版待转正（docs/cuts/agent-soft-publish/spec.md S2/S3，Owner 2026-12-07）。
// Agent 返修后送的新 Candidate 不动公开版；Owner 在整卷页顶上看到一条，点「看新版」进现有预览，
// 在预览里点「转正」走现有的 Owner 公开发布。共用 Notice 一次只放一个键，所以两处各一个键。

type PendingPublication = {
  paperId: string
  pending: boolean
  publishable: boolean
  unresolvedIssueCount: number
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

export function PaperPendingPublication({ paperId, reviewRevision }: { paperId: string; reviewRevision?: string }) {
  const [state, setState] = useState<PendingPublication | null>(null)
  const [promote, setPromote] = useState<PromoteState>({ kind: 'idle' })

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
  if (!state || !candidate) return null

  if (reviewRevision !== candidate.revisionId) {
    return <Notice kind="info" className="paper-review-notice"
      action={{ label: '看新版', onClick: () => window.location.assign(paperUrl(paperId, candidate.revisionId)) }}>
      {`有新版待转正：第 ${candidate.revisionNumber} 次送审${finalizedText(candidate.finalizedAt)}`}
    </Notice>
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
