import assert from 'node:assert/strict'
import { verifyDrawingAreaProductPolicy } from './verify-application-drawing-area.mjs'
await verifyDrawingAreaProductPolicy()
import { readFileSync } from 'node:fs'
import { applyStudentProductLayout, HEADING_FIGURE_FIX_CSS, planStudentProductPdf, renderExplicitStudentProductPdf, studentProductPolicy } from '../server/draft-paper/studentProductPdf.mjs'
import { validatePaperPaginationPlan, paginationPlanEdition, productPageLimitsForPlan, productPlanAuthorization } from '../server/paper-import/paginationPlan.mjs'
import { renderPaginatedPaper } from '../server/draft-paper/paginationRenderer.mjs'
import { rendererPaperFontCss } from '../server/paper-fonts.mjs'
import { buildPrintHtml } from '../server/print-renderer.mjs'
import { closeChromiumPool } from '../server/draft-paper/chromiumPool.mjs'
import { applyPlannedGroupBreaks, searchFixedPagePdf, inspectGroups } from '../server/draft-paper/fixedPagePdfPlanner.mjs'
import { reviewPaginationMetadata } from '../server/import-review/reviewPagination.mjs'
import { importLargePageLimits, largePageLimitArgs } from './import-pipeline/lib-economy-page-allowance.mjs'
import { LARGE_PAGE_LIMIT_AUTHORIZATION } from '../server/paper-import/pdfPageLimits.mjs'
import { readFrozenProducts, PRODUCT_FILES, PRODUCT_MANIFEST } from '../server/paper-import/frozenProducts.mjs'
import { productPdfBytes } from '../test-fixtures/paper-import/frozen-products-v1/fixture.mjs'
import { sha256 } from '../shared/paper-canonical/stable.mjs'
import { embeddedPaperFontCss } from '../server/paper-fonts.mjs'

