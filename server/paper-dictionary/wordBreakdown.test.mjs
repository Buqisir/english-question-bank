import assert from 'node:assert/strict'
import { INDEX_TIERS } from './otterMatch.mjs'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createWordBreakdowns } from './wordBreakdown.mjs'

const table = {
  version: 'breakdown-1-test',
  words: {
    unhappiness: { base: 'w:happy', parts: [['un', 'prefix'], ['happy', 'base'], ['ness', 'suffix']], senses: [{ pos: 'n.', zh: '不快乐；不幸福' }] },
    petty: { senses: [{ pos: 'adj.', zh: '琐碎的' }] },
    breakthrough: { kind: 'compound', parts: [['break', 'part', 'w:break'], ['through', 'part', 'w:through']], phrase: 'w:break-through', senses: [{ pos: 'n.', zh: '重大突破' }] },
    recovery: { base: 'w:recover', parts: [['recover', 'base'], ['y', 'suffix']], senses: [{ pos: 'n.', zh: '康复' }] },
    rainy: { base: 'w:rain', parts: [['rain', 'base'], ['y', 'suffix']], senses: [{ pos: 'adj.', zh: '下雨的' }] },
    contribute: { kind: 'rootOf', related: 'w:contribution', senses: [{ pos: 'v.', zh: '贡献' }] },
    uphold: { senses: [{ pos: 'v.', zh: '支撑住' }] },
    enforce: { base: 'w:force', parts: [['en', 'prefix'], ['force', 'base']], senses: [{ pos: 'v.', zh: '执行；实施' }] },
    gone: { base: 'w:gone', parts: [['gone', 'base'], ['ly', 'suffix']], senses: [{ pos: 'adv.', zh: '某义' }] },
  },
}
const dir = mkdtempSync(path.join(tmpdir(), 'breakdown-'))
const file = path.join(dir, 'word-breakdowns.json')
writeFileSync(file, JSON.stringify(table))
const entries = new Map([['w:happy', { entryId: 'w:happy', headword: 'happy' }], ['w:break', { entryId: 'w:break', headword: 'break' }],
  ['w:through', { entryId: 'w:through', headword: 'through' }], ['w:recover', { entryId: 'w:recover', headword: 'recover' }],
  ['w:rain', { entryId: 'w:rain', headword: 'rain' }], ['w:contribution', { entryId: 'w:contribution', headword: 'contribution' }], ['w:break-through', { entryId: 'w:break-through', headword: 'break through' }]])
const breakdowns = createWordBreakdowns({ file, entryById: id => entries.get(id) ?? null })

test('派生词给部件、词缀说明、词根链接和释义', async () => {
  const result = await breakdowns.lookup('Unhappiness')
  assert.equal(result.word, 'unhappiness')
  assert.deepEqual(result.base, { entryId: 'w:happy', headword: 'happy' })
  assert.deepEqual(result.parts.map(part => [part.text, part.kind]), [['un', 'prefix'], ['happy', 'base'], ['ness', 'suffix']])
  assert.equal(result.parts[1].entryId, 'w:happy')
  assert.match(result.parts[0].zh, /不/u)
  assert.match(result.parts[2].zh, /名词/u)
  assert.equal(result.senses[0].zh, '不快乐；不幸福')
})

test('-ing/-ed 退回有动词义的原形', async () => {
  assert.equal((await breakdowns.lookup('enforcing'))?.word, 'enforce')
  assert.equal((await breakdowns.lookup('enforced'))?.word, 'enforce')
  // 原形没有动词义的不退（rainying 不是词，也不该落到 rainy）
  assert.equal((await breakdowns.lookup('pettied'))?.word, undefined)
})

test('复数退回原形；拆不可信的只给释义；词根词条不在了也只给释义', async () => {
  assert.equal((await breakdowns.lookup('unhappinesses'))?.word, 'unhappiness')
  assert.equal((await breakdowns.lookup('pettys'))?.word, 'petty')
  const petty = await breakdowns.lookup('petty')
  assert.equal(petty.parts, null)
  assert.equal(petty.base, null)
  const gone = await breakdowns.lookup('gone')
  assert.equal(gone.parts, null)
  assert.equal(gone.base, null)
  assert.equal(gone.senses.length, 1)
})

