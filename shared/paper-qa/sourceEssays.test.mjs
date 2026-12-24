import assert from 'node:assert/strict'
import { test } from 'node:test'
import { E1_RULE_ID, E2_RULE_ID, E3_RULE_ID, E4_RULE_ID, checkSourceEssays, essayTextStart } from './sourceEssays.mjs'

let declared = []
const check = (...entries) => checkSourceEssays({ groups: [{ groupId: 'g', essays: { entries: entries.map(([sourceLabel, text, more], index) => ({
  referenceId: `r${index}`, sourceLabel, paragraphs: [{ text }], ...more })) } }], writingRoleDeclarations: declared }).map(finding => finding.ruleId)

test('an essay whose first line went into its label is reported', () => {
  assert.deepEqual(check(['【答案】When it comes to ocean, its pollution is serious. World Ocean Day, falling on', 'June 8th, is aimed at raising awareness.']), [E1_RULE_ID])
  assert.deepEqual(check(['【答案】Dear Michael,', 'Good news!']), [E1_RULE_ID])
  assert.deepEqual(check(['Early the next morning, I dragged the cardboard down.', 'through tall grass as I set up a chair.']), [E1_RULE_ID])
  assert.deepEqual(check(['【答案】', 'values, respect for elders, and social harmony.']), [E1_RULE_ID])
})

test('a later paragraph stored as its own essay is reported, two real essays are not', () => {
  assert.deepEqual(check(['【答案】参考范文', 'I ran back to Gunter.'], ['Para 2', 'Four days later, I called him.']), [E2_RULE_ID])
  assert.deepEqual(check(['【参考范文】', 'With AI’s help, Mira began.'], ['第二节：读后续写（满分25分）', 'With AI’s help, Mira began.']), [])
})

test('printed labels in English, paragraph labels and our own essays pass', () => {
  assert.deepEqual(check([null, 'Dear Sam,'], ['【答案】One possible version:', 'Dear Chris,'], ['Possible Version 2', 'Dear Sam,'],
    ['【答案】参考范文', 'paragraph1:'], ['【答案】This label is ours alone here', 'lower case', { provenance: 'unofficial' }]), [])
})

test('a label or a second essay the author checked against the page passes', () => {
  const label = '参考例文（文章来源 Chicken soup for the teenage soul）'
  assert.deepEqual(check([label, 'I ran.']), [E1_RULE_ID])
  declared = [{ quote: label, labelText: label }, { quote: 'Para 2', continuesSample: false }]
  assert.deepEqual(check([label, 'I ran.'], ['Para 2', 'Four days later, I called him.']), [])
  declared = []
})

test('an essay the author declared but the capture dropped is reported', () => {
  const file = { groups: [{ groupId: 'g', taskType: 'application', essays: { state: 'not_supplied', entries: [] } }],
    writingRoleDeclarations: [{ role: 'sample-heading', taskType: 'application', quote: '【答案】Learning English Beyond the' }] }
  assert.deepEqual(checkSourceEssays(file).map(finding => finding.ruleId), [E3_RULE_ID])
  assert.deepEqual(checkSourceEssays({ ...file, writingRoleDeclarations: [] }), [])
})

test('the materialized essay must follow a corrected declaration', () => {
  const role = (quote, more) => ({ role: 'sample-heading', taskType: 'application', quote, ...more })
  const split = role('【答案】Dear Sam, I am', { labelText: '【答案】' })
  const later = role('Para 2', { continuesSample: true })
  const rules = (declarations, official, second = []) => checkSourceEssays({ writingRoleDeclarations: declarations, groups: [{ groupId: 'g', taskType: 'application',
    essays: { entries: [{ sourceLabel: '【答案】', paragraphs: [{ text: 'Dear Sam, I am writing.' }] }, ...second] } }] }, new Map([['g', official]])).map(finding => finding.ruleId)
  assert.deepEqual(rules([split], 'writing.\nLi Hua'), [E4_RULE_ID])
  assert.deepEqual(rules([split, later], 'Dear Sam, I am\nwriting.\nLi Hua'), [E4_RULE_ID])
  assert.deepEqual(rules([split, later], 'Dear Sam,  I am\nwriting.\nPara 2\nLi Hua'), [])
  assert.deepEqual(rules([split], 'Dear Sam, I am\nwriting.', [{ sourceLabel: 'Possible Version 2', paragraphs: [{ text: 'Dear Tom,' }] }]), [],
    'a second sample after a declared rubric is not in the stored essay by design')
  assert.deepEqual(rules([split], null), [], 'no stored essay to compare')
  assert.deepEqual(rules([role('【答案】')], 'writing.'), [], 'papers without the new facts are left alone')
})

test('the proposed label keeps a year, dots and quotation marks with the essay', () => {
  for (const [line, label] of [['【答案】1976 was a year', '【答案】'], ['【答案】…she ran', '【答案】'], ['【答案】’Tis so', '【答案】'],
    ['范文1 Dear Sam,', '范文1 '], ['Possible version 2: Dear Sam,', 'Possible version 2: ']]) assert.equal(line.slice(0, essayTextStart(line)), label, line)
})
