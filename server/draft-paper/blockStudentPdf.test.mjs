// BUB-524: pure parts of the block planner (no Chromium). The real-paper
// acceptance runs (15 papers) live in the ticket; these pin the rules.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BLOCK_PLANNER_VERSION, NO_LISTENING_TIERS, applicationHeightNeeded, blankInBox, blockHeight, boxGrowth, findSpill, growBoxes, lastTryFor, lowestLeading, makeApplicationRoom, planBlockStudentPdf, raiseLeading, roomInBlocks, sameLayout, searchSmallPrint, solveBlockPlan, splitUnits, validateBlockPlan, writingLayouts, tierForLeading,
  keepCaptionLines, withoutOpeningTitle } from './blockStudentPdf.mjs'

const strict = NO_LISTENING_TIERS.find(tier => tier.tier === 'strict')
const flex15 = NO_LISTENING_TIERS.find(tier => tier.tier === 'flex15')
const comfort12 = NO_LISTENING_TIERS.find(tier => tier.tier === 'comfort12')
const options = tier => ({ ...tier, comfort: 19.5, max: 20, floor: { application: 24, continuation: 27 } })

// Units of 40 + 35 × leading pt on a 714pt page with 6pt slack: one unit
// fits a page up to 19pt (18.5pt on page 1 under the 20pt opening).
function model(count, { fixed = 40, slope = 35, area = 714 } = {}) {
  return { areaPt: area, openingPt: 20, units: Array.from({ length: count }, (_, index) => ({ id: `g${index}`, fixedPt: fixed, perLeadingPt: slope })) }
}
const units = count => Array.from({ length: count }, (_, index) => ({ id: `g${index}`, application: false, continuation: false }))

test('strict tier: one group per page at the largest leading within 16–20pt', () => {
  const solution = solveBlockPlan(model(8), units(8), options(strict))
  assert.equal(solution.plan.length, 8)
  assert.ok(solution.plan.every(block => block.span === 1 && block.from === block.to))
  assert.ok(solution.plan.every(block => block.lh >= 16 && block.lh <= 20))
  // The first block also carries the 20pt opening.
  assert.equal(solution.plan[0].lh, 18.5)
  assert.equal(solution.plan[1].lh, 19)
})

test('strict tier fails when a page would need leading below 16pt; flex tier joins long units', () => {
  // Nine groups cannot get a page each in eight pages.
  const tall = model(9)
  assert.equal(solveBlockPlan(tall, units(9), options(strict)), null)
  const solution = solveBlockPlan(tall, units(9), options(flex15))
  assert.ok(solution)
  assert.ok(solution.plan.reduce((sum, block) => sum + block.span, 0) <= 8)
  assert.ok(solution.plan.every(block => block.lh >= 15))
  // Spread cap: no block more than 3pt looser than the tightest.
  const min = Math.min(...solution.plan.map(block => block.lh))
  assert.ok(solution.plan.every(block => block.lh <= min + 3))
})

test('comfort12 prefers fewer pages once every group has its own block', () => {
  const solution = solveBlockPlan(model(9), units(9), options(comfort12))
  assert.equal(solution.plan.length, 9)
  assert.equal(solution.plan.reduce((sum, block) => sum + block.span, 0), 9)
})

test('starts: a listed unit always opens its own block (writing on its own page)', () => {
  // Short units would join; unit 3 must open a block anyway.
  const m = model(5, { fixed: 20, slope: 10 })
  const tier = { tier: 'over', budget: 3, min: 14, good: 14, maxGroups: 12, maxSpan: 3, spread: 3, fewestPages: false }
  const free = solveBlockPlan(m, units(5), options(tier))
  assert.ok(free.plan.some(block => block.from < 3 && block.to >= 3))
  const kept = solveBlockPlan(m, units(5), { ...options(tier), starts: new Set([3]), single: new Set([3]) })
  assert.ok(kept.plan.some(block => block.from === 3 && block.span === 1))
})

test('writing layouts: grammar + application one page, continuation its own, then application alone, then free', () => {
  const u = units(5).map((unit, index) => ({ ...unit, grammar: index === 2, application: index === 3, continuation: index === 4 }))
  const layouts = writingLayouts(u)
  assert.deepEqual(layouts.map(layout => layout.writing), ['grammar+application', 'application', 'free'])
  assert.deepEqual([...layouts[0].starts], [2, 4])
  assert.deepEqual([...layouts[1].single], [3, 4])
  const solution = solveBlockPlan(model(5, { fixed: 20, slope: 10 }), u,
    { ...options({ tier: 'over', budget: 3, min: 14, good: 14, maxGroups: 12, maxSpan: 3, spread: 3, fewestPages: false }), ...layouts[0] })
  assert.deepEqual(solution.plan.slice(-2).map(block => [block.from, block.to, block.span]), [[2, 3, 1], [4, 4, 1]])
})

test('writing box yields before leading, never below the floor', () => {
  const m = model(8, { slope: 35 })
  m.units[7].fixedPt = 714 - 35 * 16 - 10 // the continuation page is tight at standard height
  const u = units(8)
  u[7].continuation = true
  const solution = solveBlockPlan(m, u, options(strict))
  const last = solution.plan.at(-1)
  assert.ok(last.box.continuation < 57 && last.box.continuation >= 27)
  assert.ok(last.lh >= 16)
  assert.equal(blockHeight(m, u, 7, 7, last.lh, { application: 65, continuation: last.box.continuation }) < 714, true)
})

