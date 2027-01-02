#!/usr/bin/env node
/**
 * Cut ai-mode-filter-chips verification: structured chip filters for the
 * AI 取题台 (app/src/concierge/filters.ts).
 *
 * Covers plan.md C8's four required assertions:
 *   1. buildFilterOptions: four-dimension option values, fixed business
 *      order for groupType/sourceType, year descending, region by count
 *      descending, each with correct counts.
 *   2. applyConciergeFilters: single-dimension filter, multi-dimension AND,
 *      empty filters returns the full corpus unchanged.
 *   3. Filtering to an empty set returns `[]` — no throw, no silent
 *      fallback to the full corpus (chips are a hard condition, unlike the
 *      search pipeline's own fallback semantics).
 *   4. Composition with buildDefaultFeed: filtered groups feed into
 *      buildDefaultFeed and only matching papers appear, sort order
 *      unchanged (year DESC + paperName tiebreak, per defaultFeed.ts).
 */

import {
  buildFilterOptions,
  applyConciergeFilters,
  buildFacetedFilterOptions,
} from '../app/src/concierge/filters.ts'
import { buildDefaultFeed } from '../app/src/concierge/defaultFeed.ts'
import { paperHeadline } from '../app/src/concierge/paperHeadline.ts'
import { aggregatePaperResults } from '../app/src/concierge/aggregatePaperResults.ts'
import { sortHits } from '../app/src/concierge/resultsSort.ts'
import { rankByKeywords } from '../app/src/concierge/conciergeSearch.ts'
import { displayPaperRegion, isImportNote } from '../shared/paperRegion.mjs'
import { readFileSync } from 'node:fs'

let passed = 0
let failed = 0
function assert(name, condition, detail = '') {
  if (condition) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    console.error(`  ✗ ${name}${detail ? `: ${detail}` : ''}`)
  }
}

function makeGroup(overrides) {
  return {
    id: 'g-default',
    title: '默认题组',
    source: '样例',
    sourceType: 'real_exam',
    year: 2024,
    region: '全国',
    paperName: '样例卷',
    section: '阅读理解 B',
    passageTitle: '样例文章',
    summary: '摘要',
    groupType: 'reading',
    questionCount: 4,
    difficulty: 'medium',
    tags: [],
    topicLabels: [],
    hit: '',
    answerPreview: '',
    defaultScore: 2.5,
    ...overrides,
  }
}

// Fixture roughly matching the real distribution named in the task brief:
// 5 groupTypes, years 2020-2026, 9 regions, 2 sourceTypes.
const fixture = [
  makeGroup({ id: 'g1', groupType: 'reading', year: 2026, region: '浙江', sourceType: 'real_exam' }),
  makeGroup({ id: 'g2', groupType: 'reading', year: 2025, region: '浙江', sourceType: 'real_exam' }),
  makeGroup({ id: 'g3', groupType: 'seven_choices', year: 2025, region: '全国新课标Ⅰ', sourceType: 'real_exam' }),
  makeGroup({ id: 'g4', groupType: 'cloze', year: 2024, region: '全国新课标Ⅱ', sourceType: 'mock_exam' }),
  makeGroup({ id: 'g5', groupType: 'grammar_cloze', year: 2023, region: '重庆市巴蜀中学', sourceType: 'mock_exam' }),
  makeGroup({ id: 'g6', groupType: 'writing', year: 2022, region: '浙江宁波十校', sourceType: 'mock_exam' }),
  makeGroup({ id: 'g7', groupType: 'reading', year: 2021, region: '浙江金丽衢十二校', sourceType: 'real_exam' }),
  makeGroup({ id: 'g8', groupType: 'reading', year: 2020, region: '全国甲卷', sourceType: 'real_exam' }),
  makeGroup({ id: 'g9', groupType: 'reading', year: 2020, region: '浙江', sourceType: 'real_exam' }),
]

