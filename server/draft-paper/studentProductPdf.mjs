import { validateProductPageLimits } from '../paper-import/pdfPageLimits.mjs'
import { applicationDrawingAreaPolicy } from '../../shared/paper-canonical/applicationDrawingArea.mjs'
import { applyPlannedGroupBreaks, hasPlannedGroupBreakAnchor, inspectGroups, searchFixedPagePdf, strandedHeadingGroupIds } from './fixedPagePdfPlanner.mjs'
import { finishPaginationTiming, timedCandidateRender } from './paginationTiming.mjs'

// Separate edition IDs preserve the meaning and digests of saved v1–v3 plans.
export const STUDENT_PRODUCT_EDITIONS = ['largeComplete', 'largeNoListening', 'economy8']
export const STUDENT_PRODUCT_PROFILE = 'student-friendly-v1'
const economyProfile = 'student-friendly-economy-v2'
const coverLiftProfile = 'student-friendly-cover-lift-v2'
const normalHeights = { application: 65, continuation: 57 }

// The title or subtitle inside an atomic heading+figure pair carries break-after:avoid.
// Paged.js then chains that avoid back through the passage letter and moves a
// whole passage that fits to the next page, leaving page 1 with only the
// title and「A」(hangzhou 2026-04 three-province paper). The pair is already
// unbreakable, so the inner avoid adds nothing.
export const HEADING_FIGURE_FIX_CSS = '.canonical-reading-heading-figure>.canonical-reading-title,.canonical-reading-heading-figure>.canonical-reading-subtitle{break-after:auto!important;page-break-after:auto!important}'

const headingWithFigure = /class="canonical-reading-heading-figure"><(?:p|h3) class="canonical-reading-(?:sub)?title"/

// The mark a saved plan's layout carries when it was made with the rule above.
const HEADING_FIGURE_FIX = 'v1'
export const hasHeadingWithFigure = html => headingWithFigure.test(html)
export const withHeadingFigureFix = html =>
  html.replace('</head>', `<style data-pdf-heading-figure-fix="${HEADING_FIGURE_FIX}">${HEADING_FIGURE_FIX_CSS}</style></head>`)

export function studentProductPolicy(edition, listeningCount, { economyPageLimit = 8, largeCompletePageLimit = 12, largeNoListeningPageLimit = 10 } = {}) {
  if (!STUDENT_PRODUCT_EDITIONS.includes(edition)) throw new Error('Unknown student product')
  validateProductPageLimits({ economyPageLimit, largeCompletePageLimit, largeNoListeningPageLimit })
  if (edition === 'largeComplete' && listeningCount !== 2) {
    throw Object.assign(new Error('大字完整版需要完整的两个听力题组'), { code: 'LISTENING_PAIR_REQUIRED' })
  }
  return { targetPages: edition === 'economy8' ? economyPageLimit : edition === 'largeComplete' ? largeCompletePageLimit : largeNoListeningPageLimit,
    includeListening: edition === 'largeComplete', omitCover: false,
    atMost: edition !== 'economy8' || economyPageLimit >= 9 }
}

export function validateStudentProductLayout(layout, edition) {
  // headingFigure is optional: only a plan made with the heading+figure rule names it (BUB-688).
  const marked = layout !== null && typeof layout === 'object' && Object.hasOwn(layout, 'headingFigure')
  const keys = ['profile', 'fontSizePt', 'figureLayout', 'answerBoxHeightsMm', ...(marked ? ['headingFigure'] : [])]
  if (!layout || (marked && layout.headingFigure !== HEADING_FIGURE_FIX) || Object.keys(layout).sort().join() !== keys.sort().join()
    || !(edition === 'economy8' ? [STUDENT_PRODUCT_PROFILE, economyProfile, coverLiftProfile] : [STUDENT_PRODUCT_PROFILE, coverLiftProfile]).includes(layout.profile)
    || !STUDENT_PRODUCT_EDITIONS.includes(edition)
    || !(edition === 'economy8' ? [12, 10.5] : [12]).includes(layout.fontSizePt)
    || !['natural', 'float80'].includes(layout.figureLayout)
    || (layout.profile === coverLiftProfile && layout.figureLayout !== 'natural')
    || !layout.answerBoxHeightsMm
    || Object.keys(layout.answerBoxHeightsMm).sort().join() !== 'application,continuation') {
    throw new Error('Invalid student product layout')
  }
  for (const [family, height] of Object.entries(layout.answerBoxHeightsMm)) {
    const minimum = family === 'application' ? 24 : layout.fontSizePt === 12 ? 27 : 24
    if (!Number.isInteger(height) || height < minimum || height > normalHeights[family]) {
      throw new Error('Student product answer height is outside its bounds')
    }
  }
}