test('findSpill reports the first block that leaves its planned pages', () => {
  const plan = [{ from: 0, to: 0, span: 1 }, { from: 1, to: 2, span: 2 }]
  const u = units(3)
  const ok = { pageCount: 3, inspection: [
    { id: 'g0', pages: [1], fragments: [{ page: 1, height: 900 }] },
    { id: 'g1', pages: [2, 3], fragments: [{ page: 2, height: 900 }, { page: 3, height: 100 }] },
    { id: 'g2', pages: [3], fragments: [{ page: 3, height: 500 }] },
  ] }
  assert.equal(findSpill(plan, u, ok), null)
  const spilled = structuredClone(ok)
  spilled.inspection[2] = { id: 'g2', pages: [3, 4], fragments: [{ page: 3, height: 500 }, { page: 4, height: 96 }] }
  assert.deepEqual(findSpill(plan, u, spilled), { index: 1, overPt: 72 })
})

test('splitUnits keeps each group with its preceding section chrome', () => {
  const html = '<html><head></head><body><header class="canonical-paper-opening">T</header>'
    + '<h2 class="section-header">Part</h2><section class="question-group" data-canonical-group-id="a" data-canonical-group-type="listening">A</section>'
    + '<p class="reading-meta-instruction">Read</p><section class="question-group" data-canonical-group-id="b" data-canonical-group-type="reading"><div class="canonical-application-response"></div></section>'
    + '<footer>end</footer></body></html>'
  const parts = splitUnits(html)
  assert.deepEqual(parts.units.map(unit => [unit.id, unit.listening, unit.application]), [['a', true, false], ['b', false, true]])
  assert.match(parts.body.slice(parts.units[0].start, parts.units[0].end), /^<h2 class="section-header">Part/)
  assert.match(parts.body.slice(parts.units[1].start, parts.units[1].end), /^<p class="reading-meta-instruction">/)
  assert.equal(parts.tail, '<footer>end</footer>')
})

test('validateBlockPlan accepts a frozen plan and rejects edited leading', () => {
  const plan = { planner: BLOCK_PLANNER_VERSION, edition: 'noListening8', tier: 'strict', fontSizePt: 12, pageCount: 8, verifyRounds: 1,
    answerBoxHeightsMm: { application: 45, continuation: 57 },
    blocks: [{ fromGroupId: 'a', toGroupId: 'b', pages: 8, lineHeightPt: 17.25 }] }
  assert.deepEqual(validateBlockPlan(plan, 'noListening8'), plan)
  assert.throws(() => validateBlockPlan({ ...plan, blocks: [{ ...plan.blocks[0], lineHeightPt: 17.1 }] }, 'noListening8'), /分块分页计划无效/)
  assert.throws(() => validateBlockPlan({ ...plan, blocks: [{ ...plan.blocks[0], lineHeightPt: 21 }] }, 'noListening8'), /分块分页计划无效/)
  assert.throws(() => validateBlockPlan({ ...plan, fontSizePt: 10.5 }, 'noListening8'), /分块分页计划无效/)
  assert.throws(() => validateBlockPlan(plan, 'listening8'), /分块分页计划无效/)
})

test('validateBlockPlan: whole-image figure scales stay within 70–99%; 有听力大字 may run past 12 pages only up to 16', () => {
  const plan = { planner: BLOCK_PLANNER_VERSION, edition: 'noListening8', tier: 'flex15', fontSizePt: 12, pageCount: 8, verifyRounds: 1,
    answerBoxHeightsMm: { application: 60, continuation: 57 },
    blocks: [{ fromGroupId: 'a', toGroupId: 'b', pages: 8, lineHeightPt: 15.75 }] }
  const scaled = { ...plan, figureScales: { 'block:x:figure-1': 0.84 } }
  assert.deepEqual(validateBlockPlan(scaled, 'noListening8'), scaled)
  for (const bad of [0.6, 1, '0.8']) {
    assert.throws(() => validateBlockPlan({ ...plan, figureScales: { 'block:x:figure-1': bad } }, 'noListening8'), /分块分页计划无效/)
  }
  assert.throws(() => validateBlockPlan({ ...plan, figureScales: {} }, 'noListening8'), /分块分页计划无效/)
  const comfort = { ...plan, edition: 'listeningComfort', pageCount: 14,
    blocks: [{ fromGroupId: 'l', toGroupId: 'l2', pages: 2, lineHeightPt: 17 }, { fromGroupId: 'a', toGroupId: 'b', pages: 12, lineHeightPt: 16 }] }
  assert.deepEqual(validateBlockPlan(comfort, 'listeningComfort'), comfort)
  assert.throws(() => validateBlockPlan({ ...comfort, pageCount: 17 }, 'listeningComfort'), /分块分页计划无效/)
  assert.throws(() => validateBlockPlan({ ...plan, pageCount: 13 }, 'noListening8'), /分块分页计划无效/)
})

test('validateBlockPlan: comfort12flex tier and the cloze-page note are accepted; the note is only ever true', () => {
  const plan = { planner: BLOCK_PLANNER_VERSION, edition: 'noListening8', tier: 'comfort12flex', fontSizePt: 12, pageCount: 12, verifyRounds: 1,
    answerBoxHeightsMm: { application: 65, continuation: 37 },
    blocks: [{ fromGroupId: 'a', toGroupId: 'b', pages: 12, lineHeightPt: 15 }], clozeStartInfeasible: true }
  assert.deepEqual(validateBlockPlan(plan, 'noListening8'), plan)
  assert.throws(() => validateBlockPlan({ ...plan, clozeStartInfeasible: false }, 'noListening8'), /分块分页计划无效/)
  assert.ok(NO_LISTENING_TIERS.every(tier => tier.min >= 14))
})

