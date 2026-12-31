import { STUDENT_PRODUCT_PROFILE, applyStudentProductLayout, hasHeadingWithFigure, withHeadingFigureFix } from './studentProductPdf.mjs'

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
  return `<style data-pdf-draft-student="v1" data-pdf-keep-headings="v1">
.canonical-listening-chrome{break-inside:avoid;page-break-inside:avoid}
.canonical-option-bank-item{break-inside:avoid;page-break-inside:avoid}
.canonical-listening-chrome,.canonical-listening-segment-cue,.reading-meta-instruction{break-after:avoid}
.question[data-canonical-reading-last-question-for]{break-after:auto}
.canonical-option-bank-region{break-inside:${bankBreak};page-break-inside:${bankBreak}}
.canonical-continuation-response{break-inside:avoid;page-break-inside:avoid}
.draft-continuation-keep{break-inside:avoid;page-break-inside:avoid}
[data-draft-continuation-head]{margin-bottom:0!important}
[data-draft-continuation-head]+.draft-continuation-keep>.passage{margin-top:0!important}
</style>`
}

// 读后续写 (spec section 3 rule 5): the material's last block and the answer
// box share a page. Paged.js honours break-inside:avoid but not break-after:avoid
// between siblings without pushing the whole material, so the last material
// block and the box are wrapped together. The tail keeps the material's class
// and attributes, so every material style still applies to it.
// (应用文 is already whole: .canonical-application-writing is break-inside:avoid.)
// Both writing modes are covered: canonical material and the legacy opaque source.
// Whitespace between the tags is tolerated, so a reformatted template does not
// silently turn the wrapper off (verify-c8-draft-paper-render-model pins both
// print-renderer.mjs templates).
const CONTINUATION_MATERIAL = /<div class="(passage (?:canonical-continuation-material|canonical-legacy-opaque-source))"([^>]*)>((?:(?!<div class="writing-answer-box)[\s\S])*?)<\/div>\s*(<div class="writing-answer-box canonical-continuation-response[ "][^>]*>(?:\s*<div class="writing-continuation-row">[\s\S]*?<\/span><\/div>)*\s*<\/div>)\s*<\/div>/g

function keepContinuationTailWithBox(html) {
  return html.replace(CONTINUATION_MATERIAL, (whole, className, attributes, material, response) => {
    const tailStart = Math.max(material.lastIndexOf('<p '), material.lastIndexOf('<p>'))
    if (tailStart < 0) return whole
    const head = material.slice(0, tailStart)
    const tail = material.slice(tailStart)
    // Only split between top-level blocks: the tail must not close a parent.
    if ((tail.match(/<div\b/g) || []).length !== (tail.match(/<\/div>/g) || []).length) return whole
    // The seam between head and tail keeps the ordinary paragraph gap; with no
    // head the tail keeps the material's own top margin.
    const headDiv = head.trim() ? `<div class="${className}"${attributes} data-draft-continuation-head>${head}</div>` : ''
    return `${headDiv}<div class="draft-continuation-keep"><div class="${className}"${attributes} data-draft-continuation-tail>${tail}</div>${response}</div></div>`
  })
}

export function applyDraftStudentLayout(html) {
  // 'largeComplete' only selects the validation bounds for a 12pt layout; the
  // layout CSS is the same for every student edition at this profile.
  // A subtitle with its figure must not push the whole passage to the next page (BUB-688).
  const laidOut = applyStudentProductLayout(hasHeadingWithFigure(html) ? withHeadingFigureFix(html) : html, { ...DRAFT_STUDENT_LAYOUT,
    answerBoxHeightsMm: { ...DRAFT_STUDENT_LAYOUT.answerBoxHeightsMm } }, 'largeComplete')
  return keepContinuationTailWithBox(laidOut).replace('</head>', `${draftKeepTogetherStyle(laidOut)}</head>`)
}