test('合成词给全部部件和对得上的短语', async () => {
  const result = await breakdowns.lookup('breakthrough')
  assert.equal(result.kind, 'compound')
  assert.deepEqual(result.parts.map(part => [part.text, part.kind, part.entryId]), [['break', 'part', 'w:break'], ['through', 'part', 'w:through']])
  assert.deepEqual(result.phrase, { entryId: 'w:break-through', headword: 'break through' })
  assert.equal(result.base, null)
})

test('不是一个英文词的不查', async () => {
  assert.equal(await breakdowns.lookup('two words'), null)
  assert.equal(await breakdowns.lookup('快乐'), null)
  assert.equal(await breakdowns.lookup(''), null)
  assert.equal(await breakdowns.lookup('nothing'), null)
})

test('只有名词义的词，-y 按构成名词讲', async () => {
  assert.match((await breakdowns.lookup('recovery')).parts[1].zh, /构成名词/u)
  assert.match((await breakdowns.lookup('rainy')).parts[1].zh, /构成形容词/u)
})

test('数词组合按规则现算：分数、两位数、序数', async () => {
  const numbers = createWordBreakdowns({ file, entryById: id => ({ 'w:one': { entryId: 'w:one' }, 'w:tenth': { entryId: 'w:tenth' }, 'w:third': { entryId: 'w:third' } })[id] ?? null })
  const tenth = await numbers.lookup('One-tenth')
  assert.equal(tenth.kind, 'compound')
  assert.deepEqual(tenth.parts, [{ text: 'one', kind: 'part', entryId: 'w:one' }, { text: 'tenth', kind: 'part', entryId: 'w:tenth' }])
  assert.equal(tenth.senses[0].zh, '十分之一')
  assert.equal((await numbers.lookup('two-thirds')).parts[1].entryId, 'w:third')
  assert.equal((await numbers.lookup('two-thirds')).senses[0].zh, '三分之二')
  assert.equal((await numbers.lookup('three-quarters')).senses[0].zh, '四分之三')
  assert.equal((await numbers.lookup('one-hundredth')).senses[0].zh, '百分之一')
  assert.equal((await numbers.lookup('twenty-one')).senses[0].zh, '二十一')
  assert.equal((await numbers.lookup('twenty-first')).senses[0].zh, '第二十一')
  assert.equal(await numbers.lookup('one-thirds'), null)
  assert.equal(await numbers.lookup('five-third'), null)
  assert.equal(await numbers.lookup('well-done'), null)
})

test('数量词组合：68-year-old、three-year-old、two-week、sixth-floor', async () => {
  assert.equal((await breakdowns.lookup('68-year-old')).senses[0].zh, '68岁的')
  assert.equal((await breakdowns.lookup('three-year-olds')).senses[0].zh, '三岁的人')
  assert.equal((await breakdowns.lookup('two-week')).senses[0].zh, '两周的')
  assert.equal((await breakdowns.lookup('sixth-floor')).senses[0].zh, '六楼的')
  assert.equal((await breakdowns.lookup('21st-century')).senses[0].zh, '21世纪的')
  assert.equal((await breakdowns.lookup('eleven-night')).senses[0].zh, '十一晚的')
})

test('课标只收了派生词的词根：给释义和相关词，屈折形退回原形', async () => {
  const result = await breakdowns.lookup('contributes')
  assert.equal(result.kind, 'rootOf')
  assert.equal(result.parts, null)
  assert.deepEqual(result.related, { entryId: 'w:contribution', headword: 'contribution' })
  assert.equal((await breakdowns.lookup('contributing')).word, 'contribute')
})

