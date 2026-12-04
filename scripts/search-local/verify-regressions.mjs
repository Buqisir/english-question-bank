import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDocumentSearch } from '../../shared/search/documentSearch.mjs'
import { parseSearchQuery } from '../../shared/search/query.mjs'
import { createMiniSearch } from './evaluate.mjs'

const parse = (query) => parseSearchQuery(query, { latestYear: 2026 })
const ids = (result) => result.exact.map(({ id }) => id)
const conditionPairs = ({ conditions }) => conditions.map(({ kind, value }) => [kind, value])
const residue = ({ residualParts }) => residualParts.map(({ raw }) => raw)
const fixture = (id, extra) => ({
  id, paperId: id, year: 2025, type: 'reading', slot: 'reading.c', ...extra,
})

test('short theme composes with recognized context', () => {
  for (const query of ['环境。', '关于环境', '2025 环境', '环境 完形', '2025环境完形', '，关于环境。']) {
    assert(parse(query).conditions.some(({ kind, value }) => kind === 'topic' && value === '环境保护'), query)
    assert.deepEqual(residue(parse(query)), [], query)
  }
  assert.deepEqual(residue(parse('工作环境')), ['工作环境'])
})

test('ambiguous genre composes with recognized context', () => {
  for (const query of ['新闻报道，', '帮我找新闻报道', '2025 新闻报道', '新课标Ⅰ 新闻报道', '，帮我找新闻报道。']) {
    assert(parse(query).conditions.some(({ kind, value }) => kind === 'slot' && value === 'writing.practical'), query)
    assert.deepEqual(residue(parse(query)), ['报道'], query)
  }
  for (const query of ['2025 新闻报道 阅读', '阅读新闻报道', '新闻类阅读']) {
    assert(parse(query).conditions.some(({ kind, value }) => kind === 'genre' && value === 'news'), query)
    assert.deepEqual(residue(parse(query)), [], query)
  }
})

test('opening language preserves lexical words', () => {
  const search = createDocumentSearch([fixture('words', { body: '找回失狗 找到线索 找工作 找不到目的地 博物馆讲解' })])
  for (const query of ['找回', '找回失狗', '找到', '找工作', '找不到目的地', '博物馆讲解', '目的地']) {
    const result = search.search(query)
    assert.deepEqual(residue(result), [query])
    assert.deepEqual(ids(result), ['words'])
  }
})

test('link particles preserve lexical words', () => {
  assert.deepEqual(residue(parse('目的阅读')), ['目的'])
  assert.deepEqual(residue(parse('标的科技')), ['标的'])
  assert.deepEqual(residue(parse('关于期货标的科技')), ['期货标的'])
  assert.deepEqual(residue(parse('关于 的确')), ['的确'])
  assert.deepEqual(residue(parse('关于手机的听力')), ['手机'])
  assert.deepEqual(residue(parse('找一道 2025 完形')), [])
  assert.deepEqual(residue(parse('找完形')), [])
})

test('complete national aliases retain the original source', () => {
  for (const [alias, value] of [['全国新高考Ⅰ卷', 'national-i'], ['全国新高考Ⅱ卷', 'national-ii'], ['新高考二卷', 'national-ii']]) {
    const parsed = parse('2025 ' + alias)
    assert.deepEqual(parsed.conditions.at(-1), { kind: 'paperFamily', value, raw: alias, span: [5, 5 + alias.length] })
    assert.deepEqual(residue(parsed), [])
  }
})

test('inferred type retains the original slot evidence', () => {
  const query = '一卷 Ｃ篇'
  const parsed = parse(query)
  assert.deepEqual(conditionPairs(parsed), [['paperFamily', 'national-i'], ['type', 'reading'], ['slot', 'reading.c']])
  assert.deepEqual(parsed.conditions[1], { kind: 'type', value: 'reading', raw: 'Ｃ篇', span: [3, 5], inferredFrom: 'slot' })
  assert.deepEqual(conditionPairs(parse('阅读 一卷 Ｃ篇')), [['type', 'reading'], ['paperFamily', 'national-i'], ['slot', 'reading.c']])
})