export function applyStudentProductLayout(html, layout, edition) {
  validateStudentProductLayout(layout, edition)
  if (html.includes('data-canonical-drawing-area-id=')
    && layout.answerBoxHeightsMm.application < applicationDrawingAreaPolicy.minimumApplicationHeightMm) {
    throw Object.assign(new Error('带作图区的应用文必须保留标准答题框高度'), { code: 'PAPER_LAYOUT_OVERFLOW' })
  }
  const { fontSizePt, figureLayout, answerBoxHeightsMm } = layout
  const lineHeightPt = fontSizePt === 12 ? 19.5 : 18
  const margin = 'margin: 21mm 24mm 24mm 24mm;'
  if (html.split(margin).length !== 2 || html.split('</head>').length !== 2) {
    throw new Error('Student product requires the canonical A4 print geometry')
  }
  let css = `
.canonical-paper-cover-notices{display:none!important}
.canonical-paper-cover-title{margin-bottom:0!important}
body{--paper-seven-baseline:${lineHeightPt}pt;--paper-cloze-baseline:${lineHeightPt}pt;
--paper-grammar-fill-baseline:${lineHeightPt}pt;--paper-heading-size:${fontSizePt}pt;
--paper-heading-line-height:${lineHeightPt}pt;font-size:${fontSizePt}pt!important;line-height:${lineHeightPt}pt!important}
.section-header,.canonical-reading-body,.canonical-reading-title,
.canonical-reading-subtitle,.canonical-reading-passage-letter,
.canonical-reading-column-heading,.reading-meta-instruction,
.canonical-reading-figure figcaption,.canonical-reading-table td,.canonical-reading-table th,
.canonical-option-bank-region[data-canonical-bank-heading-state],
[data-canonical-writing-chrome-role],
.question-group .passage p,.question-group .stem,
.question-group .canonical-options,.question-group .canonical-options > span,
.question-group .options-inline,.question-group .question,
.canonical-option-bank-item,.canonical-option-bank-heading,
.canonical-application-prompt,.canonical-application-prompt > p,
.canonical-continuation-material,.canonical-continuation-material > p,
.canonical-application-given,.canonical-application-given p,.writing-starter-line,
.canonical-listening-chrome,.canonical-listening-chrome :is(h2,h3,p,span,div),
.canonical-listening-segment-cue,.options-grid--listening,.options-grid--listening > span
{font-size:${fontSizePt}pt!important;line-height:${lineHeightPt}pt!important}
.canonical-application-writing{break-inside:avoid;page-break-inside:avoid}
.canonical-application-response{height:${answerBoxHeightsMm.application}mm!important}
.canonical-continuation-response{height:${answerBoxHeightsMm.continuation}mm!important}
${answerBoxHeightsMm.continuation < 57 ? `
.canonical-continuation-response{display:grid!important;grid-template-rows:1fr 1fr!important;padding:3mm 0!important}
.canonical-continuation-response .writing-continuation-row{padding-top:0!important}
` : ''}
${figureLayout === 'float80' ? `
.canonical-application-prompt figure.canonical-reading-figure{float:right!important;width:min(100%,calc(var(--canonical-media-width-ratio) * 80cqw))!important;margin-left:8pt!important}
.canonical-application-prompt figure.canonical-reading-figure img{width:100%!important}
` : ''}
.canonical-options[data-pdf-single-column],.options-grid--listening[data-pdf-single-column]
{display:grid!important;grid-template-columns:minmax(0,1fr)!important;white-space:normal!important}
[data-pdf-single-column]>span{white-space:normal!important}
`
  // This profile overrides the opening margin only after ordinary searches fail;
  // keep historical CSS byte-for-byte unchanged for saved layout replay.
  if (layout.profile === coverLiftProfile) css += '.canonical-paper-opening{margin-top:-25.5pt!important}'
  return (layout.headingFigure ? withHeadingFigureFix(html) : html).replace(margin, 'margin: 21mm 20mm 24mm 20mm;')
    .replace('</head>', `<style data-pdf-student-product="${layout.profile}"${layout.profile === economyProfile || (layout.profile === coverLiftProfile && edition === 'economy8') ? ' data-pdf-economy-balance="v1"' : ''}>${css}</style></head>`)
}

