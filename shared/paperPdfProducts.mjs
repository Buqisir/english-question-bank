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