// ------------------------------------------------------------------ Test 1
console.log('\nTest 1: buildFilterOptions — four dimensions, order, counts')
{
  const options = buildFilterOptions(fixture)

  assert(
    'groupType fixed business order: reading/seven_choices/cloze/grammar_cloze/writing',
    options.groupType.map((o) => o.value).join(',') ===
      'reading,seven_choices,cloze,grammar_cloze,writing',
    options.groupType.map((o) => o.value).join(','),
  )
  const readingOpt = options.groupType.find((o) => o.value === 'reading')
  assert('reading count is 5 (g1,g2,g7,g8,g9)', readingOpt?.count === 5, JSON.stringify(readingOpt))
  assert(
    'groupType labels use domain groupTypeLabel (阅读理解, not raw value)',
    readingOpt?.label === '阅读理解',
    JSON.stringify(readingOpt),
  )

  assert(
    'year sorted descending',
    options.year.map((o) => o.value).join(',') === '2026,2025,2024,2023,2022,2021,2020',
    options.year.map((o) => o.value).join(','),
  )
  const year2020 = options.year.find((o) => o.value === '2020')
  assert('year 2020 count is 2', year2020?.count === 2, JSON.stringify(year2020))

  assert(
    'region sorted by count descending (浙江=3 first)',
    options.region[0].value === '浙江' && options.region[0].count === 3,
    JSON.stringify(options.region[0]),
  )
  assert('region has 7 distinct values in this fixture', options.region.length === 7, String(options.region.length))

  assert(
    'sourceType fixed order: real_exam then mock_exam',
    options.sourceType.map((o) => o.value).join(',') === 'real_exam,mock_exam',
    options.sourceType.map((o) => o.value).join(','),
  )
  const realExamOpt = options.sourceType.find((o) => o.value === 'real_exam')
  assert('real_exam count is 6 (g1,g2,g3,g7,g8,g9)', realExamOpt?.count === 6, JSON.stringify(realExamOpt))
  assert('sourceType label uses domain sourceTypeLabel (真题)', realExamOpt?.label === '真题', JSON.stringify(realExamOpt))
}

// ------------------------------------------------------------------ Test 2
console.log('\nTest 2: applyConciergeFilters — single-dimension, multi-dimension AND, empty filters')
{
  const emptyFiltered = applyConciergeFilters(fixture, {})
  assert('empty filters returns full corpus (same length)', emptyFiltered.length === fixture.length, String(emptyFiltered.length))
  assert('empty filters returns a new array (not the same reference)', emptyFiltered !== fixture, '')

  const byGroupType = applyConciergeFilters(fixture, { groupType: 'reading' })
  assert('single-dimension groupType filter narrows to 5 reading groups', byGroupType.length === 5, String(byGroupType.length))

  const byRegion = applyConciergeFilters(fixture, { region: '浙江' })
  assert('single-dimension region filter narrows to 3 groups', byRegion.length === 3, String(byRegion.length))

  const andFiltered = applyConciergeFilters(fixture, { groupType: 'reading', region: '浙江' })
  assert(
    'multi-dimension AND narrows to reading AND 浙江 (3 groups: g1,g2,g9)',
    andFiltered.length === 3 && andFiltered.every((g) => g.groupType === 'reading' && g.region === '浙江'),
    JSON.stringify(andFiltered.map((g) => g.id)),
  )

  const fourDimAnd = applyConciergeFilters(fixture, {
    groupType: 'reading',
    year: 2020,
    region: '浙江',
    sourceType: 'real_exam',
  })
  assert(
    'all four dimensions AND together narrows to exactly g9',
    fourDimAnd.length === 1 && fourDimAnd[0].id === 'g9',
    JSON.stringify(fourDimAnd.map((g) => g.id)),
  )
}

// ------------------------------------------------------------------ Test 3
console.log('\nTest 3: filtering to an empty set returns [] — no throw, no fallback to full corpus')
{
  const nothingMatches = applyConciergeFilters(fixture, { groupType: 'reading', year: 1999 })
  assert(
    'impossible AND combination returns an empty array',
    Array.isArray(nothingMatches) && nothingMatches.length === 0,
    JSON.stringify(nothingMatches),
  )
  assert('does not fall back to the full corpus', nothingMatches.length !== fixture.length, '')

  let threw = false
  try {
    applyConciergeFilters([], { groupType: 'reading' })
  } catch {
    threw = true
  }
  assert('filtering an empty corpus does not throw', !threw, '')
}

