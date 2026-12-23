import assert from 'node:assert/strict'
import test from 'node:test'
import { spelledForms, withoutAccents } from './spelledForms.mjs'

test('去重音：借词认，拼音、另一个词和短词不认', () => {
  for (const [word, plain] of [['café', 'cafe'], ['Cafés', 'Cafes'], ['résumé', 'resume'], ['cafe\u0301', 'cafe'], ['naïve', 'naive'],
    ['hěn', null], ['xǐhuān', null], ['lamé', null], ['rosés', null], ['hé', null], ['cafe', null], ['', null]]) assert.equal(withoutAccents(word), plain, word)
})

test('-ing 名词的复数和不带重音的写法归到同一个词条；复数另有意思的不归', () => {
  const ing = form => [{ form, tags: ['participle', 'present'] }]
  assert.deepEqual(spelledForms({ headword: 'write', forms: ing('writing') }), ['writings'])
  assert.deepEqual(spelledForms({ headword: 'proceed', forms: ing('proceeding') }), [])
  assert.deepEqual(spelledForms({ headword: 'café', forms: [{ form: 'cafés', tags: ['plural'] }] }), ['cafe', 'cafes'])
  assert.deepEqual(spelledForms({ headword: 'cliché', variants: ['cliche'], forms: [] }), [])
  assert.deepEqual(spelledForms({ headword: 'table', forms: [{ form: 'tables', tags: ['plural'] }] }), [])
})
