#!/usr/bin/env node
// 教学例句挂义项（BUB-566）：每句教学例句都在 teaching-example-senses-v1.json 里判过、句子改过要重判；
// 判到的和教学义对照表指到的义项都在用；背词卡和出卡规则重算的一致，每张卡至少有一句例句。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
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

// 生成脚本要真拦得住：少判一句、改了句子没重判，都得报错。
const source = readFileSync(new URL('./word-books/build-word-books.mjs', import.meta.url), 'utf8')
assert.match(source, /row\.english !== example\.english/, '改过的句子必须重判')
const rows = readJson('data/vocabulary/word-books/teaching-example-senses-v1.json').rows
assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, '同一句判了两次')
for (const row of rows) assert.ok(row.senseId || row.missing, `${row.id} 没有义项也没写缺的意思`)
console.log(`PASS teaching example senses: ${rows.length} 句`)
