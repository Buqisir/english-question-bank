#!/usr/bin/env node
// 词典统计按位置差额（契约 §8.2）：发卷、撤卷、改版、判义写回只动这份卷的出现位置和同文他卷的同一处，
// entry_stat、sense_stat、代表标记要和整库重算逐行一致。覆盖：逐卷建库、发撤改三份卷、同文两卷换代表、
// 判义写回（含歧义候选落定）、随机 200 步（每 20 步对比一次）、漂移自检修正。
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { localPaper } from './paper-dictionary/dict-update/source.mjs'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, matcherVersionFor, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { createOtterWriter } from '../server/paper-dictionary/otterWriter.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = mkdtempSync(path.join(os.tmpdir(), 'otter-deltas-'))
const started = performance.now()

function* assetDirs(dir) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir).sort()) {
    const child = path.join(dir, name)
    if (!statSync(child).isDirectory()) continue
    if (existsSync(path.join(child, 'paper-asset.json'))) yield child
    else yield* assetDirs(child)
  }
}
const readOptional = file => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null

// ---- papers: the real sample papers (the same set build-local and verify-otter-incremental use) ----
const pool = []
const seen = new Set()
for (const root of ['app/public/paper-assets', 'test-fixtures/paper-assets', 'test-fixtures/retired-paper-assets']) {
  for (const dir of assetDirs(path.join(rootDir, root))) {
    let paper
    try { paper = localPaper(dir) } catch { continue }
    if (seen.has(paper.paperId)) continue
    seen.add(paper.paperId)
    const answers = readOptional(path.join(dir, 'answer-key.json'))?.answers ?? {}
    for (const group of paper.groups) for (const question of group.questions) question.answer = answers[question.questionId]?.answer ?? null
    const meta = readOptional(path.join(dir, 'import-meta.json'))?.paper
    pool.push({ ...paper, tier: paper.type === 'real' ? 'gaokao' : 'mock', year: meta?.year ?? null,
      listeningAnalysis: readOptional(path.join(dir, 'analyses/listening-analysis-v1.json')) })
  }
}
assert(pool.length >= 8, `real sample papers: ${pool.length}`)
const entries = readMatchEntries(rootDir)
const match = createIndexMatcher(entries)
const matcherVersion = matcherVersionFor(entries)

// Seeded, so a failure repeats.
let seed = Number(process.env.OTTER_DELTA_SEED) || 20261211
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = list => list[Math.floor(random() * list.length)]

let version = 0
const variant = (paper, over = {}) => ({ ...structuredClone(paper), versionName: `v${++version}`, publicationDigest: `sha256:${version}`,
  visibility: 'staff', ...over })
// A copy of a paper under another id: the same text in two papers (同文), so representatives can move between them.
const twin = (paper, paperId, over = {}) => variant({ ...paper, paperId, title: `${paper.title} copy` }, over)
// A new version: one passage paragraph gains a sentence, another loses its text.
function edited(paper) {
  const copy = variant(paper, { visibility: paper.visibility })
  const groups = copy.groups.filter(group => group.passage?.paragraphs?.length)
  if (groups.length) {
    const group = pick(groups)
    const paragraph = pick(group.passage.paragraphs)
    paragraph.text = `${paragraph.text} The committee approved the plan without further discussion.`
  }
  return copy
}

const file = path.join(tmp, 'otter.sqlite')
const index = openOtterIndex({ filePath: file })
const write = paper => indexPaper(index, paper, { match, matcherVersion })

