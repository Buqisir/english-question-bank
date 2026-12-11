// BUB-488: the question-group list order reads covering indexes, in the same order as before.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { questionGroupOrderSql } from './questionGroupOrder.mjs'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

// The statement before BUB-488.
const PLAIN_JOIN_ORDER = where => `
  SELECT id FROM (
    SELECT qg.id AS id, s.year AS year, s.region AS region, s.paper_name AS paper_name,
      qg.display_order AS display_order, qg.title AS title
    FROM question_groups qg
    JOIN passages p ON p.id = qg.passage_id
    JOIN sources s ON s.id = p.source_id
  )
  ${where}
  ORDER BY year DESC, region, paper_name, display_order, title, id`

function seededBank() {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
  db.exec('BEGIN')
  const source = db.prepare('INSERT INTO sources (id, source_type, year, region, paper_name, file_ref) VALUES (?, ?, ?, ?, ?, ?)')
  const passage = db.prepare("INSERT INTO passages (id, source_id, title, material_text, difficulty) VALUES (?, ?, 't', ?, 'low')")
  const group = db.prepare("INSERT INTO question_groups (id, passage_id, group_type, title, display_order, difficulty) VALUES (?, ?, 'reading', ?, ?, 'low')")
  // Ties on year/region/paper, a missing year, an empty region, repeated positions and titles.
  const regions = ['全国甲', '北京', '', '新高考一']
  for (let s = 0; s < 12; s += 1) {
    source.run(`s${s}`, 'real_exam', s % 5 === 4 ? null : 2020 + (s % 3), regions[s % 4], `卷${s % 4}`, `f${s}`)
  }
  for (let g = 0; g < 160; g += 1) {
    passage.run(`p${g}`, `s${(g * 7) % 12}`, 'x'.repeat(200))
    group.run(`g${(g * 37) % 160}`, `p${g}`, `第${['一', '二', '三'][g % 3]}部分`, g % 4)
  }
  db.exec('COMMIT')
  return db
}

const scopes = [['', []], ['WHERE year = ?', [2021]], ['WHERE region = ? AND year >= ?', ['北京', 2020]], ['WHERE id = ?', ['g5']]]

test('same ids in the same order as the plain join, with and without the indexes', () => {
  const db = seededBank()
  const indexes = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index'
    AND name IN ('idx_passages_id_source', 'idx_question_groups_list_order', 'idx_sources_list_order')`).all()
  assert.equal(indexes.length, 3)
  // A bank from before BUB-488 (no indexes yet), then the indexes from schema.sql.
  db.exec('DROP INDEX idx_passages_id_source; DROP INDEX idx_question_groups_list_order; DROP INDEX idx_sources_list_order')
  for (const indexed of [false, true]) {
    if (indexed) for (const { sql } of indexes) db.exec(sql)
    for (const [where, params] of scopes) {
      const expected = db.prepare(PLAIN_JOIN_ORDER(where)).all(...params).map(row => row.id)
      assert.ok(expected.length > 0)
      assert.deepEqual(db.prepare(questionGroupOrderSql(where)).all(...params).map(row => row.id), expected)
    }
  }
  db.close()
})

test('the order reads the covering indexes, not the passage, paper or group rows', () => {
  const db = seededBank()
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${questionGroupOrderSql()}`).all().map(row => row.detail).join(' | ')
  assert.match(plan, /SCAN passages USING COVERING INDEX idx_passages_id_source/)
  assert.match(plan, /USING COVERING INDEX idx_question_groups_list_order/)
  assert.match(plan, /SCAN sources USING COVERING INDEX idx_sources_list_order/)
  db.close()
})

test('schema.sql declares the indexes the server creates on start (api.mjs ensureDatabaseShape)', () => {
  const db = seededBank()
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(row => row.name)
  assert.ok(names.includes('idx_passages_id_source'))
  assert.ok(names.includes('idx_question_groups_list_order'))
  assert.ok(names.includes('idx_sources_list_order'))
  db.close()
})
