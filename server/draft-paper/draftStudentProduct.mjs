import { STUDENT_PRODUCT_PROFILE, applyStudentProductLayout } from './studentProductPdf.mjs'

// draft-paper-v2 step 1 (spec section 5): the teacher draft's 学生卷 is one
// fixed layout. 小四 (12pt) body, natural figures and the standard answer box
// heights; there is no page-count target and no candidate search.
export const DRAFT_STUDENT_LAYOUT = Object.freeze({
  profile: STUDENT_PRODUCT_PROFILE,
  fontSizePt: 12,
  figureLayout: 'natural',
  answerBoxHeightsMm: Object.freeze({ application: 65, continuation: 57 }),
})

// The keep-together rules the fixed-page planner used to add, without its
// `.page-break{break-before:auto}` override and without planned breaks: the
// teacher's 「前置分页」 (.page-break) must stay a real page break.
function draftKeepTogetherStyle(html) {
  const bankBreak = html.includes('data-pdf-option-bank-fallback') ? 'auto' : 'avoid'
  return `<style data-pdf-draft-student="v1">
.canonical-listening-chrome{break-inside:avoid;page-break-inside:avoid}
.canonical-option-bank-item{break-inside:avoid;page-break-inside:avoid}
.canonical-listening-chrome,.canonical-listening-segment-cue,.reading-meta-instruction{break-after:avoid}
.question[data-canonical-reading-last-question-for]{break-after:auto}
.canonical-option-bank-region{break-inside:${bankBreak};page-break-inside:${bankBreak}}
</style>`
}

export function applyDraftStudentLayout(html) {
  // 'largeComplete' only selects the validation bounds for a 12pt layout; the
  // layout CSS is the same for every student edition at this profile.
  const laidOut = applyStudentProductLayout(html, { ...DRAFT_STUDENT_LAYOUT,
    answerBoxHeightsMm: { ...DRAFT_STUDENT_LAYOUT.answerBoxHeightsMm } }, 'largeComplete')
  return laidOut.replace('</head>', `${draftKeepTogetherStyle(laidOut)}</head>`)
}