// ---- comparison: the stored counts and flags against a whole-library recompute of a copy ----
const read = (target, sql) => JSON.parse(JSON.stringify(target.prepare(sql).all()))
const sortKeys = text => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(text)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))
function counts(target) {
  return {
    entry_stat: read(target, 'SELECT * FROM entry_stat ORDER BY entry_id, audience')
      .map(row => ({ ...row, by_year_json: sortKeys(row.by_year_json), by_group_type_json: sortKeys(row.by_group_type_json) })),
    sense_stat: read(target, 'SELECT * FROM sense_stat ORDER BY sense_id, audience'),
    flags: read(target, 'SELECT id, rep_public, rep_all FROM occurrence ORDER BY id'),
  }
}
let compared = 0
function compareWithFull(label) {
  assert.deepEqual(index.dirtyEntryIds(), [], `${label}: no entry left dirty`)
  // The sense queue's per-paper counts follow every write too.
  assert.deepEqual(read(index.db, `SELECT paper_id, occurrence_count AS total, pending_count AS pending FROM paper_index
    WHERE status = 'indexed' ORDER BY paper_id`), read(index.db, `SELECT p.paper_id, COUNT(o.id) AS total,
    COUNT(o.id) - COUNT(o.sense_id) AS pending FROM paper_index p LEFT JOIN occurrence o ON o.paper_id = p.paper_id
    WHERE p.status = 'indexed' GROUP BY p.paper_id ORDER BY p.paper_id`), `${label}: paper counts match the rows`)
  const copy = path.join(tmp, `full-${++compared}.sqlite`)
  index.db.exec(`VACUUM INTO '${copy}'`)
  const full = openOtterIndex({ filePath: copy })
  full.recomputeAllStats()
  const want = counts(full.db)
  full.close()
  rmSync(copy, { force: true })
  const have = counts(index.db)
  for (const table of Object.keys(want)) {
    if (JSON.stringify(have[table]) === JSON.stringify(want[table])) continue
    const wantRows = new Map(want[table].map(row => [JSON.stringify(Object.values(row).slice(0, 2)), JSON.stringify(row)]))
    const diff = have[table].filter(row => wantRows.get(JSON.stringify(Object.values(row).slice(0, 2))) !== JSON.stringify(row)).slice(0, 3)
      .map(row => ({ have: row, want: wantRows.get(JSON.stringify(Object.values(row).slice(0, 2))) ?? null }))
    assert.fail(`${label}: ${table} differs from a whole recompute (${have[table].length} vs ${want[table].length} rows), e.g. ${JSON.stringify(diff)}`)
  }
}
const ok = message => console.log(`ok ${message}`)

// 1. Build paper by paper with deltas.
const live = new Map()
for (const paper of pool.slice(0, -4)) {
  const published = variant(paper, { visibility: live.size % 2 ? 'public' : 'staff' })
  write(published)
  live.set(published.paperId, published)
}
compareWithFull('build')
ok(`deltas: ${live.size} papers built one by one match a whole recompute`)

// 2. Publish, withdraw and revise three papers.
{
  const [added, removed, revised] = [pool.at(-1), [...live.values()][1], [...live.values()][2]]
  const published = variant(added, { visibility: 'public', tier: 'gaokao', year: 2024 })
  write(published)
  live.set(published.paperId, published)
  index.removePaper(removed.paperId)
  live.delete(removed.paperId)
  const next = edited(revised)
  write(next)
  live.set(next.paperId, next)
  compareWithFull('publish, withdraw, revise')
  ok('deltas: publish, withdraw and revise match a whole recompute')
}

// 3. The same text in two papers: a gaokao public copy takes over the representative rows, and gives them back.
{
  const base = [...live.values()].find(paper => paper.tier === 'mock' && paper.visibility === 'staff')
  const repsOf = paperId => index.db.prepare('SELECT SUM(rep_all) AS n, COUNT(*) AS total FROM occurrence WHERE paper_id = ?').get(paperId)
  const before = repsOf(base.paperId)
  const copy = twin(base, 'paper-gaokao-delta-twin', { tier: 'gaokao', year: 2020, visibility: 'public' })
  write(copy)
  const moved = repsOf(base.paperId)
  assert(moved.n < before.n, `the gaokao public copy takes the shared rows: ${before.n} -> ${moved.n} representatives of ${before.total}`)
  assert(repsOf(copy.paperId).n > 0, 'the copy holds representatives')
  compareWithFull('twin published')
  index.removePaper(copy.paperId)
  assert.equal(repsOf(base.paperId).n, before.n, 'withdrawing the copy gives the representatives back')
  compareWithFull('twin withdrawn')
  ok(`deltas: same text in two papers moves ${before.n - moved.n} representatives and back, matching a whole recompute`)
}

// 4. Sense write-back, including an ambiguous position settled (its other candidates go).
function senseRows(count) {
  const rows = index.db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.entry_id, o.ambiguous, b.block_hash
    FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.role <> 'answer' ORDER BY o.ambiguous DESC, o.id LIMIT 4000`).all()
  const chosen = []
  for (let k = 0; k < count && rows.length; k++) chosen.push(rows.splice(Math.floor(random() * rows.length), 1)[0])
  return chosen.map(row => ({ paperId: row.paper_id, blockKey: row.block_key, sentence: row.sentence, start: row.start_cp, end: row.end_cp,
    entryId: row.entry_id, senseId: `${row.entry_id}#${1 + Math.floor(random() * 3)}`, blockHash: row.block_hash }))
}
{
  const ambiguous = index.db.prepare('SELECT COUNT(*) AS n FROM occurrence WHERE ambiguous = 1').get().n
  const result = index.writeSenseAnnotations(senseRows(60), { source: 'agent', ruleVersion: 'test' })
  assert.equal(result.accepted, 60)
  compareWithFull('sense write-back')
  ok(`deltas: 60 sense write-backs (${ambiguous} ambiguous rows before) match a whole recompute`)
}

