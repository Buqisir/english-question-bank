import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkSplicedText } from './splicedText.mjs'

const speech = 'W: Good morning. I would like to book a table for two.\nM: Certainly. What time would you like to come?'
const listening = (text, extra = {}) => ({ where: '听力第 10 段', number: 10, text, ...extra })
const sample = (text, taskType = 'application') => ({ where: '应用文范文', taskType, text })
const rules = (input) => checkSplicedText(input).map((finding) => [finding.ruleId, finding.level])
const words = (count) => Array.from({ length: count }, (_, index) => `w${String.fromCharCode(97 + index % 26)}${String.fromCharCode(97 + Math.floor(index / 26) % 26)}`).join(' ')

test('黄冈 2026-03: Chinese analysis of the next section after the last transcript fails', () => {
  const [finding] = checkSplicedText({ listening: [listening(`${speech}\n文章大意：本文是一篇应用文，介绍了四家餐厅。`)] })
  assert.equal(finding.ruleId, 'X1.foreign-text')
  assert.match(finding.excerpt, /文章大意/u)
})

test('answer rows, teaching notes and placeholders fail', () => {
  assert.deepEqual(rules({ listening: [listening(`${speech}\n21-25 ABCDA`)] }), [['X1.foreign-text', 'fail']])
  assert.deepEqual(rules({ listening: [listening(`${speech}（第20题为推断题）`)] }), [['X1.foreign-text', 'fail']])
  assert.deepEqual(rules({ samples: [sample('Dear Tom,\n[中文大意]\nYours, Li Hua')] }), [['X1.foreign-text', 'fail']])
})

test('word glosses, quoted Chinese names and sample labels pass', () => {
  assert.deepEqual(rules({
    listening: [listening(`${speech}\nM: It is an excerpt (摘录) from “萌趣小筑”.`)],
    samples: [sample('范文一\nDear Tom, come and see us.\n参考范文二\nDear Tom, I am glad to write.')],
    texts: [{ where: '第 21 题题干', text: 'What does the author mean by “萌趣小筑”?' }],
  }), [])
})

test('English only: a transcript or a sample far beyond the normal length fails', () => {
  assert.deepEqual(rules({ listening: [listening(words(700))] }), [['X2.too-long', 'fail']])
  assert.deepEqual(rules({ samples: [sample(words(341))] }), [['X2.too-long', 'fail']])
  // Two printed versions may be twice as long.
  assert.deepEqual(rules({ samples: [sample(`范文一\n${words(300)}\n范文二\n${words(300)}`)] }), [])
})

test('English only: more words than the recording can hold', () => {
  // 山东九五 2026-10 Text 8: the cut held one of the two readings.
  assert.deepEqual(rules({ listening: [listening(words(179), { seconds: 54 })] }), [['X2.more-than-recorded', 'fail']])
  assert.deepEqual(rules({ listening: [listening(words(180), { seconds: 130 })] }), [])
  // Text 1–5 is read once.
  assert.deepEqual(rules({ listening: [{ ...listening(words(30), { seconds: 10 }), number: 3 }] }), [])
  assert.deepEqual(rules({ listening: [{ ...listening(words(50), { seconds: 10 }), number: 3 }] }), [['X2.more-than-recorded', 'fail']])
})

test('English only: a passage sentence inside a transcript or a sample fails', () => {
  const passage = 'The four restaurants below welcome guests from all over the world every single day of the year.'
  const texts = [{ where: '第 21–23 题的短文', text: passage }]
  assert.deepEqual(rules({ listening: [listening(`${speech}\n${passage}`)], texts }), [['X3.repeats-other-part', 'fail']])
  assert.deepEqual(rules({ samples: [sample(passage)], texts }), [['X3.repeats-other-part', 'fail']])
})
