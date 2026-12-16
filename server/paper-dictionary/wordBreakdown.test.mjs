import assert from 'node:assert/strict'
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
    gone: { base: 'w:gone', parts: [['gone', 'base'], ['ly', 'suffix']], senses: [{ pos: 'adv.', zh: '某义' }] },
  },
}
const dir = mkdtempSync(path.join(tmpdir(), 'breakdown-'))
const file = path.join(dir, 'word-breakdowns.json')
writeFileSync(file, JSON.stringify(table))
const entries = new Map([['w:happy', { entryId: 'w:happy', headword: 'happy' }], ['w:break', { entryId: 'w:break', headword: 'break' }],
  ['w:through', { entryId: 'w:through', headword: 'through' }], ['w:recover', { entryId: 'w:recover', headword: 'recover' }],
  ['w:rain', { entryId: 'w:rain', headword: 'rain' }], ['w:break-through', { entryId: 'w:break-through', headword: 'break through' }]])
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
