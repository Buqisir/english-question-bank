import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDictationSheet, DICTATION_RULE, sheetLineSegments } from '../../shared/listening-dictation/dict1.mjs'
import { dictationMaterials } from '../../shared/listening-dictation/materials.mjs'

// 自编的小材料（不放真题原文）：一段两遍的对话，第 2 句藏着第 1 题的答案，第 3 句有连读标注。
const sentence = (id, en, start, extra = {}) => ({ id, en, passes: [{ start, end: start + 2 }, { start: start + 30, end: start + 32 }], ...extra })
const analysis = {
  materials: {
    'listening-text-1': {
      segmentId: 'listening-text-1',
      questionIds: ['question:listening:1'],
      sentences: [
        sentence('s1', 'Good morning, how can I help you today?', 10, { speaker: 'W' }),
        sentence('s2', 'I would like two tickets for the concert on Friday evening.', 13, { speaker: 'M' }),
        sentence('s3', 'Sorry, but it is sold out for that night already.', 16, { speaker: 'W' }),
        sentence('s4', 'Okay.', 19, { speaker: 'M' }),
        sentence('s5', 'Then what about the show next Saturday afternoon at the museum?', 21, { speaker: 'M' }),
        sentence('s6', 'Mr Johnson says the museum is a like-minded place for music lovers.', 24, { speaker: 'W' }),
      ],
    },
  },
  questions: { 'question:listening:1': { evidence: { quote: 'I would like two tickets for the concert on Friday evening.' } } },
}
const questions = { 'question:listening:1': { questionNo: 1, options: [{ label: 'A', text: 'A film.' }, { label: 'B', text: 'A concert.' }, { label: 'C', text: 'A match.' }] } }
const answers = { 'question:listening:1': 'B' }
const marks = { 'listening-text-1': { sentences: { s3: [{ type: 'link', from: 7, to: 13, heard: 'bʌɾɪt' }, { type: 'weak', from: 30, to: 34, heard: 'ðət' }] } } }
const materials = dictationMaterials({ paperId: 'paper-test', paperTitle: '测试卷', analysis, questions, answers, marks, segmentIds: ['listening-text-1'] })

test('材料：题号、正确选项、依据、连读、段序', () => {
  assert.equal(materials.length, 1)
  assert.equal(materials[0].segmentNo, 1)
  assert.deepEqual(materials[0].questions, [{ questionNo: 1, correctOptionText: 'A concert.', evidenceQuote: analysis.questions['question:listening:1'].evidence.quote }])
  assert.equal(materials[0].marks.s3.length, 2)
})

test('同输入同输出（规则带版本号）', () => {
  const a = buildDictationSheet({ materials, mode: 'key', count: 6 })
  const b = buildDictationSheet({ materials: structuredClone(materials), mode: 'key', count: 6 })
  assert.deepEqual(a, b)
  assert.equal(a.rule, DICTATION_RULE)
})

test('选句：太短的句子不取，答案句排进来并标题号，按原文顺序', () => {
  const sheet = buildDictationSheet({ materials, mode: 'key', count: 6 })
  const ids = sheet.items.map(item => item.ref.sentenceId)
  assert.ok(!ids.includes('s4'), 'Okay. 只有 1 个词')
  assert.deepEqual(ids, [...ids].sort())
  const answer = sheet.items.find(item => item.ref.sentenceId === 's2')
  assert.deepEqual(answer.questionNumbers, [1])
  assert.equal(answer.tier, 'answer')
  assert.equal(sheet.shortBy, 6 - sheet.items.length)
})

test('关键信息：数字时间和正确选项的词先挖；句首不挖、≤1/3、间隔 ≥2 词、≤3 处', () => {
  const sheet = buildDictationSheet({ materials, mode: 'key', count: 6 })
  const answer = sheet.items.find(item => item.ref.sentenceId === 's2')
  const texts = answer.blanks.map(blank => blank.answer)
  assert.ok(texts.includes('two'))
  assert.ok(texts.includes('concert'))
  assert.equal(answer.blanks.find(blank => blank.answer === 'two').alternative, '2')
  for (const item of sheet.items) {
    const words = item.text.split(/\s+/).length
    const total = item.blanks.reduce((sum, blank) => sum + blank.wordCount, 0)
    assert.ok(item.blanks.length >= 1 && item.blanks.length <= 3)
    assert.ok(total <= Math.max(1, Math.floor(words / 3)), `${item.text} 挖了 ${total} 个词`)
    assert.ok(item.blanks.every(blank => blank.from > 0))
    assert.ok(item.blanks.every(blank => blank.wordCount <= 3))
    for (const [index, blank] of item.blanks.entries()) {
      if (!index) continue
      const between = item.text.slice(item.blanks[index - 1].to, blank.from).trim().split(/\s+/).filter(Boolean).length
      assert.ok(between >= 2, `${item.text}：两处空之间只隔 ${between} 个词`)
    }
  }
})

test('人名不挖；连字符词不拆开', () => {
  const sheet = buildDictationSheet({ materials, mode: 'key', count: 6 })
  const item = sheet.items.find(entry => entry.ref.sentenceId === 's6')
  assert.ok(item)
  assert.ok(item.blanks.every(blank => !/Johnson/.test(blank.answer)))
  assert.ok(item.blanks.every(blank => blank.answer === 'like-minded' || !/minded|like/.test(blank.answer)))
})