function acceptableWriting(result, html) {
  const application = result.inspection.filter(group => group.applicationPresent)
  const continuation = result.inspection.filter(group => group.continuationAnswerPages)
  const count = role => [...html.matchAll(new RegExp(`<div\\b[^>]*class="[^"]*\\b${role}\\b[^"]*"`, 'g'))].length
  if (application.length !== count('canonical-application-response')) return false
  if (continuation.length !== count('canonical-continuation-response')) return false
  return !result.inspection.some(group => (group.optionBankPages?.length ?? 0) > 1)
    && application.every(group => group.applicationPromptPages?.length === 1
      && group.applicationAnswerPages?.length === 1
      && group.applicationPromptPage === group.applicationAnswerPage)
    && continuation.every(group => group.continuationAnswerPages.length === 1
      && group.continuationMaterialPages?.at(-1) === group.continuationAnswerPages[0])
}

function impossible(edition, searchedCandidates, economyPageLimit = 8) {
  const economy = economyPageLimit === 9 ? '九页上限省纸版（五号）' : economyPageLimit === 10 ? '十页上限省纸版（五号）' : '八页省纸版（小四及五号）'
  return Object.assign(new Error(`未在有界搜索内找到合格的${edition === 'economy8' ? economy : '大字版'}；未删改正文或裁切答题框`), {
    code: 'PAPER_FIXED_PAGE_IMPOSSIBLE', searchedCandidates,
  })
}

async function restoreAnswerSpace(fit, layout, { measure, accept, canMeasure }) {
  // Restore the final box first; earlier compression must not leave a roomy
  // last page with minimal answer space. Measure every proposed height.
  for (const family of ['continuation', 'application']) {
    let low = layout.answerBoxHeightsMm[family] + 1
    let high = normalHeights[family]
    let tryNormal = true
    while (low <= high && canMeasure()) {
      const height = tryNormal ? high : Math.ceil((low + high) / 2)
      tryNormal = false
      const selected = { ...layout, answerBoxHeightsMm: { ...layout.answerBoxHeightsMm, [family]: height } }
      let measured
      try { measured = await measure(selected, fit.plannedBreakGroupIds) } catch (error) {
        if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
      }
      if (measured && accept(measured)) {
        fit = { ...fit, ...measured }
        layout = selected
        low = height + 1
      } else high = height - 1
    }
  }
  return { fit, layout }
}

const insufficientPages = result => result.pageCount + Math.max(0, result.inspection.length - 1) < 8

