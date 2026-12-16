import assert from 'node:assert/strict'
import test from 'node:test'
import { pastTenseOnly, senseFitsForm, verbFormOnly, verbSensesFirst } from './formSense.mjs'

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

test('只能当动词的变形（过去式、过去分词、-ing）动词义项排前面；三单/复数同形的不算', () => {
  const forms = { headword: 'spring', forms: [
    { form: 'springs', tags: ['plural', 'present', 'singular', 'third-person'] },
    { form: 'sprang', tags: ['past'] }, { form: 'sprung', tags: ['past', 'participle'] }, { form: 'springing', tags: ['participle', 'present'] }] }
  assert.equal(verbFormOnly(forms, 'Sprang'), true)
  assert.equal(verbFormOnly(forms, 'sprung'), true)
  assert.equal(verbFormOnly(forms, 'springing'), true)
  assert.equal(verbFormOnly(forms, 'springs'), false)
  assert.equal(verbFormOnly(forms, 'spring'), false)
  assert.deepEqual(verbSensesFirst([{ pos: 'n.', id: 1 }, { pos: 'v.', id: 2 }, { pos: 'n.', id: 3 }]).map(s => s.id), [2, 1, 3])
})