// ------------------------------------------------------------------ Test 4
console.log('\nTest 4: composition with buildDefaultFeed — filtered feed only contains matching papers, sort order unchanged')
{
  const filtered = applyConciergeFilters(fixture, { groupType: 'reading' })
  const feed = buildDefaultFeed(filtered)
  assert(
    'every feed row is built only from reading groups',
    feed.every((paper) => paper.groupTypes.every((gt) => gt === 'reading')),
    JSON.stringify(feed.map((p) => p.groupTypes)),
  )
  const years = feed.map((p) => p.year)
  const sortedDesc = [...years].sort((a, b) => (b ?? -Infinity) - (a ?? -Infinity))
  assert('feed remains sorted year DESC after filtering', years.join(',') === sortedDesc.join(','), years.join(','))

  const emptyFeed = buildDefaultFeed(applyConciergeFilters(fixture, { groupType: 'writing', region: '浙江' }))
  assert(
    'filtering to zero groups produces an empty feed (not an error, not the full feed)',
    Array.isArray(emptyFeed) && emptyFeed.length === 0,
    JSON.stringify(emptyFeed),
  )
}

// ------------------------------------------------------------------ Test 5
console.log('\nTest 5: buildFacetedFilterOptions — counts narrow by OTHER dimensions, option universe stays full-corpus')
{
  const full = buildFilterOptions(fixture)
  const faceted = buildFacetedFilterOptions(fixture, { groupType: 'reading' })

  // Option universe never shrinks or reorders under an active filter.
  for (const dim of ['groupType', 'year', 'region', 'sourceType']) {
    assert(
      `${dim} option universe identical to full corpus (values + order)`,
      faceted[dim].map((o) => o.value).join(',') === full[dim].map((o) => o.value).join(','),
      faceted[dim].map((o) => o.value).join(','),
    )
  }

  // year counts narrow to the reading-only distribution (g1,g2,g7,g8,g9).
  const yearCounts = Object.fromEntries(faceted.year.map((o) => [o.value, o.count]))
  assert(
    'year counts narrow under groupType=reading (2026:1, 2025:1, 2021:1, 2020:2)',
    yearCounts['2026'] === 1 && yearCounts['2025'] === 1 && yearCounts['2021'] === 1 && yearCounts['2020'] === 2,
    JSON.stringify(yearCounts),
  )
  assert(
    'years with no reading groups stay listed with count 0 (2024, 2023, 2022)',
    yearCounts['2024'] === 0 && yearCounts['2023'] === 0 && yearCounts['2022'] === 0,
    JSON.stringify(yearCounts),
  )

  // A dimension is never narrowed by its OWN selection: groupType counts
  // stay full-corpus (no other filter is active), so reading=5 AND the
  // unselected writing=1 remain comparable.
  const gtCounts = Object.fromEntries(faceted.groupType.map((o) => [o.value, o.count]))
  assert(
    'own dimension keeps full counts under only its own filter (reading:5, writing:1)',
    gtCounts['reading'] === 5 && gtCounts['writing'] === 1,
    JSON.stringify(gtCounts),
  )

  // sourceType narrows: all 5 reading groups are real_exam; mock_exam drops
  // to 0 but is still present.
  const stCounts = Object.fromEntries(faceted.sourceType.map((o) => [o.value, o.count]))
  assert(
    'sourceType narrows to real_exam:5, mock_exam kept at 0',
    stCounts['real_exam'] === 5 && stCounts['mock_exam'] === 0,
    JSON.stringify(stCounts),
  )

  // Two active dimensions: each dimension uses the OTHER active filters.
  const twoDim = buildFacetedFilterOptions(fixture, { groupType: 'reading', region: '浙江' })
  const twoDimYear = Object.fromEntries(twoDim.year.map((o) => [o.value, o.count]))
  assert(
    'year counts under reading∧浙江 (g1,g2,g9 → 2026:1, 2025:1, 2020:1)',
    twoDimYear['2026'] === 1 && twoDimYear['2025'] === 1 && twoDimYear['2020'] === 1 && twoDimYear['2024'] === 0,
    JSON.stringify(twoDimYear),
  )
  const twoDimGt = Object.fromEntries(twoDim.groupType.map((o) => [o.value, o.count]))
  assert(
    'groupType counts under reading∧浙江 use only region (浙江 has 3 reading, 0 others)',
    twoDimGt['reading'] === 3 && twoDimGt['writing'] === 0,
    JSON.stringify(twoDimGt),
  )

  // No active filters → identical counts to buildFilterOptions.
  const noFilters = buildFacetedFilterOptions(fixture, {})
  assert(
    'empty filters produce identical options to buildFilterOptions',
    JSON.stringify(noFilters) === JSON.stringify(full),
    '',
  )
}

