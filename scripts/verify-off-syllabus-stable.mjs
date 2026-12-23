#!/usr/bin/env node
// 查词释义和词条越补越多，每份卷的超纲口径不该跟着变（BUB-596）：本卷超纲词、篇章难度、单元包里的超纲词和专名，
// 用仓库里的样卷和基线 scripts/paper-dictionary/off-syllabus/baseline.json 逐词比。
// 真该变的（以前把句首的 Aloe 当成人名），逐条看过后 --update 重写基线，原因写在提交说明里。
// 整个卷库的前后对比用 scripts/paper-dictionary/off-syllabus/snapshot.mjs --corpus。
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const rootDir = path.resolve(import.meta.dirname, '..')
// 基线按仓库里的教材夹具算，本机指着真词表也不影响。
process.env.EQB_UNIT_PACK_TEXTBOOK = path.join(rootDir, 'test-fixtures/unit-pack/textbook-fixture-v1.json')
const { compareSnapshots, snapshot } = await import('./paper-dictionary/off-syllabus/snapshot.mjs')
const file = path.join(rootDir, 'scripts/paper-dictionary/off-syllabus/baseline.json')
const now = await snapshot({ root: rootDir })
if (process.argv.includes('--update')) {
  writeFileSync(file, `{\n${Object.entries(now).map(([paperId, row]) => `${JSON.stringify(paperId)}:${JSON.stringify(row)}`).join(',\n')}\n}\n`)
  console.log(`wrote ${path.relative(rootDir, file)}`)
} else {
  // 比较本身先验一遍：少一个超纲词、难度变一档都要报出来。
  const probe = { p: { words: { glow: 2 }, difficulty: { g: { coverage: 0.95, band: 'hard', proper: 1, off: { glow: 2 } } }, unit: { 'beyond glow': 2 } } }
  assert.deepEqual(compareSnapshots(probe, structuredClone(probe)), [])
  assert.deepEqual(compareSnapshots(probe, { p: { ...probe.p, words: {} } }), [{ paperId: 'p', at: '超纲词', word: 'glow', before: 2, after: 0 }])
  assert.equal(compareSnapshots(probe, { p: { ...probe.p, difficulty: { g: { ...probe.p.difficulty.g, band: 'easy' } } } }).length, 1)

  const papers = Object.keys(now)
  const words = papers.reduce((sum, id) => sum + Object.keys(now[id].words).length, 0)
  const passages = papers.reduce((sum, id) => sum + Object.keys(now[id].difficulty).length, 0)
  assert.ok(papers.length >= 30 && words > 200 && passages > 100, `sample papers ${papers.length}, words ${words}, passages ${passages}`)
  const rows = compareSnapshots(JSON.parse(readFileSync(file, 'utf8')), now)
  for (const row of rows.slice(0, 60)) console.error(`${row.paperId}\t${row.at}\t${row.word}\t${row.before} → ${row.after}`)
  assert.equal(rows.length, 0, `${rows.length} off-syllabus facts changed; read each one, then run with --update`)
  console.log(`ok off-syllabus facts unchanged: ${papers.length} papers, ${words} words, ${passages} passages`)
}
