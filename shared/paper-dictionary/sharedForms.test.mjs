import assert from 'node:assert/strict'
import test from 'node:test'
import { neighbourWords, sharedFormSide } from './sharedForms.mjs'

const adjectives = new Set(['daily', 'longer', 'social', 'dead', 'green'])
const side = (sentence, form) => {
  const at = sentence.toLowerCase().indexOf(form)
  return sharedFormSide(form, { ...neighbourWords(sentence, at, at + form.length), isAdjective: word => adjectives.has(word) })
}

test('lives、leaves 看前后的词分名词和动词（真实卷面句）', () => {
  for (const [sentence, form, expected] of [
    ['It changes our lives in many ways.', 'lives', 'noun'], ['people’s lives', 'lives', 'noun'], ['longer lives in cities', 'lives', 'noun'],
    ['Lives in the balance', 'lives', 'noun'], ['the daily lives of people', 'lives', 'noun'], ['millions of lives have been saved', 'lives', 'noun'],
    ['my brother lives in north London', 'lives', 'verb'], ['who lives in Winchester', 'lives', 'verb'], ['Lin, 55 and lives in Philadelphia', 'lives', 'verb'],
    ['her legacy lives on in us', 'lives', 'verb'], ['The leaves were bug-infested', 'leaves', 'noun'], ['through dead leaves the size', 'leaves', 'noun'],
    ['The heat leaves me drained', 'leaves', 'verb'], ['But that leaves the solo', 'leaves', 'verb'], ['the supply chain leaves a carbon', 'leaves', 'verb'],
    ['black tea leaves', 'leaves', 'noun'], ['He left. Leaves fell', 'leaves', 'noun'],
  ]) assert.equal(side(sentence, form), expected, sentence)
  assert.equal(sharedFormSide('bases', { before: 'he' }), null)
})