async function planStudentProduct(html, { edition, render, headingFigure = false, economyPageLimit = 8, largeCompletePageLimit = 12, largeNoListeningPageLimit = 10 }) {
  const policy = studentProductPolicy(edition, edition === 'largeComplete' ? 2 : 0, { economyPageLimit, largeCompletePageLimit, largeNoListeningPageLimit })
  const accept = result => acceptableWriting(result, html)
  const withinPages = result => policy.atMost ? result.pageCount <= policy.targetPages : result.pageCount === policy.targetPages
  const timed = timedCandidateRender(render, { edition, accepts: result => withinPages(result) && accept(result) })
  const fontSizes = edition === 'economy8' ? economyPageLimit >= 9 ? [10.5] : [12, 10.5] : [12]
  const layoutFor = (fontSizePt, figureLayout, application, continuation, coverLift = false) => ({
    profile: coverLift ? coverLiftProfile : edition === 'economy8' ? economyProfile : STUDENT_PRODUCT_PROFILE, fontSizePt, figureLayout,
    answerBoxHeightsMm: { application, continuation }, ...(headingFigure ? { headingFigure: HEADING_FIGURE_FIX } : {}) })
  let searchedCandidates = 0
  let regularAllOverLimit = true
  const hasResponse = family => new RegExp(`class="[^"]*\\bcanonical-${family}-response\\b`).test(html)
  const hasFloatingFigure = hasResponse('application') && /<figure\b[^>]*class="[^"]*\bcanonical-reading-figure\b/.test(html)
  const minimumApplication = html.includes('data-canonical-drawing-area-id=')
    ? applicationDrawingAreaPolicy.minimumApplicationHeightMm : 24
  const measureCandidate = async (source, options, layout) => {
    const ordinary = layout.profile !== coverLiftProfile
    try {
      const result = await timed.measure(source, options, layout)
      if (ordinary && !(Number.isInteger(result.pageCount) && result.pageCount > policy.targetPages)) regularAllOverLimit = false
      return result
    } catch (error) {
      // A measured answer-box height can repair its own vertical content
      // overflow. Other unknown geometry still forbids moving the opening.
      const answerHeightOverflow = error.code === 'PAPER_LAYOUT_OVERFLOW'
        && ['application', 'continuation'].includes(error.answerBoxFamily)
      if (ordinary && !answerHeightOverflow) regularAllOverLimit = false
      throw error
    }
  }
  const measure = async (selected, breaks = []) => {
    searchedCandidates += 1
    return measureCandidate(applyPlannedGroupBreaks(applyStudentProductLayout(html, selected, edition), breaks), { inspect: inspectGroups }, selected)
  }
  const fitProfile = async (layout, tierStart) => {
    let natural
    let requiredBreakGroupIds = []
    try { natural = await measure(layout) } catch (error) {
      if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
      if (!hasPlannedGroupBreakAnchor(html, error.splitGroupId)) return null
      // Retry only the identified atomic split, with the same legal group
      // anchor used by explicit plans. This break stays mandatory thereafter.
      requiredBreakGroupIds = [error.splitGroupId]
      try { natural = await measure(layout, requiredBreakGroupIds) } catch (retryError) {
        if (retryError.code !== 'PAPER_LAYOUT_OVERFLOW') throw retryError
        return null
      }
    }
    // A group break can add at most one page. Keep papers which can still
    // reach eight through semantic breaks; a short reading cannot.
    if (!policy.atMost && searchedCandidates === 1
      && insufficientPages(natural)) {
      throw Object.assign(impossible(edition, searchedCandidates, economyPageLimit), {
        message: '题量不足 8 页，加题后可用', actualPages: natural.pageCount,
        timing: finishPaginationTiming(timed.timing),
      })
    }
    // Semantic breaks can redistribute an overfull paper, but cannot justify
    // unbounded trial renders. Reserve room to restore both response boxes.
    let fit
    try {
      fit = await searchFixedPagePdf(applyStudentProductLayout(html, layout, edition), {
        ...policy, natural, accept, requiredBreakGroupIds,
        renderLimit: (withinPages(natural) && accept(natural) ? 13 : 5) - requiredBreakGroupIds.length,
        balanceWhitespace: policy.atMost,
        rejectOverflowCandidates: true,
        render: async (...args) => { searchedCandidates += 1; return measureCandidate(...args, layout) },
      })
    } catch (error) {
      if (error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE' || error.code === 'PAPER_LAYOUT_OVERFLOW') return null
      throw error
    }
    ;({ fit, layout } = await restoreAnswerSpace(fit, layout, {
      measure, accept: result => withinPages(result) && accept(result),
      canMeasure: () => searchedCandidates - tierStart < (layout.profile === coverLiftProfile ? 27 : 48),
    }))
    // Height restoration can change group fragments. Re-score its measured
    // result without another render, retaining the exact chosen breaks.
    const rescored = await searchFixedPagePdf(applyStudentProductLayout(html, layout, edition), {
      ...policy, natural: fit, accept, renderLimit: 1, render, balanceWhitespace: policy.atMost,
      requiredBreakGroupIds: fit.plannedBreakGroupIds,
    })
    return { ...rescored, plannedBreakGroupIds: fit.plannedBreakGroupIds,
      edition, layout, fontSizePt: layout.fontSizePt, lineHeightPt: layout.fontSizePt === 12 ? 19.5 : 18,
      searchedCandidates, explicitPlan: false, timing: finishPaginationTiming(timed.timing) }
  }
  const triedHeights = new Map()
  const measuredMinimumHeights = new Map()
  for (const fontSizePt of fontSizes) {
    const tierStart = searchedCandidates
    const minimumContinuation = fontSizePt === 12 ? 27 : 24
    // Prefer full-size source media and normal answer space. Compact geometry
    // is a measured fallback, never the default carried over from a sample.
    const profiles = [
      ['natural', 65, 57], ['float80', 65, 57], ['natural', 65, minimumContinuation],
      ['float80', 65, minimumContinuation], ['float80', 24, minimumContinuation],
    ].map(([figure, application, continuation]) => [
      hasFloatingFigure ? figure : 'natural',
      hasResponse('application') ? application : 65,
      hasResponse('continuation') ? continuation : 57,
    ]).filter((profile, index, all) => all.findIndex(entry => entry.join('/') === profile.join('/')) === index)
    triedHeights.set(fontSizePt, new Set(profiles.map(([, application, continuation]) => `${application}/${continuation}`)))
    for (const [figureLayout, application, continuation] of profiles) {
      if (html.includes('data-canonical-drawing-area-id=') && application < applicationDrawingAreaPolicy.minimumApplicationHeightMm) continue
      const planned = await fitProfile(layoutFor(fontSizePt, figureLayout, application, continuation), tierStart)
      if (planned) return planned
    }
  }
  // The compact profiles assume each box renders at its contract minimum. A box
  // whose own content needs more room (e.g. a two-line starter or a printed
  // salutation) overflows there, so every compact profile was skipped and no
  // intermediate height was ever measured. Only papers that would otherwise fail
  // reach this pass; it restarts from the smallest heights that actually render.
  for (const fontSizePt of fontSizes) {
    const tierStart = searchedCandidates
    const heights = {}
    for (const family of ['application', 'continuation']) {
      if (!hasResponse(family)) { heights[family] = normalHeights[family]; continue }
      let low = family === 'application' ? minimumApplication : fontSizePt === 12 ? 27 : 24
      let high = normalHeights[family]
      while (low < high) {
        const height = Math.floor((low + high) / 2)
        try {
          await measure(layoutFor(fontSizePt, 'natural', ...['application', 'continuation'].map(entry =>
            entry === family ? height : normalHeights[entry])))
          high = height
        } catch (error) {
          if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
          low = height + 1
        }
      }
      heights[family] = high
    }
    measuredMinimumHeights.set(fontSizePt, heights)
    if (triedHeights.get(fontSizePt).has(`${heights.application}/${heights.continuation}`)) continue
    for (const figureLayout of hasFloatingFigure ? ['natural', 'float80'] : ['natural']) {
      const planned = await fitProfile(layoutFor(fontSizePt, figureLayout, heights.application, heights.continuation), tierStart)
      if (planned) return planned
    }
  }
  // Preserve both ordinary passes (including measured content minima) before
  // main's cover-lift fallback. Each extra tier reserves at most 27 renders.
  if (regularAllOverLimit && searchedCandidates > 0) {
    for (const fontSizePt of fontSizes) {
      const tierStart = searchedCandidates
      const heights = measuredMinimumHeights.get(fontSizePt)
      const planned = await fitProfile(layoutFor(fontSizePt, 'natural', heights.application, heights.continuation, true), tierStart)
      if (planned) return planned
    }
  }
  throw Object.assign(impossible(edition, searchedCandidates, economyPageLimit), { timing: finishPaginationTiming(timed.timing) })
}