test('validateBlockPlan: 有听力小字 continuous may fill page 8 up to 18pt with the continuation on its own page', () => {
  const plan = { planner: BLOCK_PLANNER_VERSION, edition: 'listening8', tier: 'continuous', fontSizePt: 10.5, pageCount: 8, verifyRounds: 1,
    answerBoxHeightsMm: { application: 65, continuation: 57 },
    blocks: [{ fromGroupId: 'a', toGroupId: 'b', pages: 7, lineHeightPt: 18 }, { fromGroupId: 'c', toGroupId: 'c', pages: 1, lineHeightPt: 18 }] }
  assert.deepEqual(validateBlockPlan(plan, 'listening8'), plan)
  assert.throws(() => validateBlockPlan({ ...plan, blocks: plan.blocks.map(block => ({ ...block, lineHeightPt: 18.25 })) }, 'listening8'), /分块分页计划无效/)
})

test('validateBlockPlan: lowStartAccepted is an optional note and only ever true', () => {
  const plan = { planner: BLOCK_PLANNER_VERSION, edition: 'noListening8', tier: 'strict', fontSizePt: 12, pageCount: 8, verifyRounds: 1,
    answerBoxHeightsMm: { application: 65, continuation: 57 }, lowStartAccepted: true,
    blocks: [{ fromGroupId: 'a', toGroupId: 'b', pages: 8, lineHeightPt: 17 }] }
  assert.deepEqual(validateBlockPlan(plan, 'noListening8'), plan)
  assert.throws(() => validateBlockPlan({ ...plan, lowStartAccepted: false }, 'noListening8'), /分块分页计划无效/)
})

test('validateBlockPlan: orphanAccepted is only ever true and only on the continuous tier', () => {
  const plan = { planner: BLOCK_PLANNER_VERSION, edition: 'listening8', tier: 'continuous', fontSizePt: 10.5, pageCount: 8, verifyRounds: 1,
    answerBoxHeightsMm: { application: 24, continuation: 24 }, orphanAccepted: true,
    blocks: [{ fromGroupId: 'a', toGroupId: 'b', pages: 8, lineHeightPt: 14 }] }
  assert.deepEqual(validateBlockPlan(plan, 'listening8'), plan)
  assert.throws(() => validateBlockPlan({ ...plan, orphanAccepted: false }, 'listening8'), /分块分页计划无效/)
  assert.throws(() => validateBlockPlan({ ...plan, tier: 'over' }, 'listening8'), /分块分页计划无效/)
})

test('a k-page block fills k − 0.5 pages, unless it cannot fit one page fewer and pages are the lever (R2, halfRelaxed)', () => {
  // About 1.1 pages at 15pt and 1.4 pages at 20pt: one page never fits.
  const m = model(1, { fixed: 275, slope: 35 })
  const tier = { ...options(flex15), budget: 2, maxSpan: 2 }
  assert.equal(solveBlockPlan(m, units(1), tier), null)
  const relaxed = solveBlockPlan(m, units(1), { ...tier, halfRelaxed: true })
  assert.equal(relaxed.plan[0].span, 2)
  // A block that fits one page fewer is still never stretched over a mostly empty page.
  const short = solveBlockPlan(model(1), units(1), { ...tier, halfRelaxed: true })
  assert.equal(short.plan[0].span, 1)
})

// 有听力小字 (R1, 12-22): a fake paper, `pagesAt(lh, box)` its page count and
// `broken(lh, box, cuts)` a page break in the wrong place.
const smallBoxes = [[65, 57], [55, 47], [45, 37], [35, 27], [24, 24]].map(([application, continuation]) => ({ application, continuation }))
async function searchSmall({ pagesAt, broken = () => false, overflow = () => false, ownPage = null, start = 15, grow }) {
  const seen = []
  const pick = await searchSmallPrint({ boxes: smallBoxes, floor: { application: 24, continuation: 24 }, estimate: () => start, ownPage, ...(grow ? { grow } : {}),
    fits: result => result.pageCount <= 8 && !result.broken,
    render: async (lh, box, cuts) => {
      seen.push([lh, box.application])
      if (overflow(lh, box)) return { overflow: 'application' }
      const pageCount = pagesAt(lh, box)
      return { result: { pageCount, broken: broken(lh, box, cuts) }, leastPages: pageCount, cuts: new Set(cuts), used: {} }
    } })
  return { pick, seen }
}

test('有听力小字: a leading whose smallest box breaks badly is kept with a larger box, never traded for a tighter page', async () => {
  // 2021 新高考 II: small boxes leave the continuation across pages 7 and 8 at every leading but 14pt (7 pages there).
  const { pick } = await searchSmall({ pagesAt: (lh, box) => lh > 15.5 || (lh === 15.5 && box.application > 45) ? 9 : lh === 14 ? 7 : 8,
    broken: (lh, box) => lh > 14 && box.application < 45 })
  assert.equal(pick.lh, 15.5)
  assert.deepEqual(pick.box, { application: 45, continuation: 37 })
  // The continuation on its own last page repairs the same break with the largest box.
  const own = await searchSmall({ pagesAt: lh => lh > 15.5 ? 9 : 8, broken: (lh, box, cuts) => !cuts.length, ownPage: [7] })
  assert.equal(own.pick.lh, 15.5)
  assert.deepEqual([own.pick.box.application, [...own.pick.cuts]], [65, [7]])
})

