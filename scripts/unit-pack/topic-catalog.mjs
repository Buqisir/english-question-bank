#!/usr/bin/env node
// 单元话题配套真题用的话题目录：从题库库只读导出「题组 → 课标话题标签」。
// 用法：node scripts/unit-pack/topic-catalog.mjs --db <question-bank.sqlite> --out <topic-catalog.json>
// 只读打开（readOnly），一条聚合查询，不走 HTTP 接口。在生产库上跑属于生产只读查询，要先问 Owner。
import { writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { db: { type: 'string' }, out: { type: 'string' } } })
if (!values.db || !values.out) throw new Error('需要 --db 和 --out')
const db = new DatabaseSync(values.db, { readOnly: true })
db.exec('PRAGMA query_only = ON')
const TYPE = { reading: 'reading', cloze: 'cloze', seven_choices: 'sevenChoices', listening: 'listening' }
const rows = db.prepare(`SELECT qg.id AS groupId, qg.group_type AS groupType, s.file_ref AS fileRef, s.year,
    group_concat(l.label, '|') AS labels
  FROM question_group_topic_labels l
  JOIN question_groups qg ON qg.id = l.question_group_id
  JOIN passages p ON p.id = qg.passage_id
  JOIN sources s ON s.id = p.source_id
  WHERE qg.group_type IN ('reading', 'cloze', 'seven_choices', 'listening')
  GROUP BY qg.id`).all()
const groups = rows.map(r => ({ paperId: /paper-assets\/([^/]+)\//u.exec(r.fileRef ?? '')?.[1] ?? null, groupId: r.groupId,
  groupType: TYPE[r.groupType], year: r.year, labels: String(r.labels).split('|') })).filter(g => g.paperId)
writeFileSync(values.out, JSON.stringify({ schemaVersion: 'unit-topic-catalog-v1', at: new Date().toISOString(), groups }, null, 1) + '\n')
console.log(JSON.stringify({ groups: groups.length }))
