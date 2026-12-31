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
import { buildPaperIndex, createIndexMatcher, indexPaper, indexPaperSliced, matcherVersionFor, paperIndexMeta, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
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

// A new version with its blocks elsewhere: the groups in another order, two paragraphs of a passage swapped, and one
// paragraph's text repeated in another (the same text twice in one paper).
function reordered(paper) {
  const copy = variant(paper, { visibility: paper.visibility })
  copy.groups.push(...copy.groups.splice(0, 1 + Math.floor(random() * (copy.groups.length - 1))))
  const group = pick(copy.groups.filter(item => item.passage?.paragraphs?.length > 1))
  if (group) {
    const list = group.passage.paragraphs
    const texts = [list[0].text, list[1].text]
    list[0].text = texts[1]
    if (random() < 0.5) list[1].text = texts[0]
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
    // The list tables (read side): kept by the same deltas.
    entry_facet: read(target, 'SELECT * FROM entry_facet ORDER BY entry_id, audience, tier, year, group_type, sense_id, role, ambiguous'),
    entry_group: read(target, 'SELECT * FROM entry_group ORDER BY entry_id, audience, paper_id, group_id'),
  }
}
// The fast list readers answer exactly as the current ones: 4 viewers (staff × answers), filters, a second page.
const VIEWERS = [{}, { answers: true }, { staff: true }, { staff: true, answers: true }]
let readsCompared = 0
function compareReaders(label) {
  const db = index.db
  const sample = new Set([
    ...db.prepare("SELECT entry_id FROM entry_stat WHERE audience = 'all' ORDER BY gaokao + mock DESC LIMIT 3").all().map(row => row.entry_id),
    // Entries with a shared-text representative elsewhere (alsoIn) and with answer rows.
    ...db.prepare(`SELECT o.entry_id FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE length(b.text) >= 40 AND o.rep_all = 0 GROUP BY o.entry_id ORDER BY COUNT(*) DESC LIMIT 2`).all().map(row => row.entry_id),
    ...db.prepare("SELECT entry_id FROM occurrence WHERE role = 'answer' GROUP BY entry_id ORDER BY COUNT(*) DESC LIMIT 2").all().map(row => row.entry_id),
    ...db.prepare('SELECT entry_id FROM occurrence WHERE ambiguous = 1 GROUP BY entry_id ORDER BY COUNT(*) DESC LIMIT 1').all().map(row => row.entry_id),
  ])
  const entryIds = [...db.prepare('SELECT DISTINCT entry_id FROM occurrence ORDER BY entry_id').all().map(row => row.entry_id)]
  for (let k = 0; k < 4; k++) sample.add(pick(entryIds))
  for (const entryId of sample) {
    const groupType = db.prepare('SELECT group_type FROM occurrence WHERE entry_id = ? LIMIT 1').get(entryId)?.group_type
    const senseId = db.prepare('SELECT sense_id FROM occurrence WHERE entry_id = ? AND sense_id IS NOT NULL LIMIT 1').get(entryId)?.sense_id
    const filters = [{}, { tier: 'gaokao' }, { tier: 'mock' }, { yearFrom: 2020 }, { yearTo: 2019 }, { yearFrom: 2016, yearTo: 2022 },
      { groupType }, { senseId: null }, ...(senseId ? [{ senseId }] : []), { role: 'passage' }, { role: 'answer' }, { role: 'option' },
      { limit: 3 }, { limit: 3, cursor: Buffer.from('3').toString('base64url') }, { tier: 'gaokao', groupType, limit: 2 }]
    for (const viewer of VIEWERS) {
      for (const filter of filters) {
        const want = index.reference.listEntryOccurrences(entryId, { viewer, ...filter })
        const have = index.listEntryOccurrencesFast(entryId, { viewer, ...filter })
        assert.deepEqual(have, want, `${label}: occurrences ${entryId} ${JSON.stringify({ viewer, ...filter })}`)
        if (!viewer.answers) assert(want.items.every(item => item.role !== 'answer'), 'no answer row without answers')
        readsCompared++
      }
      for (const filter of [{}, { tier: 'gaokao' }, { tier: 'mock' }, { groupType }, { yearFrom: 2020 }, { limit: 2 }]) {
        const want = index.reference.listEntryPassages(entryId, { viewer, ...filter })
        const have = index.listEntryPassagesFast(entryId, { viewer, ...filter })
        assert.deepEqual(have, want, `${label}: passages ${entryId} ${JSON.stringify({ viewer, ...filter })}`)
        readsCompared++
      }
    }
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
  // Every row carries its paper's list keys.
  assert.equal(index.db.prepare(`SELECT COUNT(*) AS n FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id
    WHERE o.tier_rank IS NOT (CASE p.tier WHEN 'gaokao' THEN 0 ELSE 1 END) OR o.year_key IS NOT COALESCE(-p.year, 1)`).get().n, 0,
  `${label}: rows carry their paper's list keys`)
  assert(index.tablesReady(), `${label}: list tables ready`)
  compareReaders(label)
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
// The rows a changed-rows write (BUB-591) leaves are the ones a whole rewrite of the same papers gives: a second index
// file written the bulk way (every row deleted and inserted), with the same senses. Ids differ, so rows compare by value;
// candidate group numbers too (a settled place leaves a gap that a rewrite closes), a group being one place's rows.
const ROW_TABLES = {
  block: '*',
  occurrence: `paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start, start_cp, end_cp, surface, entry_id,
    sense_id, sense_source, role, ambiguous, candidate_group IS NOT NULL AS grouped, parts_json, tier_rank, year_key`,
  stray_word: '*',
}
function compareWithRewrite(label, papers) {
  const copy = path.join(tmp, 'rewrite.sqlite')
  index.db.exec(`VACUUM INTO '${copy}'`)
  const whole = openOtterIndex({ filePath: copy })
  for (const paper of papers) indexPaper(whole, paper, { match, matcherVersion, recompute: false })
  for (const [table, columns] of Object.entries(ROW_TABLES)) {
    const rows = target => read(target, `SELECT ${columns} FROM ${table}`).map(row => JSON.stringify(row)).sort()
    const have = rows(index.db)
    const want = rows(whole.db)
    const at = have.findIndex((row, place) => row !== want[place])
    assert(at < 0 && have.length === want.length, `${label}: ${table} differs from a whole rewrite (${have.length} vs ${want.length} rows): ${have[at]} / ${want[at]}`)
  }
  whole.close()
  rmSync(copy, { force: true })
}
const ok = message => console.log(`ok ${message}`)
// CI runs this check as two registered parts on different runners (verify-ci.mjs splitChecks,
// 2026-12-14 weekly shard check: 402 s in one piece, 182 s of it the random steps). Both parts build
// the library paper by paper (step 1); 'random' then runs step 5 only, 'rest' every other step. Each
// step compares against a whole recompute, so no assertion needs the other part's changes; 'rest' does
// run steps 6-10 on a library the random steps have not churned (fewer twins and sense write-backs).
// Unset runs all.
const part = process.env.EQB_OTTER_DELTAS_PART || 'all'
if (!['all', 'random', 'rest'].includes(part)) throw new Error(`EQB_OTTER_DELTAS_PART must be random or rest, not ${part}`)
const runs = name => part === 'all' || part === name

// 1. Build paper by paper with deltas.
const live = new Map()
for (const paper of pool.slice(0, -4)) {
  const published = variant(paper, { visibility: live.size % 2 ? 'public' : 'staff' })
  write(published)
  live.set(published.paperId, published)
}
compareWithFull('build')
ok(`deltas: ${live.size} papers built one by one match a whole recompute`)

// 1b. A paper written again unchanged writes no row; a revision writes only the changed blocks' rows and keeps the ids of
// the others; an abandoned write leaves the old version whole.
if (runs('rest')) {
  const paper = [...live.values()].find(item => item.groups.some(group => group.passage?.paragraphs?.length))
  const ids = () => new Set(read(index.db, `SELECT id FROM occurrence WHERE paper_id = '${paper.paperId}'`).map(row => row.id))
  const first = ids()
  const same = write(variant(paper, { visibility: paper.visibility }))
  assert.deepEqual([same.changed.inserted, same.changed.updated, same.changed.removed], [0, 0, 0], 'nothing changed, nothing written')
  assert.deepEqual(ids(), first)
  const next = edited(paper)
  const built = buildPaperIndex(next, { match })
  const steps = index.replacePaperSteps(paperIndexMeta(next, matcherVersion), built.blocks, built.rows, built.strays)
  while (!index.writeOpen()) assert(!steps.next().done, 'the reads before the transaction end in it')
  steps.next()
  steps.return()
  assert.equal(index.writeOpen(), false)
  assert.deepEqual(ids(), first, 'an abandoned revision leaves the old rows')
  compareWithFull('abandoned revision')
  const revised = write(next)
  live.set(next.paperId, next)
  assert(revised.changed.inserted > 0 && revised.changed.inserted < first.size / 2, `a revision writes a part: ${JSON.stringify(revised.changed)}`)
  const kept = ids()
  assert([...first].filter(id => kept.has(id)).length > first.size / 2, 'the other rows keep their ids')
  // New rows never take the id of a row that goes in the same write: the deltas tell changed rows by id.
  const last = index.db.prepare('SELECT MAX(id) AS id FROM occurrence').get().id
  assert(kept.has(last) && !first.has(last), 'the revision holds the newest rows')
  const swapped = write(reordered(paper))
  assert(swapped.changed.inserted > 0 && !ids().has(last), `rows go, the newest too, and come: ${JSON.stringify(swapped.changed)}`)
  assert.equal([...ids()].filter(id => id > last).length, swapped.changed.inserted, 'every new id is above the ids the write removed')
  write(next)
  compareWithFull('revision by changed rows')
  compareWithRewrite('revision by changed rows', [next])
  ok(`changed rows: an unchanged paper writes 0 rows, a revision ${JSON.stringify(revised.changed)}; same rows as a whole rewrite`)
}

// 2. Publish, withdraw and revise three papers.
if (runs('rest')) {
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
if (runs('rest')) {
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
if (runs('rest')) {
  const ambiguous = index.db.prepare('SELECT COUNT(*) AS n FROM occurrence WHERE ambiguous = 1').get().n
  const result = index.writeSenseAnnotations(senseRows(60), { source: 'agent', ruleVersion: 'test' })
  assert.equal(result.accepted, 60)
  compareWithFull('sense write-back')
  ok(`deltas: 60 sense write-backs (${ambiguous} ambiguous rows before) match a whole recompute`)
}

// 4b. Misfits (「不是这个词条」, contract §7.5): marked rows leave the index with the same deltas, stay out after a
// re-index, and come back after a revoke and re-match; answer rows and ambiguous candidates included.
{
  const { planSenseMisfits } = await import('../server/paper-dictionary/otterIndex.mjs')
  const paper = [...live.values()].sort((a, b) => index.db.prepare('SELECT COUNT(*) AS n FROM occurrence WHERE paper_id = ?').get(b.paperId).n
    - index.db.prepare('SELECT COUNT(*) AS n FROM occurrence WHERE paper_id = ?').get(a.paperId).n)[0]
  // Rows that part 4 gave a sense are refused as `annotated`, so the random pick leaves them out.
  const rowsOf = where => index.db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.entry_id, b.block_hash
    FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.paper_id = ? AND o.sense_source IS NULL AND ${where} ORDER BY o.id`).all(paper.paperId)
  const asInput = row => ({ paperId: row.paper_id, blockKey: row.block_key, sentence: row.sentence, start: row.start_cp, end: row.end_cp,
    entryId: row.entry_id, blockHash: row.block_hash })
  const answers = rowsOf("o.role = 'answer'").slice(0, 4)
  const ambiguous = rowsOf('o.ambiguous = 1').slice(0, 3)
  const plain = rowsOf("o.role <> 'answer' AND o.ambiguous = 0")
  const chosen = [...answers, ...ambiguous, ...Array.from({ length: 20 }, () => plain.splice(Math.floor(random() * plain.length), 1)[0])].filter(Boolean)
  const input = chosen.map(asInput)
  const key = row => JSON.stringify([row.paperId, row.blockKey, row.sentence, row.start, row.end, row.entryId])
  const present = rows => rows.filter(row => index.db.prepare(`SELECT 1 FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ?
    AND start_cp = ? AND end_cp = ? AND entry_id = ?`).get(row.paperId, row.blockKey, row.sentence, row.start, row.end, row.entryId)).length
  const plan = planSenseMisfits(index.db, [...input.slice(1), input[2], { ...input[0], blockHash: 'sha256:stale-hash' }], 'mark')
  assert.equal(plan.rows, input.length - 1, 'the duplicate and the stale block hash are not planned')
  assert.deepEqual(plan.rejected.map(item => item.reason).sort(), ['blockHashMismatch', 'duplicate'])
  const generation = index.generation
  assert.throws(() => index.writeSenseMisfits(input, { action: 'mark', actor: 'test', reason: 'test', expect: { rows: plan.rows, digest: plan.digest } }),
    error => error.code === 'OTTER_MISFIT_PLAN_CHANGED', 'execution differing from the dry run writes nothing')
  assert.equal(index.generation, generation, 'a refused execution does not move the generation')
  assert.equal(present(input), input.length)
  const exact = planSenseMisfits(index.db, input, 'mark')
  const marked = index.writeSenseMisfits(input, { action: 'mark', actor: 'test', reason: 'kind-of is not 一种', expect: { rows: exact.rows, digest: exact.digest } })
  assert.equal(marked.accepted, input.length)
  assert.equal(present(input), 0, 'marked rows leave the index')
  assert.equal(index.db.prepare(`SELECT COUNT(*) AS n FROM occurrence o WHERE o.paper_id = ? AND o.candidate_group IS NOT NULL
    AND (SELECT COUNT(*) FROM occurrence p WHERE p.paper_id = o.paper_id AND p.candidate_group = o.candidate_group) < 2`).get(paper.paperId).n, 0,
  'no ambiguous group is left with one candidate')
  assert.deepEqual(planSenseMisfits(index.db, input.slice(0, 2), 'mark').rejected.map(item => item.reason), ['alreadyMarked', 'alreadyMarked'])
  compareWithFull('misfits marked')
  write(variant(paper, { visibility: paper.visibility }))
  assert.equal(present(input), 0, 'a re-index keeps marked rows out')
  compareWithFull('misfits re-indexed')
  const revokePlan = planSenseMisfits(index.db, input.slice(0, 5), 'revoke')
  const revoked = index.writeSenseMisfits(input.slice(0, 5), { action: 'revoke', actor: 'test', reason: 'test', expect: { rows: revokePlan.rows, digest: revokePlan.digest } })
  assert.deepEqual(revoked.rematch, [paper.paperId], 'the paper is queued for one re-match')
  assert.equal(index.db.prepare('SELECT matcher_version FROM paper_index WHERE paper_id = ?').get(paper.paperId).matcher_version, '')
  assert.equal(present(input), 0, 'until the re-match the rows stay out')
  write(variant(paper, { visibility: paper.visibility }))
  assert.equal(present(input.slice(0, 5)), 5, 'revoked rows come back after the re-match')
  assert.equal(present(input.slice(5)), 0, 'the rest stay out')
  const log = index.db.prepare('SELECT action, COUNT(*) AS n FROM sense_misfit_log GROUP BY action ORDER BY action').all()
  assert.deepEqual(JSON.parse(JSON.stringify(log)), [{ action: 'mark', n: input.length }, { action: 'revoke', n: 5 }], 'every mark and revoke is logged')
  compareWithFull('misfits revoked')
  // clear: automatic senses go back to pending by the same deltas (BUB-509 cleanup).
  const autos = rowsOf("o.role <> 'answer' AND o.sense_id IS NULL").slice(0, 12).map(asInput)
  index.writeSenseAnnotations(autos.map(row => ({ ...row, senseId: `${row.entryId}#s1` })), { source: 'single-sense', ruleVersion: 'test' })
  compareWithFull('single-sense written')
  const clearPlan = planSenseMisfits(index.db, autos, 'clear')
  const clearedRows = index.writeSenseMisfits(autos, { action: 'clear', actor: 'test', reason: 'test', expect: { rows: clearPlan.rows, digest: clearPlan.digest } })
  assert.equal(clearedRows.accepted, autos.length)
  compareWithFull('single-sense cleared')
  write(variant(paper, { visibility: paper.visibility }))
  compareWithFull('cleared paper re-matched')
  ok(`misfits: ${input.length} rows (${answers.length} answer, ${ambiguous.length} ambiguous) marked, re-indexed, 5 revoked; dry run guards execution; match a whole recompute`)
}

// 5. 200 random steps: publish, withdraw, revise, change visibility, twin, sense write-back; compared every 20.
if (runs('random')) {
  let lastOp = null
  let touched = new Map()
  const ops = { publish: 0, withdraw: 0, revise: 0, visibility: 0, twin: 0, retier: 0, reorder: 0, sense: 0 }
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
    } else if (roll < 0.82) {
      // Every row and its text stay, the paper's tier or year moves (the counts and the representatives follow).
      const paper = pick(papers)
      const next = variant(paper, { visibility: paper.visibility, ...(random() < 0.6 ? { tier: paper.tier === 'gaokao' ? 'mock' : 'gaokao' }
        : { year: 2012 + Math.floor(random() * 14) }) })
      write(next)
      live.set(next.paperId, next)
      ops.retier++
      lastOp = 'retier'
    } else if (roll < 0.9) {
      const next = reordered(pick(papers))
      write(next)
      live.set(next.paperId, next)
      ops.reorder++
      lastOp = 'reorder'
    } else {
      index.writeSenseAnnotations(senseRows(1 + Math.floor(random() * 25)), { source: random() < 0.5 ? 'agent' : 'neighbor', ruleVersion: 'test' })
      ops.sense++
      lastOp = 'sense'
    }
    if (step % (Number(process.env.OTTER_DELTA_EVERY) || 20) === 0) {
      compareWithFull(`random step ${step} (${lastOp}) after ${JSON.stringify(ops)}`)
      compareWithRewrite(`random step ${step} (${lastOp})`, [...live.values()].filter(paper => touched.get(paper.paperId) !== paper.versionName))
      touched = new Map([...live.values()].map(paper => [paper.paperId, paper.versionName]))
    }
  }
  ok(`deltas: 200 random steps ${JSON.stringify(ops)} match a whole recompute every ${Number(process.env.OTTER_DELTA_EVERY) || 20} steps`)
}

// 6. Drift audit: a count edited behind the index's back is found, fixed and named.
if (runs('rest')) {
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
if (runs('rest')) {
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
  // The same for the list facets: rows gone behind the index's back, then a withdrawal that would take them below 0.
  const other = [...live.values()][0]
  const listed = index.db.prepare('SELECT entry_id FROM occurrence WHERE paper_id = ? AND rep_all = 1 LIMIT 1').get(other.paperId).entry_id
  index.db.prepare('DELETE FROM entry_facet WHERE entry_id = ?').run(listed)
  index.removePaper(other.paperId)
  live.delete(other.paperId)
  assert(index.dirtyEntryIds().includes(listed), 'an entry whose facet rows went missing is left for a whole recompute')
  assert(JSON.parse(index.meta('list_drift')).recent.some(item => item.entryId === listed), 'the list drift is counted')
  assert.equal(index.db.prepare('SELECT COUNT(*) AS n FROM entry_facet WHERE n <= 0').get().n, 0, 'no facet count below 1 is stored')
  index.recomputeStats(index.dirtyEntryIds())
  compareWithFull('after a list drift fallback')
  ok('deltas: a count that would go negative marks the entry dirty, and the recompute restores it (stats and list facets)')
}

// 7b. Entries left dirty (a bulk write without deltas, a failed paper): the fast readers answer `updating` (no old-way
// read of the entry's rows), then the same as the reference once the recompute has run.
if (runs('rest')) {
  const papers = [...live.values()]
  const flipped = variant(papers[0], { visibility: papers[0].visibility === 'public' ? 'staff' : 'public' })
  indexPaper(index, flipped, { match, matcherVersion, recompute: false })
  live.set(flipped.paperId, flipped)
  const failed = papers[1]
  index.markPaperFailed(failed, new Error('test failure'))
  live.delete(failed.paperId)
  const dirty = index.dirtyEntryIds()
  assert(dirty.length > 0, 'the bulk write and the failed paper left entries dirty')
  // The most frequent dirty entry (the fixture's "the") first.
  const busiest = index.db.prepare(`SELECT entry_id FROM occurrence WHERE entry_id IN (SELECT entry_id FROM stat_dirty)
    GROUP BY entry_id ORDER BY COUNT(*) DESC LIMIT 1`).get().entry_id
  const checked = [busiest, ...dirty.filter(id => id !== busiest).slice(0, 39)]
  for (const entryId of checked) {
    for (const viewer of VIEWERS) {
      const occurrences = index.listEntryOccurrencesFast(entryId, { viewer })
      assert.equal(occurrences.updating, true, `dirty ${entryId}`)
      assert.equal(occurrences.items.length, 0)
      const passages = index.listEntryPassagesFast(entryId, { viewer })
      assert.equal(passages.updating, true, `dirty passages ${entryId}`)
      assert.equal(passages.items.length, 0)
    }
  }
  index.recomputeStats(index.dirtyEntryIds())
  for (const entryId of checked) {
    for (const viewer of VIEWERS) {
      const occurrences = index.listEntryOccurrencesFast(entryId, { viewer })
      assert.equal(occurrences.updating, undefined, `recomputed ${entryId}`)
      assert.deepEqual(occurrences, index.reference.listEntryOccurrences(entryId, { viewer }), `recomputed ${entryId}`)
      assert.deepEqual(index.listEntryPassagesFast(entryId, { viewer }), index.reference.listEntryPassages(entryId, { viewer }), `recomputed passages ${entryId}`)
    }
  }
  index.db.prepare("DELETE FROM paper_index WHERE status = 'failed'").run()
  compareWithFull('after a bulk write and a failed paper')
  ok(`fast lists: ${checked.length} dirty entries (bulk write, failed paper; busiest ${busiest}) answer updating, then match the reference after the recompute`)
}

// 8. The writer: a reconcile in the audit hour withdraws papers by deltas, then audits the whole library once.
if (runs('rest')) {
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
  // The clean audit clears the condition first; the drifts counted in step 7 (stats, then list facets) then raise it.
  assert.deepEqual(conditions.filter(([key]) => key === 'otter-stats-drift').map(([, value]) => Boolean(value)), [false, true, true])
  assert(lines.some(line => line.includes('ALERT list tables drift')), `list drift alert: ${lines.join(' | ')}`)
  assert.deepEqual(activity, [true, false], 'the reconcile announces its start and end')
  const after = new DatabaseSync(copy, { readOnly: true })
  assert.equal(after.prepare("SELECT value FROM meta WHERE key = 'stat_audit_day'").get().value, '2026-12-12')
  assert.equal(after.prepare('SELECT COUNT(*) AS n FROM stat_dirty').get().n, 0)
  after.close()
  ok(`writer: withdrew ${result.removed} papers by deltas, then the 4:00 PT audit checked the whole library clean`)

  // Dirty entries (they answer `updating`): watched after every reconcile and write-back, alert past 10 minutes with
  // the count, cleared by the next reconcile.
  {
    const dirtyFile = path.join(tmp, 'dirty.sqlite')
    index.db.exec(`VACUUM INTO '${dirtyFile}'`)
    const marked = index.db.prepare('SELECT DISTINCT entry_id FROM occurrence ORDER BY entry_id LIMIT 3').all().map(row => row.entry_id)
    {
      const made = openOtterIndex({ filePath: dirtyFile })
      made.setMeta('index_enabled', '1')
      made.close()
    }
    let now = Date.parse('2026-12-12T18:00:00Z')
    const dirtyLines = []
    const dirtyConditions = []
    const watcher = createOtterWriter({ rootDir: tmp, openDatabase: () => new DatabaseSync(bankFile, { readOnly: true }), paperAssetsDir: tmp,
      logger: { info: line => dirtyLines.push(line), warn: line => dirtyLines.push(line) }, pauseMs: 0, sliceRestMaxMs: 0, entries,
      env: { QUESTION_BANK_OTTER_INDEX_PATH: dirtyFile }, loadPaper: async () => null, clock: () => now,
      onCondition: (key, value) => { if (key === 'otter-stat-dirty') dirtyConditions.push(value) } })
    await watcher.reconcile()
    // Left dirty outside a reconcile (as a write-back whose delta went below zero does).
    const side = new DatabaseSync(dirtyFile)
    for (const entryId of marked) side.prepare('INSERT OR IGNORE INTO stat_dirty (entry_id) VALUES (?)').run(entryId)
    side.close()
    await watcher.writeSenseAnnotations([], { source: 'editor' })
    now += 9 * 60_000
    await watcher.writeSenseAnnotations([], { source: 'editor' })
    assert.equal(dirtyConditions.filter(Boolean).length, 0, 'no alert within 10 minutes')
    now += 2 * 60_000
    await watcher.writeSenseAnnotations([], { source: 'editor' })
    assert(dirtyLines.some(line => line.includes(`ALERT dirty entries: ${marked.length} entries dirty for over 10 minutes`)), dirtyLines.join(' | '))
    assert.match(dirtyConditions.at(-1)?.text ?? '', new RegExp(`${marked.length} 个词条超过 10 分钟`))
    await watcher.reconcile()
    assert.equal(dirtyConditions.at(-1), null, 'the reconcile redid them and cleared the alert')
    // A write-back with dirty entries left never pushes back a sooner reconcile (a publish's).
    {
      const again = new DatabaseSync(dirtyFile)
      again.prepare('INSERT OR IGNORE INTO stat_dirty (entry_id) VALUES (?)').run(marked[0])
      again.close()
      watcher.schedule(300)
      await watcher.writeSenseAnnotations([], { source: 'editor' })
      const until = Date.now() + 5000
      for (;;) {
        const look = new DatabaseSync(dirtyFile, { readOnly: true })
        const left = look.prepare('SELECT COUNT(*) AS n FROM stat_dirty').get().n
        look.close()
        if (!left) break
        assert(Date.now() < until, 'the publish reconcile ran at its own time, not 30 s later')
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    await watcher.stop()
    const checkedFile = new DatabaseSync(dirtyFile, { readOnly: true })
    assert.equal(checkedFile.prepare('SELECT COUNT(*) AS n FROM stat_dirty').get().n, 0)
    checkedFile.close()
    ok('writer: entries dirty over 10 minutes alert with their count; the next reconcile redoes them and clears it')
  }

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

// 9. List tables backfill on a file from before them: keys, indexes, entries, cut short by deadlines (as the writer's
// per-reconcile budget does), with writes in between; then a generation moved by older code starts it over.
if (runs('rest')) {
  const copy = path.join(tmp, 'backfill.sqlite')
  index.db.exec(`VACUUM INTO '${copy}'`)
  const old = new DatabaseSync(copy)
  old.exec(`DROP INDEX occurrence_list_public; DROP INDEX occurrence_list_all; DELETE FROM entry_facet; DELETE FROM entry_group;
    UPDATE occurrence SET tier_rank = NULL, year_key = NULL; DELETE FROM meta WHERE key LIKE 'list_%'`)
  old.close()
  const target = openOtterIndex({ filePath: copy })
  assert.equal(target.tablesReady(), false)
  assert.equal(target.listEntryOccurrencesFast('w:the').pending, true, 'fast lists wait for the backfill')
  const drive = steps => { let step = steps.next(); while (!step.done) step = steps.next(); return step.value }
  // Keys: one deadline already past gives up after the reset; the next run fills every paper.
  const first = drive(target.fillListKeysSteps({ deadline: 0 }))
  assert.deepEqual(first, { reset: true, keyed: 0, done: false })
  const keys = drive(target.fillListKeysSteps())
  assert.equal(keys.keyed, live.size, `keys for every paper: ${JSON.stringify(keys)}`)
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM occurrence WHERE tier_rank IS NULL').get().n, 0)
  assert.equal(target.pendingListIndexes().length, 2)
  assert.deepEqual(drive(target.fillListTablesSteps()), { entries: 0, done: false }, 'entries wait for the indexes')
  for (const sql of target.pendingListIndexes()) target.db.exec(sql)
  // Entries a few at a time, with publishes and sense write-backs between the runs.
  let runs = 0
  let written = 0
  const papers = [...live.values()]
  const senseFor = () => {
    const row = target.db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.entry_id, b.block_hash FROM occurrence o
      JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.role <> 'answer' ORDER BY random() LIMIT 1`).get()
    return [{ paperId: row.paper_id, blockKey: row.block_key, sentence: row.sentence, start: row.start_cp, end: row.end_cp,
      entryId: row.entry_id, senseId: `${row.entry_id}#3`, blockHash: row.block_hash }]
  }
  for (;;) {
    const result = drive(target.fillListTablesSteps({ deadline: performance.now() + 40 }))
    written += result.entries
    runs++
    if (result.done) break
    // A slow machine takes many more 40 ms runs: removals stop at one paper left, so pick() always has a paper to copy.
    if (runs % 3 === 0) indexPaper(target, twin(pick(papers), `paper-backfill-${runs}`, { tier: 'gaokao', year: 2018, visibility: 'public' }), { match, matcherVersion })
    else if (runs % 3 === 1 || papers.length <= 1) target.writeSenseAnnotations(senseFor(), { source: 'agent', ruleVersion: 'test' })
    else target.removePaper(papers.splice(Math.floor(random() * papers.length), 1)[0].paperId)
  }
  assert(runs > 3, `the backfill took several runs: ${runs}`)
  target.recomputeStats(target.dirtyEntryIds())
  assert(target.tablesReady(), 'tables ready after the backfill')
  const have = counts(target.db)
  const full = path.join(tmp, 'backfill-full.sqlite')
  target.db.exec(`VACUUM INTO '${full}'`)
  const fresh = openOtterIndex({ filePath: full })
  fresh.recomputeAllStats()
  assert.deepEqual(have, counts(fresh.db), 'the backfilled tables equal a whole recompute')
  fresh.close()
  ok(`list tables backfill: keys for ${keys.keyed} papers, ${written} entries in ${runs} runs with writes between, equal to a whole recompute`)
  // Older code bumps the generation without the tables: they are emptied and filled again.
  target.setMeta('generation', Number(target.meta('generation')) + 1)
  assert.equal(target.tablesReady(), false, 'a generation moved without the tables is not ready')
  const again = drive(target.fillListKeysSteps())
  assert.equal(again.reset, true)
  assert.equal(again.keyed, 0, 'rows that kept their keys are not rewritten')
  drive(target.fillListTablesSteps())
  assert(target.tablesReady())
  assert.deepEqual(counts(target.db), have, 'refilled after the generation moved')
  target.close()
  ok('list tables: a generation moved without them empties and refills them')

  // Through the writer: one reconcile fills keys, indexes and entries, and logs it.
  const viaWriter = path.join(tmp, 'backfill-writer.sqlite')
  index.db.exec(`VACUUM INTO '${viaWriter}'`)
  const prior = new DatabaseSync(viaWriter)
  prior.exec(`DROP INDEX occurrence_list_public; DROP INDEX occurrence_list_all; DELETE FROM entry_facet; DELETE FROM entry_group;
    UPDATE occurrence SET tier_rank = NULL, year_key = NULL; DELETE FROM meta WHERE key LIKE 'list_%';
    INSERT INTO meta (key, value) VALUES ('index_enabled', '1') ON CONFLICT(key) DO UPDATE SET value = '1';
    CREATE INDEX occurrence_rep_public ON occurrence (entry_id, rep_public, paper_id);
    CREATE INDEX occurrence_rep_all ON occurrence (entry_id, rep_all, paper_id)`)
  prior.close()
  const bankFile = path.join(tmp, 'bank-all.sqlite')
  const bank = new DatabaseSync(bankFile)
  bank.exec('CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, publication_digest TEXT, visibility TEXT, is_current INTEGER)')
  for (const paper of live.values()) bank.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, ?, ?, 1)').run(paper.paperId, paper.versionName, paper.publicationDigest, paper.visibility)
  bank.close()
  const lines = []
  const writer = createOtterWriter({ rootDir: tmp, openDatabase: () => new DatabaseSync(bankFile, { readOnly: true }), paperAssetsDir: tmp,
    logger: { info: line => lines.push(line), warn: line => lines.push(line) }, pauseMs: 0, sliceRestMaxMs: 0, entries,
    env: { QUESTION_BANK_OTTER_INDEX_PATH: viaWriter }, loadPaper: async () => null, clock: () => Date.parse('2026-12-12T20:30:00Z') })
  await writer.reconcile()
  // The replaced indexes go one per reconcile (read in slices first, then dropped).
  await writer.reconcile()
  await writer.stop()
  assert(lines.some(line => /list keys written for \d+ papers/.test(line)), lines.join(' | '))
  assert(lines.some(line => /built 2 list table indexes/.test(line)), lines.join(' | '))
  assert(lines.some(line => /list tables: \d+ entries written, backfill done/.test(line)), lines.join(' | '))
  const filled = openOtterIndex({ filePath: viaWriter })
  const occurrenceRows = filled.db.prepare('SELECT COUNT(*) AS n FROM occurrence').get().n
  assert(occurrenceRows > 2000, 'more rows than one warm page, so paging is exercised')
  for (const name of ['occurrence_rep_public', 'occurrence_rep_all']) {
    const line = lines.find(text => text.includes(`dropped ${name} (`)) ?? ''
    const read = line.match(/\((\d+) rows read in \d+ ms, drop \d+ ms\)/)
    assert(read, lines.join(' | '))
    assert.equal(Number(read[1]), occurrenceRows, `${name}: the warm pass read every index row once`)
  }
  assert.deepEqual(filled.obsoleteIndexes(), [], 'the replaced indexes are gone')
  assert.equal(filled.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'occurrence_rep_%'").get().n, 0)
  assert(filled.tablesReady(), 'the writer finished the backfill')
  const filledCounts = counts(filled.db)
  filled.recomputeAllStats()
  assert.deepEqual(counts(filled.db), filledCounts, 'the writer backfill equals a whole recompute')
  filled.close()
  ok('writer: one reconcile backfills the list tables (keys, indexes, entries) and logs each part')
}

// 10. Worst case for one slice: a gaokao public copy of the biggest paper takes every shared row over from it.
if (runs('rest')) {
  // As the writer's connection (manualCheckpoint): checkpoints run between slices, never inside a commit.
  index.db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint = 0')
  const biggest = index.db.prepare('SELECT paper_id, COUNT(*) AS n FROM occurrence GROUP BY paper_id ORDER BY n DESC LIMIT 1').get()
  const source = live.get(biggest.paper_id)
  // Guards the slicing of a same-text publish/withdraw: without it (facet and group writes in one step) the worst step
  // was 136–158 ms locally and over 1 s on the production file; sliced it is 22–35 ms locally, 170 ms once on a busy
  // CI runner. The gate has room for a shared runner (300 ms, OTTER_SLICE_LIMIT_MS to change it), and an attempt
  // over it is retried (up to 3, the best attempt counts), so one scheduling hiccup does not fail the check.
  const limitMs = Number(process.env.OTTER_SLICE_LIMIT_MS ?? 300)
  let worst = Infinity
  for (let attempt = 1; attempt <= 3 && worst >= limitMs; attempt++) {
    let longest = 0
    let last = performance.now()
    const timed = { match, matcherVersion, recompute: true, sliceMs: 0, pause: async () => { const took = performance.now() - last; if (took > 20 && process.env.OTTER_SLICE_DEBUG) console.log(`  step ${took.toFixed(1)} ms after ${index.lastSql()?.replace(/\s+/g, ' ').slice(0, 120)}`); longest = Math.max(longest, took); last = performance.now() } }
    last = performance.now()
    await indexPaperSliced(index, twin(source, 'paper-worst-twin', { tier: 'gaokao', year: 2010, visibility: 'public' }), timed)
    longest = Math.max(longest, performance.now() - last)
    let removeLongest = 0
    const steps = index.removePaperSteps('paper-worst-twin')
    for (;;) {
      const at = performance.now()
      const step = steps.next()
      if (performance.now() - at > 20 && process.env.OTTER_SLICE_DEBUG) console.log(`  withdraw step ${(performance.now() - at).toFixed(1)} ms after ${index.lastSql()?.replace(/\s+/g, ' ').slice(0, 120)}`)
      removeLongest = Math.max(removeLongest, performance.now() - at)
      if (step.done) break
    }
    console.log(`  worst same-text (attempt ${attempt}): ${biggest.n} rows in ${biggest.paper_id}, longest publish step ${longest.toFixed(1)} ms, withdraw ${removeLongest.toFixed(1)} ms`)
    worst = Math.min(worst, Math.max(longest, removeLongest))
  }
  index.db.exec('PRAGMA wal_autocheckpoint = 1000')
  compareWithFull('worst-case twin')
  assert(worst < limitMs, `the worst step of a same-text publish/withdraw stays under ${limitMs} ms (best of 3: ${worst.toFixed(1)} ms)`)
  ok(`slices: same-text copy of the biggest paper (${biggest.n} rows) publishes and withdraws in steps of at most ${worst.toFixed(1)} ms (limit ${limitMs})`)
}
console.log(`  fast list reads compared: ${readsCompared}`)

index.close()
rmSync(tmp, { recursive: true, force: true })
console.log(`# todo 0\n# duration_ms ${Math.round(performance.now() - started)}`)