test('有听力小字: the box yields up to 17pt and not beyond', async () => {
  // Below 17pt the smallest box buys leading (Owner: 框先让、行距后让).
  const tight = await searchSmall({ pagesAt: (lh, box) => lh <= 15 || (lh <= 16 && box.application === 24) ? 8 : 9 })
  assert.deepEqual([tight.pick.lh, tight.pick.box.application], [16, 24])
  // 2022 浙江 1 月: 17.5pt fits only with a small box, so 17.25pt keeps the standard one.
  const roomy = await searchSmall({ pagesAt: (lh, box) => lh <= 17.25 || box.application <= 35 ? 8 : 9, start: 17.5 })
  assert.deepEqual([roomy.pick.lh, roomy.pick.box.application], [17.25, 65])
  // Only a paper that ends before page 8 opens past 17.5pt.
  assert.equal((await searchSmall({ pagesAt: () => 8, start: 18 })).pick.lh, 17.5)
  assert.equal((await searchSmall({ pagesAt: () => 7, start: 18 })).pick.lh, 18)
  // Nothing fits: no pick, and larger boxes are not tried once the smallest is too long.
  const none = await searchSmall({ pagesAt: () => 9 })
  assert.equal(none.pick, null)
  assert.ok(none.seen.every(([, application]) => application === 24))
})

test('有听力小字: given text that overflows a box at one leading does not rule the box out at smaller leadings', async () => {
  // 江南十校 with a shorter text: 35/27 overflows from 15.75pt, and larger boxes make 9 pages at 15.5pt.
  const { pick } = await searchSmall({ pagesAt: (lh, box) => lh <= 15 || (lh <= 15.5 && box.application <= 35) ? 8 : 9,
    overflow: (lh, box) => box.application <= (lh >= 15.75 ? 35 : 24) })
  assert.deepEqual([pick.lh, pick.box.application], [15.5, 35])
})

test('有听力小字: a leading lost to an orphan break does not hide the next one that fits', async () => {
  const { pick } = await searchSmall({ pagesAt: lh => lh === 15.25 || lh > 15.5 ? 9 : 8 })
  assert.equal(pick.lh, 15.5)
})

test('有听力小字: one step of leading costs at most 50mm of box', async () => {
  // 武汉 2025-09: one step more needs a box 68mm smaller.
  const at = big => searchSmall({ pagesAt: (lh, box) => lh <= 15.25 && box.application <= big || (lh === 15.5 && box.application <= 35) ? 8 : 9 })
  const dear = await at(65)
  assert.deepEqual([dear.pick.lh, dear.pick.box.application], [15.25, 65])
  // 55/47 gives back only 40mm: the leading stays.
  const fair = await at(55)
  assert.deepEqual([fair.pick.lh, fair.pick.box.application], [15.5, 35])
})

// Guidance 12-23: ≥10mm blank under the printed salutation, opening and closing.
test('应用文框: the height needed is the measured given lines plus 10mm, only for a box that lacks it', () => {
  // 福州 2026-05: 24mm box, 22.9mm of given lines.
  assert.equal(applicationHeightNeeded({ applicationRoom: { givenMm: 22.9, writableMm: 1.1 } }, ''), 33)
  assert.equal(applicationHeightNeeded({ applicationRoom: { givenMm: 12, writableMm: 3 } }, ''), 24)
  assert.equal(applicationHeightNeeded({ applicationRoom: { givenMm: 20, writableMm: 9 } }, ''), null) // 2024 I has 9.5: left alone
  assert.equal(applicationHeightNeeded({ applicationRoom: { givenMm: 20, writableMm: 8.9 } }, ''), 30)
  assert.equal(applicationHeightNeeded({ applicationRoom: null }, ''), null) // no given lines
  assert.equal(applicationHeightNeeded({ applicationRoom: { givenMm: 60, writableMm: 5 } }, '<i data-canonical-drawing-area-id="d">'), null)
})

test('应用文框: the continuation box yields first, then at most 0.5pt of leading, never below the tier', async () => {
  const room = async (works, options = {}) => {
    const seen = []
    const plan = await makeApplicationRoom({ application: 36, continuation: 37, floor: 24, lh: 15, min: 14, ...options,
      attempt: async (lh, box) => { seen.push(lh); const outcome = works(lh, box); return typeof outcome === 'string' ? { overflow: outcome } : outcome?.short ? outcome : outcome ? { plan: { lh, ...box } } : {} } })
    return { plan, seen }
  }
  // Same leading, largest continuation box that fits (sizes 37, 32, 27, 24).
  assert.deepEqual((await room((lh, box) => box.continuation <= 27)).plan, { lh: 15, application: 36, continuation: 27 })
  assert.deepEqual((await room(lh => lh <= 14.5)).plan, { lh: 14.5, application: 36, continuation: 37 })
  assert.equal((await room(lh => lh <= 14.25)).plan, null)
  // Both rounds: the full 10mm first, then the 9mm that never triggers.
  assert.deepEqual((await room(() => false, { lh: 14.25 })).seen, [14.25, 14, 14.25, 14])
  assert.deepEqual((await room((lh, box) => box.application <= 35 && lh <= 14.5)).plan, { lh: 14.5, application: 35, continuation: 37 })
  // 江南十校: the starters overflow a 24mm box; a larger one still works.
  assert.deepEqual((await room((lh, box) => box.continuation < 27 ? 'continuation' : box.continuation <= 32)).plan, { lh: 15, application: 36, continuation: 32 })
  // 福州 2026-05: a crowded box squeezes its given lines; the roomier one tells what it really needs.
  assert.deepEqual((await room((lh, box) => box.application < 39 ? { short: 39 } : lh <= 14.75)).plan, { lh: 14.75, application: 39, continuation: 37 })
  assert.equal((await room(() => ({ short: 66 }))).plan, null)
  // Given lines too tall for the standard box: nothing to try.
  assert.deepEqual((await room(() => true, { application: 67 })).seen, [])
})