// Region import notes (P0, eqbank.cc): review-published papers stored
// provenance.source as sources.region, so the home card, 推荐理由, filter chips
// and paper rows printed 「Owner 提供…；…source-selection.json」. Shapes below
// are taken from the live import-review list.
console.log('\n-- region: import notes never display --')
{
  const notes = [
    'Owner提供：导题真题；主选精校版题卷8页，详见 eqb-scratch-archive/gaokao-reimport/x/source-selection.json；不宣称原卷无听力',
    'Owner 本地真题素材；重导批次 BUB-184；缺写作范文留空',
    '重庆巴蜀中学命审；owner provided PDF question and authoritative answer sources',
    '山东模拟题/含词汇整理：26年5月淄博二模',
    '重庆巴蜀中学2026届高三2025年11月月考',
    '2025年9月嘉兴基测英语',
    '26届雅礼（一）',
    'unknown',
    '   ',
    // Tool labels, not places.
    'AI 导题',
    'AI 导入',
  ]
  // Real regions, including brackets, slashes, 、, digits and long school names.
  const regions = ['浙江', '全国甲卷', '全国新课标Ⅰ', '新课标 I', '全国 I', '九省联考', '深圳', '广东', '北京', '全国', '校本',
    '重庆市巴蜀中学', '浙江金丽衢十二校', '浙江宁波十校', '未标地区',
    'Z20名校联盟', '新课标I卷(山东)', '全国卷（新课标Ⅰ）', '江苏南京、盐城', '北京/天津', '湖北省武汉市华中师大一附中',
    '浙江11校联考', '新课标Ⅰ/Ⅱ']
  assert('every import-note shape reads as no region', notes.every((v) => displayPaperRegion(v) === ''),
    JSON.stringify(notes.filter((v) => displayPaperRegion(v) !== '')))
  const liveNotes = JSON.parse(readFileSync(new URL('../test-fixtures/paper-region/import-note-regions.json', import.meta.url), 'utf8')).values
  assert(`all ${liveNotes.length} live import-note regions read as no region`,
    liveNotes.length >= 300 && liveNotes.every((v) => displayPaperRegion(v) === ''),
    JSON.stringify(liveNotes.filter((v) => displayPaperRegion(v) !== '').slice(0, 5)))
  assert('real regions survive unchanged', regions.every((v) => displayPaperRegion(v) === v),
    JSON.stringify(regions.filter((v) => displayPaperRegion(v) !== v)))
  assert('non-strings read as no region', [null, undefined, 3, {}].every((v) => displayPaperRegion(v) === ''))
  // Paper-asset paper.source gets the same note; only short source labels stay.
  assert('import notes are flagged as notes', notes.slice(0, 4).every(isImportNote),
    JSON.stringify(notes.slice(0, 4).filter((v) => !isImportNote(v))))
  assert('short source labels are not notes', ['AI 导题', '2024 九省联考 / 高考综合改革适应性测试'].every((v) => !isImportNote(v)))

  const note = notes[0]
  assert('paperHeadline drops a note region without leftover spaces',
    paperHeadline('2026年1月浙江卷', note, 2026) === '1月浙江卷', paperHeadline('2026年1月浙江卷', note, 2026))
  assert('paperHeadline still prefixes a real region', paperHeadline('3月高三一模', '深圳', 2026) === '深圳 3月高三一模')

  const noteGroups = [
    makeGroup({ id: 'n1', region: note, paperName: '2026年1月浙江卷', year: 2026, source: '2026 2026年1月浙江卷', section: '阅读理解 C' }),
    makeGroup({ id: 'n2', region: note, paperName: '2026年1月浙江卷', year: 2026, source: '2026 2026年1月浙江卷', section: '阅读理解 D' }),
    makeGroup({ id: 'z1', region: '全国甲卷', paperName: '2024全国甲卷', year: 2024, source: '2024 全国甲卷' }),
  ]
  const opts = buildFilterOptions(noteGroups)
  assert('a note region is not offered as a 地区 chip', JSON.stringify(opts.region.map((o) => o.value)) === '["全国甲卷"]',
    JSON.stringify(opts.region))

  const rows = aggregatePaperResults(noteGroups.slice(0, 2).map((group) => ({ group, reason: 'x' })))
  assert('two passages of a paper with no usable region stay one paper row (not 其他来源)',
    rows.length === 1 && !rows[0].isFallback && rows[0].region === '' && rows[0].groups.length === 2,
    JSON.stringify(rows.map((r) => [r.key, r.isFallback, r.region])))
  // Bucketing without a canonical paper id: a genuinely empty region and a
  // hidden-note region both key on paper name + year (their own rows), while
  // the explicit unknown 「未标地区」 still goes to 其他来源.
  const bucketGroups = [
    makeGroup({ id: 'e1', region: '', paperName: '空地区卷', year: 2025, source: '2025 空地区卷' }),
    makeGroup({ id: 'e2', region: '', paperName: '空地区卷', year: 2025, source: '2025 空地区卷' }),
    makeGroup({ id: 'h1', region: notes[1], paperName: '备注地区卷', year: 2025, source: '2025 备注地区卷' }),
    makeGroup({ id: 'u1', region: '未标地区', paperName: '未标卷', year: 2025, source: '2025 未标卷' }),
  ]
  const bucketRows = aggregatePaperResults(bucketGroups.map((group) => ({ group, reason: 'x' })))
  const rowOf = (id) => bucketRows.find((r) => r.groups.some((g) => g.group.id === id))
  assert('a genuinely empty region gets its own paper row, both passages together',
    !rowOf('e1').isFallback && rowOf('e1') === rowOf('e2') && rowOf('e1').paperName === '空地区卷' && rowOf('e1').region === '',
    JSON.stringify(bucketRows.map((r) => [r.key, r.groups.length])))
  assert('a hidden-note region gets its own paper row with no region shown',
    !rowOf('h1').isFallback && rowOf('h1') !== rowOf('e1') && rowOf('h1').region === '' && !rowOf('h1').key.includes('Owner'),
    JSON.stringify(rowOf('h1')?.key))
  assert('「未标地区」 still goes to 其他来源', rowOf('u1').isFallback && rowOf('u1').paperName === '其他来源')

  const zjHits = rankByKeywords(noteGroups, '浙江 阅读', 12)
  assert('a region query matches a no-region paper by its name, not by an empty string',
    zjHits.some((h) => h.group.id === 'n1') && !zjHits.some((h) => h.group.id === 'z1'),
    JSON.stringify(zjHits.map((h) => h.group.id)))
  const jiaHits = rankByKeywords(noteGroups, '全国甲卷', 12)
  assert('an empty region does not match every region query',
    !jiaHits.some((h) => h.group.id === 'n1'), JSON.stringify(jiaHits.map((h) => h.group.id)))
  const reasons = rankByKeywords(noteGroups, '2026 阅读', 12).map((h) => h.reason)
  assert('推荐理由 never carries the note, a dangling 「·」 or doubled spaces',
    reasons.length > 0 && reasons.every((r) => !/Owner|；|BUB-|\.json/.test(r) && !/(^|\s)·(\s*$|\s*·)/.test(r) && !/ {2}/.test(r)),
    JSON.stringify(reasons))
}

