#!/usr/bin/env node
// 词典增量重建（契约 §4.3）：词条改动只重建受影响的卷，结果和按新词条全量重建逐表逐行一致。
// 用仓库里的真实样卷（和 build-local 同一批），外加一份含 BUB-484 短语的合成卷。覆盖：新增短语词条、
// 改单词变体、删词条、短语和单词重叠；判义按锚点保留；同文去重代表行；没重建的卷里别的词条统计；
// 上线迁移不重建；缺键且版本对不上时按开关只告警；算法版本变了全量；听力输入版本只重建有原文的卷。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { localPaper } from './paper-dictionary/dict-update/source.mjs'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { OTTER_GRAMMAR_FILL_INPUT_VERSION, OTTER_MATCHER_VERSION, changedMatchKeys, createIndexMatcher, indexPaper, matchKeysFor, matcherVersionFor, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { createOtterWriter } from '../server/paper-dictionary/otterWriter.mjs'
import { REHOMED_BEFORE_RECORD } from '../server/paper-dictionary/senseMoves.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = mkdtempSync(path.join(os.tmpdir(), 'otter-incremental-'))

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

// ---- papers: the real sample papers, half staff and half public, plus one paper with the BUB-484 phrases ----
const papers = new Map()
for (const root of ['app/public/paper-assets', 'test-fixtures/paper-assets', 'test-fixtures/retired-paper-assets']) {
  for (const dir of assetDirs(path.join(rootDir, root))) {
    let paper
    try { paper = localPaper(dir) } catch { continue }
    if (papers.has(paper.paperId)) continue
    const answers = readOptional(path.join(dir, 'answer-key.json'))?.answers ?? {}
    for (const group of paper.groups) for (const question of group.questions) question.answer = answers[question.questionId]?.answer ?? null
    const meta = readOptional(path.join(dir, 'import-meta.json'))?.paper
    papers.set(paper.paperId, { ...paper, tier: paper.type === 'real' ? 'gaokao' : 'mock', year: meta?.year ?? null,
      listeningAnalysis: readOptional(path.join(dir, 'analyses/listening-analysis-v1.json')) })
  }
}
assert(papers.size >= 8, `real sample papers: ${papers.size}`)
{
  const base = structuredClone(papers.values().next().value)
  const group = base.groups.find(item => item.passage?.paragraphs?.length)
  group.passage.paragraphs.push({ paragraphId: `${group.passage.paragraphs[0].paragraphId}-bub484`,
    text: 'At the boarding school she felt like a laughingstock, a sinking feeling; the cutting-edge lab was a proving ground and a sounding board.' },
    { paragraphId: `${group.passage.paragraphs[0].paragraphId}-inflect`, text: 'He shook his head, and the poster caught her eye.' })
  // The sample papers have no listening analysis: this one carries a transcript, so a listening input change has
  // papers to rebuild and papers to leave.
  const questionId = base.groups.flatMap(item => item.questions ?? [])[0].questionId
  base.listeningAnalysis = { materials: { 'segment-1': { questionIds: [questionId],
    sentences: [{ id: 's1', en: 'W: Is it a boarding school? M: Yes, and I felt like a laughing stock there.' }] } } }
  papers.set('paper-mock-incremental-phrases', { ...base, paperId: 'paper-mock-incremental-phrases', tier: 'mock', title: 'incremental phrases' })
}
{
  // A stray whose lemma comes from a listed entry, in a paper without that entry's own forms.
  const base = structuredClone(papers.values().next().value)
  const group = base.groups.find(item => item.passage?.paragraphs?.length)
  group.passage.paragraphs = [{ paragraphId: `${group.passage.paragraphs[0].paragraphId}-lemma`,
    text: 'The coach opined that rain helps, and every guest opined on the garden by noon.' }]
  papers.set('paper-mock-incremental-lemma', { ...base, groups: [group], paperId: 'paper-mock-incremental-lemma', tier: 'mock', title: 'lemma',
    listeningAnalysis: null })
}
{
  // orchestra only as a possessive (orchestra's, orchestras'): the matcher files those under orchestra, so an edit of
  // that entry must reach this paper too.
  const base = structuredClone(papers.values().next().value)
  const group = base.groups.find(item => item.passage?.paragraphs?.length)
  group.passage.paragraphs = [{ paragraphId: `${group.passage.paragraphs[0].paragraphId}-possessive`,
    text: 'We loved the orchestra’s sound, and both orchestras\' players came back.' }]
  papers.set('paper-mock-incremental-possessive', { ...base, groups: [group], paperId: 'paper-mock-incremental-possessive', tier: 'mock',
    title: 'possessive', listeningAnalysis: null })
}
{
  // A continuation-writing group as imports store it: the given opening lines are passage paragraphs.
  const base = structuredClone(papers.values().next().value)
  const group = structuredClone(base.groups.find(item => item.passage?.paragraphs?.length))
  group.groupId = 'group-mock-incremental-writing-continuation'
  group.groupType = 'writing-continuation'
  group.questions = []
  group.passage.paragraphs = [
    { paragraphId: 'p-writing-1', text: 'Paragraph 1: Noah looked at the school board and smiled.' },
    { paragraphId: 'p-writing-2', text: 'Paragraph 2： The next morning, his brother read the last paragraph aloud.' },
    { paragraphId: 'p-writing-3', text: 'Paragraph 3 It was late, and nobody said a word.' }]
  papers.set('paper-mock-incremental-writing', { ...base, groups: [group], paperId: 'paper-mock-incremental-writing', tier: 'mock',
    title: 'writing', listeningAnalysis: null })
}
const bankFile = path.join(tmp, 'bank.sqlite')
{
  const bank = new DatabaseSync(bankFile)
  bank.exec('CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, publication_digest TEXT, visibility TEXT, is_current INTEGER)')
  let n = 0
  for (const paperId of papers.keys()) {
    bank.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, ?, ?, 1)').run(paperId, 'v1', `sha256:${paperId}`, n++ % 2 ? 'public' : 'staff')
  }
  bank.close()
}
const openBank = () => new DatabaseSync(bankFile, { readOnly: true })
const loadPaper = async (_context, ref) => {
  const paper = papers.get(ref.paper_id)
  return paper && { ...structuredClone(paper), versionName: ref.version_name, publicationDigest: ref.publication_digest, visibility: ref.visibility }
}

