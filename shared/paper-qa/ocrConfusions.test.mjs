import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkLetterForDigit, checkUnknownCapitalizedWords } from './ocrConfusions.mjs'
import { formIndex } from './unknownWords.mjs'

test('a letter read for a digit after a month or inside a number', () => {
  const hits = checkLetterForDigit('Opening on February l. The 2O24 fair ran May l5 to May 20, 10th, 3D, I said. In 1990 he left in September. I had gone.')
  assert.deepEqual(hits.map((f) => `${f.word}>${f.suggestions[0]}`), ['l>1', '2O24>2024', 'l5>15'])
})

test('a capitalized word the dictionary does not know, near a common word', () => {
  const site = new Set(['illustrated', 'library', 'children'])
  const known = new Set(['Emma', 'emma', 'Illustrated', 'illustrated', 'Library'])
  const hits = checkUnknownCapitalizedWords('Ilustrated Children Books. Emma and Ilona read at the Library.', {
    isKnown: (word) => known.has(word) || site.has(word), commonForms: formIndex(site) })
  assert.deepEqual(hits.map((f) => `${f.word}>${f.suggestions.join('/')}`), ['Ilustrated>Illustrated'])
  assert.equal(hits[0].level, 'candidate')
})
