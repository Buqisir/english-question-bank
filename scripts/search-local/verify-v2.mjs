import { execFileSync } from 'node:child_process'
import { createMiniSearch, rankMetrics } from './evaluate.mjs'
import { projectConditionValues, sourceSpansMatch } from './parseEvidence.mjs'
const older = process.argv.includes('--frozen')
const mini = process.argv.includes('--minisearch')
const frozen = '2c5ad33de7be9f92292eca3cff86556824a504ce'
const dataURL = (value) => 'data:text/javascript;base64,' + Buffer.from(value).toString('base64')
const gitText = (file) => execFileSync('git', ['show', `${frozen}:${file}`], { encoding: 'utf8' })
const topicsURL = new URL('../../shared/topics/topicTaxonomy.mjs', import.meta.url)
const labelURL = new URL('../../shared/search/teachingFacetLabels.mjs', import.meta.url)
const oldQuery = older ? dataURL(gitText('shared/search/query.mjs')
  .replace("'../topics/topicTaxonomy.mjs'", JSON.stringify(topicsURL))
  .replace("'./teachingFacetLabels.mjs'", JSON.stringify(labelURL))) : null
const oldSearch = older ? dataURL(gitText('shared/search/documentSearch.mjs')
  .replace("'../topics/topicTaxonomy.mjs'", JSON.stringify(topicsURL))
  .replace("'./query.mjs'", JSON.stringify(oldQuery))) : null
const { createDocumentSearch } = await import(oldSearch ?? '../../shared/search/documentSearch.mjs')

const rootRef = 'dd92cb6e0:docs/cuts/search-local/golden/'
const read = (file) => JSON.parse(execFileSync('git', ['show', rootRef + file], { encoding: 'utf8' }))
const rows = read('golden-queries-v2.json').rows
const inventory = read('inventory-full.json')
const facets = read('tools/facets.json')
const genre = { 应用: 'practical', 新闻: 'news', 议论: 'argumentative', 记叙: 'narrative', 说明: 'exposition' }
const application = {
  'writing.application': 'writing.practical',
  'listening.long-form': 'listening.long', 'listening.short-dialogue': 'listening.short',
}
const documents = inventory.map((group) => {
  const counts = {}
  for (const question of facets[group.id] ?? []) for (const facet of new Set(question)) counts[facet] = (counts[facet] ?? 0) + 1
  const slot = application[group.title] ?? group.title
  return {
    id: group.id, paperId: group.paperId, paperName: group.paperName, year: group.year, month: group.month,
    type: slot.split('.')[0], slot, genre: genre[group.genre], wordCount: group.wordCount,
    questionCount: group.questionCountCard, sourceType: group.sourceType, topics: group.topics,
    summary: group.summary, body: typeof group.materialText === 'string' ? group.materialText : '',
    questions: [group.stems], facetCounts: counts,
    teachingLabels: group.writing ? Object.values(group.writing).flat() : [],
    listening: group.listening ?? [],
  }
})
const paper = {
  '新课标Ⅰ': 'national-i', '新课标Ⅱ': 'national-ii', '全国乙卷': 'national-b',
  浙江: 'zhejiang', 北京卷: 'beijing', 八省联考: 'eight-provinces', 九省联考: 'nine-provinces',
}
const noticeCodes = {
  '2024 年库里没有': 'missing-years',
  '旧全国Ⅰ卷库里没有': 'legacy-national-i-unavailable',
  '库里的 2025 浙江卷是 1 月卷；6 月浙江考生用的是新课标Ⅰ卷': 'zhejiang-2025-january',
  '独白暂不能单独筛': 'monologue-unavailable',
  '暂不支持按难度找': 'unsupported-difficulty',
}
const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const topic = (value) => value.split('-').at(-1)
function expectedChips(chips) {
  const expected = {}
  for (const [kind, value] of Object.entries(chips)) {
    if (kind === 'paper') expected.paperFamily = paper[value]
    else if (kind === 'genre') expected.genre = genre[value]
    else if (kind === 'type' && value.includes('.')) expected.slot = application[value] ?? value
    else if (kind === 'type') expected.type = value === '短文改错' ? 'short-error-correction' : value
    else if (kind === 'slot') expected.slot = [value].flat().map((letter) => `reading.${letter.toLowerCase()}`)
    else if (kind === 'wordCount') {
      if (chips.near === undefined) expected.wordCountRange = [value.min ?? null, value.max ?? null]
      else expected.wordCount = chips.near
    } else if (kind === 'yearRange') expected.yearRange = [value.min ?? null, value.max ?? null]
    else if (kind === 'sort' && value.by === 'wordCount') expected.sort = value.by
    else if (!['near', 'sort', 'difficulty'].includes(kind)) expected[kind] = value
  }
  return sorted(expected)
}

