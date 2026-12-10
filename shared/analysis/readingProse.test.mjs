import assert from 'node:assert/strict'
import test from 'node:test'
import { readingProseParts, readingProseText } from './readingProse.mjs'

const group = { passage: { paragraphs: [
  { paragraphId: 'p1', text: 'Volunteers help restore trails. They also plant trees.' },
  { paragraphId: 'p2', text: 'Help restore and protect natural areas. Bring water. Wear boots.' },
] } }

test('paragraph marks print as the passage labels them, never raw', () => {
  assert.equal(readingProseText('先是[[p2|Help restore and protect]]说保护', group), '先是第 2 段首句说保护')
  assert.equal(readingProseText('见[[p1]]', group), '见第 1 段')
  assert.equal(readingProseText('见[[nope]]', group), '见原文')
  assert.equal(readingProseText('没有标记', group), '没有标记')
  assert.deepEqual(readingProseParts('a[[p1]]b', group).map((part) => part.text), ['a', '第 1 段', 'b'])
})
