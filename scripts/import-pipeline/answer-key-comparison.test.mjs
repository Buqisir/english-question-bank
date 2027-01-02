import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerKeyValuesMatch, comparePageAnswers } from './lib-answer-key-comparison.mjs'

test('page transcriptions surface conflicts and omissions in both directions', () => {
  const result = comparePageAnswers({ answers: [
    { canonicalNumber: 21, value: 'B' }, { canonicalNumber: 22, value: 'C' },
    { canonicalNumber: 24, value: 'that/which' },
  ] }, [
    { name: 'first.json', pages: ['answer-p01'], answers: { 21: 'A', 23: 'D', 24: 'which/that' } },
    { name: 'second.json', pages: ['answer-p02'], answers: { 21: 'B', 24: 'that/which' } },
  ])
  assert.deepEqual(result.conflicts.map(c => [c.key, c.first.pages, c.current.pages]),
    [['21', ['answer-p01'], ['answer-p02']]])
  assert.deepEqual(result.omitted, ['23'])
  assert.deepEqual(result.missing, [22])
  assert.deepEqual(result.mismatches.map(entry => entry.transcribed), ['A'])
})

test('national legacy matches independent transcriptions by question identity', () => {
  const written = 'question:paper-test:21'
  const editing = 'question:paper-test:error-correction:1'
  const result = comparePageAnswers({
    profileId: 'national-legacy', listening: { answers: [{ canonicalNumber: 1, value: 'A' }] },
    answers: [{ canonicalNumber: 21, questionId: written, value: 'B' },
      { canonicalNumber: 1, questionId: editing, value: 'was' }],
  }, [{ answers: { 'listening:1': 'A', [written]: 'B', [editing]: 'was' } }])
  assert.deepEqual(result.entries.map(entry => entry.questionId), ['listening:1', written, editing])
  for (const key of ['missing', 'omitted', 'conflicts', 'mismatches']) assert.deepEqual(result[key], [])
})

for (const [actual, expected] of [
  ['that / which', 'which / that'], // Nanning April 2026, question 59.
  [' THAT / which / that ', 'Which/That'],
  ['a   b / c', 'C / a b'],
  ['description(s)', 'Descriptions / description'],
  ['description(s) 或 passage', 'passage / descriptions / description'],
  ['that/that', 'that'],
  ['although/while/though', 'while / though / although'],
]) test(`slash alternatives match as sets: ${actual}`, () => {
  assert.equal(answerKeyValuesMatch(actual, expected), true)
})

for (const [actual, expected] of [
  ['that', 'which'], ['that', 'which/that'], ['that/which', 'that/what'],
  ['that/which', 'that/which/what'], ['a b / c', 'C / ab'],
  ['description(s)', 'description'], ['description(s)', 'description/descriptions/different'],
  ['some time', 'sometime'], ['that//which', 'that/which'], ['that/', 'that'],
]) test(`different or malformed answers remain mismatches: ${actual} vs ${expected}`, () => {
  assert.equal(answerKeyValuesMatch(actual, expected), false)
})

test('single-answer case, spaces and apostrophe normalization remain unchanged', () => {
  assert.equal(answerKeyValuesMatch('  SOME   Time ', 'some time'), true)
  assert.equal(answerKeyValuesMatch('it’s', "it's"), true)
  assert.equal(answerKeyValuesMatch('A', 'a'), true)
  assert.equal(answerKeyValuesMatch('model(l)ing', 'modeling/modelling'), true)
  assert.equal(answerKeyValuesMatch('model(l)ing', 'modeling'), false)
})

test('explicit Chinese English alternatives compare symmetrically as complete sets', () => {
  for (const [left, right] of [
    ['most stable或者stablest', 'most stable / stablest'],
    ['stablest 或者 most stable', 'most stable / stablest'],
    ['most stable或者stablest', 'stablest 或者 most stable'],
    ["well-known或者it's fine", "it’s fine / well-known"],
    ['one或者two/three', 'three / two / one'],
    ['look（s）或see', 'look/looks/see'],
    ['Look（s）　或  see ／ hear', 'hear / look / looks / see'],
  ]) {
    assert.equal(answerKeyValuesMatch(left, right), true, `${left} vs ${right}`)
    assert.equal(answerKeyValuesMatch(right, left), true, `${right} vs ${left}`)
  }
})

test('Chinese alternatives require complete matching sets and valid English branches', () => {
  for (const [left, right] of [
    ['most stable或者stablest', 'most stable / stable'],
    ['most stable或者stablest', 'most stable / stablest / stable'],
    ['some time', 'sometime'],
    ['或者that', 'that / other'],
    ['that或者', 'that / other'],
    ['that或者或者other', 'that / other'],
    ['that或者/other', 'that / other'],
    ['that或者other', 'that//other'],
    ['that//other', 'that//other'],
    ['答案或者其他', '答案/其他'],
    ['that或者答案', 'that / 答案'],
    ['that or other', 'that / other'],
    ['that和other', 'that / other'],
    ['that及other', 'that / other'],
  ]) {
    assert.equal(answerKeyValuesMatch(left, right), false, `${left} vs ${right}`)
    assert.equal(answerKeyValuesMatch(right, left), false, `${right} vs ${left}`)
  }
  assert.equal(answerKeyValuesMatch('答案或者其他', '答案或者其他'), true)
  assert.equal(answerKeyValuesMatch('that或者', 'that或者'), true)
})
