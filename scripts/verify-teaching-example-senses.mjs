#!/usr/bin/env node
// 教学例句挂义项（BUB-566）：每句教学例句都在 teaching-example-senses-v1.json 里判过、句子改过要重判；
// 判到的和教学义对照表指到的义项都在用；背词卡和出卡规则重算的一致，每张卡至少有一句例句；
// 上线用的精简词书里每个词义都还在用，例句、选项、图和录音齐全（BUB-698）。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createWordBook, WORD_BOOK_IDS, wordBookFile } from '../server/word-review/wordBook.mjs'
import { loadOtterEntries, readJson } from './word-books/sources.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
execFileSync(process.execPath, ['scripts/word-books/build-word-books.mjs', '--rules'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] })

const { moves } = readJson('server/paper-dictionary/otter-data/sense-moves.json')
const senses = new Map()
for (const entry of loadOtterEntries().values()) for (const sense of entry.senses) senses.set(sense.senseId, sense)
const live = (id) => senses.has(id) && !Object.hasOwn(moves, id)
for (const row of readJson('data/vocabulary/word-books/sense-alignment-v1.json').rows) {
  assert.ok(row.senseId === null || live(row.senseId), `对照表 ${row.headword}「${row.teachingSense}」指到的 ${row.senseId} 不在用`)
}

// 上线用的精简词书（BUB-698）：词义撤了或搬走了要重出，不然学生学到的是词典里没有的意思。
for (const bookId of WORD_BOOK_IDS) {
  const book = createWordBook(wordBookFile(bookId))
  const listed = book.list()
  const cards = book.read(listed.map(({ senseKey }) => senseKey))
  assert.ok(listed.length > 0 && cards.size === listed.length, `${bookId} 目录和内容对不上`)
  for (const { senseKey, entryId } of listed) {
    const card = cards.get(senseKey)
    const label = `${bookId} ${senseKey}`
    assert.ok(senseKey === `sense:${card.senseId}` && entryId === card.entryId && live(card.senseId), `${label} 不在用，先重跑 build-word-books.mjs，再跑 build-runtime-books.mjs`)
    const { en, target } = card.example
    assert.ok(target.start >= 0 && target.end > target.start && target.end <= en.length, `${label} 例句标不出目标词`)
    assert.ok(card.gloss && card.distractors.length === 2 && new Set([card.gloss, ...card.distractors.map(({ text }) => text)]).size === 3, `${label} 三个选项不对`)
    for (const src of [card.image?.src, ...card.altImages.map((image) => image.src), card.audio?.uk, card.audio?.us]) {
      if (src) assert.ok(existsSync(`${root}/app/public${src}`), `${label} 缺 ${src}`)
    }
  }
}

// 生成脚本要真拦得住：少判一句、改了句子没重判，都得报错。
const source = readFileSync(new URL('./word-books/build-word-books.mjs', import.meta.url), 'utf8')
assert.match(source, /row\.english !== example\.english/, '改过的句子必须重判')
const rows = readJson('data/vocabulary/word-books/teaching-example-senses-v1.json').rows
assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, '同一句判了两次')
for (const row of rows) assert.ok(row.senseId || row.missing, `${row.id} 没有义项也没写缺的意思`)
console.log(`PASS teaching example senses: ${rows.length} 句`)