async function renderExplicitStudentProduct(html, {
  edition, layout, plannedBreakGroupIds, render, economyPageLimit = 8, largeCompletePageLimit = 12, largeNoListeningPageLimit = 10, restoreAnswerBoxes = false,
}) {
  const policy = studentProductPolicy(edition, edition === 'largeComplete' ? 2 : 0, { economyPageLimit, largeCompletePageLimit, largeNoListeningPageLimit })
  if (edition === 'economy8' && economyPageLimit >= 9 && layout.fontSizePt !== 10.5) {
    throw new Error('扩展页上限省纸版须保持10.5pt正文及18pt行距')
  }
  let searchedCandidates = 0
  const timed = timedCandidateRender(render, { edition, accepts: result => accept(result) })
  const measure = (selected, breaks) => {
    searchedCandidates += 1
    return timed.measure(applyPlannedGroupBreaks(applyStudentProductLayout(html, selected, edition), breaks), { inspect: inspectGroups }, selected)
  }
  const accept = result => (policy.atMost ? result.pageCount <= policy.targetPages : result.pageCount === policy.targetPages)
    && acceptableWriting(result, html)
  let result = await measure(layout, plannedBreakGroupIds)
  if (!accept(result)) {
    throw Object.assign(impossible(edition, searchedCandidates, economyPageLimit), { timing: finishPaginationTiming(timed.timing) })
  }
  if (restoreAnswerBoxes) {
    const restored = await restoreAnswerSpace({ ...result, plannedBreakGroupIds }, layout, {
      measure, accept, canMeasure: () => searchedCandidates < 16,
    })
    result = restored.fit
    layout = restored.layout
  }
  const summarized = await searchFixedPagePdf(applyStudentProductLayout(html, layout, edition), {
    ...policy, natural: result, renderLimit: 1, render, balanceWhitespace: policy.atMost,
  })
  return { ...summarized, edition, layout: structuredClone(layout), plannedBreakGroupIds,
    fontSizePt: layout.fontSizePt, lineHeightPt: layout.fontSizePt === 12 ? 19.5 : 18,
    searchedCandidates, explicitPlan: true, timing: finishPaginationTiming(timed.timing) }
}

