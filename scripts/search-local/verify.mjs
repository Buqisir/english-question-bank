import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createDocumentSearch } from '../../shared/search/documentSearch.mjs'
import { inferPaperFamily, normalizeQuery, parseSearchQuery } from '../../shared/search/query.mjs'
import { authoredDocuments, makeCorpus } from '../../test-fixtures/search-local/corpus.mjs'

const draft = JSON.parse(readFileSync(new URL('../../test-fixtures/search-local/golden-draft.json', import.meta.url), 'utf8'))
const { queries } = draft
const rowIds = new Set(queries.map(({ id }) => id))
const corpusIds = new Set(authoredDocuments.map(({ id }) => id))
assert(queries.length >= 60 && queries.length <= 100)
assert.equal(rowIds.size, queries.length)
for (const row of queries) {
  assert.equal(row.exactEmpty, Object.keys(row.relevance).length === 0)
  for (const [id, grade] of Object.entries(row.relevance)) {
    assert(corpusIds.has(id), `${row.id}: unknown ${id}`)
    assert([1, 2, 3].includes(grade))
  }
  for (const id of row.expectedSimilarIds) assert(corpusIds.has(id))
}
console.log(`PASS ${queries.length} unique draft judgments refer to authored fixture groups`)

for (const size of [100, 300, 1000]) {
  const corpus = makeCorpus(size)
  assert.equal(corpus.length, size)
  assert.equal(new Set(corpus.map(({ id }) => id)).size, size)
  const bodies = corpus.filter(({ id }) => id.startsWith('synthetic')).map(({ body }) => body.replace(/^Workshop record \d+\. /u, ''))
  assert.equal(new Set(bodies).size, bodies.length)
}
assert.deepEqual(makeCorpus(1000).slice(0, 300), makeCorpus(300))
console.log('PASS 100/300/1000 nested fixed corpora with nonduplicate synthetic bodies')

const raw = '🌍 ２０２５  新课标Ⅰ 阅读 Ｃ  Cafe\u0301 ﬃ'
const { text, spans } = normalizeQuery(raw)
assert.equal(text, '🌍 2025 新课标i 阅读 c café ffi')
assert.equal(spans.length, text.length)
assert.deepEqual(spans.slice(-3), Array.from({ length: 3 }, () => [raw.length - 1, raw.length]))
const parsed = parseSearchQuery(raw)
assert.deepEqual(parsed.conditions.map(({ kind, value, raw }) => [kind, value, raw]), [
  ['year', 2025, '２０２５'], ['paperFamily', 'national-i', '新课标Ⅰ'],
  ['type', 'reading', '阅读'], ['slot', 'reading.c', 'Ｃ'],
])
for (const query of queries.map(({ query }) => query).concat(raw)) {
  const result = parseSearchQuery(query, { latestYear: 2026 })
  for (const item of [...result.conditions, ...result.residualParts, ...result.notices]) {
    assert.equal(query.slice(...item.span), item.raw)
    assert(item.span[0] < item.span[1])
  }
}
assert.equal(inferPaperFamily('2026 English test'), null)
assert.equal(inferPaperFamily('2025 新高考Ⅱ'), 'national-ii')
assert.deepEqual(parseSearchQuery('讲 AI 的说明文，高难').conditions.map(({ value }) => value), ['exposition'])
console.log('PASS grapheme/source UTF-16 spans, longest dictionary match, mixed English and unsupported difficulty')

const search = createDocumentSearch(authoredDocuments)
const ids = (query) => search.search(query).exact.map(({ id }) => id)
assert.deepEqual(ids('2025 新课标Ⅰ 阅读 C'), ['n25-c'])
assert.deepEqual(ids('微塑料'), ['n25-c'])
assert.deepEqual(ids('climate change'), ['b25-c'])
assert.deepEqual(ids('近三年 读后续写'), ['z26-cont','n25-story'])
assert.deepEqual(ids('非谓语 语法填空'), ['z26-grammar','e21-g','b25-grammar','z25-grammar','n25-grammar'])
const absent = search.search('2023 全国一卷 阅读 C')
assert.deepEqual(absent.exact, [])
assert(absent.similar.length)
assert(absent.similar.every(({ relaxed }) => relaxed.condition))
const residualMiss = search.search('climate change quantum')
assert.deepEqual(residualMiss.exact, [])
assert.deepEqual(residualMiss.similar[0].relaxed.terms, ['quantum'])
assert.equal(residualMiss.similar[0].hits[0].id, 'b25-c')
assert.deepEqual(createDocumentSearch([...authoredDocuments].reverse()).search('2025 语填').exact, search.search('2025 语填').exact)
assert.throws(() => createDocumentSearch([authoredDocuments[0], authoredDocuments[0]]), /Duplicate/)
console.log('PASS exact filters, unique term recall, ordered facet counts, deterministic ties and separate relaxation')
