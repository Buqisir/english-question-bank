import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { pronunciationsFor } from './pronunciations.mjs'

const entry = word => JSON.parse(readFileSync(new URL(`../../server/paper-dictionary/otter-data/entries/w-${word}.json`, import.meta.url), 'utf8'))
const uk = (word, ids = [], surfaces = []) => pronunciationsFor(entry(word), ids.map(id => `w:${word}#${id}`), surfaces).map(item => item.ipa.uk)

test('the reading follows the sense, not the first pronunciation', () => {
  assert.deepEqual(uk('resume', ['s2']), ['/ˈrezjumeɪ/'])
  assert.deepEqual(uk('resume', ['s1']), ['/rɪˈzjuːm/'])
  // 一份卷里两个义都有：先给例句那个义的。
  assert.deepEqual(uk('resume', ['s2', 's1']), ['/ˈrezjumeɪ/', '/rɪˈzjuːm/'])
})

test('without a sense every reading that has a meaning is given, weak forms are not', () => {
  assert.equal(uk('record').length, 2)
  assert.deepEqual(uk('be'), ['/biː/'])
  assert.deepEqual(uk('policy'), ['/ˈpɒləsi/'])
})

test('read may be the past form: both readings, but only where a verb is written read', () => {
  const senses = entry('read').senses
  const id = test => senses.find(test).senseId.split('#')[1]
  const verb = id(sense => sense.pos.startsWith('v'))
  assert.deepEqual(uk('read', [verb], ['Read']), ['/riːd/', '/red/'])
  assert.deepEqual(uk('read', [verb], ['reads']), ['/riːd/'])
  assert.deepEqual(uk('read', [id(sense => sense.pos.startsWith('n'))], ['read']), ['/riːd/'])
})
