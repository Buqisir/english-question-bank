import assert from 'node:assert/strict'
import test from 'node:test'
import { neighbourWords, sharedFormSide } from './sharedForms.mjs'
import { capitalisedMidSentence } from './wordToken.mjs'

const names = new Set(['tom', 'becca', 'fred', 'withered', 'josé'])
const adjectives = new Set(['frank', 'longer', 'social', 'dead', 'green'])
const side = (sentence, form) => {
  const at = sentence.toLowerCase().indexOf(form)
  return sharedFormSide(form, { ...neighbourWords(sentence, at, at + form.length), isAdjective: word => adjectives.has(word),
    canDescribe: word => adjectives.has(word) || ['american', 'african', 'mark', 'veteran', 'western'].includes(word), isKnown: word => !names.has(word) })
}

test('lives、leaves 看前后的词分名词和动词（真实卷面句）', () => {
  for (const [sentence, form, expected] of [
    ['It changes our lives in many ways.', 'lives', 'noun'], ['people’s lives', 'lives', 'noun'], ['longer lives in cities', 'lives', 'noun'],
    ['Lives in the balance', 'lives', 'noun'], ['the daily lives of people', 'lives', 'noun'], ['millions of lives have been saved', 'lives', 'noun'],
    ['my brother lives in north London', 'lives', 'verb'], ['who lives in Winchester', 'lives', 'verb'], ['Lin, 55 and lives in Philadelphia', 'lives', 'verb'],
    ['her legacy lives on in us', 'lives', 'verb'], ['The leaves were bug-infested', 'leaves', 'noun'], ['through dead leaves the size', 'leaves', 'noun'],
    ['The heat leaves me drained', 'leaves', 'verb'], ['But that leaves the solo', 'leaves', 'verb'], ['the supply chain leaves a carbon', 'leaves', 'verb'],
    ['black tea leaves', 'leaves', 'noun'], ['He left. Leaves fell', 'leaves', 'noun'],
    ['Tom lives with his parents.', 'lives', 'verb'], ['Becca leaves at nine.', 'leaves', 'verb'], ['When not on duty, Hunter lives comfortably', 'lives', 'verb'],
    ['He was born blind and lives with ongoing pain', 'lives', 'verb'], ['Saving lives is their job.', 'lives', 'noun'],
    ['Saving lives with new drugs', 'lives', 'noun'], ['They save lives in Africa', 'lives', 'noun'], ['Green leaves fell', 'leaves', 'noun'],
    ['They saved American lives.', 'lives', 'noun'], ['Millions of African lives', 'lives', 'noun'], ['In Canada, leaves turn red', 'leaves', 'noun'],
    ['In London, lives were lost', 'lives', 'noun'], ['In October leaves fall', 'leaves', 'noun'], ['Our daily lives with phones', 'lives', 'noun'],
    ['rebuild their own lives with help', 'lives', 'noun'], ['my friend Grace leaves early', 'leaves', 'verb'],
    ['a veteran lives alone', 'lives', 'verb'], ['The American lives in Paris', 'lives', 'verb'], ['many Western lives were lost', 'lives', 'noun'],
    ['My friend Mark leaves early', 'leaves', 'verb'], ['my friend Frank leaves early', 'leaves', 'verb'], ['Fred lives next door', 'lives', 'verb'], ['Withered leaves fell', 'leaves', 'noun'],
    ['José lives next door', 'lives', 'verb'], ['When Will Fall Leaves Peak For You?', 'leaves', 'noun'], ['The Intellectual Lives of Children', 'lives', 'noun'],
  ]) assert.equal(side(sentence, form), expected, sentence)
  assert.equal(sharedFormSide('bases', { before: 'he' }), null)
})

test('句中大写又查不到的词当人名地名；句首、标题冒号后和全大写的不算', () => {
  for (const [sentence, word, expected] of [
    ['He met Rossi in Rome.', 'Rossi', true], ['a man from Mālama, Kona said', 'Kona', true], ['It was Dr. Puett who spoke.', 'Puett', true],
    ['‘Henderson left,’ he said.', 'Henderson', false], ['He left. Henderson stayed.', 'Henderson', false], ['Rossi left.', 'Rossi', false],
    ['W: Rossi, come here.', 'Rossi', false], ['What is it? A. Rossi', 'Rossi', false], ['49 Rossi', 'Rossi', false],
    ['—Rossi!', 'Rossi', false], ['Samuel L. Jackson said', 'Jackson', true], ['by J. K. Rowling', 'Rowling', true], ['met café Rossi', 'Rossi', true], ['saw Élodie there', 'Élodie', true], ['the FDA said', 'FDA', false], ['He said, “Yeah.”', 'Yeah', false], ['She said\nRossi left', 'Rossi', false],
  ]) {
    const at = sentence.indexOf(word)
    assert.equal(capitalisedMidSentence(sentence, at, at + word.length), expected, sentence)
  }
})
