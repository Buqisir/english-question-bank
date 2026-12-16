import assert from 'node:assert/strict'
import test from 'node:test'
import { pastTenseOnly, senseFitsForm } from './formSense.mjs'

const spring = {
  headword: 'spring',
  forms: [
    { form: 'springs', tags: ['plural', 'present', 'singular', 'third-person'] },
    { form: 'sprang', tags: ['past', 'singular', 'third-person', 'plural'] },
    { form: 'sprung', tags: ['past', 'participle'] },
  ],
  senses: [{ senseId: 's1', pos: 'n.' }, { senseId: 's4', pos: 'v.' }],
}

test('只能当过去式的词形', () => {
  assert.equal(pastTenseOnly(spring, 'Sprang'), true)
  assert.equal(pastTenseOnly(spring, 'sprung'), false)
  assert.equal(pastTenseOnly(spring, 'springs'), false)
  assert.equal(pastTenseOnly(spring, 'spring'), false)
})

test('过去式配了名词义就当没判，配动词义照用', () => {
  assert.equal(senseFitsForm({ entry: spring, senseId: 's1' }, 'sprang'), null)
  assert.equal(senseFitsForm({ entry: spring, senseId: 's4' }, 'sprang')?.senseId, 's4')
  assert.equal(senseFitsForm({ entry: spring, senseId: 's1' }, 'springs')?.senseId, 's1')
  assert.equal(senseFitsForm(null, 'sprang'), null)
})
