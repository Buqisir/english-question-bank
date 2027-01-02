// 找题检索第一期词面索引（BUB-502）：英文词尾归并、单字查询、条件放宽、相对分数线、查询拆解。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_HITS, buildLexicalIndex, buildLexicalIndexSteps, lexicalTokens, parseGroupSearchQuery, searchLexicalIndex, stemEnglish,
} from './groupLexicalSearch.mjs'

function doc(groupId, fields = {}) {
  return { groupId, paperId: `paper-${groupId}`, family: 'reading', genre: '说明', year: 2025, slot: 'A', realExam: false, ...fields }
}

test('英文词尾：同一个词的单复数、-ing、-ed 归到一起', () => {
  const groups = [
    ['change', 'changes', 'changed', 'changing'],
    ['game', 'games', 'gaming'],
    ['story', 'stories'],
    ['make', 'making', 'makes'],
    ['recycle', 'recycling', 'recycled'],
    ['class', 'classes'],
    ['study', 'studies', 'studied', 'studying'],
    ['stop', 'stopped', 'stopping'],
    ['hope', 'hoped', 'hoping'],
    ['box', 'boxes'],
    ['city', 'cities'],
    ['use', 'used', 'uses', 'using'],
  ]
  for (const words of groups) {
    const stems = new Set(words.map(stemEnglish))
    assert.equal(stems.size, 1, `${words.join('/')} → ${[...stems].join('/')}`)
  }
})

test('英文词尾：本身以 s 结尾的词不被切坏', () => {
  for (const word of ['bus', 'news', 'species', 'glass', 'class', 'analysis', 'physics', 'series']) {
    assert.equal(stemEnglish(word), word)
  }
  assert.notEqual(stemEnglish('news'), stemEnglish('new'))
  // use / used 归成 us，代词 us 在虚词表里，不会撞。
  assert.deepEqual(lexicalTokens('Tell us about it'), ['tell'])
  assert.deepEqual(lexicalTokens('They used it'), ['us'])
})

test('切词：中文切二字片段、单字连段留单字，英文去虚词', () => {
  assert.deepEqual(lexicalTokens('塑料污染'), ['塑料', '料污', '污染'])
  assert.deepEqual(lexicalTokens('猫'), ['猫'])
  assert.deepEqual(lexicalTokens('The Games'), ['game'])
})

test('单个汉字能命中含这个字的二字片段', () => {
  const index = buildLexicalIndex([
    doc('tea', { profile: '宋代点茶技艺在今天重新流行' }),
    doc('dog', { profile: '小狗陪伴老人度过晚年' }),
    doc('other', { profile: '海洋塑料污染' }),
  ])
  assert.deepEqual(searchLexicalIndex(index, '茶').hits.map(hit => hit.groupId), ['tea'])
  const dog = searchLexicalIndex(index, '狗')
  assert.deepEqual(dog.hits.map(hit => hit.groupId), ['dog'])
  assert.deepEqual(dog.hits[0].matchedSegments, ['狗'])
})

test('条件内没有命中：按 年份 → 体裁 → 篇位 → 题型 一次去掉一个', () => {
  const index = buildLexicalIndex([
    doc('ai-2024', { profile: '人工智能改变课堂', year: 2024 }),
    doc('ai-cloze', { family: 'cloze', profile: '大熊猫国家公园', year: 2023, genre: '记叙' }),
    doc('panda-reading', { profile: '大熊猫繁育中心', year: 2022 }),
  ])
  const byYear = searchLexicalIndex(index, '2019年人工智能的阅读')
  assert.deepEqual(byYear.relaxed, ['year'])
  assert.deepEqual(byYear.hits.map(hit => hit.groupId), ['ai-2024'])

  const byFamily = searchLexicalIndex(index, '大熊猫 七选五')
  assert.deepEqual(byFamily.relaxed, ['family'])
  assert.deepEqual(new Set(byFamily.hits.map(hit => hit.groupId)), new Set(['ai-cloze', 'panda-reading']))

  const nothing = searchLexicalIndex(index, '火山 完形')
  assert.deepEqual(nothing.relaxed, ['family'])
  assert.deepEqual(nothing.hits, [])

  // 只有条件没有词：照旧按条件列出，不放宽。
  const onlyConditions = searchLexicalIndex(index, '2023 完形')
  assert.deepEqual(onlyConditions.relaxed, [])
  assert.deepEqual(onlyConditions.hits.map(hit => hit.groupId), ['ai-cloze'])
})

test('低于最高分 25% 的命中丢掉；过线的最多回 200 条', () => {
  const documents = [doc('strong', { profile: '塑料污染 塑料污染 海洋塑料污染' }), doc('weak', { profile: `塑料${'很长的无关内容'.repeat(80)}` })]
  for (let index = 0; index < 400; index += 1) documents.push(doc(`many-${index}`, { profile: '火山' }))
  const index = buildLexicalIndex(documents)
  assert.deepEqual(searchLexicalIndex(index, '塑料污染').hits.map(hit => hit.groupId), ['strong'])
  assert.equal(searchLexicalIndex(index, '火山').hits.length, MAX_HITS)
})