const mergeAttempts = (first, second) => {
  const candidates = [...first.timing?.candidates ?? [], ...second.timing?.candidates ?? []]
    .map((row, index) => ({ ...row, index: index + 1 }))
  const searched = attempt => attempt.searchedCandidates ?? attempt.timing?.candidates.length ?? 0
  return { searchedCandidates: searched(first) + searched(second),
    ...(candidates.length ? { timing: finishPaginationTiming({ candidates }) } : {}) }
}

// BUB-686: a section heading left at the foot of a page moves on with its group
// through an ordinary planned break, so the saved plan replays it exactly and a
// layout without a stranded heading is returned as it was. The page limit wins:
// answer boxes, then the cover gap, give way first; if that is not enough the
// original layout stands and names the headings it leaves behind.
export async function keepHeadingsWithText(html, planned, { edition, render, economyPageLimit = 8, largeCompletePageLimit = 12, largeNoListeningPageLimit = 10 }) {
  const stranded = strandedHeadingGroupIds(planned.inspection)
  if (!stranded.length) return planned
  const policy = studentProductPolicy(edition, edition === 'largeComplete' ? 2 : 0, { economyPageLimit, largeCompletePageLimit, largeNoListeningPageLimit })
  const accept = result => (policy.atMost ? result.pageCount <= policy.targetPages : result.pageCount === policy.targetPages)
    && acceptableWriting(result, html) && !strandedHeadingGroupIds(result.inspection).length
  const timed = timedCandidateRender(render, { edition, accepts: accept })
  const maxRenders = 40
  let searchedCandidates = 0
  const canMeasure = () => searchedCandidates < maxRenders
  const measure = (layout, breaks) => {
    searchedCandidates += 1
    return timed.measure(applyPlannedGroupBreaks(applyStudentProductLayout(html, layout, edition), breaks), { inspect: inspectGroups }, layout)
  }
  const order = planned.inspection.map(({ id }) => id)
  const joined = (...lists) => [...new Set(lists.flat())].sort((a, b) => order.indexOf(a) - order.indexOf(b))
  // Moving one heading can strand a later one, which then moves as well.
  const attempt = async (layout) => {
    let breaks = joined(planned.plannedBreakGroupIds, stranded)
    while (canMeasure()) {
      const result = await measure(layout, breaks)
      if (accept(result)) return { fit: { ...result, plannedBreakGroupIds: breaks }, layout }
      const next = joined(breaks, strandedHeadingGroupIds(result.inspection))
      if (result.pageCount > policy.targetPages || next.length === breaks.length) return null
      breaks = next
    }
    return null
  }
  const boxes = planned.layout.answerBoxHeightsMm
  const floors = { application: html.includes('data-canonical-drawing-area-id=') ? applicationDrawingAreaPolicy.minimumApplicationHeightMm : 24,
    continuation: planned.layout.fontSizePt === 12 ? 27 : 24 }
  // Both boxes give up the same share of their spare height, as little as fits.
  const squeeze = async (base) => {
    const steps = 8
    let [low, high, best] = [1, steps, null]
    while (low <= high && canMeasure()) {
      const share = Math.floor((low + high) / 2)
      const answerBoxHeightsMm = Object.fromEntries(Object.entries(boxes).map(([family, height]) =>
        [family, height - Math.floor(Math.max(0, height - floors[family]) * share / steps)]))
      let kept
      try { kept = await attempt({ ...base, answerBoxHeightsMm }) } catch (error) {
        if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
        // The box's own printed content needs this height: remember its floor.
        const family = error.answerBoxFamily
        if (!family || answerBoxHeightsMm[family] >= boxes[family]) return best
        floors[family] = answerBoxHeightsMm[family] + 1
        continue
      }
      if (kept) { best = kept; high = share - 1 } else low = share + 1
    }
    return best
  }
  const whole = async (layout) => {
    try { return await attempt(layout) } catch (error) {
      if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
      return null
    }
  }
  // A saved nine- or ten-page economy plan admits only the economy profile.
  const mayLift = !(edition === 'economy8' && economyPageLimit >= 9)
  const lifted = mayLift && planned.layout.figureLayout === 'natural' && planned.layout.profile !== coverLiftProfile
    ? { ...planned.layout, profile: coverLiftProfile } : null
  let kept = null
  try {
    kept = await whole(planned.layout) || (lifted && await whole(lifted))
      || await squeeze(planned.layout) || (lifted && await squeeze(lifted))
  } catch (error) {
    // The layout in hand already fits; a slow extra render must not lose it.
    if (error.name !== 'TimeoutError' && error.code !== 'RENDER_TIMEOUT') throw error
  }
  if (kept) {
    const breaks = kept.fit.plannedBreakGroupIds
    let { fit, layout } = kept
    try { ({ fit, layout } = await restoreAnswerSpace(fit, layout, { measure, accept, canMeasure })) } catch (error) {
      if (error.name !== 'TimeoutError' && error.code !== 'RENDER_TIMEOUT') throw error
    }
    const { searchedCandidates: _count, ...summarized } = await searchFixedPagePdf(applyStudentProductLayout(html, layout, edition), {
      ...policy, natural: fit, renderLimit: 1, render, balanceWhitespace: policy.atMost, requiredBreakGroupIds: breaks })
    return { ...planned, ...summarized, plannedBreakGroupIds: breaks, layout: structuredClone(layout),
      pageCountBeforeHeadings: planned.pageCount, ...mergeAttempts(planned, { searchedCandidates, timing: timed.timing }) }
  }
  return { ...planned, strandedHeadingGroupIds: stranded, ...mergeAttempts(planned, { searchedCandidates, timing: timed.timing }) }
}

