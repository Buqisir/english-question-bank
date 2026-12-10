#!/usr/bin/env node
// 把 otter.sqlite 里的义项标注（sense_annotation）导出成 ndjson，作为独立于库文件的第二份备份，
// 每周由主机上的备份任务调用后上传 R2。只读打开词典库。
// 用法：node scripts/paper-dictionary/otter-index/export-annotations.mjs --out <文件.ndjson>
import { createWriteStream } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { otterIndexPath } from '../../../server/paper-dictionary/otterIndex.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const { values } = parseArgs({ options: { out: { type: 'string' } } })
if (!values.out) { console.error('用法：--out <文件.ndjson>'); process.exit(2) }
const db = new DatabaseSync(otterIndexPath(rootDir), { readOnly: true })
const out = createWriteStream(values.out)
let rows = 0
for (const row of db.prepare(`SELECT paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, surface, block_hash,
  sense_id, source, rule_version, annotated_at FROM sense_annotation ORDER BY paper_id, group_id, locator, sentence, start_cp`).iterate()) {
  out.write(`${JSON.stringify({ paperId: row.paper_id, groupId: row.group_id, locator: row.locator, sentence: row.sentence,
    start: row.start_cp, end: row.end_cp, entryId: row.entry_id, surface: row.surface, blockHash: row.block_hash,
    senseId: row.sense_id, source: row.source, ruleVersion: row.rule_version, annotatedAt: row.annotated_at })}\n`)
  rows++
}
out.end(() => { db.close(); console.log(JSON.stringify({ out: values.out, rows })) })
