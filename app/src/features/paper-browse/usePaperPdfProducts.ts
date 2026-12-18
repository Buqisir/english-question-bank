import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { useEffect, useState } from 'react'
import {
  BLOCK_PDF_EDITIONS, PAPER_PDF_EDITIONS, orderPaperPdfEditions, pdfEditionLabel,
  type BlockPdfEdition, type FrozenPaperPdfEdition, type PaperPdfEdition,
} from '../../../../shared/paperPdfProducts.mjs'

type ProductInventory = {
  paperId: string
  revisionId?: string
  publicationDigest?: string
  editions: PaperPdfEdition[]
  analysisAvailable?: boolean
  // BUB-524: the three A3-sheet products of an active upgrade pack (server flag on).
  blockEditions?: { edition: BlockPdfEdition; pageCount: number }[]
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
  return orderPaperPdfEditions({ editions: inventory.editions, blockEditions: block, analysisAvailable: inventory.analysisAvailable })
}

function readInitialInventory(initial: unknown, paperId: string, revisionId?: string, publicationDigest?: string) {
  const value = initial as { status?: unknown; inventory?: ProductInventory } | null
  if (value?.status === 'unavailable') return { editions: [], pageCounts: {}, error: '' }
  try {
    if (value?.status === 'ok' && value.inventory) {
      return { ...readEditions(value.inventory, paperId, revisionId, publicationDigest), error: '' }
    }
  } catch { /* A mismatched initial inventory is recoverable by explicit retry. */ }
  return { editions: [], pageCounts: {}, error: loadError }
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
  const [result, setResult] = useState<{ key: string; editions: FrozenPaperPdfEdition[]; pageCounts: Partial<Record<FrozenPaperPdfEdition, number>>; error: string } | null>(null)
  const [selection, setSelection] = useState<{ key: string; edition: FrozenPaperPdfEdition } | null>(null)
  const [refresh, setRefresh] = useState<{ key: string; attempt: number } | null>(null)
  useEffect(() => {
    setRefresh(null)
    setResult(null)
  }, [key])
  const attempt = refresh?.key === key ? refresh.attempt : 0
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
        if (!controller.signal.aborted) setResult({ key, editions: [], pageCounts: {}, error: loadError })
      })
    return () => controller.abort()
  }, [endpoint, key, paperId, revisionId, publicationDigest, shouldFetch, attempt])

  // Derive from the current identity during render, so a changed paper/revision
  // cannot briefly expose the previous version's selection or download link.
  const view = endpoint
    ? (shouldFetch && result?.key === key ? result
      : initial === undefined ? null : readInitialInventory(initial, paperId, revisionId, publicationDigest))
    : null
  const editions = view?.editions ?? []
  const pageCounts = view?.pageCounts ?? {}
  const preferred = editions.includes('noListening8') ? 'noListening8'
    : editions.includes(defaultEdition) ? defaultEdition : editions[0]
  const edition = selection?.key === key && editions.includes(selection.edition)
    ? selection.edition : preferred
  return {
    editions, edition,
    label: (value: FrozenPaperPdfEdition) => pdfEditionLabel(value, pageCounts),
    pending: Boolean(endpoint && !view),
    setEdition: (edition: FrozenPaperPdfEdition) => setSelection({ key, edition }),
    error: view?.error ?? '',
    retry: () => setRefresh(value => ({ key, attempt: value?.key === key ? value.attempt + 1 : 1 })),
  }
}
