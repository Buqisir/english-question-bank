export const PAPER_PDF_PRODUCTS = Object.freeze({
  largeComplete: '大字完整版',
  largeNoListening: '大字无听力版',
  economy8: '省纸版',
  answerOnly: '纯答案版',
})
export const PAPER_PDF_EDITIONS = Object.freeze(Object.keys(PAPER_PDF_PRODUCTS))

// BUB-524 (Owner 2026-12-17): three products counted in A3 sheets. They live in
// a per-version upgrade pack beside the frozen products above, which stay as
// they are for replay and per-paper rollback. Draft-paper exports keep the old set.
export const BLOCK_PDF_PRODUCTS = Object.freeze({
  noListening8: '无听力大字',
  listening8: '有听力小字',
  listeningComfort: '有听力大字',
})
export const BLOCK_PDF_EDITIONS = Object.freeze(Object.keys(BLOCK_PDF_PRODUCTS))

export const FROZEN_PAPER_PDF_PRODUCTS = Object.freeze({ ...PAPER_PDF_PRODUCTS, analysis: '解析 PDF', ...BLOCK_PDF_PRODUCTS })

export function requirePaperPdfEdition(edition) {
  if (!PAPER_PDF_EDITIONS.includes(edition)) throw Object.assign(new Error('edition 必须是四款 PDF 产品之一'), { status: 400 })
  return edition
}

// BUB-524 menu order and labels, shared by the paper page and its tests.
// When a paper has the new three, they replace the old three student products
// (答案版 and 解析 PDF stay). Order: 无听力大字, 有听力小字, 有听力大字; a 有听力小字
// over 8 pages uses the same paper as 有听力大字, so it goes last.
const REPLACED_BY_BLOCK = Object.freeze(['largeNoListening', 'economy8', 'largeComplete'])

export function orderPaperPdfEditions({ editions, blockEditions = [], analysisAvailable = false }) {
  const pageCounts = Object.fromEntries(blockEditions.map(entry => [entry.edition, entry.pageCount]))
  const order = (pageCounts.listening8 ?? 0) > 8
    ? ['noListening8', 'listeningComfort', 'listening8'] : ['noListening8', 'listening8', 'listeningComfort']
  const ordered = [
    ...order.filter(edition => pageCounts[edition]),
    ...editions.filter(edition => !blockEditions.length || !REPLACED_BY_BLOCK.includes(edition)),
  ]
  if (analysisAvailable === true) ordered.push('analysis')
  return { editions: ordered, pageCounts }
}

// BUB-766 (Owner 2026-12-29): typo fixes go live before the PDFs are made again. One wording everywhere; '' when nothing is behind.
// `behind` is { state, editions }; only 'making' promises a newer one, any other state just says which one this is.
export function pdfBehindText(behind, editions) {
  if (!behind?.editions?.some(edition => editions.includes(edition))) return ''
  return behind.state === 'making' ? '更新版制作中，当前为上一版' : '当前为上一版'
}

export function pdfEditionLabel(edition, pageCounts = {}) {
  const count = pageCounts[edition]
  if (!BLOCK_PDF_EDITIONS.includes(edition) || !count) return FROZEN_PAPER_PDF_PRODUCTS[edition]
  const label = `${BLOCK_PDF_PRODUCTS[edition]} · ${count} 页`
  return edition === 'listening8' && count > 8 && pageCounts.listeningComfort ? `${label}（用纸同上）` : label
}
