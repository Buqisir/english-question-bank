import assert from 'node:assert/strict'
import test from 'node:test'
import { formSenseOf, pastTenseOnly, senseFitsForm, verbFormOnly, verbSensesFirst } from './formSense.mjs'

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

test('词形等于某个义项的 form：两条都列，前一个词是冠词/所有格/修饰语时 form 义项在前，否则动词义在前', () => {
  const experience = { headword: 'experience', senses: [
    { senseId: 's1', pos: 'n.', glossZh: '亲身经历' }, { senseId: 's3', pos: 'v.', glossZh: '亲身经历' },
    { senseId: 's4', pos: 'adj.', glossZh: '有经验的', form: 'experienced' },
  ] }
  for (const before of ['An', 'the', 'very', 'highly', "Tom's", 'students’', 'their']) {
    const picked = formSenseOf(experience, 'Experienced', before)
    assert.equal(picked?.first.senseId, 's4', before)
    assert.equal(picked?.second?.senseId, 's3', before)
  }
  for (const before of ['he', 'I', '', undefined, 'was']) {
    const picked = formSenseOf(experience, 'experienced', before)
    assert.equal(picked?.first.senseId, 's3', String(before))
    assert.equal(picked?.second?.senseId, 's4', String(before))
  }
  const exhaust = { senses: [{ senseId: 'v1', pos: 'v.' }, { senseId: 'a', pos: 'adj.', form: 'exhausted' }] }
  assert.equal(formSenseOf(exhaust, 'exhausted', 'felt')?.first.senseId, 'a')
  assert.equal(formSenseOf(exhaust, 'exhausted', 'became')?.first.senseId, 'a')
  const require = { senses: [{ senseId: 'v1', pos: 'v.' }, { senseId: 'a', pos: 'adj.', form: 'required' }] }
  assert.equal(formSenseOf(require, 'required', 'is')?.first.senseId, 'v1')
  assert.equal(formSenseOf(require, 'required', 'were')?.first.senseId, 'v1')
  const nounOnly = { senses: [{ senseId: 'n1', pos: 'n.' }, { senseId: 'a', pos: 'adj.', form: 'skilled' }] }
  assert.equal(formSenseOf(nounOnly, 'skilled', 'he')?.first.senseId, 'n1')
  const alone = { senses: [{ senseId: 'a', pos: 'adj.', form: 'skilled' }, { senseId: 'x', pos: 'adv.' }] }
  assert.deepEqual([formSenseOf(alone, 'skilled', 'he')?.first.senseId, formSenseOf(alone, 'skilled', 'he')?.second], ['a', null])
  assert.equal(formSenseOf(experience, 'experiences'), null)
  assert.equal(formSenseOf(experience, 'experience'), null)
  assert.equal(formSenseOf(null, 'experienced'), null)
})
