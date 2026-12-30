import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { leadPhrase } from './quickCard.mjs'
import { firstWordOf, ownWordOf, senseByPosition, senseByRole, wordSenseInPhrase } from './phraseWordSense.mjs'

const data = path.join(import.meta.dirname, 'otter-data')
const entries = new Map(readdirSync(path.join(data, 'entries')).map(name => JSON.parse(readFileSync(path.join(data, 'entries', name), 'utf8'))).map(item => [item.entryId, item]))
const entry = id => entries.get(id) ?? null
const find = word => entry(`w:${word}`)
const phraseOf = headword => entry(`w:${headword.replaceAll(' ', '-')}`)
const table = JSON.parse(readFileSync(path.join(data, 'phrase-word-senses.json'), 'utf8')).senses
const roles = JSON.parse(readFileSync(path.join(data, 'phrase-word-roles.json'), 'utf8')).roles
/** 点到短语（默认第一个义）里的 word，第二行写什么：「词头 释义」。 */
const lineOf = (id, word, sense = 0) => {
  const phrase = entry(`w:${id}`)
  const own = ownWordOf(phrase, find(word), word, find)
  const got = wordSenseInPhrase({ phrase, phraseSenseId: phrase.senses[sense].senseId, entry: own, headEntry: find(firstWordOf(phrase.headword)), table, roles, entryOf: entry })
  return `${got.entry.headword} ${got.entry.senses.find(item => item.senseId === got.senseId).glossZh}`
}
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
  assert.deepEqual(wordSenseInPhrase({ ...args, table: { x: { 'w:bear': known } } }), { entry: args.entry, senseId: known, known: true })
  assert.equal(wordSenseInPhrase({ ...args, table: { x: { 'w:bear': 'w:bear#gone' } } }).known, false)
  assert.equal(wordSenseInPhrase({ ...args, phrase: null }), null)
})

test('点到的写法换成短语里的那个词：left behind 的 left 是 leave，a bit 的 bit 不是 bite', () => {
  assert.equal(ownWordOf(phraseOf('leave behind'), find('left'), 'left', find).entryId, 'w:leave')
  assert.equal(ownWordOf(phraseOf('a bit'), find('bite'), 'Bit', find).entryId, 'w:bit')
  assert.equal(ownWordOf(phraseOf('bear fruit'), find('bear'), 'bore', find).entryId, 'w:bear')
  // 词头里没有、变体里有：grow used to 的 grown（BUB-789）。
  assert.equal(ownWordOf({ headword: 'be used to sth', variants: ['grow used to'] }, find('grown'), 'grown', find).entryId, 'w:grow')
  const phrases = [{ headword: 'leave behind', inText: true }]
  assert.equal(leadPhrase(phrases, { surface: 'left', headword: 'left' }), -1)
  assert.equal(leadPhrase(phrases, { surface: 'left', headword: () => 'leave' }), 0)
})

test('单词那行写它在这条短语里的意思，不是词条里排第一的', () => {
  const cases = [
    ['for-example', 'for', /用于/u, /前往/u], ['for-instance', 'for', /用于/u, /前往/u], ['care-for', 'for', /对象/u, /前往/u],
    ['a-lot-of', 'lot', /许多/u, /地块/u], ['feel-like', 'like', /像/u, /喜欢/u], ['used-to-do', 'used', /^use 过去/u, /二手/u], ['used-to', 'used', /^use 过去/u, /二手/u],
    ['be-left-behind', 'left', /^leave /u, /左/u], ['refer-to', 'refer', /提到|指的是/u, /转交/u], ['back-and-forth', 'back', /向相反方向|往后/u, /背部/u],
    ['be-born', 'be', /被动/u, /存在/u], ['it-turns-out-that', 'that', /陈述内容/u, /那个/u],
    ['as-soon-as', 'as', /同样/u, /作为/u], ['as-well', 'as', /同样/u, /作为/u], ['stick-to', 'stick', /坚持/u, /卡住/u], ['engage-in-sth', 'engage', /参加/u, /吸引/u],
    ['by-extension', 'extension', /延伸/u, /延期/u]
  ]
  for (const [phrase, word, good, bad] of cases) {
    const line = lineOf(phrase, word)
    assert.match(line, good, `${phrase} 的 ${word}：${line}`)
    assert.doesNotMatch(line, bad, `${phrase} 的 ${word}：${line}`)
  }
})

test('常见小词按在短语里的作用挑：表里没有的短语也不落到第一个义', () => {
  const gloss = (headword, word) => senseByRole({ headword }, find(word), roles).glossZh
  assert.match(gloss('dream of sth', 'of'), /关于/u)
  assert.match(gloss('a pile of', 'of'), /数量/u)
  assert.match(gloss('point of view', 'of'), /所属/u)
  assert.match(gloss('take (sb/sth) seriously', 'take'), /当作/u)
  assert.match(gloss('search for sth', 'for'), /寻找/u)
  assert.match(gloss('tidy up', 'up'), /彻底/u)
  assert.equal(senseByRole({ headword: 'bear fruit' }, find('bear'), roles), null)
})

test('小词的写法都能用，指到的义项都在', () => {
  for (const [id, rules] of Object.entries(roles)) {
    for (const [pattern, sense] of rules) {
      assert.doesNotThrow(() => new RegExp(pattern, 'u'), `${id}：${pattern}`)
      assert.ok(entry(id)?.senses.some(item => item.senseId === sense), `${id} 没有 ${sense}`)
    }
  }
})

test('表里的短语、单词、义项大多还在（过期的运行时会退回按词性挑，多了就该重导）', () => {
  const rows = Object.entries(table).flatMap(([phraseSense, words]) => Object.entries(words).map(([id, sense]) => [phraseSense, id, sense]))
  const has = sense => entry(sense.split('#')[0])?.senses.some(item => item.senseId === sense) ?? false
  const stale = rows.filter(([phraseSense, id, sense]) => !entry(id) || !has(phraseSense) || !has(sense))
  assert.ok(rows.length > 4000, `只有 ${rows.length} 条`)
  assert.ok(stale.length <= rows.length * 0.05, `${stale.length} / ${rows.length} 条过期：${stale.slice(0, 5).join('；')}`)
})