test('侧表原文义：和拆词结果合并排在前面，锚点原句对上的标本文', async () => {
  const strayFile = path.join(dir, 'stray-glosses.json')
  writeFileSync(strayFile, JSON.stringify({ version: 'stray-test', words: {
    uphold: { forms: ['uphold'], senses: [{ pos: 'v.', zh: '维护；坚持', anchors: [{ sentence: 'People there uphold an important local saying: ____ nourishes.' }] }], status: 'active' },
    generative: { forms: ['generative'], transparent: false, status: 'active', senses: [
      { pos: 'adj.', zh: '生成式的', anchors: [{ sentence: 'the impact of generative AI can be felt' }] },
      { pos: 'adj.', zh: '有成效的', anchors: [{ sentence: '“I trust that the failures themselves can be generative.”' }] }] },
    unhappiness: { forms: ['unhappiness'], transparent: false, status: 'active', senses: [{ pos: 'n.', zh: '测试用', anchors: [] }] },
    gone: { forms: ['gone'], status: 'withdrawn', senses: [{ pos: 'adj.', zh: '撤销了的', anchors: [] }] },
  } }))
  const withStray = createWordBreakdowns({ file, strayFile, entryById: id => entries.get(id) ?? null })
  const uphold = await withStray.lookup('uphold', { context: 'Song. People there uphold an important local saying: “Rice …”' })
  assert.deepEqual(uphold.senses.map(sense => sense.zh), ['维护；坚持', '支撑住'])
  assert.equal(uphold.senses[0].inContext, true)
  const generative = await withStray.lookup('generative', { context: '“I trust that the failures themselves can be generative.” she said.' })
  assert.equal(generative.kind, 'gloss')
  assert.deepEqual(generative.senses.map(sense => [sense.zh, Boolean(sense.inContext)]), [['有成效的', true], ['生成式的', false]])
  assert.deepEqual((await withStray.lookup('generative')).senses.map(sense => sense.zh), ['生成式的', '有成效的'])
  assert.notEqual((await withStray.lookup('gone')).senses[0].zh, '撤销了的')
  // 侧表判不透明的：拆词表有拆解也不显示，只给释义
  const opaque = await withStray.lookup('unhappiness')
  assert.equal(opaque.parts, null)
  assert.equal(opaque.base, null)
  assert.equal(opaque.senses[0].zh, '测试用')
})

test('侧表里判不透明的词，查词卡都不显示拆解（真表）', async () => {
  const { readFileSync } = await import('node:fs')
  const real = JSON.parse(readFileSync(path.join(import.meta.dirname, 'otter-data/stray-glosses.json'), 'utf8'))
  const live = createWordBreakdowns({ entryById: id => ({ entryId: id, headword: id.slice(2) }), find: form => ({ entryId: `w:${form}`, headword: form, kind: 'word', senses: [] }) })
  const opaque = Object.entries(real.words).filter(([, row]) => row.transparent === false && row.status === 'active')
  // 不透明的词陆续升了词条、撤出侧表，剩几个查几个
  for (const [lemma] of opaque) {
    const card = await live.lookup(lemma)
    assert.equal(card.parts, null, lemma)
  }
})

test('正式词条和拆词表、侧表不重叠（真表；升了词条的词要从两张表撤掉）', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const dir = path.join(import.meta.dirname, 'otter-data')
  const owner = new Map()
  for (const file of readdirSync(path.join(dir, 'entries'))) {
    const entry = JSON.parse(readFileSync(path.join(dir, 'entries', file), 'utf8'))
    for (const form of [entry.headword, ...entry.variants ?? [], ...(entry.forms ?? []).map(item => item.form)]) {
      // 动词短语的连字符写法（plug sth in 的 plug-in）查词不给短语释义，照样走侧表（BUB-401）。
      if (entry.kind === 'phrase' && form.includes('-') && form !== entry.headword) continue
      owner.set(String(form).toLowerCase(), entry.entryId)
    }
  }
  const breakdowns = JSON.parse(readFileSync(path.join(dir, 'word-breakdowns.json'), 'utf8')).words
  const stray = JSON.parse(readFileSync(path.join(dir, 'stray-glosses.json'), 'utf8')).words
  const clash = [
    ...Object.keys(breakdowns).filter(word => owner.has(word)).map(word => `拆词表 ${word} = ${owner.get(word)}`),
    ...Object.entries(stray).filter(([, row]) => row.status !== 'withdrawn')
      .flatMap(([lemma, row]) => [lemma, ...row.forms ?? []])
      .filter(word => owner.has(word)).map(word => `侧表 ${word} = ${owner.get(word)}`),
  ]
  assert.deepEqual(clash, [])
})

