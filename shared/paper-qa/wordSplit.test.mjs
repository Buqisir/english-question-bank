import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkWordSplits } from './wordSplit.mjs'

const words = new Set(['struck', 'by', 'the', 'a', 'part', 'apart', 'problems', 'leaving', 'she', 'was', 'lightning',
  'some', 'times', 'sometimes', 'library', 'in', 'at', 'meet', 'and', 'so', 'on'])
const isWord = (word) => words.has(word.toLowerCase())

test('太原 2025 二模: a word split by a space and a period before a lowercase word fail', () => {
  const findings = checkWordSplits('She was struc k by lightning. Many problems. leaving the library', isWord)
  assert.deepEqual(findings.map((f) => [f.ruleId, f.level]), [['WS1.split-word', 'fail'], ['WS2.period-before-lowercase', 'fail']])
  assert.equal(findings[0].suggested, 'struck')
})

test('two real words, abbreviations and ellipses pass', () => {
  assert.deepEqual(checkWordSplits('Keep a part of it. Do it some times.', isWord), [])
  assert.deepEqual(checkWordSplits('Meet at 9 a.m. and so on, e.g. the library, books etc. and more... and', isWord), [])
  assert.deepEqual(checkWordSplits('Ask Mr. so and so.', isWord), [])
})

test('review: a split word at any position, sentence-initial too; more abbreviations and dotted names pass', () => {
  for (const text of ['It struc k by lightning.', 'Struc k by lightning, she fell.', 'The tree struc k him.']) {
    assert.deepEqual(checkWordSplits(text, isWord).map((f) => f.ruleId), ['WS1.split-word'], text)
  }
  assert.deepEqual(checkWordSplits('happy adj. able to smile; 5th Ave. and the shop; see www.abc.com. then it. iPhone', isWord), [])
})
