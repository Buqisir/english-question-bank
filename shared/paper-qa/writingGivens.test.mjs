import assert from 'node:assert/strict'
import { test } from 'node:test'
import { G1_RULE_ID, checkApplicationGivens, promisedGivens } from './writingGivens.mjs'

// Notice sentences of the 11 live papers the BUB-555 check found with an empty box (2026-12-21).
const PROMISING = [
  ['2020 全国Ⅲ', ['注意：\n1. 词数100左右；', '2. 结束语已为你写好。'], '已为你写好'],
  ['2021 全国乙', ['注意：\n1.词数100左右；', '2.题目和首句已为你写好。'], '已为你写好'],
  ['2022 全国乙', ['注意：', '1. 词数100左右；', '2. 短文的题目和首句已为你写好。'], '已为你写好'],
  ['2023 全国甲', ['注意：\n1.词数100左右；', '2.题目已为你写好。'], '已为你写好'],
  ['2023 全国乙', ['注意：', '1. 词数100左右；', '2. 开头和结尾已给出，不计入总词数。'], '已给出'],
  ['合肥一模', ['注意：', '（1）写作词数应为80左右；', '（2）请按如下格式在答题纸的相应位置作答。'], '按如下格式'],
  ['东北三校', ['注意：', '（1）词数80左右；', '（2）请按如下格式作答。'], '按如下格式'],
]

// Notices of papers whose original gives nothing (19 of the 30, e.g. 浙江卷, 2021 全国甲).
const SILENT = [
  ['注意：', '1. 写作词数应为80左右；', '2. 可适当增加细节，以使行文连贯。'],
  ['注意：', '（1）写作词数应为80左右；', '（2）请在答题纸相应位置作答。'],
]

test('a notice that promises printed givens fails when the box is empty', () => {
  for (const [name, texts, phrase] of PROMISING) {
    const findings = checkApplicationGivens({ texts, givenCount: 0 })
    assert.equal(findings.length, 1, name)
    assert.equal(findings[0].ruleId, G1_RULE_ID)
    assert.equal(findings[0].level, 'fail')
    assert.match(findings[0].message, new RegExp(phrase), name)
    assert.ok(findings[0].excerpt.includes(phrase), `${name}: ${findings[0].excerpt}`)
  }
})

test('the excerpt is the promising sentence only', () => {
  assert.equal(promisedGivens(['2. 开头和结尾已给出，不计入总词数。']).sentence, '2. 开头和结尾已给出，不计入总词数。')
  assert.equal(promisedGivens(['注意：\n1.词数100左右；\n2.题目和首句已为你写好。']).sentence, '2.题目和首句已为你写好。')
})

test('a box that already holds givens passes whatever the notice says', () => {
  for (const [, texts] of PROMISING) assert.deepEqual(checkApplicationGivens({ texts, givenCount: 2 }), [])
})

test('a notice that promises nothing passes with an empty box', () => {
  for (const texts of SILENT) assert.deepEqual(checkApplicationGivens({ texts, givenCount: 0 }), [])
  assert.deepEqual(checkApplicationGivens({ texts: [], givenCount: 0 }), [])
})