const noFit = ['PAPER_FIXED_PAGE_IMPOSSIBLE', 'PAPER_LAYOUT_OVERFLOW']
const strandedTails = result => result.inspection.filter(group => group.strandedOptionRows).length

// BUB-688: a break that starts the cloze on a new page can leave its last one or two
// questions alone on the page after. Look for other breaks that keep all of them
// together with the headings, in the same layout and page count; if there are
// none the plan stands. A plan without such a tail is returned as it was.
async function keepClozeTail(html, planned, { edition, render, economyPageLimit = 8, largeCompletePageLimit = 12, largeNoListeningPageLimit = 10 }) {
  if (!strandedTails(planned)) return planned
  const policy = studentProductPolicy(edition, edition === 'largeComplete' ? 2 : 0, { economyPageLimit, largeCompletePageLimit, largeNoListeningPageLimit })
  const accept = result => result.pageCount === planned.pageCount && acceptableWriting(result, html)
    && !strandedTails(result) && !result.inspection.some(group => group.looseOptionRows)
    && strandedHeadingGroupIds(result.inspection).length <= (planned.strandedHeadingGroupIds?.length ?? 0)
  const timed = timedCandidateRender(render, { edition, accepts: accept })
  const source = applyStudentProductLayout(html, planned.layout, edition)
  let searchedCandidates = 0
  const measure = (...args) => { searchedCandidates += 1; return timed.measure(...args, planned.layout) }
  let found = {}
  try {
    const natural = await measure(applyPlannedGroupBreaks(source, []), { inspect: inspectGroups })
    found = await searchFixedPagePdf(source, { ...policy, natural, accept, renderLimit: 13, render: measure,
      balanceWhitespace: policy.atMost, rejectOverflowCandidates: true })
  } catch (error) {
    if (!noFit.includes(error.code) && error.name !== 'TimeoutError' && error.code !== 'RENDER_TIMEOUT') throw error
    found = error.fixedPageFit ?? {}
  }
  const { strandedHeadingGroupIds: _named, ...rest } = planned
  const named = found.inspection && strandedHeadingGroupIds(found.inspection)
  return { ...(found.inspection ? { ...rest, ...found, ...(named.length ? { strandedHeadingGroupIds: named } : {}) } : planned),
    ...mergeAttempts(planned, { searchedCandidates, timing: timed.timing }) }
}