{
  // 词汇难度（獭獭词典第二档）：档位不在卡片上，另传 groupId → 档位的表；没有表时这一维没有选项、也不筛。
  const vg = [makeGroup({ id: 'v1' }), makeGroup({ id: 'v2' }), makeGroup({ id: 'v3', groupType: 'cloze' }), makeGroup({ id: 'v4' })]
  const bands = new Map([['v1', 'easy'], ['v2', 'hard'], ['v3', 'hard']])
  const options = buildFilterOptions(vg, bands).vocabBand
  assert('vocabBand options in 易/中/难 order, counts from the band map, unbanded groups not counted',
    JSON.stringify(options.map((o) => [o.value, o.label, o.count])) === JSON.stringify([['easy', '易', 1], ['hard', '难', 2]]),
    JSON.stringify(options))
  assert('no band map → no vocabBand options (the row does not show)', buildFilterOptions(vg).vocabBand.length === 0)
  assert('vocabBand filter keeps only that band',
    applyConciergeFilters(vg, { vocabBand: 'hard' }, bands).map((g) => g.id).join() === 'v2,v3')
  assert('vocabBand ANDs with other dimensions',
    applyConciergeFilters(vg, { vocabBand: 'hard', groupType: 'reading' }, bands).map((g) => g.id).join() === 'v2')
  assert('without band data a vocabBand filter does not empty the results',
    applyConciergeFilters(vg, { vocabBand: 'hard' }, null).length === vg.length)
  const faceted = buildFacetedFilterOptions(vg, { groupType: 'reading' }, vg, bands).vocabBand
  assert('vocabBand counts narrow by the other active dimensions',
    JSON.stringify(faceted.map((o) => [o.value, o.count])) === JSON.stringify([['easy', 1], ['hard', 1]]), JSON.stringify(faceted))
}

