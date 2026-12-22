import assert from 'node:assert/strict'
import { test } from 'node:test'
import { G1_RULE_ID, checkApplicationGivens, promisedGivens, promisedParts } from './writingGivens.mjs'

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
    const findings = checkApplicationGivens({ texts, givenRoles: [] })
    assert.equal(findings.length, 1, name)
    assert.equal(findings[0].ruleId, G1_RULE_ID)
    assert.equal(findings[0].level, 'fail')
    assert.match(findings[0].message, new RegExp(phrase), name)
    assert.ok(findings[0].excerpt.includes(phrase), `${name}: ${findings[0].excerpt}`)
  }
})

test('the excerpt is the promising sentence only', () => {
  assert.equal(promisedGivens(['注意：', '2. 开头和结尾已给出，不计入总词数。']).sentence, '2. 开头和结尾已给出，不计入总词数。')
  assert.equal(promisedGivens(['注意：\n1.词数100左右；\n2.题目和首句已为你写好。']).sentence, '2.题目和首句已为你写好。')
})

test('a box that holds every promised part passes', () => {
  for (const [name, texts] of PROMISING) assert.deepEqual(checkApplicationGivens({ texts, givenRoles: ['title', 'opening', 'closing'] }), [], name)
})

test('a notice that promises nothing passes with an empty box', () => {
  for (const texts of SILENT) assert.deepEqual(checkApplicationGivens({ texts, givenRoles: [] }), [])
  assert.deepEqual(checkApplicationGivens({ texts: [], givenRoles: [] }), [])
})

test('only the notice is read: a prompt line that mentions given points is no promise', () => {
  const prompt = ['假定你是李华，请根据已给出的要点写一封邮件，内容包括：', '（1）已列出的信息；']
  assert.deepEqual(checkApplicationGivens({ texts: [...prompt, ...SILENT[0]], givenRoles: [] }), [])
  assert.deepEqual(checkApplicationGivens({ texts: prompt, givenRoles: [] }), [], 'no notice at all')
  const findings = checkApplicationGivens({ texts: [...prompt, '注意：', '1. 词数80左右；', '2. 开头已给出。'], givenRoles: [] })
  assert.equal(findings[0]?.excerpt, '2. 开头已给出。')
})

test('a notice that follows the prompt inside one paragraph is still read', () => {
  const texts = ['你校将举办比赛，请写一篇发言稿。注意：1. 词数100左右；2. 题目和首句已为你写好。']
  assert.equal(promisedGivens(texts)?.sentence, '2. 题目和首句已为你写好。')
  assert.equal(promisedGivens(['请注意：']), null)
})

test('English notes some mock papers print', () => {
  for (const line of ['2. The beginning and the ending have been given.', '2. The title has been written for you.',
    '2. Write in the following format.', '2. Your letter should begin as follows.']) {
    assert.equal(checkApplicationGivens({ texts: ['Write a letter to Chris.', 'Notes:', '1. About 80 words;', line], givenRoles: [] }).length, 1, line)
  }
  assert.deepEqual(checkApplicationGivens({ texts: ['The format has been given.', 'Notes:', '1. About 80 words.'], givenRoles: [] }), [], 'prompt line ignored')
})

test('review counterexamples (eqb-reviewer 12-21)', () => {
  // A lower-case "note" or 「注意事项」 in the prompt is no notice head.
  assert.deepEqual(checkApplicationGivens({ texts: ['Write a note to Chris. The details are as follows:', '注意：', '1. 词数80左右。'], givenRoles: [] }), [])
  assert.deepEqual(checkApplicationGivens({ texts: ['1. 介绍活动；2. 注意事项；3. 根据已给出的图表说明。'], givenRoles: [] }), [])
  // Prompt aids given in the notice are not answer-box text.
  assert.deepEqual(checkApplicationGivens({ texts: ['注意：', '1. 词数80左右；', '2. 参考词汇已给出。'], givenRoles: [] }), [])
  // More ways to say it.
  for (const line of ['2. 开头已为你写出。', '2. 格式如下。']) assert.equal(checkApplicationGivens({ texts: ['注意：', line], givenRoles: [] }).length, 1, line)
  assert.equal(checkApplicationGivens({ texts: ['Notes: 1. About 80 words. 2. The opening and ending are given. 3. Write neatly.'], givenRoles: [] })[0]?.excerpt,
    '2. The opening and ending are given.')
})

test('each promised part is checked on its own', () => {
  const texts = ['注意：', '1. 词数100左右；', '2. 题目和首句已为你写好。']
  assert.match(checkApplicationGivens({ texts, givenRoles: ['title'] })[0].message, /却缺：开头。/u)
  assert.deepEqual(checkApplicationGivens({ texts, givenRoles: ['title', 'salutation'] }), [], 'a salutation is an opening')
  const ends = ['注意：', '2. 开头和结尾已给出，不计入总词数。']
  assert.match(checkApplicationGivens({ texts: ends, givenRoles: ['salutation'] })[0].message, /却缺：结尾。/u)
  assert.deepEqual(checkApplicationGivens({ texts: ends, givenRoles: ['opening', 'signature'] }), [])
  assert.deepEqual(checkApplicationGivens({ texts: ['注意：', '2. 请按如下格式作答。'], givenRoles: ['salutation'] }), [], 'a format needs any one part')
})

test('a part the student makes up is not a promise', () => {
  const labels = (sentence) => promisedParts(['注意：', sentence]).map((part) => part.label)
  assert.deepEqual(labels('文章的题目自拟，开头已给出。'), ['开头'])
  assert.deepEqual(labels('信的开头已给出，结尾自拟。'), ['开头'])
  assert.deepEqual(labels('题目和首句已为你写好。'), ['题目', '开头'])
})