// ---- building ----
const entries = readMatchEntries(rootDir)
const edited = edit => {
  const copy = new Map([...entries].map(([id, entry]) => [id, structuredClone(entry)]))
  // The list carries more than its entries (sharedForms, pointedForms, …): a copy without one of them reads as a change of
  // its own and rebuilds nearly every paper in every case.
  Object.assign(copy, structuredClone({ ...entries }))
  edit(copy)
  return copy
}
let fileNo = 0
const newFile = () => path.join(tmp, `otter-${++fileNo}.sqlite`)
function enable(file, annotations = []) {
  const made = openOtterIndex({ filePath: file })
  made.setMeta('index_enabled', '1')
  made.close()
  if (!annotations.length) return
  const db = new DatabaseSync(file)
  const insert = db.prepare(`INSERT INTO sense_annotation (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, surface,
    block_hash, sense_id, source, rule_version, annotated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'editor', NULL, '2026-12-01T00:00:00.000Z')`)
  for (const a of annotations) insert.run(a.paper_id, a.group_id, a.locator, a.sentence, a.start_cp, a.end_cp, a.entry_id, a.surface, a.block_hash, a.sense_id)
  db.close()
}
async function reconcile(file, withEntries, env = {}, load = loadPaper) {
  const lines = []
  const conditions = []
  const logger = { info: line => lines.push(line), warn: line => lines.push(line) }
  const writer = createOtterWriter({ rootDir: tmp, openDatabase: openBank, paperAssetsDir: tmp, logger, pauseMs: 0, sliceRestMaxMs: 0, entries: withEntries,
    env: { QUESTION_BANK_OTTER_INDEX_PATH: file, ...env }, loadPaper: load, onCondition: (key, value) => conditions.push([key, value]) })
  const results = [await writer.reconcile()]
  results.push(await writer.reconcile())
  await writer.stop()
  return { lines, conditions, indexed: results.reduce((sum, result) => sum + (result.indexed ?? 0), 0) }
}
async function fullBuild(withEntries, annotations) {
  const file = newFile()
  enable(file, annotations)
  const run = await reconcile(file, withEntries)
  assert.equal(run.indexed, papers.size, `a fresh file builds every paper: ${run.lines.join(' | ')}`)
  return file
}
const copyOf = file => {
  const copy = newFile()
  const source = new DatabaseSync(file)
  source.exec(`VACUUM INTO '${copy}'`)
  source.close()
  return copy
}
const read = (file, sql, ...args) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try { return JSON.parse(JSON.stringify(db.prepare(sql).all(...args))) } finally { db.close() }
}
const indexedAt = file => new Map(read(file, 'SELECT paper_id, indexed_at FROM paper_index').map(row => [row.paper_id, row.indexed_at]))
// Every table the index serves from, row by row (no rowids, no write times).
const sortedJson = text => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(text)).sort(([a], [b]) => a.localeCompare(b))))
function snapshot(file) {
  const table = (name, order, columns = '*') => read(file, `SELECT ${columns} FROM ${name} ORDER BY ${order}`)
  const places = new Map(read(file, 'SELECT id, block_key, sentence, start_cp, end_cp, entry_id FROM occurrence')
    .map(({ id, ...place }) => [id, Object.values(place).join('|')]))
  return {
    paper_index: table('paper_index', 'paper_id', `paper_id, version_name, publication_digest, visibility, tier, year, title, short_title,
      matcher_version, status, error, occurrence_count, pending_count, pending_content_count`),
    block: table('block', 'paper_id, block_key'),
    occurrence: table('occurrence', 'paper_id, block_key, sentence, start_cp, end_cp, entry_id, sense_id', `paper_id, block_key, group_id,
      group_type, ordinal, sentence, sentence_start, start_cp, end_cp, surface, entry_id, sense_id, sense_source, role, ambiguous,
      candidate_group, parts_json, rep_public, rep_all`),
    stray_word: table('stray_word', 'paper_id, block_key, sentence, start_cp, fold'),
    entry: table('entry', 'entry_id'),
    // Key order inside the JSON counts is not part of the data (the stats audit compares them sorted too).
    entry_stat: table('entry_stat', 'entry_id, audience').map(row => ({ ...row, by_year_json: sortedJson(row.by_year_json),
      by_group_type_json: sortedJson(row.by_group_type_json) })),
    sense_stat: table('sense_stat', 'sense_id, audience'),
    sense_annotation: table('sense_annotation', 'paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id'),
    entry_match_key: table('entry_match_key', 'entry_id'),
    stat_dirty: table('stat_dirty', 'entry_id'),
    entry_facet: table('entry_facet', '1, 2, 3, 4, 5, 6, 7, 8'),
    // Row ids differ between files: the first rows of a group are compared by place.
    entry_group: table('entry_group', 'entry_id, audience, paper_id, group_id')
      .map(row => ({ ...row, first_id: places.get(row.first_id) ?? null, first_any_id: places.get(row.first_any_id) ?? null })),
  }
}
function assertSameIndex(actual, expected, what) {
  const a = snapshot(actual)
  const b = snapshot(expected)
  for (const name of Object.keys(b)) {
    if (JSON.stringify(a[name]) === JSON.stringify(b[name])) continue
    const index = a[name].findIndex((row, at) => JSON.stringify(row) !== JSON.stringify(b[name][at]))
    assert.fail(`${what}: table ${name} differs (${a[name].length} vs ${b[name].length} rows), first at ${index}:\n`
      + `  incremental ${JSON.stringify(a[name][index])}\n  full        ${JSON.stringify(b[name][index])}`)
  }
}
const listTables = file => ({
  entry_group: read(file, 'SELECT * FROM entry_group ORDER BY entry_id, audience, paper_id, group_id'),
  entry_facet: read(file, 'SELECT * FROM entry_facet ORDER BY 1, 2, 3, 4, 5, 6, 7, 8'),
  version: read(file, "SELECT value FROM meta WHERE key = 'list_tables_version'")[0]?.value,
})
const rebuiltLine = lines => lines.find(line => /changed the matcher: rebuilding/.test(line))

