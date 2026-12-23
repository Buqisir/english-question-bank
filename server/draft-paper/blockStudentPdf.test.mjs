// BUB-524: pure parts of the block planner (no Chromium). The real-paper
// acceptance runs (15 papers) live in the ticket; these pin the rules.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BLOCK_PLANNER_VERSION, NO_LISTENING_TIERS, applicationHeightNeeded, blankInBox, blockHeight, findSpill, lowestLeading, makeApplicationRoom, searchSmallPrint, solveBlockPlan, splitUnits, validateBlockPlan, writingLayouts, tierForLeading,
} from './blockStudentPdf.mjs'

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
async function searchSmall({ pagesAt, broken = () => false, overflow = () => false, ownPage = null, start = 15 }) {
  const seen = []
  const pick = await searchSmallPrint({ boxes: smallBoxes, floor: { application: 24, continuation: 24 }, estimate: () => start, ownPage,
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
