import assert from 'node:assert/strict'
import test from 'node:test'
import table from './data/contractions.json' with { type: 'json' }
import { contractionReadings } from './contractions.mjs'

const show = word => contractionReadings(word)?.map(words => words.join('+')).join(' / ') ?? null

test('缩写还原成几个词，读法都列；名词所有格不算', () => {
  for (const [word, expected] of [['don’t', 'do+not'], ["Won't", 'will+not'], ['It’s', 'it+is / it+has'], ['gonna', 'going+to'], ['em', 'them'],
    ['people’re', 'people+are'], ["mum'd", 'mum+would / mum+had'], ['author’s', null], ['students’', null], ['do', null], ['constructor', null], ['', null], [null, null]]) {
    assert.equal(show(word), expected, String(word))
  }
})

test('缩写表：小写、直撇号、按键名排序，每种读法至少一个词', () => {
  const keys = Object.keys(table.words)
  assert.ok(keys.length >= 100)
  assert.deepEqual(keys, [...keys].sort())
  for (const [key, readings] of Object.entries(table.words)) {
    assert.match(key, /^'?[a-z]+(?:'[a-z]+)?$/u)
    assert.ok(readings.length && readings.every(words => words.length && words.every(word => /^(?:I|[a-z]+)$/u.test(word))), key)
  }
})