try {
  // Judged senses on rows of the words the cases touch (and a spread of others), the same in every file.
  const probe = await fullBuild(entries, [])
  const annotations = read(probe, `SELECT o.paper_id, b.group_id, b.locator, o.sentence, o.start_cp, o.end_cp, o.entry_id, o.surface,
      b.block_hash, o.entry_id || '#t1' AS sense_id
    FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.ambiguous = 0 AND (o.id % 37 = 0 OR o.entry_id IN ('w:school', 'w:board', 'w:feeling', 'w:edge', 'w:stock'))`)
  assert(annotations.length > 50, `annotations: ${annotations.length}`)
  const base = await fullBuild(entries, annotations)
  const total = papers.size

  // Nothing changed: nothing rebuilt.
  {
    assert.deepEqual(changedMatchKeys(matchKeysFor(edited(() => {})), matchKeysFor(entries)).changed, [], 'an unedited copy of the list is the same list')
    const file = copyOf(base)
    const run = await reconcile(file, entries)
    assert.equal(run.indexed, 0, run.lines.join(' | '))
    assert(!rebuiltLine(run.lines))
  }

  // Every paper marked for a rebuild (new matching rules): only the rows that differ are written, one paper at a time,
  // the file equals a clean build, and the next daily audit is told to check the whole library (BUB-788).
  {
    const file = copyOf(base)
    const damaged = read(file, 'SELECT MIN(id) AS id FROM occurrence GROUP BY paper_id ORDER BY paper_id LIMIT 3').map(row => row.id)
    {
      const db = new DatabaseSync(file)
      for (const id of damaged) db.prepare("UPDATE occurrence SET surface = 'old' WHERE id = ?").run(id)
      db.exec("UPDATE paper_index SET matcher_version = 'stale'")
      db.prepare("INSERT INTO meta (key, value) VALUES ('stat_audit_full_at', '2026-12-29T12:00:00.000Z') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run()
      db.close()
    }
    const ids = read(file, 'SELECT id FROM occurrence ORDER BY id')
    const run = await reconcile(file, entries)
    assert(total > 20 && run.indexed === total, `every paper is rebuilt: ${run.indexed} of ${total}`)
    const changed = run.lines.filter(text => /rows in, \d+ updated/.test(text))
    assert.equal(changed.length, total, 'every paper is compared row by row')
    assert.equal(changed.filter(text => / 0 rows in, 1 updated, 0 out/.test(text)).length, damaged.length, changed.join(' | '))
    assert.equal(changed.filter(text => / 0 rows in, 0 updated, 0 out/.test(text)).length, total - damaged.length)
    assert.deepEqual(read(file, 'SELECT id FROM occurrence ORDER BY id'), ids, 'the rows stay where they are')
    assert.equal(read(file, "SELECT value FROM meta WHERE key = 'stat_audit_full_at'")[0].value, '', 'the next audit is a whole one')
    assertSameIndex(file, base, 'a rebuild of every paper')
    assert.deepEqual(listTables(file), listTables(base), 'a rebuild of every paper: list tables')
    console.log(`ok full rebuild: ${total} papers compared, only the ${damaged.length} rows that differed are written, the file equals a clean build`)

    // Stopped half way (a deploy) with fewer papers left than make a large run: the audit is still a whole one.
    const mark = sql => { const db = new DatabaseSync(file); try { db.exec(sql) } finally { db.close() } }
    mark("UPDATE paper_index SET matcher_version = 'stale'; UPDATE meta SET value = '2026-12-29T12:00:00.000Z' WHERE key = 'stat_audit_full_at'")
    let loads = 0
    await reconcile(file, entries, {}, (...args) => {
      if (++loads > total - 10) throw Object.assign(new Error('stopping'), { code: 'OTTER_WRITER_STOPPING' })
      return loadPaper(...args)
    })
    assert.equal(read(file, "SELECT COUNT(*) AS n FROM paper_index WHERE matcher_version = 'stale'")[0].n, 10, 'ten papers are left')
    assert.equal((await reconcile(file, entries)).indexed, 10, 'the next run does the rest')
    assert.equal(read(file, "SELECT value FROM meta WHERE key = 'stat_audit_full_at'")[0].value, '', 'a restart keeps the whole audit due')
    assertSameIndex(file, base, 'a rebuild stopped half way')

    // New counting rules: every count is made again anyway, so the papers are written whole.
    mark("UPDATE paper_index SET matcher_version = 'stale'; UPDATE entry_stat SET gaokao = gaokao + 5; UPDATE meta SET value = 'old' WHERE key = 'stats_version'")
    const whole = await reconcile(file, entries)
    assert.equal(whole.indexed, total)
    assert(!whole.lines.some(text => /rows in, \d+ updated/.test(text)), 'written whole')
    assertSameIndex(file, base, 'a rebuild under new counting rules')
    console.log('ok full rebuild: stopped half way it goes on and keeps the whole audit due; new counting rules write the papers whole')
  }

  // Continuation-writing headings 「Paragraph 1: …」 are not indexed (planning 12-10). A file built before the rule
  // holds them: one reconcile drops them in place, and the file then equals a clean build.
  {
    const headingSql = `FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE o.group_type = 'writing' AND lower(substr(b.text, o.sentence_start + 1, 12)) GLOB 'paragraph [0-9]*'`
    const sentences = read(base, `SELECT DISTINCT o.paper_id, o.block_key, o.sentence ${headingSql}`)
    assert(sentences.length >= 3, `the sample papers have continuation headings: ${sentences.length}`)
    assert.equal(read(base, `SELECT COUNT(*) AS n ${headingSql} AND o.start_cp = 0 AND lower(o.surface) = 'paragraph'`)[0].n, 0,
      'a clean build indexes no heading')
    assert.equal(read(base, `SELECT COUNT(*) AS n FROM occurrence WHERE paper_id = 'paper-mock-incremental-writing'
      AND entry_id = 'w:paragraph'`)[0].n, 1, 'the word inside a sentence still counts')
    const file = copyOf(base)
    {
      const db = new DatabaseSync(file)
      // The rows as the indexer wrote them before the rule: w:paragraph on the heading's first word.
      const added = db.prepare(`INSERT INTO occurrence (paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start,
          start_cp, end_cp, surface, entry_id, role, ambiguous, rep_public, rep_all)
        SELECT paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start, 0, 9, 'Paragraph', 'w:paragraph', role, 0, 1, 1
        FROM occurrence WHERE id IN (SELECT MIN(o.id) ${headingSql} GROUP BY o.paper_id, o.block_key, o.sentence)`).run().changes
      assert.equal(added, sentences.length)
      db.prepare("DELETE FROM meta WHERE key = 'writing_prompt_rule'").run()
      db.close()
    }
    const run = await reconcile(file, entries)
    const line = run.lines.find(text => /writing prompts/.test(text))
    assert(line?.includes(`${sentences.length} rows of 1 entries dropped`), run.lines.join(' | '))
    assert.equal(run.indexed, 0, 'no paper is rebuilt for it')
    assertSameIndex(file, base, 'writing headings dropped in place')
    assert.deepEqual(listTables(file), listTables(base), 'writing headings dropped in place: list tables')
    const again = await reconcile(file, entries)
    assert(!again.lines.some(text => /writing prompts/.test(text)), 'the rule runs once')
    console.log(`ok writing headings: ${sentences.length} 「Paragraph N:」 rows dropped in place, the file equals a clean build`)
  }

  // A file whose list tables were filled under the previous version (list-tables-1: no stem_hits, cursor left at the
  // last entry) is filled again on the next reconcile and then equals a clean build.
  {
    const file = copyOf(base)
    {
      const db = new DatabaseSync(file)
      db.exec("UPDATE entry_group SET stem_hits = 0; UPDATE meta SET value = 'list-tables-1' WHERE key = 'list_tables_version'")
      db.prepare("INSERT INTO meta (key, value) VALUES ('list_tables_cursor', (SELECT MAX(entry_id) FROM occurrence)) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run()
      db.close()
    }
    assert(read(base, 'SELECT COUNT(*) AS n FROM entry_group WHERE stem_hits > 0')[0].n > 0, 'the sample papers have stems')
    await reconcile(file, entries)
    assert.deepEqual(listTables(file), listTables(base), 'an older list tables version is refilled whole')
    console.log('ok list tables version: a backfill done under the old version is redone from the first entry')
  }

  // 实词待判（规划 12-16）：writer 读判义虚词名单，给每卷记去掉名单词条的待判数；名单读坏就整列 NULL，不当空名单。
  {
    const file = copyOf(base)
    const listFile = path.join(tmp, 'scripts', 'paper-dictionary', 'sense-judge', 'agent-skip-entries.json')
    mkdirSync(path.dirname(listFile), { recursive: true })
    try {
      assert.equal(read(file, 'SELECT COUNT(*) AS n FROM paper_index WHERE pending_content_count IS NOT NULL')[0].n, 0, 'no list: null')
      {
        // The base build ran without the list: it alerted then (meta sense_skip_error = missing) and stays quiet now.
        const db = new DatabaseSync(file)
        assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'sense_skip_error'").get()?.value, 'missing')
        db.prepare("DELETE FROM meta WHERE key = 'sense_skip_error'").run()
        db.close()
      }
      const missing = await reconcile(file, entries)
      assert.equal(missing.lines.filter(text => /ALERT .*agent-skip-entries\.json missing/.test(text)).length, 1, 'a missing list alerts once')
      assert.equal((await reconcile(file, entries)).lines.filter(text => /ALERT/.test(text)).length, 0, 'and not again')
      writeFileSync(listFile, readFileSync(path.join(rootDir, 'scripts', 'paper-dictionary', 'sense-judge', 'agent-skip-entries.json')))
      const run = await reconcile(file, entries)
      assert(run.lines.some(text => /content pending counts \(agent-skip-.*\) filled for \d+ papers/.test(text)), run.lines.join(' | '))
      assert.equal(run.indexed, 0, 'no paper is rebuilt for the list')
      const skip = new Set(JSON.parse(readFileSync(listFile, 'utf8')).groups.flatMap(group => group.entryIds))
      // 已判短语的固定词不算待判（规划 12-17）：固定词段取 parts_json，没有就是整个范围。
      const judgedParts = read(file, `SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.parts_json FROM occurrence o
          JOIN entry e ON e.entry_id = o.entry_id WHERE e.kind = 'phrase' AND o.sense_id IS NOT NULL`)
        .flatMap(row => (row.parts_json ? JSON.parse(row.parts_json) : [[row.start_cp, row.end_cp]])
          .map(([from, to]) => ({ key: `${row.paper_id}|${row.block_key}|${row.sentence}`, from, to })))
      const fixedWord = row => judgedParts.some(part => part.key === `${row.paper_id}|${row.block_key}|${row.sentence}`
        && row.start_cp >= part.from && row.end_cp <= part.to)
      const expected = read(file, `SELECT o.paper_id, o.entry_id, o.block_key, o.sentence, o.start_cp, o.end_cp, e.kind FROM occurrence o
          LEFT JOIN entry e ON e.entry_id = o.entry_id WHERE o.sense_id IS NULL`)
        .reduce((map, row) => map.set(row.paper_id, (map.get(row.paper_id) ?? 0)
          + (skip.has(row.entry_id) || (row.kind !== 'phrase' && fixedWord(row)) ? 0 : 1)), new Map())
      const leftOut = read(file, `SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, e.kind FROM occurrence o
          LEFT JOIN entry e ON e.entry_id = o.entry_id WHERE o.sense_id IS NULL`).filter(row => row.kind !== 'phrase' && fixedWord(row)).length
      const got = read(file, "SELECT paper_id, pending_count, pending_content_count FROM paper_index WHERE status = 'indexed'")
      for (const row of got) assert.equal(row.pending_content_count, expected.get(row.paper_id) ?? 0, row.paper_id)
      assert(got.some(row => row.pending_content_count < row.pending_count), 'function words leave the count')
      assert(leftOut > 0, 'the sample has fixed words of judged phrases, left out of the counts')
      writeFileSync(listFile, '{"version": "agent-skip-9", "groups": [')
      const broken = await reconcile(file, entries)
      assert.equal(broken.lines.filter(text => /ALERT .*agent-skip-entries\.json unreadable/.test(text)).length, 1, 'one alert for a broken list')
      assert.equal(read(file, 'SELECT COUNT(*) AS n FROM paper_index WHERE pending_content_count IS NOT NULL')[0].n, 0, 'a broken list: null, not the total')
      console.log(`ok content pending: ${got.length} papers counted without ${skip.size} function words; a broken list leaves them null`)
    } finally { rmSync(path.join(tmp, 'scripts'), { recursive: true, force: true }) }
  }

  // Each case: build with the old entries, reconcile with the new ones, compare with a clean build of the new.
  async function verifyCase(name, before, after, { expectRebuilt, only = false }) {
    const file = before === entries ? copyOf(base) : await fullBuild(before, annotations)
    const reference = after === entries ? base : await fullBuild(after, annotations)
    const builtAt = indexedAt(file)
    const senses = read(file, 'SELECT * FROM sense_annotation ORDER BY paper_id, group_id, locator, sentence, start_cp, entry_id')
    await new Promise(resolve => setTimeout(resolve, 5))
    const run = await reconcile(file, after)
    const line = rebuiltLine(run.lines)
    const rebuilt = [...indexedAt(file)].filter(([paperId, at]) => builtAt.get(paperId) !== at).map(([paperId]) => paperId)
    assert(line, `${name}: ${run.lines.join(' | ')}`)
    assert.equal(run.indexed, rebuilt.length, `${name}: ${line}`)
    assert(rebuilt.length > 0 && rebuilt.length < total, `${name}: rebuilt ${rebuilt.length} of ${total}`)
    for (const paperId of expectRebuilt) assert(rebuilt.includes(paperId), `${name}: ${paperId} rebuilt`)
    if (only) assert.deepEqual(rebuilt, expectRebuilt, `${name}: no other paper is rebuilt`)
    assert.deepEqual(read(file, 'SELECT * FROM sense_annotation ORDER BY paper_id, group_id, locator, sentence, start_cp, entry_id'), senses,
      `${name}: judged senses kept`)
    assertSameIndex(file, reference, name)
    console.log(`ok incremental ${name}: rebuilt ${rebuilt.length} of ${total} papers, every table equals a full rebuild`)
    return { file, rebuilt }
  }

  // 1. New phrase entries (BUB-484's nine, with laughingstock(s) and cutting-edge among their forms).
  const bub484 = ['w:boarding-pass', 'w:boarding-school', 'w:cutting-edge', 'w:drawing-room', 'w:laughing-stock', 'w:proving-ground',
    'w:sinking-feeling', 'w:sounding-board', 'w:warring-states']
  for (const id of bub484) assert(entries.has(id), id)
  const withoutPhrases = edited(map => { for (const id of bub484) map.delete(id) })
  await verifyCase('new phrase entries (BUB-484)', withoutPhrases, entries, { expectRebuilt: ['paper-mock-incremental-phrases'] })

  // Words of the real papers, for the cases below.
  const counts = read(base, `SELECT entry_id, COUNT(DISTINCT paper_id) AS papers FROM occurrence WHERE ambiguous = 0 AND entry_id NOT IN
    (SELECT entry_id FROM entry WHERE kind = 'phrase') GROUP BY entry_id HAVING papers BETWEEN 2 AND ${Math.floor(total / 3)} ORDER BY papers DESC, entry_id`)
  const papersOf = id => read(base, 'SELECT DISTINCT paper_id FROM occurrence WHERE entry_id = ?', id).map(row => row.paper_id)

  // 2. A word's variants: one entry gains a form that is a stray word in a few papers, another loses a form it matched.
  const stray = read(base, `SELECT fold, COUNT(DISTINCT paper_id) AS papers, MIN(paper_id) AS paper_id FROM stray_word
    WHERE fold GLOB '[a-z][a-z][a-z][a-z]*' GROUP BY fold HAVING papers BETWEEN 1 AND 3 ORDER BY papers DESC, fold LIMIT 1`)[0]
  const gainer = counts[0].entry_id
  const loser = read(base, `SELECT o.entry_id, lower(o.surface) AS surface, MIN(o.paper_id) AS paper_id FROM occurrence o JOIN entry e
    ON e.entry_id = o.entry_id WHERE e.kind <> 'phrase' AND o.ambiguous = 0 AND lower(o.surface) <> lower(e.headword)
    AND o.entry_id <> ? GROUP BY o.entry_id, lower(o.surface) HAVING COUNT(DISTINCT o.paper_id) BETWEEN 1 AND 3
    ORDER BY COUNT(DISTINCT o.paper_id) DESC, COUNT(*) DESC, 1, 2 LIMIT 1`, gainer)[0]
  const variants = edited(map => {
    map.get(gainer).variants.push(stray.fold)
    const entry = map.get(loser.entry_id)
    entry.variants = entry.variants.filter(form => form.toLowerCase() !== loser.surface)
    entry.forms = entry.forms.filter(({ form }) => form.toLowerCase() !== loser.surface)
  })
  assert.notEqual(matcherVersionFor(variants), matcherVersionFor(entries))
  await verifyCase(`variants (${gainer} + ${stray.fold}, ${loser.entry_id} - ${loser.surface})`, entries, variants,
    { expectRebuilt: [stray.paper_id, loser.paper_id] })

  // 3. A deleted entry.
  const gone = counts.find(row => row.entry_id !== gainer && row.entry_id !== loser.entry_id).entry_id
  const deleted = edited(map => map.delete(gone))
  await verifyCase(`deleted entry ${gone}`, entries, deleted, { expectRebuilt: papersOf(gone) })

  // 3b. An entry a paper has only as a possessive: deleting it, and putting it back, both rebuild that paper.
  assert.deepEqual(read(base, "SELECT surface FROM occurrence WHERE paper_id = 'paper-mock-incremental-possessive' AND entry_id = 'w:orchestra' ORDER BY start_cp")
    .map(row => row.surface), ['orchestra', 'orchestras'])
  const noOrchestra = edited(map => map.delete('w:orchestra'))
  await verifyCase('deleted entry w:orchestra (possessive only)', entries, noOrchestra, { expectRebuilt: ['paper-mock-incremental-possessive'], only: true })
  await verifyCase('new entry w:orchestra (possessive only)', noOrchestra, entries, { expectRebuilt: ['paper-mock-incremental-possessive'], only: true })

  // 4. A phrase over two indexed words that already match on their own (the words' inPhrase and counts change in
  // the papers that have it; their stats elsewhere must still equal a full rebuild).
  const pair = read(base, `SELECT a.entry_id AS first, b.entry_id AS second, lower(a.surface) AS w1, lower(b.surface) AS w2,
      COUNT(DISTINCT a.paper_id) AS papers, MIN(a.paper_id) AS paper_id
    FROM occurrence a JOIN occurrence b ON b.paper_id = a.paper_id AND b.block_key = a.block_key AND b.sentence = a.sentence
      AND b.start_cp = a.end_cp + 1 AND b.ambiguous = 0
    JOIN entry ea ON ea.entry_id = a.entry_id AND ea.kind <> 'phrase' JOIN entry eb ON eb.entry_id = b.entry_id AND eb.kind <> 'phrase'
    WHERE a.ambiguous = 0 AND length(a.surface) > 3 AND length(b.surface) > 3
    GROUP BY 3, 4 HAVING papers BETWEEN 1 AND 3 ORDER BY papers DESC, 3, 4 LIMIT 1`)[0]
  assert(pair, 'a pair of adjacent words')
  const overlap = edited(map => map.set('w:incremental-overlap', { entryId: 'w:incremental-overlap', kind: 'phrase',
    headword: `${pair.w1} ${pair.w2}`, variants: [], lists: [], yiwuLists: [], textbookLists: [], pattern: null, version: 1, forms: [] }))
  const { file: overlapFile, rebuilt: overlapRebuilt } = await verifyCase(`phrase over two words (${pair.w1} ${pair.w2})`, entries, overlap,
    { expectRebuilt: [pair.paper_id] })
  assert(read(overlapFile, "SELECT 1 FROM occurrence WHERE entry_id = 'w:incremental-overlap'").length > 0, 'the new phrase matched')
  // Stats of the two words changed (they appear in papers that were not rebuilt too, and still equal the full build).
  const statsBefore = read(base, 'SELECT * FROM entry_stat WHERE entry_id IN (?, ?) ORDER BY 1, 2', pair.first, pair.second)
  const statsAfter = read(overlapFile, 'SELECT * FROM entry_stat WHERE entry_id IN (?, ?) ORDER BY 1, 2', pair.first, pair.second)
  assert(statsAfter.length === statsBefore.length, 'the words keep their stat rows')
  assert(overlapRebuilt.length < total)

  // 5. An entry leaves the syllabus lists: its own forms' papers are rebuilt, and the lemmas of strays elsewhere
  // (opined → opinion while it was listed) follow in every paper.
  {
    const listed = 'w:opinion'
    assert(entries.get(listed)?.lists?.some(list => list === '3000' || list === '3100'), listed)
    const unlisted = edited(map => {
      const entry = map.get(listed)
      entry.lists = entry.lists.filter(list => list !== '3000' && list !== '3100')
      entry.textbookLists = []
      entry.yiwuLists = []
    })
    const file = copyOf(base)
    const reference = await fullBuild(unlisted, annotations)
    const lemmaOf = target => read(target, "SELECT DISTINCT lemma FROM stray_word WHERE paper_id = 'paper-mock-incremental-lemma' AND fold = 'opined'")
    assert.deepEqual(lemmaOf(file), [{ lemma: 'opinion' }], 'while listed, the stray takes the listed entry as its lemma')
    const run = await reconcile(file, unlisted)
    assert(!indexedAt(file).has('paper-mock-incremental-lemma') || lemmaOf(reference)[0].lemma !== 'opinion', 'the reference lemma moved')
    assertSameIndex(file, reference, `${listed} leaves the lists`)
    console.log(`ok incremental lists change (${listed}): every table, stray lemmas included, equals a full rebuild`)
  }

  // 6. A verb's inflected forms reach the phrases that start with it (shake {one's} head also matches "shook his head"):
  // the phrase fingerprints carry the expansion, so a form change rebuilds only the papers with the new forms.
  {
    const uninflected = edited(map => {
      for (const [id, form] of [['w:shake', 'shook'], ['w:catch', 'caught']]) map.get(id).forms = map.get(id).forms.filter(item => item.form !== form)
    })
    const [beforeKeys, afterKeys] = [matchKeysFor(uninflected), matchKeysFor(entries)]
    for (const id of ['w:shake-ones-head', 'w:catch-ones-eye']) assert.notEqual(beforeKeys.get(id).fp, afterKeys.get(id).fp, `${id} fingerprint`)
    assert.equal(beforeKeys.get('w:boarding-school').fp, afterKeys.get('w:boarding-school').fp, 'a phrase without a verb keeps its fingerprint')
    const { file } = await verifyCase('inflected first words (shook, caught)', uninflected, entries,
      { expectRebuilt: ['paper-mock-incremental-phrases'] })
    assert.deepEqual(read(file, `SELECT entry_id, surface FROM occurrence WHERE paper_id = 'paper-mock-incremental-phrases'
      AND entry_id IN ('w:shake-ones-head', 'w:catch-ones-eye') ORDER BY 1`),
      [{ entry_id: 'w:catch-ones-eye', surface: 'caught her eye' }, { entry_id: 'w:shake-ones-head', surface: 'shook his head' }])
  }

  // 7. Twin phrases merged (sense-moves.json): the merged phrase's judged senses move to the kept one at the same
  // place before the rebuild, source kept, old rows gone, so its new rows come back judged; only keys new to the file run.
  {
    const twin = 'w:a-boarding-school'
    const twins = edited(map => map.set(twin, { ...structuredClone(map.get('w:boarding-school')), entryId: twin }))
    const probe = await fullBuild(twins, [])
    const judged = read(probe, `SELECT o.paper_id, b.group_id, b.locator, o.sentence, o.start_cp, o.end_cp, o.entry_id, o.surface,
        b.block_hash, o.entry_id || '#s1' AS sense_id
      FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.entry_id = ?`, twin)
    assert(judged.length > 0, 'the twin takes the shared place before the merge')
    // One place already judged on the kept phrase keeps its own sense; a null mapping moves nothing.
    const [first] = judged
    const keptJudged = { ...first, entry_id: 'w:boarding-school', sense_id: 'w:boarding-school#s7' }
    const file = await fullBuild(twins, [...judged, keptJudged])
    const movesDir = path.join(tmp, 'server', 'paper-dictionary', 'otter-data')
    mkdirSync(movesDir, { recursive: true })
    writeFileSync(path.join(movesDir, 'sense-moves.json'), JSON.stringify({ moves: { 'w:boarding-school#s1': 'w:other#s1' }, rehome: { [`${twin}#s1`]: 'w:boarding-school#s1', 'w:boarding-school#s9': null } }))
    try {
      const run = await reconcile(file, entries)
      assert(run.lines.some(line => new RegExp(`sense-moves [0-9a-f]{16}: ${judged.length} annotations re-homed, rule version rehome-`).test(line)), run.lines.join(' | '))
      const kept = read(file, `SELECT paper_id, start_cp, end_cp, sense_id, sense_source FROM occurrence WHERE entry_id = 'w:boarding-school'
        AND paper_id IN (${judged.map(() => '?').join(', ')}) ORDER BY 1, 2`, ...judged.map(row => row.paper_id))
      assert.deepEqual(kept.map(row => JSON.stringify([row.paper_id, row.start_cp, row.end_cp, row.sense_id, row.sense_source])).sort(),
        judged.map(row => JSON.stringify([row.paper_id, row.start_cp, row.end_cp, row === first ? 'w:boarding-school#s7' : 'w:boarding-school#s1',
          'editor'])).sort(),
        'the kept phrase has the same places, judged')
      assert.equal(read(file, 'SELECT COUNT(*) AS n FROM occurrence WHERE entry_id = ?', twin)[0].n, 0)
      assert.equal(read(file, 'SELECT COUNT(*) AS n FROM sense_annotation WHERE entry_id = ?', twin)[0].n, 0, 'the old annotations are gone')
      const logged = read(file, "SELECT action, actor, rule_version, detail FROM sense_misfit_log WHERE action LIKE 'move%' ORDER BY id")
      assert.equal(logged.length, judged.length, 'one log row per annotation')
      assert(logged.every(row => row.action === 'move' && row.actor === 'auto:rehome' && /^rehome-[0-9a-f]{16}$/.test(row.rule_version)))
      assert.deepEqual(logged.map(row => JSON.parse(row.detail).outcome).sort(), judged.map(row => row === first ? 'targetKept' : 'moved').sort())
      assert.equal(read(file, "SELECT COUNT(*) AS n FROM sense_annotation WHERE entry_id = 'w:other'")[0].n, 0, 'the backfill moves table is not applied')
      const again = await reconcile(file, entries)
      assert(!run.lines.some(line => /ALERT writer slice/.test(line)), `re-homing yields between papers: ${run.lines.join(' | ')}`)
      assert(!again.lines.some(line => /sense-moves/.test(line)), 'the same moves file runs once')
      // A file from before the record of done keys (12-21: re-homing copied rows and left the old ones): the keys of
      // that time count as done and their rows stay as they are, also where the target's judgement was cleared since: the
      // old row must not write it back.
      {
        const db = new DatabaseSync(file)
        const put = db.prepare(`INSERT INTO sense_annotation (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, surface,
          block_hash, sense_id, source, rule_version, annotated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'legacy', NULL, '2026-12-01T00:00:00.000Z')`)
        // One old row keeps its copy on the kept entry, the other's copy is gone (cleared).
        const oldKey = 'w:look-to-do#s1'
        assert(REHOMED_BEFORE_RECORD.includes(oldKey))
        for (const a of judged) put.run(a.paper_id, a.group_id, a.locator, a.sentence, a.start_cp, a.end_cp, 'w:look-to-do', a.surface, a.block_hash, oldKey)
        put.run(first.paper_id, first.group_id, first.locator, first.sentence, first.start_cp, first.end_cp, 'w:look-to', first.surface, first.block_hash, 'w:look-to#s1')
        db.exec("DELETE FROM meta WHERE key = 'sense_moves_rehomed'")
        db.close()
        const table = () => read(file, 'SELECT * FROM sense_annotation ORDER BY paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id')
        const before = table()
        writeFileSync(path.join(movesDir, 'sense-moves.json'), JSON.stringify({ moves: { 'w:boarding-school#s1': null }, rehome: { [oldKey]: 'w:look-to#s1' } }))
        await reconcile(file, entries)
        assert.deepEqual(table(), before, 'historical rows of a done key are left alone')
        assert.deepEqual(JSON.parse(read(file, "SELECT value FROM meta WHERE key = 'sense_moves_rehomed'")[0].value), [...REHOMED_BEFORE_RECORD].sort())
      }
      writeFileSync(path.join(movesDir, 'sense-moves.json'), '{ broken')
      const broken = await reconcile(file, entries)
      assert(broken.lines.some(line => /ALERT sense-moves\.json unreadable/.test(line)), 'a broken file alerts and the reconcile goes on')
      console.log(`ok incremental sense-moves: ${judged.length} judged places of a merged twin come back judged on the kept phrase`)
    } finally {
      rmSync(path.join(movesDir, 'sense-moves.json'), { force: true })
    }
  }

  // Same text in two papers: a paper that copies a rebuilt paper's passage keeps its representative flags in step.
  {
    const copied = 'paper-mock-incremental-copy'
    papers.set(copied, { ...structuredClone(papers.get('paper-mock-incremental-phrases')), paperId: copied, title: 'copy' })
    const bank = new DatabaseSync(bankFile)
    bank.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, ?, ?, 1)').run(copied, 'v1', `sha256:${copied}`, 'public')
    bank.close()
    const before = await fullBuild(withoutPhrases, annotations)
    const reference = await fullBuild(entries, annotations)
    const run = await reconcile(before, entries)
    assert(rebuiltLine(run.lines), run.lines.join(' | '))
    assertSameIndex(before, reference, 'same text in two papers')
    const flags = read(before, `SELECT paper_id, rep_public, rep_all FROM occurrence WHERE entry_id = 'w:boarding-school' ORDER BY paper_id`)
    assert.equal(new Set(flags.map(row => row.paper_id)).size, 2, 'both copies have the phrase')
    assert.equal(flags.filter(row => row.rep_all === 1).length * 2, flags.length, 'one representative per place across the two copies')
    papers.delete(copied)
    const cleanup = new DatabaseSync(bankFile)
    cleanup.prepare('DELETE FROM canonical_paper_publications WHERE paper_id = ?').run(copied)
    cleanup.close()
    console.log('ok incremental same text in two papers: representatives and every table equal a full rebuild')
  }

  // The one-time switch: a file built before match keys, with exactly these entries, keeps every paper.
  async function legacyFile(withEntries) {
    const file = newFile()
    enable(file, annotations)
    const index = openOtterIndex({ filePath: file })
    const match = createIndexMatcher(withEntries)
    const version = matcherVersionFor(withEntries)
    index.syncEntries(withEntries)
    for (const ref of read(bankFile, 'SELECT * FROM canonical_paper_publications WHERE is_current = 1')) {
      indexPaper(index, await loadPaper(null, ref), { match, matcherVersion: version, recompute: false })
    }
    index.recomputeAllStats()
    index.setMeta('matcher_version', version)
    index.close()
    assert.equal(read(file, 'SELECT COUNT(*) AS n FROM entry_match_key')[0].n, 0)
    return file
  }
  {
    const file = await legacyFile(entries)
    const run = await reconcile(file, entries)
    assert.equal(run.indexed, 0, `migration rebuilds nothing: ${run.lines.join(' | ')}`)
    assert(run.lines.some(line => /match keys written for \d+ entries; \d+ papers kept, no rebuild/.test(line)), run.lines.join(' | '))
    assert.deepEqual(read(file, 'SELECT DISTINCT matcher_version FROM paper_index').map(row => row.matcher_version), [OTTER_MATCHER_VERSION])
    assertSameIndex(file, base, 'migrated file')
    console.log('ok incremental migration: a file built with the same entries gets its keys and keeps every paper')
  }
  // Without keys and built with other entries: a full rebuild, held while the switch is on.
  {
    const file = await legacyFile(withoutPhrases)
    const held = await reconcile(file, entries)
    assert.equal(held.indexed, 0, held.lines.join(' | '))
    assert(held.lines.some(line => /ALERT full rebuild held/.test(line)), held.lines.join(' | '))
    assert(held.conditions.some(([key, value]) => key === 'otter-full-rebuild' && /等待放行全量重建.*QUESTION_BANK_OTTER_HOLD_FULL_REBUILD=0/.test(value?.text)))
    // A fresh file, incremental changes and a listening input change are never held (the cases above ran with the default).
    assert.match(read(file, "SELECT value FROM meta WHERE key = 'full_rebuild_reason'")[0].value, /no match keys/)
    assert.equal(read(file, 'SELECT COUNT(*) AS n FROM entry_match_key')[0].n, 0, 'nothing written while held')
    const run = await reconcile(file, entries, { QUESTION_BANK_OTTER_HOLD_FULL_REBUILD: '0' })
    assert.equal(run.indexed, total, run.lines.join(' | '))
    assert(run.lines.some(line => /ALERT full rebuild of every paper: no match keys/.test(line)))
    assertSameIndex(file, base, 'full rebuild after the hold')
    console.log('ok incremental hold: a needed full rebuild only alerts by default, QUESTION_BANK_OTTER_HOLD_FULL_REBUILD=0 releases it')
  }
  // A new matching algorithm rebuilds every paper; a new listening input version only papers with transcripts.
  {
    const file = copyOf(base)
    const db = new DatabaseSync(file)
    db.prepare("UPDATE meta SET value = 'otter-match-2' WHERE key = 'match_algorithm'").run()
    db.close()
    const run = await reconcile(file, entries, { QUESTION_BANK_OTTER_HOLD_FULL_REBUILD: '0' })
    assert.equal(run.indexed, total, run.lines.join(' | '))
    assert(run.lines.some(line => line.includes(`ALERT full rebuild of every paper: matcher algorithm otter-match-2 -> ${OTTER_MATCHER_VERSION}`)))
    assertSameIndex(file, base, 'algorithm change')
  }
  {
    const file = copyOf(base)
    const transcripts = read(file, "SELECT DISTINCT paper_id FROM block WHERE block_kind = 'transcript' ORDER BY 1").map(row => row.paper_id)
    assert(transcripts.length > 0 && transcripts.length < total, `papers with transcripts: ${transcripts.length}`)
    const db = new DatabaseSync(file)
    db.prepare("UPDATE meta SET value = 'listening-input-0' WHERE key = 'listening_input_version'").run()
    db.close()
    const builtAt = indexedAt(file)
    await new Promise(resolve => setTimeout(resolve, 5))
    const run = await reconcile(file, entries)
    const rebuilt = [...indexedAt(file)].filter(([paperId, at]) => builtAt.get(paperId) !== at).map(([paperId]) => paperId).sort()
    assert.deepEqual(rebuilt, transcripts, run.lines.join(' | '))
    assertSameIndex(file, base, 'listening input change')
    console.log(`ok incremental versions: algorithm change rebuilds all ${total}, listening input change rebuilds the ${transcripts.length} with transcripts`)
  }
  // 语法填空含空句规则（GRAMMAR_FILL_GAP_RULE）变了，或库里还没有这项 meta（规则之前建的库）：只重建有语法填空题组的卷。
  for (const before of ['gap-tokens-0', null]) {
    const file = copyOf(base)
    const fills = read(file, "SELECT DISTINCT paper_id FROM block WHERE group_id LIKE '%grammar-fill%' ORDER BY 1").map(row => row.paper_id)
    assert(fills.length > 0, `papers with grammar fill: ${fills.length}`)
    assert.equal(read(file, "SELECT value FROM meta WHERE key = 'grammar_fill_input_version'")[0]?.value, OTTER_GRAMMAR_FILL_INPUT_VERSION)
    const db = new DatabaseSync(file)
    if (before) db.prepare("UPDATE meta SET value = ? WHERE key = 'grammar_fill_input_version'").run(before)
    else db.prepare("DELETE FROM meta WHERE key = 'grammar_fill_input_version'").run()
    db.close()
    const builtAt = indexedAt(file)
    await new Promise(resolve => setTimeout(resolve, 5))
    const run = await reconcile(file, entries)
    const rebuilt = [...indexedAt(file)].filter(([paperId, at]) => builtAt.get(paperId) !== at).map(([paperId]) => paperId).sort()
    assert.deepEqual(rebuilt, fills, run.lines.join(' | '))
    assert(!run.lines.some(line => /full rebuild/.test(line)), 'no full-rebuild alert, no HOLD')
    assert.equal(read(file, "SELECT value FROM meta WHERE key = 'grammar_fill_input_version'")[0]?.value, OTTER_GRAMMAR_FILL_INPUT_VERSION)
    assertSameIndex(file, base, `grammar-fill input change from ${before}`)
    console.log(`ok incremental versions: grammar-fill input ${before} rebuilds the ${fills.length} of ${total} with grammar fill`)
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