// 5. 200 random steps: publish, withdraw, revise, change visibility, twin, sense write-back; compared every 20.
{
  let lastOp = null
  const ops = { publish: 0, withdraw: 0, revise: 0, visibility: 0, twin: 0, sense: 0 }
  for (let step = 1; step <= 200; step++) {
    const roll = random()
    const papers = [...live.values()]
    const absent = pool.filter(paper => !live.has(paper.paperId))
    if (roll < 0.18 && absent.length) {
      const published = variant(pick(absent), { visibility: random() < 0.5 ? 'public' : 'staff' })
      write(published)
      live.set(published.paperId, published)
      ops.publish++
      lastOp = 'publish'
    } else if (roll < 0.32 && papers.length > 4) {
      const gone = pick(papers)
      index.removePaper(gone.paperId)
      live.delete(gone.paperId)
      ops.withdraw++
      lastOp = 'withdraw'
    } else if (roll < 0.52) {
      const next = edited(pick(papers))
      write(next)
      live.set(next.paperId, next)
      ops.revise++
      lastOp = 'revise'
    } else if (roll < 0.64) {
      const paper = pick(papers)
      const next = variant(paper, { visibility: paper.visibility === 'public' ? 'staff' : 'public' })
      write(next)
      live.set(next.paperId, next)
      ops.visibility++
      lastOp = 'visibility'
    } else if (roll < 0.74) {
      const source = pick(papers)
      const copy = twin(source, `paper-twin-${step}`, { tier: random() < 0.5 ? 'gaokao' : 'mock', year: 2015 + Math.floor(random() * 10),
        visibility: random() < 0.5 ? 'public' : 'staff' })
      write(copy)
      live.set(copy.paperId, copy)
      ops.twin++
      lastOp = 'twin'
    } else {
      index.writeSenseAnnotations(senseRows(1 + Math.floor(random() * 25)), { source: random() < 0.5 ? 'agent' : 'neighbor', ruleVersion: 'test' })
      ops.sense++
      lastOp = 'sense'
    }
    if (step % (Number(process.env.OTTER_DELTA_EVERY) || 20) === 0) compareWithFull(`random step ${step} (${lastOp}) after ${JSON.stringify(ops)}`)
  }
  ok(`deltas: 200 random steps ${JSON.stringify(ops)} match a whole recompute every ${Number(process.env.OTTER_DELTA_EVERY) || 20} steps`)
}

// 6. Drift audit: a count edited behind the index's back is found, fixed and named.
{
  const victim = index.db.prepare("SELECT entry_id FROM entry_stat WHERE audience = 'all' ORDER BY gaokao + mock DESC LIMIT 1").get().entry_id
  index.db.prepare("UPDATE entry_stat SET mock = mock + 3 WHERE entry_id = ? AND audience = 'all'").run(victim)
  index.db.prepare("UPDATE occurrence SET rep_all = 1 - rep_all WHERE id = (SELECT MIN(id) FROM occurrence WHERE entry_id = ?)").run(victim)
  index.setMeta('stat_audit_cursor', '')
  const fixed = []
  let checked = 0
  for (;;) {
    const steps = index.auditStatsSteps({ limit: 500 })
    let step = steps.next()
    while (!step.done) step = steps.next()
    checked += step.value.checked
    fixed.push(...step.value.fixed)
    if (step.value.wrapped) break
  }
  assert.deepEqual(fixed, [victim], `the audit fixes exactly the edited entry (checked ${checked})`)
  compareWithFull('after audit')
  ok(`audit: ${checked} entries checked, the edited one (${victim}) fixed`)
}

// 7. A count that a delta would take below zero marks the entry dirty instead of storing it.
{
  const paper = [...live.values()][0]
  const entry = index.db.prepare('SELECT entry_id FROM occurrence WHERE paper_id = ? AND ambiguous = 0 AND role <> \'answer\' LIMIT 1').get(paper.paperId).entry_id
  index.db.prepare('DELETE FROM entry_stat WHERE entry_id = ?').run(entry)
  index.removePaper(paper.paperId)
  live.delete(paper.paperId)
  assert(index.dirtyEntryIds().includes(entry), 'an entry whose stored counts went missing is left for a whole recompute')
  const drift = JSON.parse(index.meta('stat_drift'))
  assert(drift.count >= 1 && drift.recent.some(item => item.entryId === entry), `the drift is counted for the alert: ${JSON.stringify(drift)}`)
  assert.equal(index.db.prepare('SELECT COUNT(*) AS n FROM entry_stat WHERE gaokao < 0 OR mock < 0 OR papers < 0').get().n, 0, 'no negative count is stored')
  index.recomputeStats(index.dirtyEntryIds())
  compareWithFull('after a drift fallback')
  ok('deltas: a count that would go negative marks the entry dirty, and the recompute restores it')
}