test('validateBlockPlan: applicationGivenTight is only ever true', () => {
  const plan = { planner: BLOCK_PLANNER_VERSION, edition: 'listening8', tier: 'over', fontSizePt: 10.5, pageCount: 9, verifyRounds: 1,
    answerBoxHeightsMm: { application: 24, continuation: 24 }, blocks: [{ fromGroupId: 'a', toGroupId: 'b', pages: 9, lineHeightPt: 14 }] }
  assert.equal(validateBlockPlan({ ...plan, applicationGivenTight: true }, 'listening8').applicationGivenTight, true)
  assert.throws(() => validateBlockPlan({ ...plan, applicationGivenTight: false }, 'listening8'), /分块分页计划无效/)
})

test('应用文框: giving leading may pass a tier minimum, and the record names the tier that covers it', () => {
  assert.deepEqual(NO_LISTENING_TIERS.map(({ tier }) => lowestLeading(tier)), [14, 14, 14, 15, 15])
  assert.equal(tierForLeading('flex15', 15), 'flex15')
  assert.equal(tierForLeading('flex15', 14.5), 'flex14')
  assert.equal(tierForLeading('strict', 15.5), 'flex15')
  assert.equal(tierForLeading('comfort12', 15.5), 'comfort12flex')
})

test('应用文框: the blank is the largest gap between the box edges and its given lines', () => {
  const mm = value => value * 96 / 25.4
  const box = { top: 0, bottom: mm(65) }
  const at = (top, bottom) => ({ top: mm(top), bottom: mm(bottom) })
  const rounded = room => room && Object.values(room).map(Math.round)
  assert.deepEqual(rounded(blankInBox({ box, lines: [at(50, 55), at(3, 8), at(57, 62)] })), [42, 23]) // salutation + closing
  assert.deepEqual(rounded(blankInBox({ box, lines: [at(3, 8)] })), [57, 8]) // salutation only
  assert.deepEqual(rounded(blankInBox({ box, lines: [at(50, 55), at(57, 62)] })), [50, 15]) // closing only: the room is above
  assert.equal(blankInBox(null), null)
})

// Guidance 12-24 (R3): blank at the foot of the writing pages goes back to the boxes.
test('答题框加高: the blank goes to the boxes up to the standard sizes, on a shared page to the one further from it', () => {
  const at = (application, continuation, box = { application: 36, continuation: 24 }) => boxGrowth(box, { application, continuation }).at(-1)
  // 2023 新课标 I: 32mm under the application, 94mm under the continuation.
  assert.deepEqual(at({ page: 7, freeMm: 32 }, { page: 8, freeMm: 94 }), { application: 65, continuation: 57 })
  assert.deepEqual(at({ page: 7, freeMm: 10.9 }, { page: 8, freeMm: 0.9 }), { application: 46, continuation: 24 })
  // One page: 20mm between them, application 29 and continuation 33 short of the standard.
  assert.deepEqual(at({ page: 8, freeMm: 20 }, { page: 8, freeMm: 20 }), { application: 44, continuation: 36 })
  assert.deepEqual(boxGrowth({ application: 65, continuation: 57 }, { application: { page: 7, freeMm: 90 }, continuation: { page: 8, freeMm: 90 } }), [])
  assert.deepEqual(boxGrowth({ application: 24, continuation: 24 }, {}), [])
})

test('答题框加高: a box never shrinks, and one that cannot take all its room does not hold the other back', async () => {
  const box = { application: 30, continuation: 24 }
  const room = { application: { page: 7, freeMm: 20 }, continuation: { page: 8, freeMm: 50 } }
  const grow = async (works, on = room) => { const seen = []; const plan = await growBoxes({ box, room: on, attempt: async size => { seen.push(size); return works(size) ? { box: size } : null } }); return { plan, seen } }
  const all = await grow(() => true)
  assert.deepEqual([all.plan.box, all.seen.length], [{ application: 50, continuation: 57 }, 1])
  assert.deepEqual((await grow(size => size.application <= 41)).plan.box, { application: 41, continuation: 57 })
  assert.deepEqual((await grow(size => size.application <= 30 && size.continuation <= 40)).plan.box, { application: 30, continuation: 40 })
  const refused = await grow(() => false)
  assert.equal(refused.plan, null)
  assert.ok(refused.seen.every(size => size.application >= 30 && size.continuation >= 24))
  const shared = { application: { page: 8, freeMm: 12 }, continuation: { page: 8, freeMm: 12 } }
  assert.deepEqual((await grow(size => size.application + size.continuation <= 60, shared)).plan.box, { application: 34, continuation: 26 })
})

test('答题框加高: accepted only while every unit keeps exactly its pages', () => {
  const before = { pageCount: 8, unitPages: { 0: { 1: 500 }, 1: { 1: 100, 2: 300 } } }
  assert.equal(sameLayout(before, { pageCount: 8, unitPages: { 0: { 1: 500 }, 1: { 1: 100, 2: 340 } } }), true)
  assert.equal(sameLayout(before, { pageCount: 8, unitPages: { 0: { 1: 500 }, 1: { 2: 400 } } }), false)
  assert.equal(sameLayout(before, { pageCount: 9, unitPages: before.unitPages }), false)
})

