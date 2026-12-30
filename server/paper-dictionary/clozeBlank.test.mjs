import assert from 'node:assert/strict'
import test from 'node:test'
import { clozeBlank } from './clozeBlank.mjs'

test('给出空所在的一句，别的空也只留空，区间按 code point 数', () => {
  const blank = clozeBlank(['First one.', 'It was late. The 😀 __41__ man had to __42__ his plan. We left.'], 'question:p:42')
  assert.equal(blank.text, 'The 😀 ____ man had to ____ his plan.')
  assert.deepEqual(blank.ranges, [[22, 26]])
  assert.equal([...blank.text].slice(...blank.ranges[0]).join(''), '____')
})

test('空在句首不和上一句连成一句；长横线、题号前后有空格也认', () => {
  assert.deepEqual(clozeBlank(['He sat. __7__, he left.'], 'q:7'), { text: '____, he left.', ranges: [[0, 4]] })
  assert.deepEqual(clozeBlank(['He sat. ____ 7 ____, he left.'], 'q:7'), { text: '____, he left.', ranges: [[0, 4]] })
  assert.equal(clozeBlank(['Mr. __7__ sat down. He left.'], 'q:7').text, 'Mr. ____ sat down.')
})

test('找不到、题号相近、同一题号两处，都不给', () => {
  assert.equal(clozeBlank(['A __41__ man.'], 'q:4'), null)
  assert.equal(clozeBlank(['A __41__ man.', 'The __41__ one.'], 'q:41'), null)
  assert.equal(clozeBlank(['A __41__ man.'], null), null)
  assert.equal(clozeBlank([], 'q:41'), null)
})