// 8. The writer: a reconcile in the audit hour withdraws papers by deltas, then audits the whole library once.
{
  const copy = path.join(tmp, 'writer.sqlite')
  index.db.exec(`VACUUM INTO '${copy}'`)
  {
    const made = openOtterIndex({ filePath: copy })
    made.setMeta('index_enabled', '1')
    made.close()
  }
  const bankFile = path.join(tmp, 'bank.sqlite')
  const bank = new DatabaseSync(bankFile)
  bank.exec('CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, publication_digest TEXT, visibility TEXT, is_current INTEGER)')
  const kept = [...live.values()].slice(0, 3)
  for (const paper of kept) bank.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, ?, ?, 1)').run(paper.paperId, paper.versionName, paper.publicationDigest, paper.visibility)
  bank.close()
  const lines = []
  const conditions = []
  const activity = []
  const writer = createOtterWriter({ rootDir: tmp, openDatabase: () => new DatabaseSync(bankFile, { readOnly: true }), paperAssetsDir: tmp,
    logger: { info: line => lines.push(line), warn: line => lines.push(line) }, pauseMs: 0, sliceRestMaxMs: 0, entries,
    env: { QUESTION_BANK_OTTER_INDEX_PATH: copy }, loadPaper: async () => null,
    // 2026-12-12 04:30 PT.
    clock: () => Date.parse('2026-12-12T12:30:00Z'), onCondition: (key, value) => conditions.push([key, value]),
    onActivity: value => activity.push(value.reconciling) })
  const result = await writer.reconcile()
  await writer.stop()
  assert.equal(result.removed, live.size - kept.length, `withdrawn papers: ${lines.join(' | ')}`)
  assert(lines.some(line => /stats audit \(whole library\): \d+ entries match/.test(line)), `whole audit ran clean: ${lines.join(' | ')}`)
  assert(lines.some(line => line.includes('ALERT stats drift')), `drift alert: ${lines.join(' | ')}`)
  // The clean audit clears the condition first; the drift counted in step 7 then raises it (shown until the next count).
  assert.deepEqual(conditions.filter(([key]) => key === 'otter-stats-drift').map(([, value]) => Boolean(value)), [false, true])
  assert.deepEqual(activity, [true, false], 'the reconcile announces its start and end')
  const after = new DatabaseSync(copy, { readOnly: true })
  assert.equal(after.prepare("SELECT value FROM meta WHERE key = 'stat_audit_day'").get().value, '2026-12-12')
  assert.equal(after.prepare('SELECT COUNT(*) AS n FROM stat_dirty').get().n, 0)
  after.close()
  ok(`writer: withdrew ${result.removed} papers by deltas, then the 4:00 PT audit checked the whole library clean`)

  // A big sense batch through the writer goes in chunks of 500 and still equals a whole recompute.
  const db = new DatabaseSync(copy, { readOnly: true })
  const rows = db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.entry_id, b.block_hash FROM occurrence o
    JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.role <> 'answer' ORDER BY o.id LIMIT 1200`).all()
    .map(row => ({ paperId: row.paper_id, blockKey: row.block_key, sentence: row.sentence, start: row.start_cp, end: row.end_cp,
      entryId: row.entry_id, senseId: `${row.entry_id}#2`, blockHash: row.block_hash }))
  db.close()
  const generations = []
  const second = createOtterWriter({ rootDir: tmp, openDatabase: () => new DatabaseSync(bankFile, { readOnly: true }), paperAssetsDir: tmp,
    logger: { info() {}, warn() {} }, entries, env: { QUESTION_BANK_OTTER_INDEX_PATH: copy }, loadPaper: async () => null,
    onGeneration: generation => generations.push(generation) })
  const wrote = await second.writeSenseAnnotations(rows, { source: 'agent', ruleVersion: 'test' })
  await second.stop()
  assert.equal(wrote.accepted, rows.length, `every row accepted: ${JSON.stringify({ ...wrote, rejected: wrote.rejected.length })}`)
  assert(generations.length >= Math.ceil(rows.length / 500), `one announced commit per chunk: ${generations.length}`)
  const check = openOtterIndex({ filePath: copy })
  const have = counts(check.db)
  check.recomputeAllStats()
  assert.deepEqual(counts(check.db), have, 'the chunked batch equals a whole recompute')
  check.close()
  ok(`writer: ${rows.length} sense write-backs in ${Math.ceil(rows.length / 500)} chunks equal a whole recompute`)
}

index.close()
rmSync(tmp, { recursive: true, force: true })
console.log(`# todo 0\n# duration_ms ${Math.round(performance.now() - started)}`)