{
  // 「不看用过的」（BUB-807）：按题组判断，整卷下载过的卷整卷算用过；一套卷全用过才整行消失。
  const ug = [
    makeGroup({ id: 'a1', canonicalPaperId: 'paper-a', paperName: '甲卷' }), makeGroup({ id: 'a2', canonicalPaperId: 'paper-a', paperName: '甲卷', groupType: 'cloze' }),
    makeGroup({ id: 'b1', canonicalPaperId: 'paper-b', paperName: '乙卷' }), makeGroup({ id: 'b2', canonicalPaperId: 'paper-b', paperName: '乙卷' }),
  ]
  const ids = (groups) => groups.map((g) => g.id).join()
  const used = { groupIds: new Set(['a1']), paperIds: new Set(['paper-b']) }
  const left = applyConciergeFilters(ug, { unused: true }, null, used)
  assert('unused drops exported groups and every group of a downloaded paper', ids(left) === 'a2', ids(left))
  const rows = buildDefaultFeed(left)
  assert('a partly used paper keeps its row with the unused groups, a fully used one loses it',
    rows.length === 1 && rows[0].paperName === '甲卷' && rows[0].hitCount === 1)
  assert('unused ANDs with other dimensions', applyConciergeFilters(ug, { unused: true, groupType: 'reading' }, null, used).length === 0)
  assert('used groups stay without the filter, and an unknown record never empties the list',
    applyConciergeFilters(ug, {}, null, used).length === 4 && applyConciergeFilters(ug, { unused: true }, null, null).length === 4)
  assert('chip counts leave used groups out when the filter is on',
    buildFacetedFilterOptions(ug, { unused: true }, ug, null, used).groupType.map((o) => `${o.value}:${o.count}`).join() === 'reading:0,cloze:1')

  // 搜索结果「按最新」：考试年月从新到旧，同月保持相关度先后，没年份的最后；默认不动。
  const hits = [
    makeGroup({ id: 'old', year: 2023, month: 6 }), makeGroup({ id: 'no-month', year: 2026, month: null }), makeGroup({ id: 'no-year', year: Number.NaN }),
    makeGroup({ id: 'new-1', year: 2026, month: 3, importedAt: '2020-01-01' }), makeGroup({ id: 'new-2', year: 2026, month: 3, importedAt: '2026-12-01' }),
  ].map((group) => ({ group, reason: '' }))
  assert('newest sorts by exam month and keeps relevance order inside a month',
    sortHits(hits, 'newest').map((h) => h.group.id).join() === 'new-1,new-2,no-month,old,no-year', sortHits(hits, 'newest').map((h) => h.group.id).join())
  assert('relevance leaves the order alone', sortHits(hits, 'relevance') === hits)
}

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`)
process.exit(failed > 0 ? 1 : 0)
