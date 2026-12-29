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

test('notes, pauses and question numbers printed beside a transcript fail; a gloss inside the speech passes', () => {
  for (const line of ['◆ fit in', '★ the University of Cambridge', '①本句中', 'W: That is it(Q12).', '停10秒', 'W: Bottoms up! （停10秒）', '4. M: Hello.', '5 M: Hello.', '（播报结束22:29）', '（停顿10秒）', '（10秒）', '12．W: Hello.']) {
    assert.deepEqual(rules({ listening: [listening(`${speech}\n${line}`)] }), [['X1.foreign-text', 'fail']], line)
  }
  assert.deepEqual(rules({ listening: [listening('W: Hand out the flyers（传单）.\nM: Room 4. My name is “小李”. It costs 3. M is my size.\n男：OK. 女士：Hello.')] }), [])
  assert.deepEqual(rules({ listening: [listening('\n10. Hi, friends from America!')] }), [['X1.foreign-text', 'fail']])
  assert.deepEqual(rules({ listening: [listening('M: It leaves from Gate\n2. That is also a popular route.')] }), [], 'a wrapped line')
  // Outside a transcript a marker may be the paper's own.
  assert.deepEqual(rules({ texts: [{ where: '第 21 题的短文', text: '★ Free entry\n① Read it first.' }] }), [])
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

test('every spliced run is its own finding, so a decision on a printed mark does not cover the rest', () => {
  const before = checkSplicedText({ listening: [listening(`【音乐】\n${speech}`)] })
  const after = checkSplicedText({ listening: [listening(`【音乐】\n${speech}\n文章大意：本文介绍了四家餐厅。`)] })
  assert.equal(after.length, 2)
  assert.equal(after[0].excerpt, before[0].excerpt)
  // Text spliced in right after the mark changes the finding.
  const longer = checkSplicedText({ listening: [listening(`【音乐】\n文章大意：本文介绍了四家餐厅，${'分别写了位置、菜品和价格。'.repeat(8)}\n${speech}`)] })
  assert.notEqual(longer[0].excerpt, before[0].excerpt)
  const one = 'The four restaurants below welcome guests from all over the world every single day.'
  const two = 'Every visitor gets a small map and a free drink at the front door on arrival.'
  assert.equal(rules({ listening: [listening(`${one}\n${speech}\n${two}`)], texts: [{ where: '第 21–23 题的短文', text: `${one} ${two}` }] })
    .filter(([ruleId]) => ruleId.startsWith('X3')).length, 2)
})

test('comments on a sample, notes in brackets and answer lists fail; years, sizes and contractions pass', () => {
  assert.deepEqual(rules({ samples: [sample('范文点评：语言流畅，结构清晰\nDear Tom, come.')] }), [['X1.foreign-text', 'fail']])
  assert.deepEqual(rules({ listening: [listening(`${speech}（解析：由第二段可知）`)] }), [['X1.foreign-text', 'fail']])
  assert.deepEqual(rules({ listening: [listening("W: It's 本题考查细节理解 that's all.")] }), [['X1.foreign-text', 'fail']])
  assert.deepEqual(rules({ listening: [listening(`${speech}\n21. A 22. B 23. C`)] }), [['X1.foreign-text', 'fail']])
  assert.deepEqual(rules({ samples: [sample('作文评分标准：内容完整占五分\nDear Tom, come.')] }), [['X1.foreign-text', 'fail']])
  assert.deepEqual(rules({ texts: [{ where: '第 22 题的短文', text: 'He was moved by“萌趣小筑”and left.' }] }), [])
  assert.deepEqual(rules({ texts: [{ where: '第 21 题的短文', text: 'It was built in 60-50 BCE.\nBring 10-12 BAGS.\nHe has 3. A dog.' }] }), [])
})

test('one sample inside the other fails', () => {
  const text = 'I am writing to invite you to join our summer camp by the sea next month.'
  assert.deepEqual(rules({ samples: [sample(text), { where: '续写范文', taskType: 'continuation', text: `She smiled.\n${text}` }] }).map(([ruleId]) => ruleId),
    ['X3.repeats-other-part'])
})

test('a long run of open brackets stays fast', () => {
  const started = performance.now()
  checkSplicedText({ texts: [{ where: 'x', text: '['.repeat(100_000) }] })
  assert.ok(performance.now() - started < 1000)
})
