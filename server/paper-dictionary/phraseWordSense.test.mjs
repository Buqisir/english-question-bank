import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { leadPhrase } from './quickCard.mjs'
import { firstWordOf, ownWordOf, senseByPosition, wordSenseInPhrase } from './phraseWordSense.mjs'

const data = path.join(import.meta.dirname, 'otter-data')
const entries = new Map(readdirSync(path.join(data, 'entries')).map(name => JSON.parse(readFileSync(path.join(data, 'entries', name), 'utf8'))).map(item => [item.entryId, item]))
const entry = id => entries.get(id) ?? null
const find = word => entry(`w:${word}`)
const phraseOf = headword => entry(`w:${headword.replaceAll(' ', '-')}`)
const posIn = (headword, word) => {
  const phrase = phraseOf(headword)
  return senseByPosition(phrase, find(word), find(firstWordOf(phrase.headword))).pos
}

test('没判过的单词按它在短语里的词性挑，bear fruit 的 bear 不是「熊」', () => {
  assert.match(posIn('bear fruit', 'bear'), /^v/u)
  assert.match(posIn('focus on', 'focus'), /^v/u)
  assert.match(posIn('take turns', 'turn'), /^n/u)
  assert.match(posIn('in charge', 'charge'), /^n/u)
  assert.match(posIn('case study', 'study'), /^n/u)
  assert.match(posIn('fast food', 'fast'), /^adj/u)
})

test('同一条短语里判过的先用；义项编号过期了就退回按词性挑', () => {
  const phrase = phraseOf('bear fruit')
  const args = { phrase, phraseSenseId: 'x', entry: find('bear'), headEntry: find('bear') }
  const known = args.entry.senses.at(-1).senseId
  assert.deepEqual(wordSenseInPhrase({ ...args, table: { x: { 'w:bear': known } } }), { senseId: known, known: true })
  assert.equal(wordSenseInPhrase({ ...args, table: { x: { 'w:bear': 'w:bear#gone' } } }).known, false)
  assert.equal(wordSenseInPhrase({ ...args, phrase: null }), null)
})

test('点到的写法换成短语里的那个词：left behind 的 left 是 leave，a bit 的 bit 不是 bite', () => {
  assert.equal(ownWordOf(phraseOf('leave behind'), find('left'), 'left', find).entryId, 'w:leave')
  assert.equal(ownWordOf(phraseOf('a bit'), find('bite'), 'Bit', find).entryId, 'w:bit')
  assert.equal(ownWordOf(phraseOf('bear fruit'), find('bear'), 'bore', find).entryId, 'w:bear')
  const phrases = [{ headword: 'leave behind', inText: true }]
  assert.equal(leadPhrase(phrases, { surface: 'left', headword: 'left' }), -1)
  assert.equal(leadPhrase(phrases, { surface: 'left', headword: () => 'leave' }), 0)
})

test('表里的短语、单词、义项大多还在（过期的运行时会退回按词性挑，多了就该重导）', () => {
  const { senses } = JSON.parse(readFileSync(path.join(data, 'phrase-word-senses.json'), 'utf8'))
  const rows = Object.entries(senses).flatMap(([phraseSense, words]) => Object.entries(words).map(([id, sense]) => [phraseSense, id, sense]))
  const has = sense => entry(sense.split('#')[0])?.senses.some(item => item.senseId === sense) ?? false
  const stale = rows.filter(([phraseSense, id, sense]) => !sense.startsWith(`${id}#`) || !has(phraseSense) || !has(sense))
  assert.ok(rows.length > 4000, `只有 ${rows.length} 条`)
  assert.ok(stale.length <= rows.length * 0.05, `${stale.length} / ${rows.length} 条过期：${stale.slice(0, 5).join('；')}`)
})
