import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDocumentSearch } from '../../shared/search/documentSearch.mjs'
import { parseSearchQuery } from '../../shared/search/query.mjs'
import { createMiniSearch } from './evaluate.mjs'

const refCases = [
  ['胡同', 'hutong', '旧', '口'],
  ['图书馆', 'library', '新', '员'],
  ['微塑料', 'microplastic', '含', '瓶'],
  ['人工智能', 'AI', '用', '课'],
  ['气候变化', 'climate change', '谈', '史'],
  ['邀请', 'invitation', '发', '卡'],
  ['报道', 'report', '新', '称'],
]

const fixture = (id, body, extra) => ({
  id, paperId: id, year: 2025, type: 'reading', slot: 'reading.c', body, ...extra,
})
const ids = ({ exact }) => exact.map(({ id }) => id)
const parts = (query) => parseSearchQuery(query).residualParts.map(({ raw }) => raw)

test('recognized paper aliases consume their complete suffix', () => {
  for (const alias of ['新高考 Ⅱ卷', '新课标2卷', '新课标 Ⅱ 卷', '浙江卷', '新高考二卷']) {
    const query = '2025 ' + alias
    const parsed = parseSearchQuery(query)
    assert.deepEqual(parsed.conditions.at(-1), {
      kind: 'paperFamily', value: alias === '浙江卷' ? 'zhejiang' : 'national-ii',
      raw: alias, span: [5, query.length],
    })
    assert.deepEqual(parts(query), [])
  }
  const old = parseSearchQuery('2020 全国一卷')
  assert(old.notices.some(({ code, raw }) => code === 'legacy-national-i-unavailable' && raw === '全国一卷'))
})

test('introduction does not authorize a cut inside an unseparated term', () => {
  for (const category of ['阅读', '科技', '听力']) {
    assert.deepEqual(parts('关于期货标的' + category), ['期货标的'])
  }
  for (const query of ['关于手机的听力', '关于手机 的 听力']) assert.deepEqual(parts(query), ['手机'])
  assert.deepEqual(parts('关于健康习惯的阅读'), ['健康习惯'])
})

test('parse output owns its residual term arrays', () => {
  const first = parseSearchQuery('新闻报道')
  first.residualParts[0].terms.push('extra')
  assert.deepEqual(parseSearchQuery('新闻报道').residualParts[0].terms, ['report'])
})

for (const [engine, build] of [['Posting', undefined], ['MiniSearch', createMiniSearch]]) {
  for (const [label, english, left, right] of refCases) {
    test(`${engine} preserves literal compound boundaries for ${label}`, () => {
      const compounds = [left + label, label + right, left + label + right, '关注' + label + '案例']
      if (label === '图书馆') compounds.push('大图书馆')
      if (label === '微塑料') compounds.push('微塑料厂')
      for (const query of compounds) {
        const search = createDocumentSearch([fixture('literal', query), fixture('unmodified', english)], build)
        assert.deepEqual(ids(search.search(query)), ['literal'], query)
      }
    })
    test(`${engine} requires modifiers across languages for ${label}`, () => {
      const search = createDocumentSearch([
        fixture('compound', `${left} ${english} ${right}`),
        fixture('full', `关注 ${english} 案例`),
        fixture('unmodified', english),
      ], build)
      for (const query of [left + label, label + right, left + label + right]) {
        assert.deepEqual(ids(search.search(query)), ['compound'], query)
      }
      for (const query of ['关注' + label, label + '案例', '关注' + label + '案例']) {
        assert.deepEqual(ids(search.search(query)), ['full'], query)
      }
      assert.deepEqual(new Set(ids(search.search(label))), new Set(['compound', 'full', 'unmodified']))
    })
  }

  test(`${engine} recognizes the same phrase neighbors on either side of hyphens`, () => {
    const search = createDocumentSearch([
      fixture('dispersed', 'Food grows fast. Waste is an issue.', { year: 2026 }),
      fixture('adjacent', 'It reduces food waste.', { year: 2021 }),
      fixture('hyphenated', 'It reduces food-waste.', { year: 2020 }),
    ], build)
    for (const query of ['food waste', 'food-waste', 'food－waste']) {
      const result = search.search(query)
      assert.deepEqual(ids(result), ['adjacent', 'hyphenated', 'dispersed'])
      assert.equal(result.exact[0].tier, result.exact[1].tier)
      assert(result.exact[1].tier > result.exact[2].tier)
    }
  })

  test(`${engine} excludes intervening structured spans from phrase construction`, () => {
    const search = createDocumentSearch([
      fixture('a-dispersed', 'Climate 2025 change goals are unclear.'),
      fixture('z-adjacent', 'Climate change is serious.'),
    ], build)
    assert.deepEqual(ids(search.search('2025 climate change')), ['z-adjacent', 'a-dispersed'])
    const result = search.search('climate 2025 change')
    assert.deepEqual(ids(result), ['a-dispersed', 'z-adjacent'])
    assert.equal(result.exact[0].tier, result.exact[1].tier)
  })
}