const search = createDocumentSearch(documents, mini ? createMiniSearch : undefined)
const reports = rows.map((row) => {
  const result = search.search(row.query, { limit: documents.length })
  const parsed = sorted(projectConditionValues(result.conditions, (value, kind) => {
    if (kind === 'topic') return topic(value)
    if (kind === 'slot' && [value].flat().every((slot) => slot.startsWith('reading.'))) return [value].flat()
    return value
  }))
  const expected = expectedChips(row.expectedChips)
  const residue = result.residualParts.map(({ text }) => text).join('')
  const expectedResidue = (row.expectedLeftover ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
  const notice = !row.expectedNotice || result.notices.some(({ code, years }) =>
    code === noticeCodes[row.expectedNotice]
    && (code !== 'missing-years' || same(years, (row.expectedNotice.match(/\d{4}/gu) ?? []).map(Number))))
  const span = sourceSpansMatch(row.query, result)
  const ids = result.exact.map(({ id }) => id)
  const expectedOrder = row.expectedTop
  const exactOrder = same(ids.slice(0, expectedOrder.length), expectedOrder) && (expectedOrder.length > 0 || ids.length === 0)
  const tierExpected = row.relevanceTiers ?? row.readings?.find(({ preferred }) => preferred)?.relevanceTiers
  const relevant = row.relevantIds ?? row.readings?.find(({ preferred }) => preferred)?.relevantIds ?? expectedOrder
  const grades = Object.fromEntries(relevant.map((id) => [id, 1]))
  for (const [index, tier] of (tierExpected ?? []).entries()) {
    for (const id of tier) grades[id] = tierExpected.length - index
  }
  const scores = rankMetrics(result.exact, grades)
  const tiers = new Map(result.exact.map(({ id, tier }) => [id, tier]))
  const tierMatch = tierExpected ? tierExpected.every((tier, index) => {
    const actual = tiers.get(tier[0])
    return actual !== undefined && tier.every((id) => tiers.get(id) === actual)
      && (!index || tiers.get(tierExpected[index - 1][0]) > actual)
  }) : null
  const relaxExpectations = Object.entries(row).filter(([key]) => key.startsWith('relaxDrop_'))
  const relaxChecks = relaxExpectations.map(([key, value]) => {
    const chip = key.slice('relaxDrop_'.length)
    const kind = chip === 'paper' ? 'paperFamily' : chip
    const actual = result.similar.find(({ relaxed }) => relaxed.condition?.kind === kind)?.hits.map(({ id }) => id) ?? []
    return { kind, expectedCount: value.count, actualCount: actual.length, topMatches: same(actual.slice(0, value.top.length), value.top) }
  })
  return {
    id: row.id, query: row.query, tierMatch, scores, relaxChecks, parsed: result.conditions.length === Object.keys(expected).length && same(parsed, expected), residue: residue === expectedResidue, notice, span, exactOrder,
    expectedChips: expected, actualChips: parsed, actualConditions: result.conditions, expectedResidue, residueText: residue,
    expectedNotice: row.expectedNotice, actualNotice: result.notices.map(({ code }) => code),
    expectedTop: expectedOrder, actualTop: ids,
    tierExpected,
    tierActual: result.exact.map(({ id, tier }) => [id, tier]),
    similar: result.similar.map(({ relaxed, hits }) => ({ relaxed, ids: hits.map(({ id }) => id) })),
  }
})
const metrics = Object.fromEntries(['parsed', 'residue', 'notice', 'span', 'exactOrder'].map((key) =>
  [key, reports.filter((report) => report[key]).length]))
metrics.tierMatch = reports.filter(({ tierMatch }) => tierMatch === true).length
metrics.relaxAttemptMatches = reports.flatMap(({ relaxChecks }) => relaxChecks).filter(({ expectedCount, actualCount, topMatches }) => expectedCount === actualCount && topMatches).length
metrics.relaxAttemptCases = reports.flatMap(({ relaxChecks }) => relaxChecks).length
metrics.tierCases = reports.filter(({ tierMatch }) => tierMatch !== null).length
const judged = reports.filter(({ scores }) => scores.ndcg !== null)
metrics.judged = judged.length
metrics.ndcgAt10 = judged.reduce((sum, { scores }) => sum + scores.ndcg, 0) / judged.length
metrics.mrrAt10 = judged.reduce((sum, { scores }) => sum + scores.reciprocal, 0) / judged.length
console.log(JSON.stringify({ metrics, rows: reports }, null, 2))
if (!older && (['parsed', 'residue', 'notice', 'span', 'exactOrder'].some((key) => metrics[key] !== rows.length)
  || metrics.tierMatch !== metrics.tierCases || metrics.relaxAttemptMatches !== metrics.relaxAttemptCases)) process.exitCode = 1
