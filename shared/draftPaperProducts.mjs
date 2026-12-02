// What a teacher's own draft paper exports (docs/cuts/draft-paper-v2/spec.md section 2).
// Drafts do not use the standard-paper PDF editions in paperPdfProducts.mjs.
export const DRAFT_PAPER_PRODUCTS = Object.freeze({
  student: '学生卷',
  answerOnly: '答案',
})
export const DRAFT_PAPER_PRODUCT_IDS = Object.freeze(Object.keys(DRAFT_PAPER_PRODUCTS))

export function requireDraftPaperProduct(product) {
  if (!DRAFT_PAPER_PRODUCT_IDS.includes(product)) {
    throw Object.assign(new Error('product 必须是学生卷（student）或答案（answerOnly）'), { status: 400 })
  }
  return product
}