// Runs `first`, and `second` only when the first finds no fitting layout. When
// neither fits, the first verdict stands; a timeout or a full queue stays itself,
// because the import widens the page limit on "does not fit" and a passing fault
// must not do that.
async function firstThatFits(first, second, codes) {
  try { return await first() } catch (error) {
    if (!codes.includes(error.code)) throw error
    try {
      const result = await second()
      return { ...result, ...mergeAttempts(error, result) }
    } catch (retryError) {
      const merged = mergeAttempts(error, retryError)
      if (!noFit.includes(retryError.code)) throw Object.assign(retryError, merged)
      throw Object.assign(error, merged, { cause: retryError })
    }
  }
}

// BUB-688: a paper with a heading+figure pair is planned with the rule first,
// and its layout says so; if nothing fits, the ordinary rules get their turn.
export async function planStudentProductPdf(html, { headingFigure = true, ...options }) {
  const plan = async marked => keepClozeTail(html,
    await keepHeadingsWithText(html, await planStudentProduct(html, { ...options, headingFigure: marked }), options), options)
  if (!headingFigure || !hasHeadingWithFigure(html)) return plan(false)
  return firstThatFits(() => plan(true), () => plan(false), ['PAPER_FIXED_PAGE_IMPOSSIBLE'])
}

// A saved plan replays exactly and only reports a stranded heading. A repair,
// which re-renders the paper anyway, asks for the plan that keeps it.
async function replayStudentProduct(html, { keepHeadings = false, ...options }) {
  const run = async (source) => {
    const replay = await renderExplicitStudentProduct(source, options)
    const stranded = strandedHeadingGroupIds(replay.inspection)
    if (!stranded.length) return replay
    if (!keepHeadings) return { ...replay, strandedHeadingGroupIds: stranded }
    const kept = await keepHeadingsWithText(source, replay, options)
    return strandedTails(kept) > strandedTails(replay) ? keepClozeTail(source, kept, options) : kept
  }
  // An unmarked plan keeps its CSS byte for byte. One chosen with the rule before
  // plans were marked (BUB-635) overflows without it, so its replay retries.
  if (options.layout?.headingFigure || !hasHeadingWithFigure(html)) return run(html)
  return firstThatFits(() => run(html), () => run(withHeadingFigureFix(html)), noFit)
}

// The saved plan with the heading+figure rule. Same pagination: the plan stays as
// it is. Otherwise the edition is planned anew, because its breaks were chosen
// around the page the old rules left empty. No edition may grow, and the economy
// edition keeps its page count.
async function replanHeadingFigure(html, replay, options) {
  const { edition, layout } = options
  try {
    const styled = await renderExplicitStudentProduct(html, { ...options, layout: { ...layout, headingFigure: HEADING_FIGURE_FIX } })
    if (styled.pageCount === replay.pageCount && JSON.stringify(styled.inspection) === JSON.stringify(replay.inspection)) return {}
  } catch (error) { if (!noFit.includes(error.code)) throw error }
  let planned
  try {
    planned = await keepClozeTail(html,
      await keepHeadingsWithText(html, await planStudentProduct(html, { ...options, headingFigure: true }), options), options)
  } catch (error) {
    if (!noFit.includes(error.code)) throw error
    return { left: '重新规划排不下' }
  }
  if (edition === 'economy8' ? planned.pageCount !== replay.pageCount : planned.pageCount > replay.pageCount) {
    return { left: `重新规划后 ${replay.pageCount}→${planned.pageCount} 页` }
  }
  return { planned }
}

// `headingFigureUnmarked` tells a repair that this saved plan predates the rule.
// With keepHeadings the repair gets the new plan, plus the old replay to compare.
export async function renderExplicitStudentProductPdf(html, options) {
  if (options.layout?.headingFigure || !hasHeadingWithFigure(html)) return replayStudentProduct(html, options)
  if (!options.keepHeadings) return { ...await replayStudentProduct(html, options), headingFigureUnmarked: true }
  const replay = await replayStudentProduct(html, { ...options, keepHeadings: false })
  const { planned, left } = await replanHeadingFigure(html, replay, options)
  if (planned) return { ...planned, headingFigureReplay: replay }
  const kept = replay.strandedHeadingGroupIds ? await replayStudentProduct(html, options) : replay
  return { ...kept, ...(left ? { headingFigureLeft: left } : {}) }
}