test('查询拆解：题型、体裁、年份、篇位、口头语、别名、听力', () => {
  assert.deepEqual(parseGroupSearchQuery('想找一篇讲青少年如何管理时间的七选五'), {
    family: 'seven-choices', genre: null, year: null, sectionLetters: [], unsupported: null, text: '青少年如何管理时间',
  })
  assert.equal(parseGroupSearchQuery('阅读习惯').family, null)
  // 老师常把「完形」打成「完型」（BUB-800，真实搜索记录里就有）。
  for (const query of ['饮食 完型', '饮食 完型填空', '饮食 完形']) {
    assert.equal(parseGroupSearchQuery(query).family, 'cloze')
    assert.equal(parseGroupSearchQuery(query).text, '饮食')
  }
  assert.equal(parseGroupSearchQuery('演讲稿').text, '演讲稿')
  assert.equal(parseGroupSearchQuery('有没有讲塑料污染的说明文').genre, '说明')
  assert.deepEqual(parseGroupSearchQuery('Reading C 2023').sectionLetters, ['C'])
  assert.equal(parseGroupSearchQuery('讲 AI 的说明文').text, 'ai 人工智能')
  // 「听力」只当提示：照常当内容词去搜。
  const listening = searchLexicalIndex(buildLexicalIndex([doc('a', { profile: '提高听力的训练方法' }), doc('b', { profile: '环保' })]), '提高听力的方法')
  assert.equal(listening.parsed.unsupported, 'listening')
  assert.deepEqual(listening.hits.map(hit => hit.groupId), ['a'])
})

test('只有口头语或空白：不列出任何题，由页面显示默认列表', () => {
  const index = buildLexicalIndex([doc('a', { profile: '的确如此' }), doc('b', { profile: '海洋' })])
  for (const query of ['的', '   ', '想找一篇', '有没有']) assert.deepEqual(searchLexicalIndex(index, query).hits, [], query)
})

test('分步建索引和一次建完结果一样，分步建（每 5 组、打包每 4 千条倒排让出一次）', () => {
  const documents = Array.from({ length: 120 }, (_, index) => doc(`d${index}`, { profile: index % 2 ? '海洋' : '森林' }))
  const steps = buildLexicalIndexSteps(documents)
  let yields = 0
  let step
  while (!(step = steps.next()).done) yields += 1
  assert.ok(yields >= 3)
  assert.deepEqual(
    searchLexicalIndex(step.value, '海洋').hits.map(hit => hit.groupId),
    searchLexicalIndex(buildLexicalIndex(documents), '海洋').hits.map(hit => hit.groupId),
  )
})

test('打包时每步最多 4 千条倒排（加最后一个词片），也不另建大 Map', () => {
  const letters = number => [...String(number).padStart(5, '0')].map(digit => 'bcdfghjklm'[digit]).join('')
  const documents = Array.from({ length: 300 }, (_, index) => doc(`d${index}`, {
    english: Array.from({ length: 80 }, (__, word) => `${letters(index * 80 + word)} qu${letters(word)}`).join(' '),
  }))
  const steps = buildLexicalIndexSteps(documents)
  const set = Map.prototype.set
  let packing = false
  let packSteps = 0
  let largestGrown = 0
  Map.prototype.set = function (key, value) {
    const before = this.size
    set.call(this, key, value)
    if (packing && this.size > before) largestGrown = Math.max(largestGrown, this.size)
    return this
  }
  let step
  try {
    while (!(step = steps.next()).done) {
      if (step.value === 'allocate') packing = true
      if (step.value === 'pack') packSteps += 1
    }
  } finally { Map.prototype.set = set }
  assert.ok(step.value.postings.size > 20_000, `terms ${step.value.postings.size}`)
  assert.ok(packSteps >= Math.floor(step.value.docs.length / 4_300), `pack steps ${packSteps}, postings ${step.value.docs.length}`)
  // 一边打包一边长大的 Map，扩容那一下要搬完全部词片，步子切得再细也拦不住。
  assert.ok(largestGrown < 1000, `a Map grew to ${largestGrown} while packing`)
})

test('接口返回里只有题组号、分数、命中字段和查询词段，没有正文', () => {
  const index = buildLexicalIndex([doc('a', { profile: '塑料污染', english: 'Microplastics are everywhere in the ocean' })])
  const result = searchLexicalIndex(index, 'microplastic')
  assert.deepEqual(Object.keys(result.hits[0]).sort(), ['groupId', 'matchedFields', 'matchedSegments', 'paperId', 'score'])
  assert.deepEqual(result.hits[0].matchedFields, ['english'])
  assert.deepEqual(Object.keys(index.documents[0]).sort(), ['family', 'genre', 'groupId', 'paperId', 'realExam', 'slot', 'year'])
})

test('a query segment counts as matched only when all its pieces hit', () => {
  const index = buildLexicalIndex([
    doc('write', { profile: '提高写作水平的方法' }),
    doc('listen', { profile: '提高听力水平的方法' }),
    doc('other', { profile: '学校里的方法课' }),
    ...Array.from({ length: 12 }, (_, i) => doc(`filler-${i}`, { profile: `海洋动物第${i}种` })),
  ])
  const result = searchLexicalIndex(index, '提高听力 方法')
  const byId = Object.fromEntries(result.hits.map(hit => [hit.groupId, hit.matchedSegments]))
  assert.deepEqual(byId.listen, ['提高听力', '方法'])
  assert.ok(byId.write, 'the 提高写作 passage is still a hit')
  assert.deepEqual(byId.write, ['方法'], '提高 alone does not make 提高听力 matched')
})