test('连读弱读档：标注跨到的词整块挖，答案页带音变说明', () => {
  const sheet = buildDictationSheet({ materials, mode: 'connected', count: 6 })
  assert.equal(sheet.connectedAvailable, true)
  const first = sheet.items[0]
  // 有标注的句子排在最前面取，按原文顺序排好后仍在
  const marked = sheet.items.find(item => item.ref.sentenceId === 's3')
  assert.ok(marked && first)
  assert.deepEqual(marked.blanks.map(blank => blank.answer), ['but it', 'that'])
  assert.deepEqual(marked.blanks[0].notes, [{ types: ['link'], name: '连读', heard: 'bʌɾɪt' }])
  // 没有标注的句子退回关键信息，并标出来
  assert.ok(sheet.items.filter(item => item.ref.sentenceId !== 's3').every(item => item.fallback === 'key'))
})

test('指定词档：只取命中的句子，词形还原；不够就报差几句', () => {
  const sheet = buildDictationSheet({ materials, mode: 'words', count: 6, words: ['ticket', 'museum'] })
  assert.deepEqual(sheet.items.map(item => item.blanks.map(blank => blank.answer)), [['tickets'], ['museum'], ['museum']])
  assert.equal(sheet.shortBy, 3)
})

test('整句听写：不挖空，给首词和词数', () => {
  const sheet = buildDictationSheet({ materials, mode: 'whole', count: 6 })
  assert.ok(sheet.items.every(item => item.blanks.length === 0 && item.firstWord && item.wordCount >= 6))
})

test('老师换掉一句：exclude 后由下一句补上', () => {
  const before = buildDictationSheet({ materials, mode: 'key', count: 6 })
  const after = buildDictationSheet({ materials, mode: 'key', count: 6, exclude: ['s2'] })
  assert.ok(!after.items.some(item => item.ref.sentenceId === 's2'))
  assert.equal(after.items.length, before.items.length - 1)
})

test('难度辅助：词数默认印，首字母默认不印', () => {
  const plain = buildDictationSheet({ materials, mode: 'key', count: 6 })
  assert.ok(plain.items.every(item => item.blanks.every(blank => blank.showWordCount && !('initial' in blank))))
  const initial = buildDictationSheet({ materials, mode: 'key', count: 6, hints: { wordCount: false, initial: true } })
  const blank = initial.items[0].blanks[0]
  assert.equal(blank.showWordCount, undefined)
  assert.equal(blank.initial, blank.answer[0])
  const line = sheetLineSegments(initial.items[0])
  assert.equal(line.filter(part => part.kind === 'blank').length, initial.items[0].blanks.length)
  assert.equal(line.filter(part => part.kind === 'text').map(part => part.text).join('').includes(blank.answer), false)
})

test('连读档：同一处两条标注合成一行；一句最多 2 处只有虚词的空', () => {
  const en = 'He has been to the park and to the shops for a day.'
  const at = word => en.indexOf(word)
  const local = [{
    paperId: 'p', segmentId: 's', sentences: [sentence('x1', en, 1)],
    marks: { x1: [
      { type: 'h_drop', from: at('has'), to: at('has') + 3, heard: 'ɪz' },
      { type: 'weak', from: at('has'), to: at('has') + 3, heard: 'ɪz' },
      { type: 'weak', from: at('to the park'), to: at('to the park') + 2, heard: 'tə' },
      { type: 'weak', from: at('and'), to: at('and') + 3, heard: 'ən' },
      { type: 'weak', from: at('for'), to: at('for') + 3, heard: 'fə' },
    ] },
  }]
  const [item] = buildDictationSheet({ materials: local, mode: 'connected', count: 6 }).items
  assert.ok(item.blanks.length <= 2, `${item.blanks.map(blank => blank.answer)}`)
  const has = item.blanks.find(blank => blank.answer === 'has')
  assert.deepEqual(has?.notes, [{ types: ['h_drop', 'weak'], name: '弱化 h、弱读', heard: 'ɪz' }])
})

test('句长：挖空档 26–40 词的句子排在 25 词以内的后面；整句听写不收超过 25 词的', () => {
  const long = 'This is a very long sentence that keeps going on and on about the weather in the city and the trains that never seem to arrive on time at all today.'
  const short = 'The museum opens at nine on Saturday mornings in summer.'
  const shorts = Array.from({ length: 6 }, (_, index) => sentence(`s${index}`, short, 5 + index * 3))
  const local = [{ paperId: 'p', segmentId: 's', sentences: [sentence('l1', long, 1), ...shorts] }]
  const full = buildDictationSheet({ materials: local, mode: 'key', count: 6 })
  assert.ok(!full.items.some(item => item.ref.sentenceId === 'l1'), '短句够数时不取长句')
  const fewer = [{ paperId: 'p', segmentId: 's', sentences: [sentence('l1', long, 1), ...shorts.slice(0, 2)] }]
  assert.deepEqual(buildDictationSheet({ materials: fewer, mode: 'key', count: 6 }).items.map(item => item.ref.sentenceId), ['l1', 's0', 's1'])
  const whole = buildDictationSheet({ materials: fewer, mode: 'whole', count: 6 })
  assert.deepEqual(whole.items.map(item => item.ref.sentenceId), ['s0', 's1'])
})
