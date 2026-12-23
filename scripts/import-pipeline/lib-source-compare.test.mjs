// Fails if a source page is put beside a product page that does not carry its text, or a source page
// nobody carries is dropped without a word (BUB-627).
import assert from 'node:assert/strict'
import test from 'node:test'
import { pairPages } from './lib-source-compare.mjs'

const words = (from, count) => Array.from({ length: count }, (_, i) => `w${String.fromCharCode(97 + ((from + i) % 26))}${String.fromCharCode(97 + Math.floor((from + i) / 26))}`).join(' ')

test('a source page is paired with every product page that carries its text, in order', () => {
  const source = [words(0, 100), words(100, 100)]
  const product = [words(0, 60), words(60, 80), words(140, 60)]
  assert.deepEqual(pairPages(source, product), [
    { source: 0, product: 0 }, { source: 0, product: 1 }, { source: 1, product: 1 }, { source: 1, product: 2 },
  ])
})

test('a source page nobody carries stays in the list without a partner; shared common words do not pair', () => {
  const source = [words(0, 60), 'the school the book the of and in to a teacher lost']
  const product = [`${words(0, 60)} to and of school in the lost book`]
  assert.deepEqual(pairPages(source, product), [{ source: 0, product: 0 }, { source: 1, product: null }])
})