test('the verifier sees actual repeated conditions and source-bound notices', async () => {
  const { projectConditionValues, sourceSpansMatch } = await import('./parseEvidence.mjs')
  assert.deepEqual(projectConditionValues(parse('2024 2025').conditions), { year: [2024, 2025] })
  const query = '2020 全国一卷 独白'
  const result = parse(query)
  assert(result.notices.length >= 2)
  assert(sourceSpansMatch(query, result))
  assert(!sourceSpansMatch(query, { ...result, notices: [{ ...result.notices[0], span: [0, 1] }] }))
})

for (const [engine, createIndex] of [['posting', undefined], ['MiniSearch', createMiniSearch]]) {
  const calendar = [
    fixture('january', { month: 1, paperFamily: 'zhejiang', wordCount: 100 }),
    fixture('june', { month: 6, paperFamily: 'zhejiang', wordCount: 200 }),
  ]

  test(engine + ' respects explicit months over the Zhejiang default', () => {
    const search = createDocumentSearch(calendar, createIndex)
    assert.deepEqual(ids(search.search('2025 6月 浙江')), ['june'])
    assert(!search.search('2025 6月 浙江').notices.some(({ code }) => code === 'zhejiang-2025-january'))
    assert.deepEqual(ids(search.search('2025 1月 浙江')), ['january'])
    assert.deepEqual(ids(search.search('2025 浙江')), ['january'])
    assert(search.search('2025 浙江').notices.some(({ code }) => code === 'zhejiang-2025-january'))
  })

  test(engine + ' respects standalone sort and empty distinctions', () => {
    const search = createDocumentSearch(calendar, createIndex)
    assert.deepEqual(ids(search.search('词数最多')), ['june', 'january'])
    assert.deepEqual(ids(search.search('in the')), [])
    assert.deepEqual(ids(search.search('')), ['january', 'june'])
  })

  test(engine + ' distinguishes adjacent phrases while preserving cross-language evidence', () => {
    const search = createDocumentSearch([
      fixture('dispersed', { year: 2026, body: 'Food prices rose. More waste went to landfill. Climate policy will change over time.' }),
      fixture('questions', { year: 2026, questions: ['How can we reduce food waste?'], body: 'Food prices rose. We must limit waste.' }),
      fixture('phrase-new', { year: 2023, body: 'Food waste is declining. The report explains climate change.' }),
      fixture('phrase-old', { year: 2021, body: 'Curbing food waste and climate change. Artificial intelligence helps.' }),
      fixture('mandarin', { year: 2024, body: '观察气候变化。使用 AI。社区 library 和 microplastic 监测。' }),
    ], createIndex)
    const food = search.search('food waste')
    assert.deepEqual(ids(food).slice(0, 2), ['phrase-new', 'phrase-old'])
    assert(food.exact[1].tier > food.exact.find(({ id }) => id === 'dispersed').tier)
    assert(food.exact[1].tier > food.exact.find(({ id }) => id === 'questions').tier)
    assert.equal(food.exact[0].tier, food.exact[1].tier)
    assert(search.search('气候变化').exact.find(({ id }) => id === 'phrase-old').tier >
      search.search('气候变化').exact.find(({ id }) => id === 'dispersed').tier)
    assert(ids(search.search('climate change')).includes('mandarin'))
    assert.deepEqual(ids(search.search('artificial intelligence')), ['mandarin', 'phrase-old'])
  })

  test(engine + ' translates an approved compound component without dropping its modifier', () => {
    const search = createDocumentSearch([
      fixture('mandarin', { body: '社区 library 和 microplastic 监测。' }),
      fixture('modifiers-absent', { body: 'library and microplastic only.' }),
      fixture('original-chinese', { body: '社区图书馆参与微塑料监测。' }),
    ], createIndex)
    for (const query of ['社区图书馆', '微塑料监测']) {
      assert.deepEqual(new Set(ids(search.search(query))), new Set(['mandarin', 'original-chinese']))
      assert.deepEqual(residue(search.search(query)), [query])
    }
  })

  test(engine + ' retains a listening word that crosses the midpoint', () => {
    const search = createDocumentSearch([
      fixture('lead', { type: 'listening', slot: 'listening.long', listening: [{ summary: '她的手机没了' }] }),
      fixture('tail', { type: 'listening', slot: 'listening.long', year: 2026, listening: [{ summary: '今天她忘带了手机' }] }),
    ], createIndex)
    const result = search.search('手机 听力')
    assert.deepEqual(ids(result), ['lead', 'tail'])
    assert(result.exact[0].tier > result.exact[1].tier)
  })
}