test('有听力小字: no leading is given for boxes that take back that much blank by themselves', async () => {
  const pagesAt = (lh, box) => lh <= 15.25 || (lh === 15.5 && box.application <= 35) ? 8 : 9
  const at = async box => { const { pick } = await searchSmall({ pagesAt, ...(box ? { grow: async pick => ({ ...pick, box }) } : {}) }); return [pick.lh, pick.box.application] }
  assert.deepEqual(await at(null), [15.25, 65]) // 35/27 against 65/57: 60mm for one step
  assert.deepEqual(await at({ application: 65, continuation: 57 }), [15.5, 35])
  // 2023 四省: one box would still end up smaller, so the step is paid as before.
  assert.deepEqual(await at({ application: 40, continuation: 57 }), [15.25, 65])
})

test('有听力小字: opening past 17pt does not use up the blank a waived step counted on', async () => {
  // 17pt fits 35/27 (its blank would bring 65/57), 16.75pt fits 65/57, 17.5pt fits 35/27 with no blank left.
  const pagesAt = (lh, box) => lh <= 16.75 || box.application <= 35 ? 8 : 9
  const grow = async pick => ({ ...pick, box: pick.lh > 17 ? pick.box : { application: 65, continuation: 57 } })
  const { pick } = await searchSmall({ pagesAt, grow, start: 17.5 })
  assert.deepEqual([pick.lh, pick.box.application], [17, 35])
  assert.equal((await searchSmall({ pagesAt, start: 17.5 })).pick.lh, 16.75)
})

