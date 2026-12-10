import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkUnknownWords, formIndex, withinOneEdit } from './unknownWords.mjs'

const common = formIndex(['needs', 'need', 'because', 'more', 'struck', 'ranger', 'Paris', 'well-known', 'nose', 'noise'])
const full = new Set(['needs', 'need', 'because', 'more', 'struck', 'ranger', 'rangers', 'users', 'the', 'she', 'nose'])
const isKnown = (word) => full.has(word)

test('a misread letter is flagged as a candidate with same-length suggestions first', () => {
  const findings = checkUnknownWords('She needz more time beacuse of the rain.', { isKnown, commonForms: common })
  assert.deepEqual(findings.map((f) => [f.ruleId, f.level, f.word, f.suggestions]),
    [['W3.unknown-word', 'candidate', 'needz', ['needs', 'need']], ['W3.unknown-word', 'candidate', 'beacuse', ['because']]])
  assert.equal(findings[0].index, 4)
  assert.deepEqual(checkUnknownWords('a nosie room', { isKnown, commonForms: common })[0].suggestions, ['noise', 'nose'])
})

test('real words, names, short words, and pieces of hyphen/apostrophe/digit tokens pass', () => {
  assert.deepEqual(checkUnknownWords('The rangers met users. Parris said hi. well-knwn, can’tt 3rdz', { isKnown, commonForms: common }), [])
  // Unknown but nothing within one edit: not a misread, so no finding (rare words, foreign words).
  assert.deepEqual(checkUnknownWords('a zxqvbn here', { isKnown, commonForms: common }), [])
})

test('the full dictionary is required', () => {
  assert.throws(() => checkUnknownWords('needz', { commonForms: common }))
  assert.throws(() => checkUnknownWords('needz', { isKnown }))
})

test('withinOneEdit: substitute, insert, delete, neighbour swap; not identical or two edits', () => {
  for (const [a, b] of [['needz', 'needs'], ['nede', 'need'], ['need', 'needs'], ['needs', 'need'], ['beacuse', 'because']]) assert.ok(withinOneEdit(a, b), `${a}/${b}`)
  for (const [a, b] of [['need', 'need'], ['need', 'nod'], ['abcd', 'badc']]) assert.ok(!withinOneEdit(a, b), `${a}/${b}`)
})
