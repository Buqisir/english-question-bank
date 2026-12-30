import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { accountNames, compareReadings, printedAnswers, settledText, wholePageReason } from './lib-dual-reading.mjs'
import { DUAL_FLAGS, againstDrafts, answersFile, askedDualAnswers, leftoverProblems, leftoverWorker, printedLines, settleDualAnswers } from './dual-answers.mjs'

const SIZE = { width: 1190, height: 1684 }
// One printed row at line `at`; the words of the first reading lie side by side over the box of the second.
const box = (at, left = 100, right = 900) => ({ left, top: 200 + at * 40, right, bottom: 226 + at * 40 })
function page(rows) {
  let number = 0
  const words = rows.flatMap(([first], at) => (first ? first.split(' ') : []).map((text, index, all) => {
    const { left, top, right, bottom } = rows[at][2] ?? box(at)
    const width = (right - left) / all.length
    return { number: number += 1, text, line: `1:1:${at}`, box: { left: left + index * width, top, width: width - 4, height: bottom - top } }
  }))
  return { words, second: rows.flatMap(([, second], at) => (second ? [{ text: second, score: 0.99, box: rows[at][2] ?? box(at) }] : [])) }
}
const words = new Set('she put the corn in a dish com for sale it was time to go'.split(' '))
const dictionary = { known: word => words.has(word), common: word => words.has(word) }
const states = (rows, extra = {}) => compareReadings({ ...page(rows), ...SIZE, ...extra }).rows.map(({ state }) => state)
const texts = (rows, extra = {}) => compareReadings({ ...page(rows), ...SIZE, ...extra }).rows.map(({ text }) => text)

test('a row both recognizers read the same is settled, spaces and quote marks aside', () => {
  assert.deepEqual(texts([["W: That's very kind of you.", 'W:That’s very kind of you.'], ['故选 C 。', '故选C。'], ['1-5 ABCBA', '1-5ABCBA']]),
    ['W: That’s very kind of you.', '故选C。', '1-5 ABCBA'])
  assert.equal(settledText('He said, "Go home."', 'He said, "Go home."'), 'He said, “Go home.”')
})

test('one different character sends the row to a person', () => {
  assert.deepEqual(states([['1-5 ABCBA', '1-5 ABCDA'], ['We won', ''], ['A post', 'Apost']]), ['differs', 'differs', 'spaces'])
})

test('the third reading only counts when it spells what the second one read', () => {
  const rows = [['the com field', 'the corn field']]
  const third = text => text.split(' ').map((part, index) => ({ text: part, box: { left: 120 + index * 200, top: 202, width: 150, height: 20 } }))
  assert.deepEqual(states(rows, { third: third('the corn field') }), ['agrees'])
  assert.deepEqual(states(rows, { third: third('the com field') }), ['differs'])
})

test('what both recognizers are known to misread together goes to a person', () => {
  const both = text => [text, text]
  assert.deepEqual(states([both('she put the com in a dish')], { dictionary }), ['word']) // 2021 新高考Ⅱ: corn
  assert.deepEqual(states([both('金属一原文未比较')]), ['odd']) // 南开 2026 二模: 金属—原文
  assert.deepEqual(states([both('根据自已的经历')]), ['odd'])
  assert.deepEqual(states([both('three types of decisions in life.（这将决定')]), ['odd']) // 湖南教研联盟 2026-04: life…（
  assert.deepEqual(states([both('W: ‘That’s a relief.')]), ['odd']) // 南开 2024-10: no quote is printed
  assert.deepEqual(states([both('1-5 ABCB')]), ['range'])
  assert.deepEqual(states([both('it was 41 time to go')], { dictionary }), ['blank'])
  assert.deepEqual(states([both('it was time to go')], { dictionary, rules: [{ left: 200, right: 500, top: 224, bottom: 226 }] }), ['underlined'])
  assert.deepEqual(states([both('第一段的内容'), both('一、写作思路'), both('it was time to go')], { dictionary }), ['agrees', 'agrees', 'agrees'])
})