// A two-unit writing paper and a fake render that reads the box heights from the HTML.
async function fakeRoom({ freeMm, givenMm = null, moves = () => false, box = { application: 30, continuation: 57 } }) {
  const section = (id, type) => `<section class="question-group" data-canonical-group-id="${id}" data-canonical-group-type="writing"><div class="canonical-${type}-response"></div></section>`
  const html = `<html><head><style>@page{margin: 21mm 24mm 24mm 24mm;}</style></head><body><header class="canonical-paper-opening"></header>${section('a', 'application')}${section('c', 'continuation')}</body></html>`
  const seen = []
  const inspect = (application, lh) => {
    const pageOfA = moves(application) ? 2 : 1
    return { clipped: [], figureGaps: [], orphanFigures: [], unitStartLines: {}, unitPages: { 0: { [pageOfA]: 500 }, 1: { 2: 500 } },
      boxRoom: { application: { page: 1, freeMm: freeMm - (application - box.application) }, continuation: { page: 2, freeMm: 0 } },
      applicationRoom: givenMm === null ? null : { givenMm, writableMm: application - givenMm },
      groups: [{ id: 'a', pages: [pageOfA], fragments: [{ page: 1, height: 500 }], applicationPresent: true, applicationPromptPages: [1], applicationAnswerPages: [1], applicationPromptPage: 1, applicationAnswerPage: 1 },
        { id: 'c', pages: [2], fragments: [{ page: 2, height: 500 }], continuationAnswerPages: [2], continuationMaterialPages: [2] }], lh }
  }
  const render = async text => {
    const application = Number(/canonical-application-response\{height:(\d+)mm/.exec(text)[1])
    const lh = Number(/data-pdf-block="0"\]\{--paper-seven-baseline:([0-9.]+)pt/.exec(text)[1])
    seen.push([application, lh])
    return { pageCount: 2, inspection: inspect(application, lh), pdfBytes: Buffer.from(String(application)) }
  }
  const { groups, ...first } = inspect(box.application, 16)
  const blocks = [{ from: 0, to: 0, span: 1, lh: 16, box: { application: box.application } }, { from: 1, to: 1, span: 1, lh: 16, box: { continuation: 57 } }]
  const out = await roomInBlocks({ html, edition: 'noListening8', units: splitUnits(html).units, blocks,
    result: { ...first, pageCount: 2, inspection: groups, figureScales: {} }, min: 14, startRule: { bodyLines: 3, optionLines: 1 }, areaPt: 700, floor: 27, render, log: [] })
  return { application: out.blocks[0].box.application, lh: out.blocks[0].lh, tight: Boolean(out.tight), seen }
}

test('答题框加高: a finished plan takes its blank, unless a group would change page', async () => {
  assert.equal((await fakeRoom({ freeMm: 20.5 })).application, 50)
  assert.equal((await fakeRoom({ freeMm: 20.5, moves: application => application > 41 })).application, 41)
  assert.deepEqual((await fakeRoom({ freeMm: 0.5 })).seen, [])
})

test('答题框加高: leading is given to the application box only when its blank does not bring 10mm', async () => {
  const enough = await fakeRoom({ freeMm: 12, givenMm: 28 })
  assert.deepEqual([enough.application, enough.lh, enough.seen.length], [42, 16, 1])
  // 3mm of blank is not enough: the room search asks for 38mm (28mm of given lines + 10).
  const short = await fakeRoom({ freeMm: 3, givenMm: 28 })
  assert.ok(short.seen.some(([application]) => application === 38))
  assert.ok(short.application >= 38)
})

// BUB-530 (漳州 2026-05): 89pt over at 14.75pt was one question that moved on
// whole; the added height must not rule the block out at 14pt unseen.
test('溢出记账: a block only its spill rules out may be rendered once at the smallest leading', () => {
  const flex14 = NO_LISTENING_TIERS.find(tier => tier.tier === 'flex14')
  const measured = model(2, { slope: 35 })
  measured.units[0].perLeadingPt = 50 // more than one page: the two only fit together
  const calibrated = structuredClone(measured)
  calibrated.units[1].fixedPt += 150
  const tier = { ...options(flex14), budget: 2, maxSpan: 2 }
  const block = { from: 0, to: 1, span: 2 }
  assert.equal(solveBlockPlan(calibrated, units(2), { ...tier, starts: new Set() }), null)
  const known = lastTryFor(measured, units(2), 14)
  const solve = () => solveBlockPlan(calibrated, units(2), { ...tier, lastTry: known.allows })
  assert.equal(solve(), null) // nothing spilled: the measured height decides
  known.spill({ ...block, lh: 14.75 })
  assert.deepEqual(solve().plan, [{ ...block, lh: 14, box: {} }])
  known.spill({ ...block, lh: 14 })
  assert.equal(solve(), null) // seen there now, so not again
  // A block too tall by its measured height stays out.
  const tall = lastTryFor({ ...measured, units: measured.units.map(unit => ({ ...unit, fixedPt: 140 })) }, units(2), 14)
  tall.spill({ ...block, lh: 14.75 })
  assert.equal(tall.allows(0, 1, 2, { application: 65, continuation: 57 }), false)
})

async function raise(plan, { failed, fits = () => true, spread = 3 }) {
  const seen = []
  const out = await raiseLeading({ plan, result: 'before', spread, max: 20, failedAt: block => failed[block.from] ?? null,
    attempt: async next => { const lh = next.map(block => block.lh); seen.push(lh); return fits(lh) ? 'after' : null } })
  return { lh: out.plan.map(block => block.lh), result: out.result, seen, same: out.plan === plan }
}

test('升回行距: a spilled block goes back up to one step under its spill, then the ones it held down', async () => {
  const plan = [{ from: 0, lh: 15 }, { from: 5, lh: 18 }, { from: 6, lh: 15 }, { from: 8, lh: 18 }]
  // 青岛 2026-02: spilled at 15.75, planned at 15; the spread stays 3pt all the way.
  const all = await raise(plan, { failed: { 0: 15.75 } })
  assert.deepEqual(all.lh, [15.5, 18.5, 15.5, 18.5])
  assert.ok(all.seen.every(lh => Math.max(...lh) - Math.min(...lh) <= 3))
  // Only 15.25 fits; the second tight block cannot follow, so the loose ones stay.
  const some = await raise(plan, { failed: { 0: 15.75 }, fits: lh => lh[0] <= 15.25 && lh[2] === 15 })
  assert.deepEqual([some.lh, some.result], [[15.25, 18, 15, 18], 'after'])
  // No spill, or nothing fits: the plan itself, untouched.
  assert.deepEqual([(await raise(plan, { failed: {} })).seen, (await raise(plan, { failed: { 0: 15.75 }, fits: () => false })).same], [[], true])
  // Strict tiers set every block by its own height: only the spilled one moves.
  assert.deepEqual((await raise(plan, { failed: { 0: 15.75 }, spread: null })).lh, [15.5, 18, 15, 18])
})

test('recovered: only the two known rules, never empty', () => {
  const plan = { planner: BLOCK_PLANNER_VERSION, edition: 'noListening8', tier: 'flex14', fontSizePt: 12, pageCount: 8, verifyRounds: 1,
    answerBoxHeightsMm: { application: 31, continuation: 57 }, recovered: ['spill', 'leading'],
    blocks: [{ fromGroupId: 'a', toGroupId: 'b', pages: 8, lineHeightPt: 14.5 }] }
  assert.doesNotThrow(() => validateBlockPlan(plan, 'noListening8'))
  for (const recovered of [[], ['page'], 'spill', true]) assert.throws(() => validateBlockPlan({ ...plan, recovered }, 'noListening8'))
})

test('有听力大字: a body planned again behind the listening pages does not count the paper title', () => {
  const html = '<body><header class="canonical-paper-opening" data-x><h1>卷名</h1><ol><li>注意</li></ol></header>\n<section class="question-group" data-canonical-group-id="a"><header>A</header></section></body>'
  const without = withoutOpeningTitle(html)
  assert.equal(without, html.replace('<h1>卷名</h1><ol><li>注意</li></ol>', ''))
  assert.deepEqual(splitUnits(without).units.map(unit => unit.id), ['a'])
})

test('有听力大字: the planner itself plans the body again without the paper title', async () => {
  const section = (id, type) => `<section class="question-group" data-canonical-group-id="${id}" data-canonical-group-type="${type}">x</section>`
  const paper = body => `<html><head><style>@page{margin: 21mm 24mm 24mm 24mm;}</style></head><body><header class="canonical-paper-opening"><h1>卷名</h1></header>${body}</body></html>`
  const bodyHtml = paper(section('a', 'reading'))
  const bodyRenders = []
  const render = async text => {
    if (!text.includes('data-canonical-group-type="listening"')) { bodyRenders.push(text); throw new Error('body measured') }
    return text.includes('data-pdf-block="1"') ? { inspection: { heights: { 0: 400, 1: 400 }, area: 952 } } : { inspection: 0 }
  }
  // 13 body pages pass the 12-page limit, so the body is planned again at once.
  await assert.rejects(planBlockStudentPdf(paper(section('l1', 'listening') + section('l2', 'listening') + section('a', 'reading')), { edition: 'listeningComfort', render, bodyHtml,
    noListeningPlan: { planner: 'block-student-pdf-v1', edition: 'noListening8', tier: 'strict', pageCount: 13, answerBoxHeightsMm: {}, blocks: [{ fromGroupId: 'a', toGroupId: 'a', pages: 13, lineHeightPt: 16 }] } }), /body measured/)
  assert.ok(bodyRenders.some(text => text.includes('class="canonical-paper-opening"')))
  assert.ok(!bodyRenders.some(text => text.includes('卷名')))
})

test('a one-line caption stays with its table or figure; running text and list items do not', () => {
  const body = text => `<p class="canonical-reading-body" data-x="1"><span>${text}</span></p>`
  const table = '<table class="canonical-reading-table" data-canonical-table-columns="2"><tbody></tbody></table>', figure = '<figure class="canonical-reading-figure"></figure>'
  const marked = html => (keepCaptionLines(html).match(/data-pdf-caption-line/g) ?? []).length
  assert.equal(marked(body('Barriers to using shared mobility') + figure), 1)
  assert.equal(marked(body('From Farm to Table') + figure), 1)
  assert.equal(marked(body('2: Primary Activities (2023-2025)') + table), 1)
  assert.equal(marked(body('Above') + body('General recommendations') + table), 1, 'only the last one')
  for (const html of [body('word '.repeat(30)) + table, body('• 30-day return policy') + table, body('Barriers') + body('Text goes on.'), body('Here is the result.') + table, table + body('Source: Pew Research Center') + figure, `${table}${body('After the table')}`]) assert.equal(keepCaptionLines(html), html)
})

test('a row that is one cell across the table is the title of the rows under it', () => {
  const table = (columns, span) => `<table class="canonical-reading-table" data-canonical-table-columns="${columns}"><tbody><tr id="a"><td colspan="${span}" rowspan="1">June</td></tr><tr id="b"><td colspan="1">Sun</td><td colspan="1">x</td></tr></tbody></table>`
  assert.equal(keepCaptionLines(table(2, 2)), table(2, 2).replace('<tr id="a">', '<tr data-pdf-group-row id="a">'))
  const note = table(2, 2).replace('June', 'Fig. 2 Subjects were asked which word fits best.')
  assert.equal(keepCaptionLines(note), note, 'a sentence across the table')
  assert.equal(keepCaptionLines(table(3, 2)), table(3, 2))
  assert.equal(keepCaptionLines(table(1, 1)), table(1, 1), 'a one-column table has no title rows')
})

// 漳州 2026-05 in small, through the real planner: A+B need three pages together
// (nine pages apart), fit there by height up to 14.5pt, and a question that
// cannot split moves on whole above 14.25pt. The spill leads to A–C in four
// pages, where only C's title reaches page 3's foot; C on its own page then
// leaves nothing but A+B at 14pt.
test('溢出记账: a paper that only a spill pushed off eight pages keeps eight, and its leading goes back up', async () => {
  const letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  const html = `<html><head><style>@page{margin: 21mm 24mm 24mm 24mm;}</style></head><body><header class="canonical-paper-opening"></header>${
    letters.map(id => `<section class="question-group" data-canonical-group-id="${id}" data-canonical-group-type="reading">x</section>`).join('')}</body></html>`
  const area = 714 * 96 / 72
  const height = (unit, lh) => (unit < 2 ? 50 + 68 * lh : 382 + 20 * lh) * 96 / 72
  const plans = []
  const render = async text => {
    const leading = [...text.matchAll(/data-pdf-block="(\d+)"\]\{--paper-seven-baseline:([0-9.]+)pt/g)].map(match => Number(match[2]))
    if (text.includes('display:flow-root')) return leading.length === 1 ? { inspection: 0 } : { inspection: { heights: Object.fromEntries(leading.map((lh, unit) => [unit, height(unit, lh)])), area } }
    const members = [...text.matchAll(/data-pdf-block="(\d+)" data-pdf-unit="(\d+)"/g)].map(match => [Number(match[1]), Number(match[2])])
    let page = 0
    const groups = []
    leading.forEach((lh, block) => {
      const on = members.filter(([at]) => at === block).map(([, unit]) => unit)
      const need = Math.max(1, Math.ceil(on.reduce((sum, unit) => sum + height(unit, lh), 0) / area)) + (on.includes(0) && on.includes(1) && lh > 14.25 ? 1 : 0)
      on.forEach((unit, n) => {
        const first = page + 1 + Math.floor(n * need / on.length)
        const pages = Array.from({ length: Math.max(1, page + need - first + 1) }, (_, i) => first + i)
        groups.push({ id: letters[unit], pages, fragments: pages.map(at => ({ page: at, height: 120 })) })
      })
      page += need
    })
    plans.push(leading)
    const unitPages = Object.fromEntries(groups.map(group => [letters.indexOf(group.id), Object.fromEntries(group.pages.map(at => [at, 500]))]))
    return { pageCount: page, pdfBytes: Buffer.from('x'), inspection: { groups, clipped: [], figureGaps: [], orphanFigures: [], unitPages,
      unitStartLines: Object.fromEntries(letters.map((_, unit) => [unit, { bodyLines: unit === 2 ? 0 : 9, optionLines: 0, figures: 0 }])), boxRoom: {}, applicationRoom: null } }
  }
  const { plan, basePlan } = await planBlockStudentPdf(html, { edition: 'noListening8', render })
  assert.deepEqual([plan.pageCount, plan.tier, plan.recovered], [8, 'flex14', ['spill', 'leading']])
  assert.deepEqual(plan.blocks[0], { fromGroupId: 'a', toGroupId: 'b', pages: 3, lineHeightPt: 14.25 })
  // 有听力大字 falls back to the plan before its leading was raised.
  assert.deepEqual([basePlan.blocks[0].lineHeightPt, basePlan.recovered], [14, ['spill']])
  assert.equal(plans.filter(leading => leading[0] === 14 && leading.length === 6).length, 1)
})
