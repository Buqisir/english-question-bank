// Blank PDFs with the page counts a normal paper has, in place of the pages Chromium draws. The plan, the product
// list and every check of them are the real ones.
import { studentProductPolicy, STUDENT_PRODUCT_EDITIONS } from '../../../server/draft-paper/studentProductPdf.mjs'
import { frozenProductResult } from '../../../server/paper-import/frozenProducts.mjs'
import { productPdfBytes } from '../frozen-products-v1/fixture.mjs'

const layout = { profile: 'student-friendly-v1', fontSizePt: 12, figureLayout: 'natural', answerBoxHeightsMm: { application: 65, continuation: 57 } }
const pdf = (pageCount, title) => ({ pageCount, pdfBytes: productPdfBytes(pageCount, title) })

export async function renderReviewFixedEdition(projection, edition, _print, _render, limits = {}) {
  if (!STUDENT_PRODUCT_EDITIONS.includes(edition)) throw new Error(`检查里不排 ${edition}`)
  const listening = projection.paginationSlotBindings.filter(({ familyContractId }) => familyContractId === 'listening').length
  return { ...pdf(studentProductPolicy(edition, listening, limits).targetPages, edition), edition, mode: projection.paginationPlan ? 'explicit' : 'bounded_auto', layout,
    searchedCandidates: 1, plannedBreakGroupIds: [], inspection: [], crossingGroupIds: [], splitGroupIds: [], splitOptionBankCount: 0 }
}
export async function renderReviewPdfProduct(projection, edition) {
  if (projection.frozenProducts) return frozenProductResult(projection.frozenProducts, edition)
  if (edition !== 'answerOnly') return renderReviewFixedEdition(projection, edition)
  if (!projection.sourceReferences) throw new Error('没有源参考答案')
  return { ...pdf(2, edition), edition, mode: 'natural' }
}
export const renderReviewDiagnosticEdition = () => { throw new Error('检查里没有画不下的版式') }
export async function renderCompanionAnalysisPdf(projection) {
  if (!projection.analysisDigest) throw new Error('没有讲评，不能出解析 PDF')
  return pdf(20, 'analysis')
}
