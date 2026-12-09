import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkGrammarAnswerCase } from './answerKey.mjs'

// Excerpts from the 2026-12-08 online walk-through (2020 浙江 1 月, 2021 浙江 1 月, 2021Ⅰ, 2022Ⅱ, 2023Ⅱ).
const zj2020 = [
  'This aging of the population is driven __59__ two factors. The first is declining birth rates, which means old generations are large __60__ (compare) to younger generations. This is __62__ (particular) true in the US.',
  'It’s also that they are on average healthier __65__ more productive for longer.',
]

test('a capitalized answer in the middle of a sentence fails with a lower-case suggestion', () => {
  const findings = checkGrammarAnswerCase({ paragraphs: zj2020, answers: { 59: 'by', 60: 'Compared', 62: 'particularly', 65: 'And' } })
  assert.deepEqual(findings.map((finding) => [finding.questionNo, finding.suggested]), [[60, 'compared'], [65, 'and']])
  assert.equal(findings[0].ruleId, 'A1.grammar-answer-capitalized-mid-sentence')
  assert.equal(findings[0].level, 'fail')
})

test('a blank after a full stop, question mark, colon or opening quote may start with a capital', () => {
  const paragraphs = [
    '__56__ (inspire) by the popular Beatles’ song “The Long and Winding Road”. So, what are they learning? __63__ (basic), they learn.',
    'He said, “__57__ boy is fine.” Then: __58__ came.',
  ]
  assert.deepEqual(checkGrammarAnswerCase({ paragraphs, answers: { 56: 'Inspired', 63: 'Basically', 57: 'The', 58: 'Nobody' } }), [])
})

test('names, I and acronyms keep their capital mid-sentence', () => {
  const paragraphs = ['People in the US like Monday. We visited __60__ last year, and __61__ think the __62__ helped.']
  assert.deepEqual(checkGrammarAnswerCase({ paragraphs, answers: { 60: 'Monday', 61: 'I', 62: 'UN' } }), [])
})

test('a capitalized hint asks for a proper adjective, which keeps its capital', () => {
  const paragraphs = ['He loves __56__ (China) food and __57__ (Europe) cities, but __58__ (compare) with them ours are small.']
  assert.deepEqual(checkGrammarAnswerCase({ paragraphs, answers: { 56: 'Chinese', 57: 'European', 58: 'Compared' } }).map((finding) => finding.questionNo), [58])
})

test('alternatives are checked one by one and get no single suggestion', () => {
  const paragraphs = ['the countries __62__ had higher BMIs']
  const [finding] = checkGrammarAnswerCase({ paragraphs, answers: new Map([[62, 'Studied/studied']]) })
  assert.equal(finding.questionNo, 62)
  assert.equal(finding.suggested, null)
  assert.deepEqual(checkGrammarAnswerCase({ paragraphs, answers: { 62: 'studied' } }), [])
})
