import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { useEffect, useState } from 'react'
import { FROZEN_PAPER_PDF_PRODUCTS, type FrozenPaperPdfEdition } from '../../../../shared/paperPdfProducts.mjs'
import { usePaperPdfProducts } from './usePaperPdfProducts'
import { ButtonLink } from '../../shared-ui/Button.tsx'
import { SelectField } from '../../shared-ui/Field.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { ExternalLink } from '../../icons'
import './paperReviewControls.css'
import { errorText } from '../shared/errorCopy'
import { PdfBehindLine } from './PdfBehindLine.tsx'
import { PaperPendingPublication, type PendingPublication } from './PaperPendingPublication.tsx'

type ReviewDetail = {
  paperId: string
  latest: { id: string } | null
}

// 只剩两件事：待转正、回滚、已撤回这些提示行；看未发布版本（revisionId）时选 PDF、提示正在看旧版。
// 「复制试卷信息 / 去 Amp 聊这份卷」已去掉（Owner 2026-12-28，BUB-739）：导题早就不走 Amp 了。
export function PaperReviewControls({ paperId, revisionId, pendingPublication, withdrawing, initialReview, initialInventory }: {
  paperId: string
  revisionId?: string
  pendingPublication: PendingPublication | null
  withdrawing: boolean
  initialReview?: unknown
  initialInventory?: unknown
}) {
  const [loadedDetail, setDetail] = useState<ReviewDetail | null>(null)
  const { editions, edition, setEdition, error: productError, retry: retryProducts, editionBehindText } =
    usePaperPdfProducts({ paperId, revisionId, initial: initialInventory, defaultEdition: 'largeComplete' })
  const [loadError, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  // 检查记录只用来认「是不是最新一版」，看公开版时不用读。
  const shouldFetch = Boolean(revisionId) && (initialReview === undefined || refresh > 0)
  const initial = initialReview as { status?: unknown; detail?: ReviewDetail } | null
  const initialDetail = initial?.status === 'ok' && initial.detail?.paperId === paperId ? initial.detail : null
  const detail = shouldFetch ? loadedDetail ?? initialDetail : initialDetail
  const error = shouldFetch ? loadError : initialDetail ? '' : '这份卷的检查记录没读到。'
  const endpoint = `/api/import-reviews/papers/${encodeURIComponent(paperId)}`

  useEffect(() => {
    if (!shouldFetch) return
    const controller = new AbortController()
    void apiFetchKeepingNetworkErrors(`${endpoint}/product-review`, {
      signal: controller.signal, credentials: 'same-origin', cache: 'no-store',
    }).then(async response => {
      // 没有审阅记录的卷（老卷）接口回 404：这不是错，不出提示（UI 体检 2026-11-16）。
      const result = response.status === 404
        ? { paperId, latest: null } satisfies ReviewDetail
        : response.ok ? await response.json() as ReviewDetail : null
      if (!result) throw new Error('这份卷的检查记录没读到。')
      if (result.paperId !== paperId) throw new Error('试卷与检查记录不一致，请刷新重试。')
      if (!controller.signal.aborted) { setDetail(result); setError('') }
    }).catch(error => {
      if (!controller.signal.aborted) setError(errorText(error))
    })
    return () => controller.abort()
  }, [endpoint, paperId, refresh, shouldFetch])

  const current = revisionId && detail?.latest?.id === revisionId
  const pdfUrl = revisionId && edition
    ? `/api/import-review-preview/revisions/${encodeURIComponent(revisionId)}/pdf?edition=${edition}` : ''

  return <section className="paper-review-controls" aria-label="检查这份卷">
    {/* 已公开卷的新版待转正（agent-soft-publish S3）：只给 Owner，接口 403/读不到就不出。 */}
    <PaperPendingPublication paperId={paperId} reviewRevision={revisionId} state={pendingPublication} withdrawing={withdrawing} />
    {revisionId && (editions.length > 0 || pdfUrl) && <div className="paper-review-controls-row">
      {/* 字段构件第二轮（2026-11-15）：shared-ui/SelectField 大号，标签「查看哪款 PDF」只给读屏。
          PDF 版本还没读到（出错或在读）时不放下拉：原来是一个空的框带箭头，点开什么都没有（UI 体检 2026-11-16）。 */}
      {editions.length > 0 && <SelectField className="paper-review-edition" label="查看哪款 PDF" hideLabel size="lg" value={edition ?? ''}
        disabled={!edition} onChange={event => setEdition(event.target.value as FrozenPaperPdfEdition)}
        options={editions.map(edition => ({ value: edition, label: FROZEN_PAPER_PDF_PRODUCTS[edition] }))} />}
      {/* Owner 2026-11-14 决定 #13：会开新标签，加外链图标（对读屏隐藏），读屏名字补「在新标签页打开」；不恢复下划线。 */}
      {pdfUrl && <ButtonLink tone="strong" size="lg" icon={<ExternalLink size={16} aria-hidden="true" />} href={pdfUrl} target="_blank" rel="noopener noreferrer">查看 PDF<span className="visually-hidden">（在新标签页打开）</span></ButtonLink>}
    </div>}
    {revisionId && <PdfBehindLine text={editionBehindText} />}
    {revisionId && detail && !current && <p>你正在看旧版。</p>}
    {/* 两条出错行是共用 Notice（UI 体检 2026-11-16）：出错图标 + 出错色小字，刷新键是 Notice 自带的小号键（28）。 */}
    {revisionId && productError && <Notice kind="error" className="paper-review-notice"
      action={{ label: '刷新 PDF 版本', onClick: retryProducts }}>{productError}</Notice>}
    {revisionId && error && <Notice kind="error" className="paper-review-notice"
      action={{ label: '刷新', onClick: () => setRefresh(value => value + 1) }}>{error}</Notice>}
  </section>
}
