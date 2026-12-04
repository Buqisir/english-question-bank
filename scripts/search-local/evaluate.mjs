import MiniSearch from 'minisearch'
import { createDocumentSearch, SEARCH_FIELD_WEIGHTS } from '../../shared/search/documentSearch.mjs'
import { tokenizeDocument } from '../../shared/search/query.mjs'
import { makeCorpus } from '../../test-fixtures/search-local/corpus.mjs'

export function createMiniSearch(documents) {
  const index = new MiniSearch({
    fields: Object.keys(SEARCH_FIELD_WEIGHTS),
    tokenize: tokenizeDocument,
    processTerm: (term) => term,
  })
  index.addAll(documents)
  return {
    score(terms, accepts) {
      return index.search(terms.join(' '), {
        tokenize: (query) => query.split(' '),
        combineWith: 'AND', prefix: false, fuzzy: false,
        boost: SEARCH_FIELD_WEIGHTS, filter: (hit) => accepts(hit.id),
      }).map(({ id, score }) => ({ id, score }))
    },
    serialize: () => JSON.stringify(index),
  }
}

function dcg(grades) {
  return grades.reduce((gain, grade, index) => gain + (2 ** grade - 1) / Math.log2(index + 2), 0)
}

export function rankMetrics(exact, relevance) {
  const grades = exact.slice(0, 10).map(({ id }) => relevance[id] ?? 0)
  const ideal = Object.values(relevance).sort((a, b) => b - a).slice(0, 10)
  const idealGain = dcg(ideal)
  const rank = grades.findIndex((grade) => grade > 0)
  return { ndcg: idealGain ? dcg(grades) / idealGain : null, reciprocal: rank < 0 ? 0 : 1 / (rank + 1) }
}

export function evaluateQuality(golden, results) {
  let parseMatches = 0
  let ndcg = 0
  let reciprocal = 0
  let judged = 0
  let correctEmpty = 0
  let exactEmptyQueries = 0
  let correctSimilar = 0
  const differences = []
  for (const [index, row] of golden.entries()) {
    const result = results[index]
    const parsed = [
      result.conditions.map(({ kind, value }) => [kind, value]),
      result.residualParts.map(({ text }) => text),
      result.notices.filter(({ code }) => code === 'unsupported-difficulty').map(({ code }) => code),
    ]
    const expected = [row.expectedConditions, row.expectedResidual, row.expectedParseNotices]
    const spans = [...result.conditions, ...result.residualParts, ...result.notices.filter(({ span }) => span)]
      .map(({ raw, span }) => ({ raw, span }))
    const spansCorrect = spans.every(({ raw, span: [start, end] }) => Number.isInteger(start)
      && Number.isInteger(end) && 0 <= start && start < end && end <= row.query.length
      && row.query.slice(start, end) === raw)
    const parseCorrect = spansCorrect && JSON.stringify(parsed) === JSON.stringify(expected)
    if (parseCorrect) parseMatches++
    const { ndcg: queryNdcg, reciprocal: queryReciprocal } = rankMetrics(result.exact, row.relevance)
    if (queryNdcg !== null) {
      ndcg += queryNdcg
      reciprocal += queryReciprocal
      judged++
    }
    const attempts = result.similar.map(({ relaxed, hits }) => ({ relaxed, ids: hits.map(({ id }) => id) }))
    let similarMismatch
    if (row.exactEmpty) {
      exactEmptyQueries++
      if (!result.exact.length) correctEmpty++
      const expectedSimilar = new Set(row.expectedSimilarIds)
      const actualSimilar = new Set(result.similar.flatMap(({ hits }) => hits.map(({ id }) => id)))
      const missing = [...expectedSimilar].filter((id) => !actualSimilar.has(id))
      const extra = [...actualSimilar].filter((id) => !expectedSimilar.has(id))
      if (!result.exact.length && !missing.length && !extra.length) correctSimilar++
      else similarMismatch = { missing, extra, attempts }
    }
    if (!parseCorrect || (queryNdcg !== null && queryNdcg < 1) || row.exactEmpty !== !result.exact.length || similarMismatch) {
      differences.push({ id: row.id, query: row.query, ...(parseCorrect ? {} : { parsed, spans, spansCorrect }), queryNdcg,
        exact: result.exact.map(({ id }) => id), ...(similarMismatch ? { similarMismatch } : {}) })
    }
  }
  return {
    parseExactMatch: parseMatches / golden.length, parseMatches, queries: golden.length,
    ndcgAt10: judged ? ndcg / judged : null,
    mrrAt10: judged ? reciprocal / judged : null,
    judged, correctEmpty, exactEmptyQueries, correctSimilar, differences,
  }
}

function timingSummary(samples) {
  const sorted = [...samples].sort((a, b) => a.ms - b.ms)
  const percentile = (value) => sorted[Math.min(sorted.length - 1, Math.ceil(value * sorted.length) - 1)].ms
  return { count: sorted.length, medianMs: percentile(0.5), p95Ms: percentile(0.95), worst: sorted.at(-1) }
}

export const STRESS_QUERIES = Object.freeze([
  { id: 'stress-empty', query: '' },
  { id: 'stress-common', query: 'workshop record' },
  { id: 'stress-chinese', query: '合成作坊' },
  { id: 'stress-relax', query: '2025 新课标Ⅰ 环保 阅读C workshop record 火星' },
])

export async function benchmark(golden, { rounds = 3, groupCount, engineName, coldProbe } = {}) {
  const reports = []
  const workload = coldProbe ? STRESS_QUERIES.filter(({ id }) => id === coldProbe) : [...golden, ...STRESS_QUERIES]
  if (!workload.length) throw new Error(`Unknown cold pressure query: ${coldProbe}`)
  const bytes = async (value) => {
    const blob = new Blob([value])
    const compressed = new Response(blob.stream().pipeThrough(new CompressionStream('gzip')))
    return { utf8: blob.size, gzip: (await compressed.arrayBuffer()).byteLength }
  }
  for (const size of groupCount ? [groupCount] : [100, 300, 1000]) {
    const corpus = makeCorpus(size)
    const corpusBytes = await bytes(JSON.stringify(corpus))
    const wordLengths = corpus.map(({ body }) => body ? body.split(/\s+/u).length : 0).sort((a, b) => a - b)
    for (const [name, build] of [['posting-index', undefined], ['MiniSearch 7.2.0', createMiniSearch]]) {
      if (engineName && name !== engineName) continue
      const started = performance.now()
      const search = createDocumentSearch(corpus, build)
      const buildMs = performance.now() - started
      const samples = []
      const results = []
      for (let round = 1; round <= rounds; round++) {
        for (const [index, row] of workload.entries()) {
          const start = performance.now()
          const result = search.search(row.query)
          samples.push({ id: row.id, query: row.query, round, ms: performance.now() - start })
          if (round === 1 && index < golden.length) results.push(result)
        }
      }
      reports.push({
        size, engine: name, corpusBytes, buildMs,
        indexBytes: await bytes(search.serialize()),
        corpusBodyWords: { min: wordLengths[0], median: wordLengths[Math.floor(wordLengths.length / 2)], max: wordLengths.at(-1) },
        firstQuery: samples[0], hotQueries: samples.length > 1 ? timingSummary(samples.slice(1)) : null, allQueries: timingSummary(samples),
        quality: coldProbe ? null : evaluateQuality(golden, results),
      })
    }
  }
  return reports
}
