import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isLongParagraph, judgeLayoutText, looksLikeTitle, optionPeriodsDiffer, pageMarksIn, repeatedPageTops } from './dataText.mjs'

test('option full stops must agree; a question or exclamation mark is left out', () => {
  assert.equal(optionPeriodsDiffer(['To go home.', 'To stay there.', 'To leave early.', 'To call him']), true)
  assert.equal(optionPeriodsDiffer(['Go home.', 'Stay.', 'Leave.', 'Call him.']), false)
  assert.equal(optionPeriodsDiffer(['happy', 'sad', 'angry', 'calm']), false)
  assert.equal(optionPeriodsDiffer(['Why the Future Misleads Us', 'Who Pays for Consumption?', 'A New Way', 'The End']), false)
  assert.equal(optionPeriodsDiffer(['At 9 a.m.', 'At noon', 'At 3 p.m.', 'In the U.S.']), false)
  assert.equal(optionPeriodsDiffer(['He said “yes.”', 'He said “no”']), true)
})

test('a long paragraph and a line that reads like a title', () => {
  assert.equal(isLongParagraph('word '.repeat(181)), true)
  assert.equal(isLongParagraph('word '.repeat(100)), false)
  assert.equal(isLongParagraph('字'.repeat(1000)), false)
  assert.equal(looksLikeTitle('The Power of Small Things'), true)
  assert.equal(looksLikeTitle('The power of small things'), false)
  assert.equal(looksLikeTitle('It Was a Good Day.'), false)
  assert.equal(looksLikeTitle('Introduction'), false)
})

test('the walk keeps every measured finding and drops only the words that pass', () => {
  assert.deepEqual(judgeLayoutText([
    { rule: 'W9.broken-image', level: 'fail', src: 'a' },
    { judge: { periods: ['One.', 'Two'] }, rule: 'W4.option-period-mismatch', level: 'fail', q: '1' },
    { judge: { periods: ['One', 'Two'] }, rule: 'W4.option-period-mismatch', level: 'fail', q: '2' },
    { judge: { long: '' }, rule: 'W8.paragraph-not-split' },
    { judge: { title: 'A Day Out' }, rule: 'W12.title-as-body', text: 'A Day Out' },
  ]), [
    { rule: 'W9.broken-image', level: 'fail', src: 'a' },
    { rule: 'W4.option-period-mismatch', level: 'fail', q: '1' },
    { rule: 'W12.title-as-body', text: 'A Day Out' },
  ])
})

test('a line on top of three pages is a page mark; two pages are not enough', () => {
  const page = (...texts) => ({ orderedItems: texts.map((text) => ({ text })) })
  const marks = repeatedPageTops({ documents: [{ pages: [page('Lee ee ee', 'Text 6'), page('Lee ee ee\nM: Hi.'), page('', 'Lee ee ee'), page('Part A'), page('Part A')] }] })
  assert.deepEqual([...marks], ['Lee ee ee'])
  assert.deepEqual(pageMarksIn('W: Hello.\nLee ee ee\nM: Hi.', marks), ['Lee ee ee'])
  assert.deepEqual(pageMarksIn('W: Lee ee ee is odd.', marks), [])
  assert.equal(repeatedPageTops(undefined).size, 0)
})