test('升了词条的派生词、合成词：indexTier 只取四档，构词行链到的词条都在，词形不和别的单词词条抢（真词条）', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const dir = path.join(import.meta.dirname, 'otter-data', 'entries')
  // 并进别的词条的源（entry-redirects.json）不参与匹配，不算抢词形。
  const redirected = new Set(Object.keys(JSON.parse(readFileSync(path.join(import.meta.dirname, 'otter-data', 'entry-redirects.json'), 'utf8')).redirects))
  const entries = new Map(readdirSync(dir).map(file => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))).filter(entry => !redirected.has(entry.entryId)).map(entry => [entry.entryId, entry]))
  const problems = []
  // 同形词（deepen 的 deepening 又是 w:deepening）在 shared-forms.json 里登记了就行，由那边的检查管全。
  const shared = JSON.parse(readFileSync(path.join(import.meta.dirname, 'otter-data', 'shared-forms.json'), 'utf8'))
  const registered = form => ['forms', 'exclusive', 'sole', 'contested'].some(table => Object.hasOwn(shared[table] ?? {}, form))
  const owners = new Map()
  for (const entry of entries.values()) {
    if (entry.kind === 'phrase') continue
    for (const form of [entry.headword, ...entry.variants ?? [], ...(entry.forms ?? []).map(item => item.form)]) {
      const key = String(form).toLowerCase()
      owners.set(key, [...owners.get(key) ?? [], entry.entryId])
    }
  }
  for (const entry of entries.values()) {
    if (!('indexTier' in entry)) continue
    if (!INDEX_TIERS.includes(entry.indexTier)) problems.push(`${entry.entryId} indexTier ${entry.indexTier}`)
    const links = [...entry.morphology?.parts ?? [], entry.morphology?.phrase, entry.morphology?.related, entry.derivedFrom && { entryId: entry.derivedFrom }]
    for (const link of links) if (link?.entryId && !entries.has(link.entryId)) problems.push(`${entry.entryId} 链到不存在的 ${link.entryId}`)
    for (const form of [entry.headword, ...(entry.forms ?? []).map(item => item.form)]) {
      const others = registered(form.toLowerCase()) ? [] : (owners.get(form.toLowerCase()) ?? []).filter(id => id !== entry.entryId)
      if (others.length) problems.push(`${entry.entryId} 的 ${form} 也属于 ${others.join('、')}`)
    }
  }
  assert.deepEqual(problems, [])
})

test('升了词条的派生词：看板层级 derived（课标派生词），进索引、算课标词根同类', async () => {
  const { levelOf } = await import('./frequency.mjs')
  const { indexedWordEntry } = await import('./otterMatch.mjs')
  const none = new Map()
  for (const indexTier of ['derived', 'compound', 'opaque']) {
    assert.equal(levelOf({ headword: 'carefully', kind: 'word', indexTier }, none), 'derived')
    assert.equal(indexedWordEntry({ kind: 'word', lists: [], indexTier }), true)
  }
  assert.equal(levelOf({ headword: 'carefully', kind: 'word', lists: ['curriculum-derived'] }, none), 'derived')
  assert.equal(levelOf({ headword: 'zzz', kind: 'word', indexTier: 'bogus' }, none), 'beyond')
  assert.equal(indexedWordEntry({ kind: 'word', lists: [], indexTier: 'bogus' }), false)
})
