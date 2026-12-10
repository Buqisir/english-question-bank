import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { useEffect, useState } from 'react'
import { FROZEN_PAPER_PDF_PRODUCTS, type FrozenPaperPdfEdition } from '../../../../shared/paperPdfProducts.mjs'
import { usePaperPdfProducts } from './usePaperPdfProducts'
import { Button, ButtonLink } from '../../shared-ui/Button.tsx'
import { SelectField, TextAreaField } from '../../shared-ui/Field.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { ExternalLink } from '../../icons'
import './paperReviewControls.css'
import { errorText } from '../shared/errorCopy'
import { PaperPendingPublication, canWithdrawPublication, usePendingPublication } from './PaperPendingPublication.tsx'
import { Menu } from '../../shared-ui/Menu.tsx'

type ReviewDetail = {
  paperId: string
  latest: { id: string } | null
  discussionThreadId: string | null
  published?: { revisionId: string; publicationDigest: string; sourceAssetVersion: number } | null
}

export function PaperReviewControls({ paperId, paperName, revisionId, publication, initialReview, initialInventory }: {
  paperId: string
  paperName: string
  revisionId?: string
  publication?: { publicationDigest: string; sourceAssetVersion: number }
  initialReview?: unknown
  initialInventory?: unknown
}) {
  const [loadedDetail, setDetail] = useState<ReviewDetail | null>(null)
  const { editions, edition, setEdition, error: productError, retry: retryProducts } =
    usePaperPdfProducts({ paperId, revisionId, initial: initialInventory, defaultEdition: 'largeComplete' })
  const [busy, setBusy] = useState(false)
  const [loadError, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [manualCopy, setManualCopy] = useState('')
  const [continueUrl, setContinueUrl] = useState('')
  const [refresh, setRefresh] = useState(0)
  const pendingPublication = usePendingPublication(paperId)
  const [withdrawing, setWithdrawing] = useState(false)
  const shouldFetch = initialReview === undefined || refresh > 0
  const initial = initialReview as { status?: unknown; detail?: ReviewDetail } | null
  const initialDetail = initial?.status === 'ok' && initial.detail?.paperId === paperId ? initial.detail : null
  const detail = shouldFetch ? loadedDetail ?? initialDetail : initialDetail
  const error = shouldFetch ? loadError : initialDetail ? '' : '这份卷的检查记录没读到。'
  const endpoint = `/api/import-reviews/papers/${encodeURIComponent(paperId)}`
  const publicationQuery = publication ? `?${new URLSearchParams({
    publicationDigest: publication.publicationDigest, sourceAssetVersion: String(publication.sourceAssetVersion),
  })}` : ''

  useEffect(() => {
    if (!shouldFetch) return
    const controller = new AbortController()
    void apiFetchKeepingNetworkErrors(`${endpoint}/product-review${publicationQuery}`, {
      signal: controller.signal, credentials: 'same-origin', cache: 'no-store',
    }).then(async response => {
      // 没有审阅记录的卷（老卷）接口回 404：这不是错，当作「还没关联线程」，不出提示（UI 体检 2026-11-16）。
      // 原来这里写「暂时找不到对应线程，仍可复制试卷信息到 Amp。」，是开发口吻，还带一个「刷新」，整行露在卷面上方。
      const result = response.status === 404
        ? { paperId, latest: null, discussionThreadId: null, published: null } satisfies ReviewDetail
        : response.ok ? await response.json() as ReviewDetail : null
      if (!result) throw new Error('这份卷的检查记录没读到。')
      if (result.paperId !== paperId) throw new Error('试卷与线程信息不一致，请刷新重试。')
      if (!controller.signal.aborted) { setDetail(result); setError('') }
    }).catch(error => {
      if (!controller.signal.aborted) setError(errorText(error))
    })
    return () => controller.abort()
  }, [endpoint, paperId, refresh, publicationQuery, shouldFetch])

  const threadUrl = /^T-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(detail?.discussionThreadId || '')
    ? `https://ampcode.com/threads/${detail!.discussionThreadId}` : ''
  const current = revisionId && detail?.latest?.id === revisionId
  const pdfUrl = revisionId && edition
    ? `/api/import-review-preview/revisions/${encodeURIComponent(revisionId)}/pdf?edition=${edition}` : ''

  async function discuss() {
    if (busy) return
    // Reserve the tab during the click, before clipboard permission can consume
    // user activation. It cannot access the review page's opener/session.
    const tab = threadUrl ? window.open('about:blank', '_blank') : null
    if (tab) tab.opener = null
    const publishedRevision = detail?.published?.publicationDigest === publication?.publicationDigest
      && detail?.published?.sourceAssetVersion === publication?.sourceAssetVersion
      ? detail?.published?.revisionId : undefined
    const viewedRevision = revisionId || publishedRevision
    const preview = new URL('/', window.location.origin)
    preview.search = new URLSearchParams({ view: 'paper-browse', paperId,
      ...(viewedRevision ? { reviewRevision: viewedRevision } : {}) }).toString()
    const text = [
      `试卷：${paperName}`, `试卷 ID：${paperId}`,
      ...(viewedRevision ? [`查看版本：${viewedRevision}`] : []),
      ...(publication ? [`发布版本：v${publication.sourceAssetVersion}`, `发布绑定：${publication.publicationDigest}`] : []),
      `查看页面：Screen${publication ? '（已发布）' : '（私有审阅）'}`,
      ...(publication ? [
        `公开页面（可能已更新）：${new URL(`/?${new URLSearchParams({ view: 'paper-browse', paperId })}`, window.location.origin).href}`,
        ...(publishedRevision ? [`对应发布版本的私有预览：${preview.href}`] : ['未取得对应版本的私有预览；请按发布绑定核对，不要用当前公开页代替。']),
      ] : [`预览：${preview.href}`]),
      '请先针对这个版本与我讨论，不自动修改、批准或发布。',
    ].join('\n')
    setBusy(true)
    setNotice('')
    setManualCopy('')
    setContinueUrl('')
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      tab?.close()
      setManualCopy(text)
      setContinueUrl(threadUrl)
      setNotice('浏览器没让复制。手动复制下面的信息，再到 Amp 粘贴。')
      setBusy(false)
      return
    }
    let opened = false
    if (tab && !tab.closed && threadUrl) {
      try {
        tab.location.replace(threadUrl)
        opened = true
      } catch {
        tab.close()
      }
    }
    if (opened) {
      setNotice('已复制。到 Amp 粘贴就能聊，还没发出。')
    } else if (threadUrl) {
      setContinueUrl(threadUrl)
      setNotice('已复制。新标签没打开，点下面的链接。')
    } else {
      setNotice('已复制。这份卷还没关联线程，到 Amp 粘贴给我。')
    }
    setBusy(false)
  }

  return <section className="paper-review-controls" aria-label="检查这份卷">
    {/* 已公开卷的新版待转正（agent-soft-publish S3）：只给 Owner，接口 403/读不到就不出。 */}
    <PaperPendingPublication paperId={paperId} reviewRevision={revisionId} state={pendingPublication} withdrawing={withdrawing} />
    <div className="paper-review-controls-row">
      {/* 字段构件第二轮（2026-11-15）：原来套 .ghost-button 的原生下拉换成 shared-ui/SelectField 大号（36，和这一排大号键同高），
          标签「查看哪款 PDF」只给读屏（原来是 aria-label）。 */}
      {/* PDF 版本还没读到（出错或在读）时不放下拉：原来是一个空的框带箭头，点开什么都没有（UI 体检 2026-11-16）。 */}
      {revisionId && <>{editions.length > 0 && <SelectField className="paper-review-edition" label="查看哪款 PDF" hideLabel size="lg" value={edition ?? ''}
        disabled={!edition} onChange={event => setEdition(event.target.value as FrozenPaperPdfEdition)}
        options={editions.map(edition => ({ value: edition, label: FROZEN_PAPER_PDF_PRODUCTS[edition] }))} />}
      {/* 构件厂第 4 步第九页（2026-11-14，提案 · 单一来源）：这一排的链接和按钮换成 ButtonLink / Button。
          原来的全站 .ghost-button 是透明底墨字、高 36，对上 strong lg；这一行 44 的最小高度仍由 paperReviewControls.css 给。
          等待第四轮（2026-11-15，Owner「把这个都换了」）：原来「复制中…」换字 + 整键禁用，改成 Button busy——字不换、宽度不变，
          键上出所以点。两件事分开：线程信息没回来是 disabled（还不能按），正在复制是 busy（按过了，在做）。 */}
      {/* Owner 2026-11-14 决定 #13：会开新标签，加外链图标（对读屏隐藏），读屏名字补「在新标签页打开」；不恢复下划线。 */}
      {pdfUrl && <ButtonLink tone="strong" size="lg" icon={<ExternalLink size={16} aria-hidden="true" />} href={pdfUrl} target="_blank" rel="noopener noreferrer">查看 PDF<span className="visually-hidden">（在新标签页打开）</span></ButtonLink>}</>}
      <Button tone="strong" size="lg" disabled={!detail && !error} busy={busy} onClick={() => void discuss()}>
        {threadUrl ? '去 Amp 聊这份卷' : '复制试卷信息'}
      </Button>
      {/* 撤回为软发布（S7，Owner 2026-12-10）：入口收在卷操作菜单里，不在每张卷顶上常驻。 */}
      {canWithdrawPublication(pendingPublication, revisionId) && <Menu label="更多发布操作" triggerSize="lg" gapClick={false}
        items={[{ key: 'withdraw', label: '撤回为软发布', tone: 'danger', description: '老师将看不到这张卷',
          onSelect: () => setWithdrawing(true) }]} />}
    </div>
    {revisionId && detail && !current && <p>你正在看旧版，复制的信息会保留这一版。</p>}
    {notice && <p role="status">{notice}</p>}
    {/* 两条出错行换成共用 Notice（UI 体检 2026-11-16，Owner「顺手修了」）：原来是手写 <p role="alert">，
        14px 墨字、没有出错图标，句子里夹一个 36 高的大号键，看着比这一块的主键还重。
        现在和全站出错行一样：出错图标 + 出错色小字，「刷新」是 Notice 自带的小号键（28）。 */}
    {revisionId && productError && <Notice kind="error" className="paper-review-notice"
      action={{ label: '刷新 PDF 版本', onClick: retryProducts }}>{productError}</Notice>}
    {error && <Notice kind="error" className="paper-review-notice"
      action={{ label: '刷新', onClick: () => setRefresh(value => value + 1) }}>{error}</Notice>}
    {manualCopy && <TextAreaField className="paper-review-manual-copy" label="手动复制试卷信息" hideLabel size="lg" value={manualCopy} readOnly rows={7}
      onFocus={event => event.currentTarget.select()} />}
    {continueUrl && <p><a href={continueUrl} target="_blank" rel="noopener noreferrer">打开对应 Amp 线程</a></p>}
  </section>
}