test('the account on the page is left out whatever its name, and a row with a name seen once goes to a person', () => {
  const second = ['Text 3微信公众号朝文道CwD', '故选 F。微信公众号朝文道CwD', '微信公众号IAI English']
  const accounts = accountNames(second)
  assert.deepEqual(accounts, ['朝文道CwD'])
  const read = compareReadings({ ...page([['Text 3 微 信 公 众 号 朝文道CwD', second[0]], ['故选 F。 微信公众号 朝文道CwD', second[1]], ['微信公众号IAI English', second[2]]]), ...SIZE, accounts })
  assert.deepEqual(read.rows.map(({ state, text }) => text ?? state), ['Text 3', '故选F。', 'furniture'])
  assert.deepEqual(states([['Text 3 微信公众号朝文道CwD', second[0]]]), ['odd'])
})

test('tables, unread print, missed lines and pages that mostly differ stay with the proofreaders', () => {
  const read = rows => ({ ...compareReadings({ ...page(rows), ...SIZE }), height: SIZE.height })
  const good = read([['1-5 ABCBA', '1-5 ABCBA']])
  assert.equal(wholePageReason(good), null)
  assert.equal(wholePageReason({ ...good, bars: [{}, {}], rules: [{}, {}] }), '有表格')
  assert.equal(wholePageReason({ ...good, ink: [box(9)] }), '有两套都没认的图或字')
  assert.equal(wholePageReason(read([['1-5 ABCBA', '1-5 ABCBA'], ['', 'He left.']])), '第一套漏了 1 行')
  assert.equal(wholePageReason(read([['如图所示', '如图所示']])), '文字提到图（如图）')
  assert.equal(wholePageReason(read([['One.', 'Two.'], ['Three.', 'Four.'], ['Five.', 'Five.']])), '两套多半对不上')
})

test('a column of speaker labels read as one tall word does not tie the rows together', () => {
  const { words, second } = page([['Is it far?', 'M: Is it far?'], ['Not at all.', 'W: Not at all.'], ['Good.', 'M: Good.'], ['第一段', '第一段']])
  const label = { number: 99, text: 'zZez', line: '9:1:1', box: { left: 60, top: 200, width: 30, height: 110 } }
  const { rows } = compareReadings({ words: [...words, label], second: second.map(line => ({ ...line, box: { ...line.box, left: 60 } })), ...SIZE })
  assert.deepEqual(rows.map(({ state, second }) => `${state} ${second}`), ['differs M: Is it far?', 'differs W: Not at all.', 'differs M: Good.', 'agrees 第一段', 'furniture '])
  assert.deepEqual(printedLines(rows).length, 4)
})

test('rows are put in page order; columns are left to a person', () => {
  const row = (id, at, left, right) => ({ id, box: box(at, left, right) })
  const order = rows => printedLines(rows)?.map(line => line.map(({ id }) => id).join('+')) ?? null
  assert.deepEqual(order([row('b', 1), row('c', 2), row('a', 0)]), ['a', 'b', 'c'])
  assert.deepEqual(order([row('1-5', 0, 100, 300), row('6-10', 0, 400, 600), row('next', 1)]), ['1-5+6-10', 'next'])
  assert.equal(order([row('l1', 0, 100, 300), row('l2', 1, 100, 300), row('r1', 0, 400, 600), row('r2', 1, 400, 600)]), null)
})

test('printed answers: a number with two different answers is reported, not chosen', () => {
  assert.deepEqual(printedAnswers(['1-3 ABC', '56. to realize 57. are', '29. A', '29. D 细节理解题']),
    { answers: { 1: 'A', 2: 'B', 3: 'C', 29: 'A', 56: 'to realize', 57: 'are' }, conflicts: [{ number: 29, first: 'A', later: 'D' }] })
})

test('the switch takes on or check, and is off without it', () => {
  assert.equal(askedDualAnswers(['--audio', 'x.mp3']), null)
  assert.equal(askedDualAnswers(['--dual-answers', 'check']), 'check')
  assert.throws(() => askedDualAnswers(['--dual-answers']), /只收 on/u)
})

