import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { useEffect, useState } from 'react'
import {
  BLOCK_PDF_EDITIONS, PAPER_PDF_EDITIONS, orderPaperPdfEditions, pdfBehindText, pdfEditionLabel,
  type BlockPdfEdition, type FrozenPaperPdfEdition, type PaperPdfEdition, type PdfBehind,
} from '../../../../shared/paperPdfProducts.mjs'

type ProductInventory = {
  paperId: string
  revisionId?: string
  publicationDigest?: string
  editions: PaperPdfEdition[]
  analysisAvailable?: boolean
  // BUB-524: the three A3-sheet products of an active upgrade pack (server flag on).
  blockEditions?: { edition: BlockPdfEdition; pageCount: number }[]
  // BUB-766: 正文改过错字、PDF 还是上一版的那几款。
  behind?: PdfBehind
}

export { pdfEditionLabel }

const loadError = 'PDF 版本加载失败，请刷新重试。'

function readEditions(inventory: ProductInventory, paperId: string, revisionId?: string, publicationDigest?: string) {
  if (inventory?.paperId !== paperId
    || (revisionId ? inventory.revisionId !== revisionId : inventory.publicationDigest !== publicationDigest)
    || !Array.isArray(inventory.editions) || !inventory.editions.length
    || new Set(inventory.editions).size !== inventory.editions.length
    || inventory.editions.some(edition => !PAPER_PDF_EDITIONS.includes(edition))) {
    throw new Error('PDF 与查看版本不一致，请刷新重试。')
  }
  const block = Array.isArray(inventory.blockEditions) ? inventory.blockEditions : []
  if (block.some(entry => !BLOCK_PDF_EDITIONS.includes(entry?.edition) || !Number.isSafeInteger(entry.pageCount) || entry.pageCount < 1)
    || new Set(block.map(entry => entry.edition)).size !== block.length) {
    throw new Error('PDF 与查看版本不一致，请刷新重试。')
  }
  const ordered = orderPaperPdfEditions({ editions: inventory.editions, blockEditions: block, analysisAvailable: inventory.analysisAvailable })
  return { ...ordered, behind: inventory.behind }
}

function readInitialInventory(initial: unknown, paperId: string, revisionId?: string, publicationDigest?: string): PdfInventoryView {
  const value = initial as { status?: unknown; inventory?: ProductInventory } | null
  if (value?.status === 'unavailable') return { editions: [], pageCounts: {}, error: '' }
  try {
    if (value?.status === 'ok' && value.inventory) {
      return { ...readEditions(value.inventory, paperId, revisionId, publicationDigest), error: '' }
    }
  } catch { /* A mismatched initial inventory is recoverable by explicit retry. */ }
  return { editions: [], pageCounts: {}, error: loadError }
}

interface PdfInventoryView {
  editions: FrozenPaperPdfEdition[]
  pageCounts: Partial<Record<FrozenPaperPdfEdition, number>>
  behind?: PdfBehind
  error: string
}

export function usePaperPdfProducts({
  paperId, revisionId, publicationDigest, initial, defaultEdition = 'largeNoListening',
}: {
  paperId: string
  revisionId?: string
  publicationDigest?: string
  initial?: unknown
  defaultEdition?: PaperPdfEdition
}) {
  const key = JSON.stringify([paperId, revisionId, publicationDigest])
  const [result, setResult] = useState<PdfInventoryView & { key: string } | null>(null)
  const [selection, setSelection] = useState<{ key: string; edition: FrozenPaperPdfEdition } | null>(null)
  const [refresh, setRefresh] = useState<{ key: string; attempt: number; quiet?: boolean } | null>(null)
  useEffect(() => {
    setRefresh(null)
    setResult(null)
  }, [key])
  const attempt = refresh?.key === key ? refresh.attempt : 0
  // 重看有没有换上新的：读的时候、没读到时都留着眼前这份。
  const quiet = refresh?.key === key && refresh.quiet === true
  const shouldFetch = initial === undefined || attempt > 0
  const endpoint = revisionId
    ? `/api/import-review-preview/revisions/${encodeURIComponent(revisionId)}/products`
    : publicationDigest
      ? `/api/exports/papers/${encodeURIComponent(paperId)}/products?${new URLSearchParams({ publicationDigest })}`
      : ''

  useEffect(() => {
    if (!endpoint || !shouldFetch) return
    const controller = new AbortController()
    void apiFetchKeepingNetworkErrors(endpoint, { signal: controller.signal, credentials: 'same-origin', cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error(loadError)
        const inventory = await response.json() as ProductInventory
        const read = readEditions(inventory, paperId, revisionId, publicationDigest)
        if (!controller.signal.aborted) setResult({ key, ...read, error: '' })
      })
      .catch(() => {
        if (!controller.signal.aborted && !quiet) setResult({ key, editions: [], pageCounts: {}, error: loadError })
      })
    return () => controller.abort()
  }, [endpoint, key, paperId, revisionId, publicationDigest, shouldFetch, attempt, quiet])

  // Derive from the current identity during render, so a changed paper/revision
  // cannot briefly expose the previous version's selection or download link.
  const view: PdfInventoryView | null = endpoint
    ? (shouldFetch && result?.key === key ? result
      : initial === undefined ? null : readInitialInventory(initial, paperId, revisionId, publicationDigest))
    : null
  const editions = view?.editions ?? []
  const pageCounts = view?.pageCounts ?? {}
  const preferred = editions.includes('noListening8') ? 'noListening8'
    : editions.includes(defaultEdition) ? defaultEdition : editions[0]
  const edition = selection?.key === key && editions.includes(selection.edition)
    ? selection.edition : preferred
  const behindText = pdfBehindText(view?.behind, editions)
  return {
    editions, edition,
    label: (value: FrozenPaperPdfEdition) => pdfEditionLabel(value, pageCounts),
    pending: Boolean(endpoint && !view),
    setEdition: (edition: FrozenPaperPdfEdition) => setSelection({ key, edition }),
    /** 列出来的几款里有一款还是上一版。 */
    behindText,
    /** 眼前选中的这一款是不是上一版。 */
    editionBehindText: edition ? pdfBehindText(view?.behind, [edition]) : '',
    error: view?.error ?? '',
    retry: () => setRefresh(value => ({ key, attempt: value?.key === key ? value.attempt + 1 : 1 })),
    /** 眼前还是上一版时，再打开就重看一次。 */
    recheck: () => { if (behindText) setRefresh(value => ({ key, attempt: value?.key === key ? value.attempt + 1 : 1, quiet: true })) },
  }
}