const html = '<html><head><style>@page{size:A4;margin: 21mm 24mm 24mm 24mm;}</style></head><body><section data-canonical-group-id="application"><div class="canonical-application-prompt"><figure class="canonical-reading-figure"></figure></div><div class="canonical-application-response"></div></section><section data-canonical-group-id="continuation"><div class="canonical-continuation-response">Both supplied starters</div></section></body></html>'
const inspection = [
  { id: 'application', type: 'writing', pages: [7], applicationPresent: true,
    applicationPromptPages: [7], applicationAnswerPages: [7], applicationPromptPage: 7, applicationAnswerPage: 7 },
  { id: 'continuation', type: 'continuation', pages: [8], continuationMaterialPages: [8], continuationAnswerPages: [8] },
]
const geometry = source => ({
  font: source.includes('font-size:12pt!important') ? 12 : 10.5,
  application: Number(source.match(/canonical-application-response\{height:(\d+)mm/)?.[1]),
  continuation: Number(source.match(/canonical-continuation-response\{height:(\d+)mm/)?.[1]),
})

{
  let renders = 0
  await assert.rejects(() => planStudentProductPdf(
    '<html><head><style>@page{margin: 21mm 24mm 24mm 24mm;}</style></head><body><section data-canonical-group-id="reading">Reading</section></body></html>',
    { edition: 'economy8', render: async () => {
      renders += 1
      return { pageCount: 2, inspection: [{ id: 'reading', type: 'reading', pages: [2] }] }
    } },
  ), error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE' && error.message === '题量不足 8 页，加题后可用')
  assert.equal(renders, 1, 'short reading stops after the roomiest candidate')
  renders = 0
  await assert.rejects(() => planStudentProductPdf(
    '<html><head><style>@page{margin: 21mm 24mm 24mm 24mm;}.canonical-application-prompt{}.canonical-reading-figure{}</style></head><body><section data-canonical-group-id="reading">Reading</section></body></html>',
    { edition: 'largeNoListening', render: async () => {
      renders += 1
      return { pageCount: 11, inspection: [{ id: 'reading', type: 'reading', pages: [1, 11] }] }
    } },
  ), error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE')
  assert.equal(renders, 2, 'no absent writing height or media-wrap trials, even when CSS names them')
}

// BUB-686: a section heading alone at a page foot moves on with its group through a
// planned break. Pages come first, then the boxes; a saved plan replays as it was.
{
  const readingHtml = html.replace('<body>', '<body><section data-canonical-group-id="reading-a"></section><section data-canonical-group-id="cloze"></section>')
  const hasBreak = (source, id) => source.includes(`data-canonical-group-id="${id}" data-pdf-planned-break`)
  const seen = []
  // Moving the cloze costs a page unless the application box gives up some height.
  const paper = fitsAt => async source => {
    seen.push(source)
    const moved = hasBreak(source, 'cloze')
    return { pageCount: moved && geometry(source).application > fitsAt ? 9 : 8, inspection: [
      { id: 'reading-a', type: 'reading', pages: [1, 2] },
      { id: 'cloze', type: 'cloze', pages: [moved ? 5 : 4], ...(moved ? {} : { strandedHeadingPage: 3 }) }, ...inspection] }
  }
  const options = { edition: 'economy8' }
  const clean = await planStudentProductPdf(readingHtml, { ...options, render: async () => ({ pageCount: 8,
    inspection: [{ id: 'reading-a', type: 'reading', pages: [1] }, { id: 'cloze', type: 'cloze', pages: [3] }, ...inspection] }) })
  assert.deepEqual(clean.plannedBreakGroupIds, [], 'nothing stranded: no extra break')
  assert.equal('strandedHeadingGroupIds' in clean, false)
  for (const [fitsAt, height] of [[65, 65], [50, 50]]) {
    const kept = await planStudentProductPdf(readingHtml, { ...options, render: paper(fitsAt) })
    assert.ok(kept.plannedBreakGroupIds.includes('cloze'))
    assert.equal(kept.pageCount, 8)
    assert.equal(kept.layout.answerBoxHeightsMm.application, height, 'boxes give up only what the page limit needs')
    const replay = await renderExplicitStudentProductPdf(readingHtml, { ...options, layout: kept.layout,
      plannedBreakGroupIds: kept.plannedBreakGroupIds, render: paper(fitsAt) })
    assert.equal(replay.strandedHeadingGroupIds, undefined)
  }
  const layout = { ...clean.layout }
  const before = seen.length
  const replay = await renderExplicitStudentProductPdf(readingHtml, { ...options, layout, plannedBreakGroupIds: [], render: paper(65) })
  assert.deepEqual([replay.plannedBreakGroupIds, replay.strandedHeadingGroupIds, seen.length - before], [[], ['cloze'], 1],
    'a saved plan replays once, unchanged, and only names the heading')
  const revised = await renderExplicitStudentProductPdf(readingHtml, { ...options, layout, plannedBreakGroupIds: [], keepHeadings: true, render: paper(65) })
  assert.deepEqual([revised.plannedBreakGroupIds, revised.strandedHeadingGroupIds], [['cloze'], undefined], 'a repair revises the plan')
  const stuck = await renderExplicitStudentProductPdf(readingHtml, { ...options, layout, plannedBreakGroupIds: [], keepHeadings: true, render: paper(0) })
  assert.deepEqual([stuck.plannedBreakGroupIds, stuck.pageCount, stuck.layout, stuck.strandedHeadingGroupIds], [[], 8, layout, ['cloze']],
    'over the page limit the original layout stands and names its heading')
  assert.equal(revised.pageCountBeforeHeadings, 8, 'a repair compares page counts from before the move')
  const slow = await renderExplicitStudentProductPdf(readingHtml, { ...options, layout, plannedBreakGroupIds: [], keepHeadings: true, render: async source => {
    if (hasBreak(source, 'cloze')) throw Object.assign(new Error('slow'), { code: 'RENDER_TIMEOUT' })
    return paper(65)(source)
  } })
  assert.deepEqual([slow.pageCount, slow.strandedHeadingGroupIds], [8, ['cloze']], 'a slow extra render keeps the layout in hand')
  // A nine-page economy plan may not lift its cover, even where that alone would fit.
  const profiles = new Set()
  await renderExplicitStudentProductPdf(readingHtml, { edition: 'economy8', economyPageLimit: 9, keepHeadings: true, plannedBreakGroupIds: [],
    layout: { ...layout, profile: 'student-friendly-economy-v2', fontSizePt: 10.5 }, render: async source => {
      profiles.add(source.match(/data-pdf-student-product="([^"]+)"/)[1])
      const result = await paper(65)(source)
      return { ...result, pageCount: hasBreak(source, 'cloze') ? 10 : 9 }
    } })
  assert.deepEqual([...profiles], ['student-friendly-economy-v2'])
}

// BUB-688: moving the cloze heading must not leave the last cloze question alone on
// the page after. Another break that keeps both is taken; otherwise the heading wins.
{
  const ids = ['reading-a', 'reading-b', 'cloze']
  const clozeHtml = html.replace('<body>', `<body>${ids.map(id => `<section data-canonical-group-id="${id}"></section>`).join('')}`)
  const hasBreak = (source, id) => source.includes(`data-canonical-group-id="${id}" data-pdf-planned-break`)
  const paper = helps => async source => {
    const [earlier, moved] = [hasBreak(source, 'reading-b'), hasBreak(source, 'cloze')]
    return { pageCount: 9, inspection: [
      { id: 'reading-a', type: 'reading', pages: [1, 2] },
      { id: 'reading-b', type: 'reading', pages: [earlier ? 3 : 2] },
      { id: 'cloze', type: 'cloze', pages: [5, 6], ...(moved ? { strandedOptionRows: 1 } : earlier && helps ? {} : { strandedHeadingPage: 4 }) },
      ...inspection] }
  }
  const { layout } = await planStudentProductPdf(clozeHtml, { edition: 'largeNoListening', render: async () => ({ pageCount: 9,
    inspection: [...ids.map((id, index) => ({ id, type: 'reading', pages: [index + 1] })), ...inspection] }) })
  for (const helps of [true, false]) {
    const revised = await renderExplicitStudentProductPdf(clozeHtml, { edition: 'largeNoListening', layout,
      plannedBreakGroupIds: [], keepHeadings: true, render: paper(helps) })
    assert.deepEqual([revised.plannedBreakGroupIds.includes('reading-b'), revised.plannedBreakGroupIds.includes('cloze'),
      revised.pageCount, revised.strandedHeadingGroupIds], [helps, !helps, 9, undefined])
  }
}

// BUB-688: planning from scratch asks for the same rule, but it never costs a page.
{
  const clozeHtml = html.replace('<body>', '<body><section data-canonical-group-id="reading-a"></section><section data-canonical-group-id="cloze"></section>')
  const fragment = (page, pageTailLines) => ({ page, height: 600, lineHeight: 20, pageTailLines })
  for (const [pages, strands, loose, chosen] of [[8, false, false, true], [8, true, false, false], [9, false, false, false], [8, false, true, false]]) {
    const planned = await planStudentProductPdf(clozeHtml, { edition: 'largeNoListening', render: async source => {
      const moved = source.includes('data-canonical-group-id="cloze" data-pdf-planned-break')
      const other = /data-canonical-group-id="(?!cloze)[^"]+" data-pdf-planned-break/.test(source)
      // `strands`: moving the cloze strands its last row. Otherwise staying does, and moving takes `pages` pages;
      // `loose`: then only the first row stays with the passage, which is no better.
      return { pageCount: other ? 11 : moved ? pages : 8, inspection: [
        { id: 'reading-a', type: 'reading', pages: [1], fragments: [fragment(1, moved === strands ? 1 : 9)] },
        { id: 'cloze', type: 'cloze', pages: moved ? [2] : [1, 2], fragments: [fragment(2, 1)], ...(moved === strands ? { strandedOptionRows: 1 } : loose ? { looseOptionRows: 1 } : {}) }, ...inspection] }
    } })
    assert.equal(planned.plannedBreakGroupIds.includes('cloze'), chosen, `${pages} pages, moving strands: ${strands}, first row apart: ${loose}`)
  }
}

// Atomic split recovery is a single legal group-break retry per profile.
// Keep it through semantic search, writing-space restoration and plan replay.
{
  const splitGroupId = 'listening-long'
  const listeningHtml = html.replace('<body>', '<body><section data-canonical-group-id="listening-short"></section><section data-canonical-group-id="listening-long"></section>')
  const listeningInspection = [
    { id: 'listening-short', type: 'listening', pages: [1] },
    { id: splitGroupId, type: 'listening', pages: [2, 3] }, ...inspection,
  ]
  const hasBreak = source => source.includes(`data-canonical-group-id="${splitGroupId}" data-pdf-planned-break`)
  for (const restore of [false, true]) {
    const seen = []
    const selected = await planStudentProductPdf(listeningHtml, { edition: 'largeComplete', largeCompletePageLimit: 13,
      render: async source => {
        seen.push(source)
        if (!hasBreak(source)) throw Object.assign(new Error('atomic block split across pages'), {
          code: 'PAPER_LAYOUT_OVERFLOW', splitGroupId,
        })
        return { pageCount: restore && geometry(source).continuation > 40 ? 14 : 12,
          inspection: listeningInspection }
      } })
    assert.equal(selected.pageCount, 12)
    assert.ok(selected.plannedBreakGroupIds.includes(splitGroupId))
    assert.equal(selected.layout.answerBoxHeightsMm.continuation, restore ? 40 : 57)
    assert.equal(selected.searchedCandidates, seen.length, 'the failed baseline and retry both count')
    if (!restore) assert.equal(seen.length, 2, 'one baseline plus exactly one group-break retry')
    else assert.ok(seen.some(source => hasBreak(source) && geometry(source).continuation === 41),
      'restoration probes the failure boundary while preserving the required break')
    const slotBindings = [
      { slotId: 'listening.short-form', groupId: 'listening-short', familyContractId: 'listening' },
      { slotId: 'listening.long-form', groupId: splitGroupId, familyContractId: 'listening' },
      { slotId: 'writing.application', groupId: 'application', familyContractId: 'application-writing' },
      { slotId: 'writing.continuation', groupId: 'continuation', familyContractId: 'continuation-writing' },
    ]
    const saved = { schemaVersion: 'paper-pagination-plan-v6', paperId: 'split-fixture',
      sourceDigest: 'source', candidateDigest: 'candidate', ...productPlanAuthorization('paper-pagination-plan-v6'),
      editions: { largeComplete: { targetPages: 13, includeListening: true, omitCover: false, coverGapsPt: null,
        allowSplitOptionBank: false, layout: selected.layout,
        breakSlotIds: selected.plannedBreakGroupIds.map(id => slotBindings.find(binding => binding.groupId === id).slotId) } } }
    assert.deepEqual(validatePaperPaginationPlan(saved, { paperId: saved.paperId,
      sourceDigest: saved.sourceDigest, candidateDigest: saved.candidateDigest, slotBindings }), saved)
    assert.deepEqual(paginationPlanEdition(saved, 'largeComplete', slotBindings).plannedBreakGroupIds,
      selected.plannedBreakGroupIds)
  }
  for (const mode of ['no-group', 'unknown-group', 'retry-overflow']) {
    const seen = []
    await assert.rejects(() => planStudentProductPdf(listeningHtml, { edition: 'largeComplete',
      render: async source => {
        seen.push(source)
        throw Object.assign(new Error('atomic block split across pages'), { code: 'PAPER_LAYOUT_OVERFLOW',
          ...(mode === 'no-group' ? {} : { splitGroupId: mode === 'unknown-group' ? 'foreign' : splitGroupId }) })
      } }), error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE' && error.searchedCandidates === seen.length)
    assert.equal(seen.filter(hasBreak).length, mode === 'retry-overflow' ? 5 : 0,
      'only the five profile baselines retry; no recursive retry or unknown-anchor trial')
  }
}

// Search can add/remove optional breaks, but never remove the recovery break.
{
  const seen = []
  const natural = { pageCount: 8, inspection: [
    { id: 'a', type: 'reading', pages: [1] },
    { id: 'b', type: 'reading', pages: [2, 3] },
    { id: 'c', type: 'reading', pages: [3, 4] },
  ] }
  const selected = await searchFixedPagePdf('<head></head><section data-canonical-group-id="b"></section><section data-canonical-group-id="c"></section>', {
    targetPages: 8, natural, renderLimit: 5, requiredBreakGroupIds: ['b'],
    render: async source => {
      seen.push(source)
      assert.match(source, /data-canonical-group-id="b" data-pdf-planned-break/)
      return natural
    },
  })
  assert.ok(seen.length > 0)
  assert.ok(selected.plannedBreakGroupIds.includes('b'))
  assert.equal(selected.searchedCandidates, seen.length + 1)
}

// A modest tail is worth a whole reading group; half a blank page is not.
// Old/economy callers must retain exactly their prior selection policy.
for (const balanceWhitespace of [false, true]) for (const tail of [5, 12, 30]) {
  const fragment = (page, height, pageTailLines) => ({ page, height, lineHeight: 20, pageTailLines })
  const natural = { pageCount: 8, inspection: [
    { id: 'a', type: 'reading', pages: [1], fragments: [fragment(1, 300, 1)] },
    { id: 'b', type: 'reading', pages: [1, 2], fragments: [fragment(1, 600, 1), fragment(2, 600, 1)] },
  ] }
  const selected = await searchFixedPagePdf('<head></head><section data-canonical-group-id="b"></section>', {
    targetPages: 10, atMost: true, balanceWhitespace, natural, renderLimit: 2,
    render: async () => ({ pageCount: 8, inspection: [
      { id: 'a', type: 'reading', pages: [1], fragments: [fragment(1, 300, tail)] },
      { id: 'b', type: 'reading', pages: [2], fragments: [fragment(2, 400, 1)] },
      { id: 'last', type: 'reading', pages: [8], fragments: [fragment(8, 100, 35)] },
    ] }),
  })
  assert.deepEqual(selected.plannedBreakGroupIds, balanceWhitespace && tail >= 12 ? [] : ['b'])
}

assert.throws(() => studentProductPolicy('largeComplete', 1), /两个听力/)
assert.deepEqual(studentProductPolicy('largeNoListening', 2), { targetPages: 10, includeListening: false, omitCover: false, atMost: true })

for (const balanceWhitespace of [false, true]) {
  const attempted = []
  await searchFixedPagePdf('<head></head><section data-canonical-group-id="listen"></section><section data-canonical-group-id="reading"></section>', {
    targetPages: 12, atMost: true, balanceWhitespace, renderLimit: 3,
    natural: { pageCount: 11, inspection: [
      { id: 'first', type: 'listening', pages: [1] },
      { id: 'listen', type: 'listening', pages: [1, 2] },
      { id: 'reading', type: 'reading', pages: [2, 3] },
    ] },
    render: async source => {
      attempted.push(source)
      return { pageCount: 11, inspection: [{ id: 'reading', type: 'reading', pages: [2, 3] }] }
    },
  })
  assert.equal(attempted.some(source => source.includes('data-canonical-group-id="listen" data-pdf-planned-break')), !balanceWhitespace)
  assert.ok(attempted.length, 'passage improvements remain searchable')
}

for (const smallOnly of [false, true]) {
  const seen = []
  const render = async source => {
    const sizes = geometry(source)
    seen.push(sizes)
    assert.match(source, /Both supplied starters/)
    const fits = (!smallOnly || sizes.font === 10.5) && sizes.application <= 44
    return { pageCount: fits ? 8 : 9, inspection, pdfBytes: Buffer.from(JSON.stringify(sizes)) }
  }
  const result = await planStudentProductPdf(html, { edition: 'economy8', render })
  assert.equal(result.fontSizePt, smallOnly ? 10.5 : 12)
  assert.equal(result.layout.profile, 'student-friendly-economy-v2')
  assert.deepEqual(result.layout.answerBoxHeightsMm, { application: 44, continuation: 57 },
    'last-page space restores continuation independently of application compression')
  assert.ok(seen.some(sizes => sizes.application === 45), 'probe the failing side of the exact height boundary')
  assert.equal(result.searchedCandidates, seen.length)
  assert.ok(seen.length <= 96)
  if (smallOnly) assert.equal(seen[0].font, 12)
  else assert.ok(seen.every(sizes => sizes.font === 12), 'never prefer roomy small text over a valid large tier')
  const replay = await renderExplicitStudentProductPdf(html, {
    edition: 'economy8', layout: result.layout, plannedBreakGroupIds: result.plannedBreakGroupIds, render,
  })
  assert.deepEqual(replay.pdfBytes, result.pdfBytes)
  for (const field of ['crossingGroupIds', 'splitGroupIds', 'splitOptionBankCount', 'layoutPenalty']) {
    assert.deepEqual(replay[field], result[field], `replay preserves measured ${field}`)
  }
}

for (const [edition, pages] of [['largeComplete', 11], ['largeNoListening', 9]]) {
  const result = await planStudentProductPdf(html, { edition, render: async source => {
    assert.equal(geometry(source).font, 12)
    return { pageCount: pages, inspection }
  } })
  assert.equal(result.pageCount, pages, 'ceilings do not pad to a fixed page count')
  assert.deepEqual(result.layout.answerBoxHeightsMm, { application: 65, continuation: 57 })
}

// A compressed natural layout must not win before trying normal boxes with
// the supported media wrap. Explicit historical layouts are unchanged.
const mediaRestored = await planStudentProductPdf(html, { edition: 'economy8', render: async source => {
  const sizes = geometry(source)
  const fits = source.includes('float:right!important') || sizes.continuation <= 27
  return { pageCount: fits ? 8 : 9, inspection }
} })
assert.equal(mediaRestored.layout.figureLayout, 'float80')
assert.deepEqual(mediaRestored.layout.answerBoxHeightsMm, { application: 65, continuation: 57 })

// A box whose own content overflows at its contract minimum must not hide every
// intermediate height; a paper that is simply too long still fails explicitly.
{
  const seen = []
  const measuredMinimum = await planStudentProductPdf(html, { edition: 'largeComplete', render: async source => {
    const sizes = geometry(source)
    seen.push(sizes)
    if (sizes.application < 38) throw Object.assign(new Error('printed salutation overflows'), { code: 'PAPER_LAYOUT_OVERFLOW' })
    return { pageCount: sizes.application <= 44 && sizes.continuation <= 40 ? 12 : 13, inspection }
  } })
  assert.equal(measuredMinimum.pageCount, 12)
  assert.deepEqual(measuredMinimum.layout.answerBoxHeightsMm, { application: 44, continuation: 40 },
    'restart from the smallest rendering boxes, then restore as much answer space as fits')
  assert.ok(seen.some(sizes => sizes.application === 37), 'probe the overflowing side of the measured minimum')
  assert.equal(measuredMinimum.searchedCandidates, seen.length)
}
await assert.rejects(() => planStudentProductPdf(html, { edition: 'largeComplete', render: async () => ({ pageCount: 13, inspection }) }),
  error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE')
// BUB-688: a paper with a heading+figure pair is planned with the pair's break fix, and its layout says so.
{
  const paired = html.replace('</body>', '<div class="canonical-reading-heading-figure"><p class="canonical-reading-subtitle"></p></div></body>')
  assert.notEqual(paired, html)
  const fixed = source => source.includes('data-pdf-heading-figure-fix="v1"')
  const failure = code => Object.assign(new Error(code), { code })
  const plan = (source, render, edition = 'largeComplete') => planStudentProductPdf(source, { edition, render })
  const replay = (source, { layout, plannedBreakGroupIds }, render, options = {}) => renderExplicitStudentProductPdf(source, {
    edition: 'largeComplete', layout, plannedBreakGroupIds, render, ...options })
  const sources = []
  const both = async source => { sources.push(source); return { pageCount: fixed(source) ? 11 : 12, inspection } }
  const marked = await plan(paired, both)
  assert.deepEqual([marked.pageCount, marked.layout.headingFigure, sources.every(fixed)], [11, 'v1', true])
  sources.length = 0
  const again = await replay(paired, marked, both)
  assert.deepEqual([again.pageCount, sources.length, fixed(sources[0]), again.headingFigureUnmarked], [11, 1, true, undefined], 'a marked plan replays once, with the fix')
  assert.equal(sources[0].split('data-pdf-heading-figure-fix').length, 2, 'the fix is added once')
  assert.equal((await plan(paired.replace('<p class="canonical-reading-subtitle"></p>', '<h3 class="canonical-reading-title"></h3>'), both)).layout.headingFigure, 'v1', 'a title over a figure pushes its passage the same way')
  sources.length = 0
  const plain = await plan(html, both)
  assert.deepEqual([plain.pageCount, 'headingFigure' in plain.layout, sources.some(fixed)], [12, false, false], 'a paper without the pair is untouched')
  // Nothing fits with the fix: the ordinary rules still get their turn, unmarked.
  const ordinary = await plan(paired, async source => ({ pageCount: fixed(source) ? 13 : 12, inspection }))
  assert.deepEqual([ordinary.pageCount, 'headingFigure' in ordinary.layout], [12, false])
  assert.equal(ordinary.searchedCandidates, ordinary.timing.candidates.length, 'both passes are counted')
  assert.equal(ordinary.timing.candidates.at(-1).index, ordinary.timing.candidates.length)
  // Only "does not fit" may widen the import's page limit: a timeout in the second pass stays a timeout.
  const secondPass = code => plan(paired, async source => {
    if (!fixed(source)) throw failure(code)
    return { pageCount: 13, inspection }
  })
  await assert.rejects(() => secondPass('PDF_RENDER_TIMEOUT'), error => error.code === 'PDF_RENDER_TIMEOUT'
    && error.timing.candidates.at(-1).error === 'PDF_RENDER_TIMEOUT' && error.timing.candidates.length > 1
    && error.searchedCandidates === error.timing.candidates.length)
  await assert.rejects(() => secondPass('PAPER_LAYOUT_OVERFLOW'), { code: 'PAPER_FIXED_PAGE_IMPOSSIBLE' })

  // A plan saved before the mark replays as it was printed; one that needs the fix to fit (BUB-635) retries with it.
  const { headingFigure: _mark, ...layout } = marked.layout
  const old = { layout, plannedBreakGroupIds: [] }
  sources.length = 0
  const unmarked = await replay(paired, old, both)
  assert.deepEqual([unmarked.pageCount, sources.map(fixed), unmarked.headingFigureUnmarked, 'headingFigure' in unmarked.layout], [12, [false], true, false])
  const overflowing = async source => {
    if (!fixed(source)) throw failure('PAPER_LAYOUT_OVERFLOW')
    return { pageCount: 12, inspection }
  }
  const recovered = await replay(paired, old, overflowing)
  assert.deepEqual([recovered.pageCount, recovered.searchedCandidates, recovered.timing.candidates.map(row => row.error)],
    [12, 2, ['PAPER_LAYOUT_OVERFLOW', undefined]])
  await assert.rejects(() => replay(html, old, overflowing), { code: 'PAPER_LAYOUT_OVERFLOW' })

  // A repair plans the edition anew when the fix changes the pagination: the old break, chosen around the empty page, goes.
  const cloze = paired.replace('<body>', '<body><section data-canonical-group-id="reading-a"></section><section data-canonical-group-id="cloze"></section>')
  const oldBreak = { layout: { ...layout, answerBoxHeightsMm: { application: 40, continuation: 40 } }, plannedBreakGroupIds: ['cloze'] }
  const groups = page => [{ id: 'reading-a', type: 'reading', pages: [page] }, { id: 'cloze', type: 'cloze', pages: [4] }, ...inspection]
  const emptyPage = fixedPages => async source => ({ pageCount: fixed(source) ? fixedPages : 12, inspection: groups(fixed(source) ? 1 : 2) })
  const replanned = await replay(cloze, oldBreak, emptyPage(11), { keepHeadings: true })
  assert.deepEqual([replanned.pageCount, replanned.plannedBreakGroupIds, replanned.layout.headingFigure, replanned.layout.answerBoxHeightsMm, replanned.headingFigureReplay.pageCount],
    [11, [], 'v1', { application: 65, continuation: 57 }, 12])
  const same = await replay(cloze, oldBreak, async () => ({ pageCount: 12, inspection: groups(1) }), { keepHeadings: true })
  assert.deepEqual([same.plannedBreakGroupIds, same.layout, same.headingFigureReplay, same.headingFigureLeft], [['cloze'], oldBreak.layout, undefined, undefined],
    'the same pagination keeps the saved plan, unmarked')
  // No edition grows, and the economy edition keeps its page count exactly, also under a nine-page ceiling.
  const grown = await replay(cloze, oldBreak, async source => ({ pageCount: fixed(source) ? 12 : 11, inspection: groups(fixed(source) ? 1 : 2) }), { keepHeadings: true })
  assert.deepEqual([grown.pageCount, grown.plannedBreakGroupIds, grown.headingFigureLeft], [11, ['cloze'], '重新规划后 11→12 页'])
  const economyLayout = { profile: 'student-friendly-economy-v2', fontSizePt: 10.5, figureLayout: 'natural', answerBoxHeightsMm: { application: 65, continuation: 57 } }
  const economy = await renderExplicitStudentProductPdf(cloze, { edition: 'economy8', economyPageLimit: 9, layout: economyLayout, plannedBreakGroupIds: [], keepHeadings: true,
    render: async source => ({ pageCount: fixed(source) ? 8 : 9, inspection: groups(fixed(source) ? 1 : 2) }) })
  assert.deepEqual([economy.pageCount, economy.layout, economy.headingFigureLeft], [9, economyLayout, '重新规划后 9→8 页'])
  assert.throws(() => applyStudentProductLayout(paired, { ...layout, headingFigure: 'v2' }, 'largeComplete'), /Invalid/)
}

// Keqiao: 27–32mm cannot contain the supplied continuation starters. These
// known box-content failures must leave the cover-lift fallback reachable,
// seeded with the measured 33mm minimum, then restore usable answer space.
for (const family of ['application', 'continuation']) {
  const seen = []
  const minimum = family === 'application' ? 38 : 33
  const result = await planStudentProductPdf(html, { edition: 'largeComplete', render: async source => {
    const sizes = geometry(source)
    const lifted = source.includes('student-friendly-cover-lift-v2')
    seen.push({ ...sizes, lifted })
    if (sizes[family] < minimum) throw Object.assign(new Error('supplied text exceeds answer height'), {
      code: 'PAPER_LAYOUT_OVERFLOW', answerBoxFamily: family,
    })
    const fits = lifted && sizes.application <= (family === 'application' ? 42 : 28) && sizes.continuation <= 55
    return { pageCount: fits ? 12 : 13, inspection }
  } })
  assert.equal(result.pageCount, 12)
  assert.equal(result.layout.profile, 'student-friendly-cover-lift-v2')
  const firstLift = seen.findIndex(entry => entry.lifted)
  assert.deepEqual(seen[firstLift], {
    font: 12, application: family === 'application' ? minimum : 24,
    continuation: family === 'continuation' ? minimum : 27, lifted: true,
  }, 'cover-lift reuses both measured content minima')
  assert.ok(seen.slice(0, firstLift).some(entry => entry[family] === minimum - 1))
  assert.deepEqual(result.layout.answerBoxHeightsMm, {
    application: family === 'application' ? 42 : 28, continuation: 55,
  }, 'cover-lift restores answer space after fitting the measured minima')
  assert.equal(result.searchedCandidates, seen.length)
}

const layout = { profile: 'student-friendly-v1', fontSizePt: 12, figureLayout: 'natural', answerBoxHeightsMm: { application: 65, continuation: 57 } }
const identity = { paperId: 'fixture', sourceDigest: 'source', candidateDigest: 'candidate',
  slotBindings: [{ slotId: 'writing.application', groupId: 'application', familyContractId: 'application-writing' },
    { slotId: 'writing.continuation', groupId: 'continuation', familyContractId: 'continuation-writing' }] }
const plan = { schemaVersion: 'paper-pagination-plan-v4', paperId: 'fixture', sourceDigest: 'source', candidateDigest: 'candidate',
  editions: { largeNoListening: { targetPages: 10, includeListening: false, omitCover: false, coverGapsPt: null,
    allowSplitOptionBank: false, breakSlotIds: ['writing.continuation'], layout } } }
assert.deepEqual(validatePaperPaginationPlan(plan, identity), plan)
assert.deepEqual(paginationPlanEdition(plan, 'largeNoListening', identity.slotBindings).plannedBreakGroupIds, ['continuation'])
for (const change of [
  { layout: { ...layout, fontSizePt: 10.5 } }, { includeListening: true }, { omitCover: true },
  { allowSplitOptionBank: true }, { coverGapsPt: [0, 18] }, { breakSlotIds: ['unknown'] },
]) assert.throws(() => validatePaperPaginationPlan({ ...plan, editions: { largeNoListening: { ...plan.editions.largeNoListening, ...change } } }, identity))
assert.throws(() => validatePaperPaginationPlan({ ...plan, schemaVersion: 'paper-pagination-plan-v2' }, identity), /requires/)

// Nine pages are an explicit new-plan ceiling, never a reinterpretation of v4.
const nineLayout = { ...layout, profile: 'student-friendly-economy-v2', fontSizePt: 10.5,
  figureLayout: 'float80', answerBoxHeightsMm: { application: 24, continuation: 24 } }
const ninePlan = { ...plan, schemaVersion: 'paper-pagination-plan-v5', editions: {
  ...plan.editions,
  economy8: { ...plan.editions.largeNoListening, targetPages: 9, layout: nineLayout },
} }
assert.deepEqual(validatePaperPaginationPlan(ninePlan, identity), ninePlan)
assert.throws(() => validatePaperPaginationPlan({ ...ninePlan, schemaVersion: 'paper-pagination-plan-v4' }, identity), /policy/)
assert.throws(() => validatePaperPaginationPlan({ ...plan, schemaVersion: 'paper-pagination-plan-v5' }, identity), /explicit economy8/)
for (const change of [{ targetPages: 8 }, { targetPages: 10 },
  { layout: { ...nineLayout, fontSizePt: 12 } }, { allowSplitOptionBank: true }]) {
  assert.throws(() => validatePaperPaginationPlan({ ...ninePlan, editions: {
    ...ninePlan.editions, economy8: { ...ninePlan.editions.economy8, ...change },
  } }, identity))
}
assert.throws(() => validatePaperPaginationPlan(ninePlan, { ...identity, candidateDigest: 'another-candidate' }), /stale/)
for (const pages of [8, 9, 10]) {
  const render = async () => ({ pageCount: pages, inspection })
  const replay = () => renderExplicitStudentProductPdf(html, { edition: 'economy8', economyPageLimit: 9,
    layout: nineLayout, plannedBreakGroupIds: ['continuation'], render })
  if (pages <= 9) assert.equal((await replay()).pageCount, pages, 'ceilings never pad short papers')
  else await assert.rejects(replay, error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE')
  if (pages === 9) await assert.rejects(() => renderExplicitStudentProductPdf(html, {
    edition: 'economy8', layout: nineLayout, plannedBreakGroupIds: ['continuation'], render,
  }), error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE', 'absent opt-in remains exactly eight pages')
}
// The successor opts in per edition; old plans remain byte-identical and bounded.
const historicalBytes = JSON.stringify(ninePlan)
const extendedIdentity = { ...identity, slotBindings: [
  { slotId: 'listening.short', groupId: 'short', familyContractId: 'listening' },
  { slotId: 'listening.long', groupId: 'long', familyContractId: 'listening' },
  ...identity.slotBindings,
] }
for (const [edition, ceiling] of [['largeComplete', 13], ['largeNoListening', 11]]) {
  const entry = { ...plan.editions.largeNoListening, includeListening: edition === 'largeComplete', targetPages: ceiling }
  const extended = { ...plan, schemaVersion: 'paper-pagination-plan-v6',
    ...productPlanAuthorization('paper-pagination-plan-v6'), editions: { [edition]: entry } }
  assert.deepEqual(validatePaperPaginationPlan(extended, extendedIdentity), extended)
  assert.equal(reviewPaginationMetadata({ ...extendedIdentity, paginationSlotBindings: extendedIdentity.slotBindings,
    paginationPlan: extended }).editions.find(value => value.edition === edition).targetPages, ceiling)
  const automatic = await planStudentProductPdf(html, { edition, [`${edition}PageLimit`]: ceiling,
    render: async () => ({ pageCount: ceiling, inspection }) })
  assert.equal(automatic.pageCount, ceiling)
  assert.deepEqual(automatic.layout.answerBoxHeightsMm, { application: 65, continuation: 57 })
  assert.equal(productPageLimitsForPlan(extended)[`${edition}PageLimit`], ceiling)
  for (const version of ['paper-pagination-plan-v4', 'paper-pagination-plan-v5']) {
    const legacy = { ...extended, schemaVersion: version }
    delete legacy.pageLimitAuthorization
    if (version.endsWith('v5')) legacy.editions = { ...legacy.editions, economy8: ninePlan.editions.economy8 }
    assert.throws(() => validatePaperPaginationPlan(legacy, extendedIdentity), /policy/)
  }
  // BUB-168: one tier above the +1 ceiling (14/12) now validates; anything
  // outside the 12–14 / 10–12 tier windows still fails closed.
  assert.deepEqual(validatePaperPaginationPlan({ ...extended,
    editions: { [edition]: { ...entry, targetPages: ceiling + 1 } } }, extendedIdentity).editions[edition].targetPages,
    ceiling + 1)
  for (const targetPages of [ceiling - 2, ceiling + 2]) assert.throws(() =>
    validatePaperPaginationPlan({ ...extended, editions: { [edition]: { ...entry, targetPages } } }, extendedIdentity))
  for (const authorization of [undefined, { ...LARGE_PAGE_LIMIT_AUTHORIZATION, basis: 'unknown' }]) {
    assert.throws(() => validatePaperPaginationPlan({ ...extended, pageLimitAuthorization: authorization }, extendedIdentity))
  }
  for (const pages of [ceiling - 1, ceiling, ceiling + 1]) {
    const replay = options => renderExplicitStudentProductPdf(html, { edition, layout,
      plannedBreakGroupIds: [], render: async () => ({ pageCount: pages, inspection }), ...options })
    if (pages <= ceiling) assert.equal((await replay({ [`${edition}PageLimit`]: ceiling })).pageCount, pages)
    else await assert.rejects(() => replay({ [`${edition}PageLimit`]: ceiling }), { code: 'PAPER_FIXED_PAGE_IMPOSSIBLE' })
    if (pages >= ceiling) await assert.rejects(() => replay({}), { code: 'PAPER_FIXED_PAGE_IMPOSSIBLE' })
  }
  // +1 over the ceiling is the accepted BUB-168 tier; +2 over stays rejected.
  assert.equal(studentProductPolicy(edition, 2, { [`${edition}PageLimit`]: ceiling + 1 }).targetPages, ceiling + 1)
  assert.throws(() => studentProductPolicy(edition, 2, { [`${edition}PageLimit`]: ceiling + 2 }))
}
assert.equal(JSON.stringify(ninePlan), historicalBytes)
assert.deepEqual(productPageLimitsForPlan(null), { largeCompletePageLimit: 12, largeNoListeningPageLimit: 10, economyPageLimit: 8 })
assert.equal(productPageLimitsForPlan(ninePlan).largeNoListeningPageLimit, 10)

// Real PDF bytes exercise the frozen validator, including absent/mismatched declarations.
const frozenBytes = Object.fromEntries(PRODUCT_FILES.map((file, i) => [file.path,
  productPdfBytes([13, 11, 9, 2][i], file.path)]))
const manifest = { schemaVersion: 'paper-pdf-products-v4', paperName: 'explicit allowance fixture',
  pageLimits: { largeCompletePageLimit: 13, largeNoListeningPageLimit: 11, economyPageLimit: 9 },
  pageLimitAuthorization: LARGE_PAGE_LIMIT_AUTHORIZATION, inputDigest: sha256(Buffer.from('fixture')),
  files: PRODUCT_FILES.map((file, i) => ({ ...file, pageCount: [13, 11, 9, 2][i],
    sha256: sha256(frozenBytes[file.path]), byteLength: frozenBytes[file.path].length })) }
const readFrozen = (changed = manifest, options = {}) => readFrozenProducts('', { ...options,
  readArtifact: file => file === PRODUCT_MANIFEST ? Buffer.from(JSON.stringify(changed)) : frozenBytes[file] })
assert.equal(readFrozen().manifest.files[0].pageCount, 13)
for (const changed of [
  { ...manifest, schemaVersion: 'paper-pdf-products-v1' },
  { ...manifest, pageLimitAuthorization: undefined },
  { ...manifest, pageLimits: undefined },
  { ...manifest, pageLimits: { ...manifest.pageLimits, largeCompletePageLimit: 15 } },
  { ...manifest, pageLimits: { ...manifest.pageLimits, largeCompletePageLimit: 12 } },
  { ...manifest, pageLimits: { ...manifest.pageLimits, largeNoListeningPageLimit: 10 } },
  { ...manifest, pageLimits: { ...manifest.pageLimits, economyPageLimit: 8 } },
]) assert.throws(() => readFrozen(changed))
assert.throws(() => readFrozen(manifest, { largeCompletePageLimit: 12 }), /清单/)
assert.throws(() => readFrozen(manifest, { largeNoListeningPageLimit: 10 }), /清单/)
const absentManifest = { ...manifest, listening: 'absent-by-exam-design',
  pageLimits: { ...manifest.pageLimits, largeCompletePageLimit: 12 },
  files: manifest.files.filter(file => file.path !== 'products/largeComplete.pdf') }
assert.equal(readFrozen(absentManifest, { config: { listening: 'absent-by-exam-design' }, listeningCount: 0 }).manifest.files.length, 3)
assert.throws(() => readFrozen({ ...absentManifest, pageLimits: manifest.pageLimits }))
assert.throws(() => readFrozen(absentManifest, { config: {}, listeningCount: 2 }), /清单/)
assert.deepEqual(importLargePageLimits(), { largeCompletePageLimit: 12, largeNoListeningPageLimit: 10 })
assert.deepEqual(largePageLimitArgs({ largeCompletePageLimit: 13, largeNoListeningPageLimit: 11 }),
  ['--large-complete-page-limit', '13', '--large-no-listening-page-limit', '11'])
for (const value of [null, 15, '13']) assert.throws(() => studentProductPolicy('largeComplete', 2, { largeCompletePageLimit: value }))
assert.throws(() => importLargePageLimits({ largeNoListeningPageLimit: 13 }))

const initialized = await renderExplicitStudentProductPdf(html, {
  edition: 'economy8', economyPageLimit: 9, layout: nineLayout, plannedBreakGroupIds: ['continuation'],
  restoreAnswerBoxes: true, render: async source => {
    const sizes = geometry(source)
    assert.equal(sizes.font, 10.5)
    assert.match(source, /Both supplied starters/)
    return { pageCount: sizes.application <= 43 ? 9 : 10, inspection }
  },
})
assert.deepEqual(initialized.layout.answerBoxHeightsMm, { application: 43, continuation: 57 },
  'new explicit initialization restores answer space without changing its font or breaks')
assert.deepEqual(initialized.plannedBreakGroupIds, ['continuation'])
assert.ok(initialized.searchedCandidates <= 16)

for (const edition of ['largeComplete', 'largeNoListening']) {
  const friendlier = await planStudentProductPdf(html, { edition, render: async source => {
    const moved = source.includes('data-canonical-group-id="continuation" data-pdf-planned-break')
    return { pageCount: moved ? 9 : 8, inspection: [inspection[0], { ...inspection[1],
      pages: moved ? [9] : [7, 8], continuationMaterialPages: moved ? [9] : [7, 8], continuationAnswerPages: moved ? [9] : [8] }] }
  } })
  assert.deepEqual(friendlier.plannedBreakGroupIds, ['continuation'], 'both ceiling products improve page turns after a valid fit')
}
assert.throws(() => applyStudentProductLayout(html, { ...layout, fontSizePt: 10.5 }, 'largeNoListening'), /Invalid/)
for (const bad of [
  { pageCount: 13, inspection },
  { pageCount: 12, inspection: [inspection[0], { ...inspection[1], continuationAnswerPages: [9] }] },
  { pageCount: 12, inspection: [...inspection, { id: 'bank', pages: [5, 6], optionBankPages: [5, 6] }] },
]) await assert.rejects(() => renderExplicitStudentProductPdf(html, {
  edition: 'largeComplete', layout, plannedBreakGroupIds: [], render: async () => bad,
}), error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE')
await assert.rejects(() => planStudentProductPdf(html, { edition: 'economy8', render: async () => {
  throw new Error('font download failed')
} }), /font download failed/, 'infrastructure errors must not trigger a smaller font fallback')

for (const edition of ['economy8', 'largeNoListening']) {
  const retained = await planStudentProductPdf(html, { edition, render: async source => {
    if (source.includes('data-canonical-group-id="continuation" data-pdf-planned-break')) {
      throw Object.assign(new Error('candidate overflows'), { code: 'PAPER_LAYOUT_OVERFLOW' })
    }
    return { pageCount: 8, inspection: [inspection[0], { ...inspection[1], pages: [7, 8], continuationMaterialPages: [7, 8] }] }
  } })
  assert.equal(retained.fontSizePt, 12, 'overflowing optimization never discards an acceptable large-font seed')
  assert.deepEqual(retained.layout.answerBoxHeightsMm, { application: 65, continuation: 57 })
}

// Actual Chromium measurement: inherited body type is insufficient for source
// captions/table cells, and a too-wide option must change the whole grid.
const coverLiftProfile = 'student-friendly-cover-lift-v2'
const drawingHtml = html.replace('class="canonical-application-response"',
  'class="canonical-application-response" data-canonical-drawing-area-id="fixture-drawing"')
for (const edition of ['largeComplete', 'largeNoListening', 'economy8']) {
  const limit = studentProductPolicy(edition, edition === 'largeComplete' ? 2 : 0).targetPages
  for (const regularFits of [false, true]) {
    const seen = []
    const result = await planStudentProductPdf(html, { edition, render: async source => {
      const lifted = source.includes(`data-pdf-student-product="${coverLiftProfile}"`)
      const sizes = geometry(source)
      seen.push({ lifted, ...sizes })
      return { pageCount: regularFits || (lifted && sizes.application <= 42) ? limit : limit + 1,
        inspection, pdfBytes: Buffer.from(source) }
    } })
    assert.equal(result.layout.profile, regularFits ? edition === 'economy8'
      ? 'student-friendly-economy-v2' : 'student-friendly-v1' : coverLiftProfile)
    assert.equal(seen.some(entry => entry.lifted), !regularFits)
    if (!regularFits) {
      const firstLift = seen.findIndex(entry => entry.lifted)
      const regular = seen.slice(0, firstLift)
      assert.ok(regular.length >= (edition === 'economy8' ? 10 : 5))
      assert.ok(regular.some(entry => entry.application === 24 && entry.continuation === 27))
      if (edition === 'economy8') assert.ok(regular.some(entry => entry.font === 10.5),
        'all ordinary font tiers precede even the large-font cover lift')
      assert.ok(seen.slice(firstLift).every(entry => entry.lifted))
      assert.deepEqual(result.layout.answerBoxHeightsMm, { application: 42, continuation: 57 })
      assert.equal(result.fontSizePt, 12)
      assert.equal(result.lineHeightPt, 19.5)
      assert.ok(seen.length - firstLift <= 27, 'fallback has its own bounded render reserve')
      const replay = await renderExplicitStudentProductPdf(html, { edition, layout: result.layout,
        plannedBreakGroupIds: result.plannedBreakGroupIds,
        render: async source => ({ pageCount: limit, inspection, pdfBytes: Buffer.from(source) }) })
      assert.deepEqual(replay.pdfBytes, result.pdfBytes, 'new saved profile replays exact HTML')
    }
    assert.equal(result.searchedCandidates, seen.length)
  }
  const failed = []
  await assert.rejects(() => planStudentProductPdf(html, { edition, render: async source => {
    failed.push(source)
    return { pageCount: limit + 1, inspection }
  } }), error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE')
  assert.ok(failed.some(source => source.includes(coverLiftProfile)), 'try fallback before failing closed')
  assert.ok(failed.length <= (edition === 'economy8' ? 60 : 30))
  for (const drawing of [false, true]) for (const failureMode of ['all-overflow', 'natural-overflow', 'break-overflow']) {
    let overflowCount = 0
    let measuredCount = 0
    let liftedCount = 0
    await assert.rejects(() => planStudentProductPdf(drawing ? drawingHtml : html, { edition, render: async source => {
      if (source.includes(coverLiftProfile)) {
        liftedCount += 1
        return { pageCount: limit, inspection }
      }
      const broken = /data-canonical-group-id="[^"]+" data-pdf-planned-break/.test(source)
      const overflow = failureMode === 'all-overflow'
        || (failureMode === 'natural-overflow' && !broken
          && geometry(source).application === (drawing ? 65 : 24)
          && (!drawing || source.includes('float:right!important')))
        || (failureMode === 'break-overflow' && broken)
      if (overflow) {
        overflowCount += 1
        throw Object.assign(new Error('atomic block or content overflows'), { code: 'PAPER_LAYOUT_OVERFLOW' })
      }
      measuredCount += 1
      // A shared starting page makes a semantic break a real search trial.
      return { pageCount: limit + 1, inspection: [inspection[0], {
        ...inspection[1], pages: [7, 8], continuationMaterialPages: [7, 8],
      }] }
    } }), error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE', `${edition}: drawing=${drawing}, ${failureMode}`)
    assert.ok(overflowCount > 0, `${failureMode} really exercises an unknown page count`)
    assert.equal(measuredCount > 0, failureMode !== 'all-overflow')
    assert.equal(liftedCount, 0, 'unknown ordinary results never authorize the cover lift')
  }
  for (const coverFits of [true, false]) {
    let lifted = 0
    const attempt = () => planStudentProductPdf(drawingHtml, { edition, render: async source => {
      assert.equal(geometry(source).application, 65, 'drawing-area boxes never enter a compressed trial')
      const cover = source.includes(coverLiftProfile)
      if (cover) lifted += 1
      return { pageCount: cover && coverFits ? limit : limit + 1, inspection }
    } })
    if (coverFits) {
      const selected = await attempt()
      assert.equal(selected.layout.profile, coverLiftProfile)
      assert.deepEqual(selected.layout.answerBoxHeightsMm, { application: 65, continuation: 57 })
    } else await assert.rejects(attempt, error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE')
    assert.ok(lifted > 0, 'a 65mm cover-lift seed remains reachable after all ordinary trials exceed the limit')
  }
  let invalidReplayRenders = 0
  await assert.rejects(() => renderExplicitStudentProductPdf(drawingHtml, {
    edition, layout: { ...layout, profile: coverLiftProfile, answerBoxHeightsMm: { application: 24, continuation: 27 } },
    plannedBreakGroupIds: [], render: async () => {
      invalidReplayRenders += 1
      return { pageCount: limit, inspection }
    },
  }), error => error.code === 'PAPER_LAYOUT_OVERFLOW')
  assert.equal(invalidReplayRenders, 0, 'undersized drawing-area replay fails before rendering')
}
// A content-integrity failure within the ceiling does not authorize moving the cover.
await assert.rejects(() => planStudentProductPdf(html, { edition: 'largeNoListening',
  render: async source => {
    assert.ok(!source.includes(coverLiftProfile))
    return { pageCount: 10, inspection: [inspection[0]] }
  },
}), error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE')
assert.deepEqual(validatePaperPaginationPlan({ ...plan, editions: { largeNoListening: {
  ...plan.editions.largeNoListening, layout: { ...layout, profile: coverLiftProfile },
} } }, identity).editions.largeNoListening.layout.profile, coverLiftProfile)
assert.throws(() => applyStudentProductLayout(html, {
  ...layout, profile: coverLiftProfile, figureLayout: 'float80',
}, 'largeNoListening'), /Invalid/)
try {
  // The renderer's geometry pass lives inside page.evaluate; exercise real
  // Paged.js fragments rather than extracting or weakening its checks.
  for (const grouped of [false, true]) {
    const atomic = `<div class="question" data-canonical-block-id="split-question">${'<p>Question line</p>'.repeat(80)}</div>`
    const fixture = `<html><head><style>@page{size:A4;margin:20mm}body,p{margin:0;line-height:20px}</style></head><body>${
      grouped ? `<section data-canonical-group-id="outer"><section data-canonical-group-id="nearest">${atomic}</section></section>` : atomic
    }</body></html>`
    await assert.rejects(() => renderPaginatedPaper(applyPlannedGroupBreaks(fixture, [])),
      error => error.code === 'PAPER_LAYOUT_OVERFLOW'
        && error.message.endsWith('(atomic block split across pages)')
        && (grouped ? error.splitGroupId === 'nearest' : !Object.hasOwn(error, 'splitGroupId')))
  }
  // Exercise the renderer's actual error classification, not just synthetic
  // planner errors: horizontal and page-area failures remain unknown.
  for (const family of ['application', 'continuation']) {
    for (const failure of ['height', 'width', 'page-area', 'mixed-child', 'mixed-block', 'mixed-options']) {
      const starterStyle = failure === 'width' ? 'width:200mm'
        : failure === 'mixed-child' ? 'height:40mm;position:relative;left:-10mm'
          : failure === 'height' || failure.startsWith('mixed-') ? 'height:40mm' : ''
      const fixture = `<html><head><style>@page{size:A4;margin: 21mm 24mm 24mm 24mm;}
        body{margin:0}.writing-answer-box{box-sizing:border-box}
        </style></head><body><div class="writing-answer-box canonical-${family}-response"
        ${failure === 'page-area' ? 'style="position:relative;left:-30mm"' : ''}>
        <div class="writing-starter-line" style="${starterStyle}">Supplied starter</div>
        </div>${failure === 'mixed-block' ? '<div class="writing-answer-box" style="width:200mm;height:10mm"></div>'
          : failure === 'mixed-options' ? `<div class="canonical-options"><span>${'W'.repeat(200)}</span></div>` : ''}</body></html>`
      const selected = { ...layout, answerBoxHeightsMm: { application: 24, continuation: 27 } }
      await assert.rejects(() => renderPaginatedPaper(applyStudentProductLayout(fixture, selected, 'largeComplete')),
        error => error.code === 'PAPER_LAYOUT_OVERFLOW'
          && error.answerBoxFamily === (failure === 'height' ? family : undefined),
        `${family}: only an in-bounds box's vertical content overflow identifies a reparable answer height`)
    }
  }
  const coverFixture = `<html><head><style>@page{size:A4;margin: 21mm 24mm 24mm 24mm;}
    body,p{margin:0}.canonical-paper-opening{margin-top:0}</style></head><body>
    <header class="canonical-paper-opening"><p>Source paper title</p><p>English</p></header>
    <section data-canonical-group-id="reading"><p class="canonical-reading-body">Unchanged body text.</p>
    <img alt="Source illustration" style="width:120px;height:60px" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='60'%3E%3Crect width='120' height='60' fill='black'/%3E%3C/svg%3E"></section></body></html>`
  const coverGeometry = async profile => (await renderPaginatedPaper(
    applyStudentProductLayout(coverFixture, { ...layout, profile }, 'largeNoListening'), {
      inspect: page => page.evaluate(() => {
        const root = document.querySelector('.pagedjs_page_content')
        const opening = root.querySelector('.canonical-paper-opening')
        const text = root.querySelector('.canonical-reading-body')
        const image = root.querySelector('img').getBoundingClientRect()
        const type = getComputedStyle(text)
        return { openingTop: opening.getBoundingClientRect().top - root.getBoundingClientRect().top,
          openingHeight: opening.getBoundingClientRect().height,
          font: type.fontSize, lineHeight: type.lineHeight, image: [image.width, image.height] }
      }),
    })).inspection
  const ordinaryGeometry = await coverGeometry(layout.profile)
  const liftedGeometry = await coverGeometry(coverLiftProfile)
  assert.ok(Math.abs(ordinaryGeometry.openingTop - liftedGeometry.openingTop - 34) < 0.05,
    '25.5pt moves only the opening into the first-page margin')
  assert.deepEqual({ ...liftedGeometry, openingTop: ordinaryGeometry.openingTop }, ordinaryGeometry,
    'body typography, source image and cover height stay unchanged')
  // Legacy source markers must be measured, never inferred from answer pages
  // or another writing family's opaque source. A forced split stays rejected.
  for (const split of [false, true]) {
    const source = `<html><head><style>@page{size:A4;margin: 21mm 24mm 24mm 24mm;}
      body{margin:0}.new-page{break-before:page}</style></head><body>
      <section data-canonical-group-id="application" data-canonical-group-type="writing">
        <div class="canonical-application-writing" data-canonical-writing-mode="legacy_opaque">
          <div class="canonical-application-prompt canonical-legacy-opaque-source">Application source is not continuation material.</div>
          <div class="canonical-application-response">Application answer space</div>
        </div></section>
      <section data-canonical-group-id="continuation" data-canonical-group-type="continuation">
        <div class="canonical-continuation-writing" data-canonical-writing-mode="legacy_opaque">
          <div class="canonical-legacy-opaque-source">Exact retained continuation material.</div>
          <div class="canonical-continuation-response${split ? ' new-page' : ''}">Supplied starters</div>
        </div></section></body></html>`
    const actual = await renderPaginatedPaper(applyStudentProductLayout(source, layout, 'largeNoListening'), { inspect: inspectGroups })
    const continuation = actual.inspection.find(group => group.id === 'continuation')
    assert.deepEqual(continuation.continuationMaterialPages, [1])
    assert.deepEqual(continuation.continuationAnswerPages, [split ? 2 : 1])
    assert.equal(actual.inspection.find(group => group.id === 'application').continuationMaterialPages, undefined)
    const replay = () => renderExplicitStudentProductPdf(source, { edition: 'largeNoListening', layout,
      plannedBreakGroupIds: [], render: async () => actual })
    if (split) await assert.rejects(replay, error => error.code === 'PAPER_FIXED_PAGE_IMPOSSIBLE')
    else assert.equal((await replay()).pageCount, 1)
  }
  // BUB-635: with the pair's break fix, a subtitle still shares its figure's page wherever it falls.
  // The page carries the print renderer's own styles, so losing its atomic pair rule fails here.
  const printed = buildPrintHtml({ items: [], versionType: 'student', title: 'Pair', paperFontCss: rendererPaperFontCss() })
  for (const [role, tag] of [['subtitle', 'p'], ['title', 'h3']]) {
    const pairPages = new Set()
    for (let height = 150; height <= 250; height += 10) {
      const source = applyStudentProductLayout(printed.replace('</head>', `<style data-pdf-heading-figure-fix="v1">${HEADING_FIGURE_FIX_CSS}</style></head>`)
        .replace('</body>', `<p style="height:${height}mm">Passage</p><div class="canonical-reading-heading-figure"><${tag} class="canonical-reading-${role}">Getting there</${tag}>
        <figure class="canonical-reading-figure" style="height:40mm"></figure></div><p>Tail</p></body>`), layout, 'largeNoListening')
      const [subtitle, figure] = (await renderPaginatedPaper(source, { inspect: page => page.evaluate(() => {
        const pages = [...document.querySelectorAll('.pagedjs_page')]
        return ['.canonical-reading-heading-figure>:first-child', '.canonical-reading-figure'].map(selector =>
          pages.indexOf(document.querySelector(`.pagedjs_pages ${selector}`).closest('.pagedjs_page')) + 1)
      }) })).inspection
      assert.equal(subtitle, figure, `${role} and figure split at ${height}mm`)
      pairPages.add(figure)
    }
    assert.deepEqual([...pairPages], [1, 2], 'the heights cover both sides of the page end')
  }
  // BUB-688: the inspection names one or two cloze rows alone on the last page, not three.
  const tailRows = new Set()
  for (let height = 150; height <= 200; height += 10) {
    const rows = Array.from({ length: 6 }, (_, index) =>
      `<div class="question" data-canonical-question-id="q${index}" style="height:10mm;margin:0;break-inside:avoid">Row</div>`).join('')
    const { pageCount, inspection: [cloze] } = await renderPaginatedPaper(applyStudentProductLayout(printed.replace('</body>',
      `<p style="height:${height}mm;margin:0">Passage</p><section data-canonical-group-id="cloze" data-canonical-group-type="cloze">${rows}</section></body>`), layout, 'largeNoListening'), { inspect: inspectGroups })
    if (pageCount === 2) tailRows.add(cloze.strandedOptionRows)
  }
  assert.deepEqual([...tailRows].slice(0, 3), [1, 2, undefined])
  const economyLayout = { ...layout, profile: 'student-friendly-economy-v2', fontSizePt: 10.5 }
  assert.throws(() => applyStudentProductLayout(html, { ...economyLayout, fontSizePt: 12 }, 'largeNoListening'), /Invalid/)
  const balanceHtml = body => `<html><head><style>@page{size:A4;margin: 21mm 24mm 24mm 24mm;}
    body{margin:0}p,.section-header,.question-group{margin:0}
    .question-group{break-inside:avoid}
    .forced-start{break-before:page}
    </style></head><body>${body}</body></html>`
  const inspectBalance = page => page.evaluate(() => {
    const pages = [...document.querySelectorAll('.pagedjs_page')]
    return [...document.querySelectorAll('.pagedjs_pages .section-header,.pagedjs_pages .reading-meta-instruction,.pagedjs_pages section[data-canonical-group-id]')].map(node => {
      const page = node.closest('.pagedjs_page')
      const rect = node.getBoundingClientRect()
      const area = page.querySelector('.pagedjs_area').getBoundingClientRect()
      return { id: node.getAttribute('data-canonical-group-id') || node.textContent.trim(),
        page: pages.indexOf(page) + 1, top: rect.top - area.top, bottomSpace: area.bottom - rect.bottom,
        offsetPt: Number(node.getAttribute('data-pdf-vertical-offset-pt') || 0),
        height: rect.height, lineHeight: parseFloat(getComputedStyle(node).lineHeight) }
    })
  })
  const orphanFixture = height => balanceHtml(`<section class="question-group" data-canonical-group-id="previous" style="height:240mm">Previous question</section>
    <h2 class="section-header">Section two</h2><p class="reading-meta-instruction">Instruction</p>
    <section class="question-group" data-canonical-group-id="target" style="height:${height}mm">Complete question and options</section>`)
  for (const height of [100, 230]) {
    const old = await renderPaginatedPaper(applyStudentProductLayout(orphanFixture(height), { ...layout, fontSizePt: 10.5 }, 'economy8'), { inspect: inspectBalance })
    const actual = await renderPaginatedPaper(applyStudentProductLayout(orphanFixture(height), economyLayout, 'economy8'), { inspect: inspectBalance })
    const byId = result => Object.fromEntries(result.inspection.map(entry => [entry.id, entry]))
    const before = byId(old)
    const after = byId(actual)
    assert.equal(before['Section two'].page, 1, 'fixture must really orphan the heading')
    assert.equal(before.target.page, 2)
    assert.equal(actual.pageCount, old.pageCount, 'never add pages to keep chrome together')
    assert.equal(after['Section two'].page, height === 100 ? 2 : 1, 'only the loose page takes its heading back')
    assert.equal(after.target.offsetPt, height === 100 ? 18 : 0)
    assert.equal(after.target.height, before.target.height, 'no internal stretching or compression')
    if (height === 100) {
      assert.equal(after['Section two'].offsetPt, after.target.offsetPt)
      assert.equal(after.Instruction.offsetPt, after.target.offsetPt)
      assert.ok(after.target.bottomSpace > 48)
    } else assert.deepEqual(actual.inspection, old.inspection, 'dense-page trial rolls back exactly')
  }
  // Independent A4 calculation, with a non-capped case and both sides of the
  // two-line threshold. Centering or a constant inset would fail these inputs.
  for (const height of [226, 239, 240]) {
    const actual = await renderPaginatedPaper(applyStudentProductLayout(balanceHtml(
      `<section class="question-group" data-canonical-group-id="target" style="height:${height}mm">Question</section>`,
    ), economyLayout, 'economy8'), { inspect: inspectBalance })
    const expectedPt = Math.max(0, Math.min(18, ((252 - height) * 72 / 25.4 - 36) / 4))
    assert.ok(Math.abs(actual.inspection[0].offsetPt - expectedPt) < 0.05)
    assert.equal(actual.pageCount, 1)
    assert.equal(actual.inspection[0].lineHeight, 24)
  }
  for (const body of [
    '<section class="question-group" data-canonical-group-id="a" style="height:100mm">First</section><section class="question-group" data-canonical-group-id="b" style="height:50mm">Second</section>',
    '<section class="question-group" data-canonical-group-id="a" style="height:100mm">Question</section><div class="writing-answer-box" style="height:100mm"></div>',
    `<section class="question-group" data-canonical-group-id="a">${'<p>Long question line</p>'.repeat(70)}</section>`,
    '<header>Paper opening</header><section class="question-group" data-canonical-group-id="a" style="height:100mm">Question</section>',
  ]) {
    const actual = await renderPaginatedPaper(applyStudentProductLayout(balanceHtml(body), economyLayout, 'economy8'), { inspect: inspectBalance })
    assert.ok(actual.inspection.every(entry => entry.offsetPt === 0), 'shared, occupied, split and opening pages stay put')
  }
  const blankPageFixture = balanceHtml('<h2 class="section-header">Only content on first page</h2><p class="reading-meta-instruction forced-start">Instruction</p><section class="question-group" data-canonical-group-id="a" style="height:100mm">Question</section>')
  const blankPage = await renderPaginatedPaper(applyStudentProductLayout(blankPageFixture, economyLayout, 'economy8'), { inspect: inspectBalance })
  assert.equal(blankPage.pageCount, 2)
  assert.equal(blankPage.inspection[0].page, 1, 'never leave a blank page by moving its only heading')
  assert.equal(blankPage.inspection.at(-1).page, 2)
  assert.ok(blankPage.inspection.every(entry => entry.offsetPt === 0))
  const measured = await renderPaginatedPaper(`<html><head><style>@page{size:A4;margin:20mm}body{margin:0;line-height:20px}</style></head><body>
    <section data-canonical-group-id="box" data-canonical-group-type="writing"><div class="canonical-continuation-response" style="height:180mm;border:1px solid">Starter</div></section></body></html>`, { inspect: inspectGroups })
  // 257mm usable height minus 180mm box and borders, not minus one ink line.
  assert.ok(measured.inspection[0].fragments[0].pageTailLines > 13)
  assert.ok(measured.inspection[0].fragments[0].pageTailLines < 16, 'empty response space must count as occupied')
  const paperLayoutCss = readFileSync(new URL('../shared/papersurface/paperLayout.css', import.meta.url), 'utf8')
  const readingLayoutCss = readFileSync(new URL('../shared/papersurface/readingLayout.css', import.meta.url), 'utf8')
  const fontRenderingCss = readFileSync(new URL('../shared/papersurface/fontRendering.css', import.meta.url), 'utf8')
  const fixture = `<html><head><style>${embeddedPaperFontCss()}</style><style>${paperLayoutCss}${readingLayoutCss}${fontRenderingCss}
    @page{size:A4;margin: 21mm 24mm 24mm 24mm;}
    body{font-family:'EQB Termes',serif}.canonical-reading-figure figcaption{font-size:9pt}
    .canonical-reading-table td{line-height:16pt}
    .canonical-options{display:grid;grid-template-columns:80px 180px;width:260px}
    .canonical-options>span{white-space:nowrap}
    </style></head><body class="paper-print"><p class="canonical-paper-mock-name">2026 Joint Examination</p>
    <div class="canonical-paper-cover-title">English</div>
    <div class="canonical-paper-cover-notices">Administrative notices</div>
    <section class="question-group" data-canonical-group-type="reading"><figure class="canonical-reading-figure"><figcaption>Source caption</figcaption></figure>
    <table class="canonical-reading-table" style="width:400px"><tr><td><span data-canonical-content-node-id="table-title">Festival title
</span><span data-canonical-content-node-id="table-body">Separate body paragraph.</span></td></tr></table>
    <div class="canonical-options"><span>A. This option does not fit its narrow cell</span><span>B. Short</span></div>
    <div class="canonical-options" data-gutter-regression style="width:438.2pt;grid-template-columns:208pt 230.2pt"><span>A. Short</span><span>B. Short</span><span>C. To compare different publishing houses.</span><span>D. Short</span></div>
    <div class="canonical-options" data-twip-rounding-regression style="width:438.2pt;grid-template-columns:218.55pt 219.65pt"><span><span>A.</span> <span>It mainly helps the tech-skilled.</span></span><span><span>B.</span> <span>Its negatives may outweigh positives.</span></span><span><span>C.</span> <span>It can hurt or improve work and well-being.</span></span><span><span>D.</span> <span>It often lowers productivity and satisfaction.</span></span></div>
    </section></body></html>`
  for (const fontSizePt of [12, 10.5]) {
    const actual = await renderPaginatedPaper(applyStudentProductLayout(fixture, { ...layout, fontSizePt }, 'economy8'), {
      inspect: page => page.evaluate(() => {
        const root = document.querySelector('.pagedjs_pages')
        const type = selector => {
          const style = getComputedStyle(root.querySelector(selector))
          return [parseFloat(style.fontSize), parseFloat(style.lineHeight)]
        }
        return { caption: type('figcaption'), table: type('td'),
          mockName: type('.canonical-paper-mock-name'), subject: type('.canonical-paper-cover-title'),
          single: root.querySelector('.canonical-options').hasAttribute('data-pdf-single-column'),
          gutterSingle: root.querySelector('[data-gutter-regression]').hasAttribute('data-pdf-single-column'),
          roundingSingle: root.querySelector('[data-twip-rounding-regression]').hasAttribute('data-pdf-single-column'),
          tableParagraphOffset: root.querySelector('td span:last-child').getBoundingClientRect().top
            - root.querySelector('td span:first-child').getBoundingClientRect().top,
          notices: getComputedStyle(root.querySelector('.canonical-paper-cover-notices')).display }
      }),
    })
    const expected = fontSizePt === 12 ? [16, 26] : [14, 24]
    assert.deepEqual(actual.inspection.caption, expected)
    assert.deepEqual(actual.inspection.table, expected)
    assert.deepEqual(actual.inspection.mockName, [24, 36], '18pt/27pt name stays independent of both body tiers')
    assert.ok(Math.abs(actual.inspection.subject[0] - 80 / 3) < 0.001, 'subject stays 20pt')
    assert.equal(actual.inspection.single, true)
    assert.equal(actual.inspection.gutterSingle, fontSizePt === 12,
      'a fitting cell still needs the inter-option gutter; the smaller tier retains its valid columns')
    assert.equal(actual.inspection.roundingSingle, fontSizePt === 12,
      'sub-twip browser rounding must not reject a safe source-authority column layout')
    assert.ok(actual.inspection.tableParagraphOffset > 20,
      'an explicit source table paragraph break must survive rendering, not become titlebody')
    assert.equal(actual.inspection.notices, 'none')
    assert.equal(actual.pageCount, 1)
  }
  await assert.rejects(() => renderPaginatedPaper(applyStudentProductLayout(
    fixture.replace('This option does not fit its narrow cell', 'W'.repeat(100)), layout, 'economy8',
  )), error => error.code === 'PAPER_LAYOUT_OVERFLOW', 'unbreakable text must fail, not be arbitrarily split or clipped')
} finally { await closeChromiumPool() }
console.log('PASS student products: large-first fallback, height restoration, ceilings, historical replay, loose-page-only balance and fail-closed content')