// A paper whose answer page was compared: two settled key rows on one line, one row to look at, a footer.
function workshop(t) {
  const work = mkdtempSync(path.join(os.tmpdir(), 'dual-answers-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const write = (file, value) => { mkdirSync(path.dirname(path.join(work, file)), { recursive: true }); writeFileSync(path.join(work, file), JSON.stringify(value)) }
  const key = 'official-answers-2-p01'
  const read = page([['1-3 ABC', '1-3 ABC', box(0, 100, 300)], ['4-5 DA', '4-5 DA', box(0, 400, 600)], ['56. walkcd', '56. walked'], ['He left | quietly.', 'He left quietly.'], ['第2页 共5页', '第2页共5页', { left: 400, top: 1600, right: 700, bottom: 1626 }]])
  const { rows } = compareReadings({ ...read, ...SIZE })
  write('trace.json', { pages: [{ documentId: 'official-answers-2', page: 1, key, imagePath: 'p.png', words: read.words }] })
  write('fast/dual-answers/pages.json', { pages: [{ key, reason: null, rows: rows.map(row => ({ id: `2p01-w${row.words[0]}`, ...row })) }], missing: [], doubled: [], sheets: ['rows-1.png'] })
  return { work, write, draft: () => JSON.parse(readFileSync(path.join(work, 'drafts', `${key}.json`))), flags: () => JSON.parse(readFileSync(path.join(work, 'source-flags', DUAL_FLAGS))) }
}

test('the worker is asked about the rows left over only, and its file is checked before anything uses it', t => {
  const { work } = workshop(t)
  const { prompt, output } = leftoverWorker({ work, paperId: 'paper-x' })
  assert.match(prompt, /^2p01-w5 \| 两套读得不一样 \| 甲：56\. walkcd ‖ 乙：56\. walked$/mu)
  assert.doesNotMatch(prompt, /quietly/u)
  assert.deepEqual(leftoverProblems({ work }), ['还没有 answers.json'])
  const says = rows => { writeFileSync(output, JSON.stringify({ rows })); return leftoverProblems({ work }) }
  assert.deepEqual(says({}), ['2p01-w5 没写'])
  assert.deepEqual(says({ '2p01-w5': '丙' }), ['2p01-w5 没写清：要「甲」「乙」、text 或 drop'])
  assert.deepEqual(says({ '2p01-w5': '乙', '2p01-w9': '乙' }), ['没有 2p01-w9 这一行'])
  assert.deepEqual(says({ '2p01-w5': { take: '乙', underline: ['ran'] } }), ['2p01-w5 的画线「ran」不在这一行里'])
  assert.deepEqual(says({ '2p01-w5': { take: '乙', underline: ['walked'] } }), [])
})

test('settled and looked-at rows become the page draft, every word once, with the answers printed on it', t => {
  const { work, draft, flags } = workshop(t)
  writeFileSync(answersFile(work), JSON.stringify({ rows: { '2p01-w5': { take: '乙', underline: ['walked'] } }, flags: [] }))
  settleDualAnswers({ work })
  assert.deepEqual(draft().items, [{ words: 'w1-w4', text: '1-3 ABC 4-5 DA' },
    { words: 'w5-w6', text: '56. walked', emphasis: [{ text: 'walked', marks: ['underline'] }] }, { words: 'w7-w8,w10', text: 'He left quietly.' }])
  assert.deepEqual(draft().furniture, ['w9', 'w11-w12'])
  assert.deepEqual(flags().answers, { 1: 'A', 2: 'B', 3: 'C', 4: 'D', 5: 'A', 56: 'walked' })
  assert.deepEqual(flags().pages, ['official-answers-2-p01'])
})

test('read both ways: settled rows the proofreaders wrote differently are listed', t => {
  const { work, write } = workshop(t)
  write('drafts/official-answers-2-p01.json', { items: [{ lines: 'L01-L02', text: '1-3 ABC 4-5 DB' }, { words: 'w5-w6', text: '56. walked' }, { words: 'w7-w8,w10', text: 'He left quietly.' }], furniture: [] })
  const { compared, different } = againstDrafts({ work })
  assert.equal(compared, 3)
  assert.deepEqual(different.map(({ settled }) => settled), ['4-5 DA'])
})
