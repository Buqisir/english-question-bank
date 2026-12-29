import assert from 'node:assert/strict'
import test from 'node:test'
import { lemmaTable } from '../../scripts/paper-dictionary/sense-judge/blankLeak.mjs'
import { blankLeaks, blankSentence, leadPhrase, phraseLeaks } from './quickCard.mjs'

const lemmas = lemmaTable([{ headword: 'take', forms: [{ form: 'taken' }, { form: 'took' }] }])
const account = { headword: 'account', senses: [
  { senseId: 'account#s4', glossZh: '考虑到；把某因素算进去（take into account / take account of / account for）' },
  { senseId: 'account#s1', glossZh: '账户；账号' }] }
const streamOf = (text, blanks = [], lead = '') => ({ text: lead + text, leaves: [{ kind: 'paragraph', id: 'p', start: lead.length, end: lead.length + text.length, blanks }] })
const at = (stream, word, from = 0) => { const start = stream.text.indexOf(word, from); return { surface: word, start, end: start + word.length } }
const page = 'It was late. Every cost must be taken 62 account by them. We left.'
const blank = [{ start: page.indexOf('62'), end: page.indexOf('62') + 2, no: '62' }]

test('卷面上的空只印题号，写回空再判', () => {
  const stream = streamOf(page, blank, '前一段 😀 ')
  const place = blankSentence(stream, at(stream, 'account'))
  assert.equal([...place.sentenceText].slice(place.start, place.end).join(''), 'account')
  assert.match(place.sentenceText, /taken __62__ account/u)
  assert.deepEqual(blankLeaks(place, account, { lemmas }), [{ senseId: 'account#s4', nos: ['62'] }])
})

test('空在点到的词后面，起止不动', () => {
  const place = blankSentence(streamOf(page, blank), at(streamOf(page), 'cost'))
  assert.equal([...place.sentenceText].slice(place.start, place.end).join(''), 'cost')
})

test('没有空、空在别的句子、空带提示词，都不拦', () => {
  const none = streamOf('It must be taken into account.')
  assert.equal(blankSentence(none, at(none, 'account')), null)
  const other = streamOf(page, blank)
  assert.equal(blankSentence(other, at(other, 'late')), null)
  const text = 'They 60(take) account of it.'
  const hinted = streamOf(text, [{ start: 5, end: 7, no: '60', hint: 'take' }])
  assert.deepEqual(blankLeaks(blankSentence(hinted, at(hinted, 'account')), account, { lemmas }), [])
})

test('主行先给判过的短语；夹在中间的词、没判过的短语不算；几条时给长的', () => {
  const hit = (headword, inText = true) => ({ headword, inText })
  assert.equal(leadPhrase([hit('bear fruit')], { surface: 'bear', headword: 'bear' }), 0)
  assert.equal(leadPhrase([hit('air conditioning')], { surface: 'conditioning', headword: 'condition' }), 0)
  assert.equal(leadPhrase([hit('take into account')], { surface: 'cost', headword: 'cost' }), -1)
  assert.equal(leadPhrase([hit('bear fruit', false)], { surface: 'bear', headword: 'bear' }), -1)
  assert.equal(leadPhrase([hit('lot of'), hit('a lot of')], { surface: 'lot', headword: 'lot' }), 1)
})

test('被拆开的短语：两头给短语，夹在中间的 lot 不给', () => {
  const phrases = [{ headword: 'bear fruit', inText: true }]
  assert.equal(leadPhrase(phrases, { surface: 'bear', headword: 'bear' }), 0)
  assert.equal(leadPhrase(phrases, { surface: 'fruit', headword: 'fruit' }), 0)
  assert.equal(leadPhrase(phrases, { surface: 'lot', headword: 'lot' }), -1)
})

test('正文里真有的数字不当空', () => {
  const text = 'It was taken 62 account times by 62 people, and 63 won.'
  const none = streamOf(text)
  assert.equal(blankSentence(none, at(none, 'account')), null)
  const from = text.lastIndexOf('63')
  const one = streamOf(text, [{ start: from, end: from + 2, no: '63' }])
  const place = blankSentence(one, at(one, 'account'))
  assert.match(place.sentenceText, /taken 62 account times by 62 people, and __63__ won/u)
  assert.deepEqual(blankLeaks(place, account, { lemmas }), [])
})

test('改错没有空；七选五的空在句号外面，不算这一句的', () => {
  const wrong = streamOf('Every cost must be took into account, but they was late.')
  assert.equal(blankSentence(wrong, at(wrong, 'account')), null)
  const text = 'They were taken 36 Account books matter.'
  const seven = streamOf(`We saw what was taken. ${text.slice(16)}`, [{ start: 23, end: 25, no: '36' }])
  const place = blankSentence(seven, at(seven, 'Account'))
  assert.deepEqual(blankLeaks(place, account, { lemmas }), [])
  const inside = 'It is an account 37 which matters.'
  const middle = streamOf(inside, [{ start: 17, end: 19, no: '37' }])
  assert.deepEqual(blankLeaks(blankSentence(middle, at(middle, 'account')), { headword: 'account', senses: [{ senseId: 's', glossZh: '占（account for）' }] }, { lemmas }).map(({ senseId }) => senseId), ['s'])
})

test('一句里有几个空：只报露出来的那个', () => {
  const text = 'It was 61 that the cost was taken 62 account.'
  const stream = streamOf(text, [{ start: 7, end: 9, no: '61' }, { start: 34, end: 36, no: '62' }])
  assert.deepEqual(blankLeaks(blankSentence(stream, at(stream, 'account')), account, { lemmas }), [{ senseId: 'account#s4', nos: ['62'] }])
  const both = 'It was 61 62 account.'
  const pair = streamOf(both, [{ start: 7, end: 9, no: '61' }, { start: 10, end: 12, no: '62' }])
  assert.deepEqual(blankLeaks(blankSentence(pair, at(pair, 'account')), { headword: 'account', senses: [{ senseId: 's', glossZh: '考虑到（take into account）' }] }, { lemmas }), [{ senseId: 's', nos: ['61', '62'] }])
})

test('短语自己的释义写出别处的空也算露', () => {
  const stream = streamOf(page, blank)
  const place = blankSentence(stream, at(stream, 'cost'))
  assert.deepEqual(phraseLeaks(place, '把……算进去（take into account）', lemmas), ['62'])
  assert.equal(phraseLeaks(place, '把……算进去', lemmas), null)
  assert.equal(phraseLeaks(null, '把……算进去（take into account）', lemmas), null)
})
