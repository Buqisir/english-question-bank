#!/usr/bin/env node
// shared-forms.json 改过、旧判没重看就红（BUB-401）。做法见 scripts/paper-dictionary/otter-index/shared-form-review.mjs。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSharedForms } from '../server/paper-dictionary/sharedForms.mjs'
import { changedForms, claimsOf, reviewRows, reviewSql, reviewedPath } from './paper-dictionary/otter-index/shared-form-review.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const table = (forms, more = {}) => claimsOf({ forms: new Map(Object.entries(forms)), exclusive: new Map(), sole: new Map(), contested: new Map(), pointed: [], ...more })

// 新登记、加词条、撤词条、整个撤出、独占换人都报；没变的不报。
const before = table({ clean: ['w:a', 'w:b'], grow: ['w:a', 'w:b'], less: ['w:a', 'w:b', 'w:c'], gone: ['w:a', 'w:b'] }, { exclusive: new Map([['ad', ['w:ad', 'w:x']]]) })
const now = table({ clean: ['w:b', 'w:a'], grow: ['w:a', 'w:b', 'w:c'], less: ['w:a', 'w:b'], meaning: ['w:meaning', 'w:mean'] },
  { exclusive: new Map([['ad', ['w:x', 'w:ad']]]), pointed: [{ entry: 'w:number', surfaces: ['No'] }] })
const changes = changedForms(now, before)
assert.deepEqual(changes.map(change => change.form), ['ad', 'gone', 'grow', 'less', 'meaning', 'no'])
const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE occurrence (paper_id TEXT, block_key TEXT, ordinal INT, sentence INT, start_cp INT, end_cp INT, surface TEXT, entry_id TEXT, sense_id TEXT, sense_source TEXT);
  CREATE INDEX occurrence_entry ON occurrence (entry_id, paper_id)`)
const put = (surface, entry, judged = true) => db.prepare("INSERT INTO occurrence VALUES ('p', 'b', 0, 1, 0, 1, ?, ?, ?, 'agent')").run(surface, entry, judged ? `${entry}#s1` : null)
for (const [surface, entry] of [['Meaning', 'w:meaning'], ['meaning', 'w:mean'], ['clean', 'w:a'], ['grow', 'w:a'], ['less', 'w:a'], ['less', 'w:c'], ['gone', 'w:a'], ['ad', 'w:ad'], ['ad', 'w:x'], ['other', 'w:a']]) put(surface, entry)
put('meaning', 'w:meaning', false)
const rows = reviewRows(changes, db.prepare(reviewSql(changes)).all().map(row => JSON.parse(Object.values(row)[0])))
assert.deepEqual(rows.map(row => `${row.surface} ${row.entry}`).sort(), ['Meaning w:meaning', 'ad w:ad', 'gone w:a', 'grow w:a', 'less w:c', 'meaning w:mean'].sort())
db.close()

const ledger = JSON.parse(readFileSync(reviewedPath(rootDir), 'utf8'))
const left = changedForms(claimsOf(readSharedForms(rootDir)), ledger.reviewed)
assert.equal(left.length, 0, `共有词形变了 ${left.length} 个，旧判还没重看：${left.map(change => change.form).join('、')}。
先跑 node scripts/paper-dictionary/otter-index/shared-form-review.mjs --sql <文件>，在服务器上只读跑一次，再用 --rows 看每个写法有多少行；判完或逐条写明原因后 --record 记账`)
for (const [form, { rows: count, note }] of Object.entries(ledger.notes)) assert(count > 0 && note?.trim(), `${form}：记账要有行数和说明`)
console.log(`ok 共有词形 ${Object.keys(ledger.reviewed).length} 个都看过`)
