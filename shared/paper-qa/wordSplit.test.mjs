import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkStopBeforeLowercase, checkWordSplits } from './wordSplit.mjs'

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

test('BUB-679: one rule for a stop before a lowercase word', () => {
  for (const text of ['My love of running. felt lost', 'hundreds. of messages', 'a critical mass. leaving', 'We miss. leaving', 'a stop. and/or more']) assert.equal(checkStopBeforeLowercase(text).length, 1, text)
  for (const text of ['in Elkhead, Colo. to teach', 'Boston, Mass. to live', 'five lbs. of rice', 'est. in the', 'Nos. and names', 'Dept. of', 'sth. to sb. in', 'write to a@nps. gov now', 'join zoom. us/j/12', 'I like it. eBay is big.']) assert.deepEqual(checkStopBeforeLowercase(text), [], text)
})

test('BUB-679: glued words, a word glued to a number, a spaced ending and a spaced address', () => {
  const known = new Set([...words, 'best', 'shot', 'is', 'to', 'from', 'between', 'people', 'degrees', 'under', 'october', 'laid', 'fox', 'sun', 'bed', 'gateway', 'with', 'floor', 'land', 'hens', 'scar', 'screen'])
  const run = (text) => checkWordSplits(text, (word) => known.has(word.toLowerCase())).map((f) => [f.ruleId, f.level])
  const all = (rule, level, texts) => { for (const text of texts) assert.deepEqual(run(text), [[rule, level]], text) }
  all('WS3.glued-words', 'fail', ['live onthe “right” side'])
  // Real words no list has, and names: a person looks.
  all('WS3.glued-words', 'candidate', ['a few inlaid with', 'YOUR BEST SHOTIS OPEN TO', 'in ATHENS by', 'Toto was', 'TOBY was'])
  all('WS4.glued-number', 'fail', ['leak on the18th floor', 'born between1997 and', 'Up to 3under 16s', 'rescued 237people', '12 to 18degrees below'])
  all('WS4.glued-number', 'candidate', ['in October1972 –'])
  all('WS1.split-word', 'fail', ['and there s a really', 'the fox’ s eyes', 'the boss’ s car', 'I’ m on'])
  all('WS5.space-in-address', 'fail', ['at archaeological.org/ donate'])
  assert.match(checkWordSplits('the boss’ s car', (word) => known.has(word))[0].message, /boss’ s」/u)
  for (const text of ['Raúl and me', 'a sunbed', 'the 18th floor', 'at 38kHz and 5pm', 'www.the18.com/in1992', 'a 60in screen', 'Visit www.abc.org/ for more', 'http://www.tourism.gov/ to book', 'C919 and covid19', 'in the 1990s', 'see the.shotis@abc.com']) assert.deepEqual(run(text), [], text)
})
