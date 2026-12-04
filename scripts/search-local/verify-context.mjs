import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDocumentSearch } from '../../shared/search/documentSearch.mjs'
import { createMiniSearch } from './evaluate.mjs'

const concepts = [
  ['胡同', 'hutong', '旧', '口'],
  ['图书馆', 'library', '新', '员'],
  ['微塑料', 'microplastic', '含', '厂'],
  ['人工智能', 'AI', '用', '课'],
  ['气候变化', 'climate change', '谈', '史'],
  ['邀请', 'invitation', '发', '卡'],
  ['报道', 'report', '新', '称'],
]

const contexts = [
  (query) => query,
  (query) => `${query}已经记录。`,
  (query) => `我们参观${query}已经记录。`,
  (query) => `我们参观${query}。`,
  (query) => `我们记录，${query}，随后讨论。`,
  (query) => `我们记录 ${query} 随后讨论。`,
]

const fixture = (id, body) => ({ id, body, paperId: id, year: 2025, type: 'reading', slot: 'reading.c' })
const ids = (result) => result.exact.map(({ id }) => id)

for (const [engine, build] of [['Posting', undefined], ['MiniSearch', createMiniSearch]]) {
  test(`${engine} reproduces the two reviewed full-sentence examples`, () => {
    const search = createDocumentSearch([
      fixture('library', '我们参观新图书馆。'),
      fixture('factory', '这家微塑料厂已搬迁。'),
    ], build)
    assert.deepEqual(ids(search.search('新图书馆')), ['library'])
    assert.deepEqual(ids(search.search('微塑料厂')), ['factory'])
  })

  for (const [concept, english, left, right] of concepts) {
    test(`${engine} retrieves literal context and keeps modifiers for ${concept}`, () => {
      const variants = [
        concept, left + concept, concept + right, left + concept + right,
        '关注' + concept, concept + '案例', '关注' + concept + '案例',
      ]
      for (const query of variants) {
        const documents = contexts.map((wrap, index) => fixture(String(index), wrap(query)))
        assert(documents.every(({ body }) => body.includes(query)))
        documents.push(fixture('english', `The report is on ${english}.`))
        const result = createDocumentSearch(documents, build).search(query)
        const expected = contexts.map((_, index) => String(index))
        if (query === concept) expected.push('english')
        assert.deepEqual(new Set(ids(result)), new Set(expected), query)
        assert.equal(result.residualParts[0].raw, query)
        assert.deepEqual(result.residualParts[0].span, [0, query.length])
      }
    })
  }

  test(`${engine} normalizes AI forms symmetrically without expanding scattered words`, () => {
    const search = createDocumentSearch([
      fixture('short', 'It uses AI.'),
      fixture('chinese', '它使用人工智能。'),
      fixture('space', 'It uses artificial intelligence.'),
      fixture('dash', 'Uses artificial-intelligence.'),
      fixture('unicode-dash', 'Uses artificial‑intelligence.'),
      fixture('scattered', 'Artificial flowers are useful. Intelligence is a topic.'),
    ], build)
    const equivalents = ['short', 'chinese', 'space', 'dash', 'unicode-dash']
    for (const query of ['AI', '人工智能', 'artificial intelligence', 'artificial-intelligence', 'artificial‑intelligence']) {
      const tiers = new Map(search.search(query).exact.map(({ id, tier }) => [id, tier]))
      assert(equivalents.every((id) => tiers.has(id)), query)
      if (query === 'AI' || query === '人工智能') assert(!tiers.has('scattered'), query)
      else assert(equivalents.every((id) => tiers.get(id) > tiers.get('scattered')), query)
    }
  })
}
