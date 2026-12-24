import assert from 'node:assert/strict'
import test from 'node:test'
import { passagePlace, passageSentences, readingProseParts, readingProseText } from './readingProse.mjs'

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

test('rows of a ranking kept as lines are a table, not section heads', () => {
  const lines = ['What makes a city great? We asked people worldwide.', 'Rank City Score Feature', '1 Bath, UK 94% Prior Park (18th century)',
    '2 Chicago, USA 89% Wild Mile', '3 Riga, Latvia 87% Forests', 'Bath is quiet. It adopted a plan.', 'Riga is green.']
  const places = texts => {
    const passage = { passage: { paragraphs: texts.map((text, index) => ({ paragraphId: `p${index}`, text })) } }
    return texts.map((_, index) => passagePlace(passage, `p${index}`))
  }
  assert.deepEqual(places(lines), ['第 1 段', '表格', '表格', '表格', '表格', '第 2 段', '第 3 段'])
  const tips = ['Read on.', '1 Go outside', 'Walk every day.', '2 Sleep well', 'Go to bed early.']
  assert.deepEqual(places(tips), ['开头', '小标题', '1 Go outside', '小标题', '2 Sleep well'])
  assert.deepEqual(places(['1 This one is a full sentence.', '2 So is this one.']), ['第 1 段', '第 2 段'])
})

test('no sentence number where counting inside quoted speech gives another one', () => {
  const quoted = { passage: { paragraphs: [{ paragraphId: 'q',
    text: 'They work at night. “I was afraid. Then I stopped.” The team checks the bridge. Nothing is missed. They go home.' }] } }
  assert.equal(readingProseText('见[[q|Nothing is missed]]', quoted), '见第 1 段')
  assert.equal(readingProseText('见[[q|They go home]]', quoted), '见第 1 段末句')
  assert.equal(readingProseText('见[[q|I was afraid]]', quoted), '见第 1 段第 2 句')
})

test('a paragraph that opens with a name like rPET is a new one; a lower-case rest of a page break is not', () => {
  const texts = ['Bottles are everywhere.', 'rPET is not perfect.', 'and the rest of that line.']
  const passage = { passage: { paragraphs: texts.map((text, index) => ({ paragraphId: `p${index}`, text })) } }
  assert.deepEqual(texts.map((_, index) => passagePlace(passage, `p${index}`)), ['第 1 段', '第 2 段', '第 2 段'])
})

test('the full stop inside "Ph. D." does not end a sentence (BUB-655)', () => {
  const count = text => passageSentences(text).length
  assert.equal(count('I became a mentor during my second year of Ph. D. but got little guidance. I learned only by doing.'), 2)
  assert.equal(count('He got a Ph.D. in art. He left.'), 2)
})
