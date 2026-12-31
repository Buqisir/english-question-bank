#!/usr/bin/env node
// 旧义项改挂（BUB-561，契约 §7.8）：每一类的去处、数要对得上；预演只读，执行必须带 expect；改挂并重新匹配以后，
// 每张表和「按改完的标注从头建一遍」逐行一致，统计整条重算零差异；撤回恢复原样，旧义项没了或后来又判过的不撤；
// 重跑 0 处；写完还没重新匹配就重启也会补上；只给 Owner 人类账号和导题账号。
// 读的一侧：搬走的义项在点词、复习卡里按去处显示，没有去处的不拿第一个义项顶上。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openOtterDictionary } from '../server/paper-dictionary/otter.mjs'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createOtterWriter } from '../server/paper-dictionary/otterWriter.mjs'
import { createSenseMovePlanner } from '../server/paper-dictionary/senseMoves.mjs'
import { createSenseMoveRoutes, parseSenseMoveBody } from '../server/paper-dictionary/senseMoveRoutes.mjs'
import { matchSideRows } from '../server/paper-dictionary/sideLookup.mjs'
import { siblingKey } from '../server/word-review/runtime.mjs'

const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-otter-moves-')))
const dataDir = path.join(directory, 'server', 'paper-dictionary', 'otter-data')
mkdirSync(path.join(dataDir, 'entries'), { recursive: true })

const word = (headword, forms = [], kind = 'word') => [`w:${headword.replaceAll(' ', '-')}`, { entryId: `w:${headword.replaceAll(' ', '-')}`,
  kind, headword, variants: [], forms: forms.map(form => ({ form, tags: [] })), lists: ['3000'], pattern: null, version: 1 }]
const entries = new Map([word('found'), word('find', ['finds', 'found']), word('separate'), word('saving'), word('save', ['saves']),
  word('town'), word('find out', [], 'phrase')])
entries.sharedForms = { found: ['w:found', 'w:find'] }
const MOVES = { 'w:found#s4': 'w:find#s1', 'w:found#s5': 'w:find-out#s1', 'w:found#s6': null, 'w:separate#s1': 'w:separate#s2', 'w:saving#s1': 'w:save#s1' }
const writeMoves = moves => writeFileSync(path.join(dataDir, 'sense-moves.json'), JSON.stringify({ version: 1, moves, rehome: {} }))
const writeEntry = (id, senses) => writeFileSync(path.join(dataDir, 'entries', `${id.replace(':', '-')}.json`),
  JSON.stringify({ entryId: id, senses: senses.map(n => ({ senseId: `${id}#s${n}` })) }))
writeMoves(MOVES)
for (const [id, senses] of [['w:found', [1]], ['w:find', [1, 2]], ['w:separate', [2]], ['w:saving', [2]]]) writeEntry(id, senses)

const TEXT = ['I found a key.', 'She found a ring.', 'He found it odd.', 'They found a town.', 'You found a coin.', 'Keep them separate.',
  'His saving grew.', 'We found a map.', 'Dad found a hat.'].join(' ')
const paperFor = paperId => ({ paperId, title: `${paperId} 英语`, tier: 'mock', year: 2026, groups: [
  { groupId: `g:${paperId}:a`, groupType: 'reading', passage: { paragraphs: [{ paragraphId: `p:${paperId}:1`, text: TEXT }] }, questions: [] },
  { groupId: `g:${paperId}:7`, groupType: 'seven-choices', passage: { paragraphs: [] },
    optionBank: [{ label: 'A', text: 'They found a boat.' }, { label: 'B', text: 'Tom found a drum.' }],
    questions: [36, 37].map(number => ({ questionId: `question:${paperId}:${number}`, number, stem: '', options: [], answer: 'A' })) }] })
const papers = new Map(['paper-mock-moves-1', 'paper-mock-moves-2'].map(id => [id, paperFor(id)]))
const bankFile = path.join(directory, 'bank.sqlite')
{
  const bank = new DatabaseSync(bankFile)
  bank.exec('CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, publication_digest TEXT, visibility TEXT, is_current INTEGER)')
  for (const id of papers.keys()) bank.prepare("INSERT INTO canonical_paper_publications VALUES (?, 'v1', ?, 'public', 1)").run(id, `sha256:${id}`)
  bank.close()
}
const withDb = (file, work) => { const db = new DatabaseSync(file); try { return work(db) } finally { db.close() } }
const all = (file, sql, ...args) => withDb(file, db => JSON.parse(JSON.stringify(db.prepare(sql).all(...args))))
const COLUMNS = ['paper_id', 'group_id', 'locator', 'sentence', 'start_cp', 'end_cp', 'entry_id', 'surface', 'block_hash', 'sense_id', 'source', 'rule_version', 'annotated_at']
const annotations = file => all(file, `SELECT ${COLUMNS.join(', ')} FROM sense_annotation ORDER BY 1, 2, 3, 4, 5, 6, 7`)
let files = 0
function makeFile(rows = [], misfits = []) {
  const file = path.join(directory, `otter-${++files}.sqlite`)
  const made = openOtterIndex({ filePath: file })
  made.setMeta('index_enabled', '1')
  made.close()
  withDb(file, db => {
    for (const row of rows) db.prepare(`INSERT INTO sense_annotation (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`).run(...COLUMNS.map(name => row[name]))
    for (const row of misfits) {
      db.prepare(`INSERT INTO sense_misfit (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, surface, block_hash, status, actor, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'owner:t', '2026-12-01T00:00:00.000Z')`)
        .run(row.paper_id, row.group_id, row.locator, row.sentence, row.start_cp, row.end_cp, row.entry_id, row.surface, row.block_hash)
    }
  })
  return file
}
const lines = []
const logger = { info: line => lines.push(line), warn: line => lines.push(line) }
const makeWriter = file => createOtterWriter({ rootDir: directory, openDatabase: () => new DatabaseSync(bankFile, { readOnly: true }), paperAssetsDir: directory,
  logger, pauseMs: 0, sliceRestMaxMs: 0, entries, env: { QUESTION_BANK_OTTER_INDEX_PATH: file },
  loadPaper: async (_context, ref) => ({ ...structuredClone(papers.get(ref.paper_id)), versionName: ref.version_name, publicationDigest: ref.publication_digest, visibility: ref.visibility }) })
async function build(file) {
  const writer = makeWriter(file)
  assert.equal((await writer.reconcile()).indexed, papers.size)
  await writer.reconcile()
  return writer
}
const TABLES = { occurrence: ['paper_id, block_key, sentence, start_cp, end_cp, surface, entry_id, sense_id, sense_source, role, ambiguous, rep_public, rep_all', '1, 2, 3, 4, 7'],
  entry_stat: ['*', 'entry_id, audience'], sense_stat: ['*', 'sense_id, audience'], entry_group: ['*', 'entry_id, audience, paper_id, group_id'],
  entry_facet: ['*', '1, 2, 3, 4, 5, 6, 7, 8'], stat_dirty: ['*', 'entry_id'], paper_index: ['paper_id, matcher_version, pending_count', 'paper_id'] }
const tables = file => ({ annotations: annotations(file), ...Object.fromEntries(Object.entries(TABLES).map(([name, [columns, order]]) =>
  // first_id / first_any_id are row ids of the build, not data.
  [name, all(file, `SELECT ${columns} FROM ${name} ORDER BY ${order}`).map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !/^first_(any_)?id$/.test(key)).map(([key, value]) =>
    [key, key.endsWith('_json') ? Object.fromEntries(Object.entries(JSON.parse(value)).sort()) : value])))])) })
function assertSame(actual, expected, what) {
  for (const name of Object.keys(expected)) assert.deepEqual(actual[name], expected[name], `${what}: ${name}`)
}
function auditClean(file, what) {
  const index = openOtterIndex({ filePath: file })
  try {
    index.setMeta('stat_audit_cursor', '')
    const steps = index.auditStatsSteps({ limit: 5000 })
    let step = steps.next()
    while (!step.done) step = steps.next()
    assert.deepEqual([step.value.fixed, step.value.listsFixed], [[], []], `${what}: a full recompute finds no difference`)
  } finally { index.close() }
}

try {
  // ---- the places, from an unjudged build ----
  const probeFile = makeFile()
  await (await build(probeFile)).stop()
  const spots = all(probeFile, `SELECT o.paper_id, b.group_id, b.locator, b.aliases_json, o.sentence, o.start_cp, o.end_cp, o.entry_id, o.surface, b.block_hash, b.text
    FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key`)
  const seedFor = paperId => {
    const at = (entryId, sentence, text = TEXT) => {
      const row = spots.find(item => item.paper_id === paperId && item.entry_id === entryId && item.sentence === sentence && item.text === text)
      assert(row, `${paperId} ${entryId} sentence ${sentence}`)
      return row
    }
    const judged = (row, senseId, source = 'agent', over = {}) => ({ ...row, sense_id: senseId, source, rule_version: `${source}-v1`,
      annotated_at: '2026-12-01T00:00:00.000Z', ...over })
    const [bankA, bankB] = ['They found a boat.', 'Tom found a drum.'].map(text => at('w:found', 1, text))
    const aliases = row => JSON.parse(row.aliases_json).filter(locator => locator !== row.locator)
    return {
      rows: [
        judged(at('w:found', 1), 'w:found#s4'), // moved
        judged(at('w:found', 2), 'w:found#s4', 'legacy'), // requeued: legacy
        judged(at('w:found', 3), 'w:found#s6'), // requeued: null
        judged(at('w:found', 4), 'w:found#s5', 'neighbor'), // requeued: phrase
        judged(at('w:found', 5), 'w:found#s4', 'neighbor'), judged(at('w:find', 5), 'w:find#s2', 'editor'), // targetKept
        judged(at('w:separate', 6), 'w:separate#s1', 'legacy'), // merged, any source
        judged(at('w:saving', 7), 'w:saving#s1'), // requeued: notCandidate
        judged(at('w:found', 8), 'w:found#s4'), // requeued: notCandidate, find is marked a misfit there
        judged(at('w:found', 9), 'w:found#s1'), // not in the table: untouched
        judged(bankA, 'w:found#s4'), judged(bankA, 'w:found#s4', 'legacy', { locator: aliases(bankA)[0] }), // moved, one duplicate
        judged(bankB, 'w:found#s4', 'editor', { locator: aliases(bankB)[1] }), // moved, judged under an alias
        judged(at('w:found', 9), 'w:found#s4', 'agent', { locator: 'gone' }), // rejected: unknownBlock
        judged(at('w:found', 9), 'w:found#s4', 'agent', { sentence: 99, block_hash: 'sha256:old' }), // rejected: blockHashMismatch
      ],
      misfits: [at('w:find', 8)],
    }
  }
  const seeds = [...papers.keys()].map(seedFor)
  const seedFile = () => makeFile(seeds.flatMap(seed => seed.rows), seeds.flatMap(seed => seed.misfits))
  const file = seedFile()
  let writer = await build(file)
  const before = tables(file)
  auditClean(file, 'before the move')

  // ---- the route: who, what it accepts, dry run first ----
  let sent = null
  const call = async (session, body, target = writer) => {
    sent = {}
    await createSenseMoveRoutes()[0].handle({ request: {}, response: { setHeader() {} }, url: new URL('http://x/api/paper-dictionary/sense-moves'),
      context: { authMode: 'enforced', session, otterIndex: { ready: true, senseMoves: options => target.senseMoves(options) }, readJsonBody: async () => body,
        sendJson: (_r, status, payload) => Object.assign(sent, { status, payload }) } })
    return sent
  }
  const owner = { role: 'owner', accountKind: 'human', userId: 'u1' }
  const body = over => ({ action: 'move', reason: '同形词旧义项改挂', ruleVersion: 'sense-moves-t1', ...over })
  assert.equal((await call({ role: 'member', accountKind: 'human' }, body({ dryRun: true }))).status, 403)
  assert.equal((await call({ role: 'owner', accountKind: 'agent' }, body({ dryRun: true }))).status, 403)
  assert.equal((await call(owner, body({}))).status, 400, 'execution without a dry run is refused')
  for (const over of [{ rows: [] }, { moves: {} }, { action: 'clear' }, { reason: ' ' }, { ruleVersion: null }, { maxPapers: 16 }, { maxPapers: 0 }]) {
    assert.throws(() => parseSenseMoveBody(body({ dryRun: true, ...over })), error => error.status === 400, JSON.stringify(over))
  }
  const dry = await call({ role: 'member', accountKind: 'import_agent', userId: 'a1' }, body({ dryRun: true, maxPapers: 1 }))
  assert.equal(dry.status, 200, JSON.stringify(dry.payload))
  const perPaper = { rows: 13, places: 10, outcomes: { moved: 3, requeued: 5, targetKept: 1, merged: 1 },
    requeued: { legacy: 1, null: 1, phrase: 1, notCandidate: 2 }, duplicates: 1 }
  const { rejected: rejectedCounts, ...counts } = dry.payload.counts
  assert.deepEqual(counts, perPaper, 'every kind is counted')
  assert.deepEqual(rejectedCounts, { unknownBlock: 1, blockHashMismatch: 1 })
  assert.equal(counts.places + counts.duplicates + 2, counts.rows, 'the rows balance: one per place, duplicates, rejected')
  assert.equal(dry.payload.remaining.papers, 1, 'the dry run counts what is left after this batch')
  assert.deepEqual(dry.payload.remaining.outcomes, perPaper.outcomes)
  assertSame(tables(file), before, 'a dry run writes nothing')
  assert.equal((await call(owner, body({ maxPapers: 1, expect: { rows: dry.payload.rows, digest: `sha256:${'0'.repeat(64)}` } }))).status, 409)
  assert.equal(sent.payload.code, 'OTTER_SENSE_MOVE_PLAN_CHANGED')
  assert.equal((await call(owner, body({ maxPapers: 1, ruleVersion: 'other-v1', expect: { rows: dry.payload.rows, digest: dry.payload.digest } }))).status, 409,
    'the digest carries the rule version')
  assertSame(tables(file), before, 'a refused execution writes nothing')

  // ---- execute both papers, one batch each; the re-match follows ----
  const execute = async (target, over = {}) => {
    const plan = await call(owner, body({ ...over, dryRun: true }), target)
    assert.equal(plan.status, 200, JSON.stringify(plan.payload))
    const done = await call(owner, body({ ...over, expect: { rows: plan.payload.rows, digest: plan.payload.digest } }), target)
    assert.equal(done.status, 200, JSON.stringify(done.payload))
    assert.equal(done.payload.accepted, plan.payload.rows)
    assert.deepEqual(done.payload.changed, [])
    return done.payload
  }
  for (const paperId of papers.keys()) assert.deepEqual((await execute(writer, { maxPapers: 1 })).rematch, [paperId], 'one paper a batch, queued for a re-match')
  // Stopped before the re-match could run: the next writer does it.
  await writer.stop()
  writer = makeWriter(file)
  await writer.reconcile()
  await writer.reconcile()
  const after = tables(file)
  assert(after.paper_index.every(row => row.matcher_version !== ''), 'every paper is matched again')
  const senseAt = (sentence, text = TEXT, paperId = 'paper-mock-moves-1') => all(file, `SELECT o.entry_id, o.sense_id, o.sense_source FROM occurrence o
    JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.paper_id = ? AND b.text = ? AND o.sentence = ?
    AND o.surface IN ('found', 'separate', 'saving') ORDER BY 1`, paperId, text, sentence).map(row => Object.values(row).join(' '))
  const pending = ['w:find  ', 'w:found  ']
  assert.deepEqual(senseAt(1), ['w:find w:find#s1 agent'], 'moved: judged on the target, source kept, the old candidate gone')
  for (const sentence of [2, 3, 4]) assert.deepEqual(senseAt(sentence), pending, `requeued: both candidates are back (sentence ${sentence})`)
  assert.deepEqual(senseAt(5), ['w:find w:find#s2 editor'], 'the target was judged there already: kept')
  assert.deepEqual(senseAt(6), ['w:separate w:separate#s2 legacy'], 'merged in place')
  assert.deepEqual(senseAt(7), ['w:saving  '], 'save does not match saving: back to pending')
  assert.deepEqual(senseAt(8), ['w:found  '], 'a misfit target is not a candidate')
  assert.deepEqual(senseAt(9), ['w:found w:found#s1 agent'], 'a live sense is left alone')
  assert.deepEqual(senseAt(1, 'They found a boat.'), ['w:find w:find#s1 agent'], 'option bank: the effective row moved')
  assert.deepEqual(senseAt(1, 'Tom found a drum.'), ['w:find w:find#s1 editor'], 'option bank: judged under an alias')
  const left = after.annotations.filter(row => Object.hasOwn(MOVES, row.sense_id))
  assert.deepEqual(left.map(row => row.block_hash === 'sha256:old' ? 'old text' : row.locator).sort(), ['gone', 'gone', 'old text', 'old text'],
    'only the rows that no longer apply keep a withdrawn sense')
  const moved = after.annotations.find(row => row.entry_id === 'w:find' && row.sentence === 1)
  assert.deepEqual([moved.rule_version, moved.annotated_at], ['agent-v1', '2026-12-01T00:00:00.000Z'], 'rule version and time come along')
  auditClean(file, 'after the move')
  // The same as a file built from scratch with the annotations as they are now.
  const freshFile = makeFile(after.annotations, seeds.flatMap(seed => seed.misfits))
  await (await build(freshFile)).stop()
  assertSame(tables(freshFile), after, 'moved and matched again equals a full build')
  const again = await execute(writer)
  assert.deepEqual([again.accepted, again.rematch], [0, []], 'a second run finds nothing to move')
  assert.deepEqual([again.counts.rows, again.rejectedOnly.papers, again.rejectedOnly.rejected], [0, 2, { unknownBlock: 2, blockHashMismatch: 2 }],
    'papers with nothing but refused rows are counted on their own, so the totals add up to the table')
  const log = all(file, "SELECT action, actor, rule_version, detail FROM sense_misfit_log ORDER BY id")
  assert.deepEqual([log.length, log.filter(row => row.action === 'move-requeue').length], [20, 10], 'one log row per place')
  assert(log.every(row => row.actor === 'owner:u1' && row.rule_version === 'sense-moves-t1' && JSON.parse(row.detail).ops.length))
  console.log('ok sense moves: every kind lands where it should, counts balance, dry run and refused runs write nothing, equals a full build')

  // ---- undo ----
  const undone = over => call(owner, body({ action: 'undo', dryRun: true, ...over }))
  assert.equal((await undone()).status, 409, 'the old senses are not in the entry files')
  assert.equal(sent.payload.code, 'OTTER_SENSE_MOVE_OLD_SENSE_GONE')
  assertSame(tables(file), after, 'and nothing is written')
  for (const [id, senses] of [['w:found', [1, 4, 5, 6]], ['w:separate', [1, 2]], ['w:saving', [1, 2]]]) writeEntry(id, senses)
  assert.equal((await undone({ ruleVersion: 'other-v1' })).payload.rows, 0, 'only the runs of this rule version')
  // One place judged again since: it keeps the new judgement, the rest goes back.
  const rejudgedFile = path.join(directory, 'rejudged.sqlite')
  withDb(file, db => db.exec(`VACUUM INTO '${rejudgedFile}'`))
  const second = makeWriter(rejudgedFile)
  await second.reconcile()
  const [spot] = all(rejudgedFile, `SELECT o.*, b.block_hash FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.paper_id = 'paper-mock-moves-1' AND b.text = ? AND o.sentence = 2 AND o.entry_id = 'w:find'`, TEXT)
  assert.equal((await second.writeSenseAnnotations([{ paperId: spot.paper_id, blockKey: spot.block_key, sentence: spot.sentence, start: spot.start_cp, end: spot.end_cp,
    entryId: 'w:find', senseId: 'w:find#s1', blockHash: spot.block_hash }], { source: 'agent', ruleVersion: 'agent-v2' })).accepted, 1)
  const partial = await call(owner, body({ action: 'undo', dryRun: true }), second)
  assert.deepEqual([partial.payload.rows, partial.payload.counts.rejected], [19, { rejudged: 1 }])
  await execute(second, { action: 'undo' })
  await second.reconcile()
  await second.stop()
  assert.deepEqual(all(rejudgedFile, "SELECT entry_id, sense_id FROM sense_annotation WHERE paper_id = 'paper-mock-moves-1' AND sentence = 2"),
    [{ entry_id: 'w:find', sense_id: 'w:find#s1' }], 'the new judgement stays')
  auditClean(rejudgedFile, 'after a partial undo')

  await execute(writer, { action: 'undo' })
  await writer.reconcile()
  await writer.reconcile()
  assertSame(tables(file), before, 'undo restores every table')
  auditClean(file, 'after the undo')
  assert.equal((await undone()).payload.rows, 0, 'an undo is not undone twice')
  // Moved again after the undo: the log of the first run does not get in the way.
  assert.equal((await execute(writer)).accepted, 20)
  await writer.reconcile()
  await writer.reconcile()
  assertSame(tables(file), after, 'moving again gives the same tables')
  await writer.stop()
  // Only the places the caller names go back to pending, whoever judged them; the sense stays. One row that does not fit
  // (place, sense or text) and nothing is written.
  {
    const at = (sentence, text = TEXT, paperId = 'paper-mock-moves-1') => spots.find(row => row.paper_id === paperId && row.entry_id === 'w:found' && row.sentence === sentence && row.text === text)
    const judged = (row, source, over = {}) => ({ ...row, sense_id: 'w:found#s1', source, rule_version: `${source}-v1`, annotated_at: '2026-12-01T00:00:00.000Z', ...over })
    const bankA = at(1, 'They found a boat.')
    const alias = JSON.parse(bankA.aliases_json).find(locator => locator !== bankA.locator)
    const namedFile = makeFile([judged(at(1), 'agent'), judged(at(2), 'agent'), judged(at(3), 'editor'), judged(at(4), 'neighbor'),
      judged(bankA, 'agent'), judged(bankA, 'legacy', { locator: alias, sense_id: 'w:found#s4' }), judged(at(2, TEXT, 'paper-mock-moves-2'), 'agent')])
    const named = await build(namedFile)
    const keyOf = row => all(namedFile, 'SELECT block_key FROM block WHERE paper_id = ? AND group_id = ? AND locator = ?', row.paper_id, row.group_id, row.locator)[0].block_key
    const rowAt = (row, over = {}) => ({ paperId: row.paper_id, blockKey: keyOf(row), sentence: row.sentence, start: row.start_cp, end: row.end_cp,
      senseId: 'w:found#s1', blockHash: row.block_hash, ...over })
    const rows = [rowAt(at(1)), rowAt(at(3)), rowAt(at(4)), rowAt(bankA), rowAt(at(2, TEXT, 'paper-mock-moves-2'))]
    const requeue = over => call(owner, body({ action: 'requeue', ruleVersion: 'named-t1', rows, ...over }), named)
    for (const over of [{ rows: undefined }, { rows: [] }, { rows: Array(21).fill(rows[0]) }, { rows: [{ ...rows[0], extra: 1 }] }, { rows: [{ ...rows[0], blockHash: '' }] }, { maxPapers: 1 }]) {
      assert.throws(() => parseSenseMoveBody(body({ action: 'requeue', rows, dryRun: true, ...over })), error => error.status === 400, JSON.stringify(over).slice(0, 80))
    }
    assert.throws(() => parseSenseMoveBody(body({ dryRun: true, rows })), error => error.status === 400, 'only requeue takes rows')
    assert.equal((await call({ role: 'member', accountKind: 'human' }, body({ action: 'requeue', rows, dryRun: true }), named)).status, 403)
    const start = tables(namedFile)
    const plan = (await requeue({ dryRun: true })).payload
    assert.deepEqual([plan.rows, plan.papers, plan.rejected, plan.counts.requeued, plan.counts.duplicates], [5, 2, [], { named: 5 }, 1])
    const expect = { rows: plan.rows, digest: plan.digest }
    for (const [bad, reason] of [[{ start: rows[0].start + 1 }, 'notJudged'], [{ senseId: 'w:found#s4' }, 'senseMismatch'], [{ blockHash: 'sha256:old' }, 'blockHashMismatch'],
      [{ blockKey: 'gone' }, 'unknownBlock'], [rows[1], 'duplicate']]) {
      const wrong = [{ ...rows[0], ...bad }, ...rows.slice(1)]
      const refused = (await requeue({ rows: wrong, dryRun: true })).payload
      assert.deepEqual([refused.rows, refused.rejected.map(item => item.reason)], [0, [reason]], reason)
      assert.equal((await requeue({ rows: wrong, expect })).status, 409, reason)
      assert.equal(sent.payload.code, 'OTTER_SENSE_REQUEUE_REJECTED')
    }
    assert.equal((await requeue({ rows: rows.slice(1), expect })).payload.code, 'OTTER_SENSE_MOVE_PLAN_CHANGED', 'other rows than the dry run')
    assert.equal((await requeue({ ruleVersion: 'named-t2', expect })).status, 409, 'the digest carries the rule version')
    assertSame(tables(namedFile), start, 'dry runs and refused runs write nothing')
    const done = (await requeue({ expect })).payload
    assert.deepEqual([done.accepted, done.rematch, done.changed], [5, ['paper-mock-moves-1', 'paper-mock-moves-2'], []])
    await named.reconcile()
    await named.reconcile()
    const foundAt = (text, paperId = 'paper-mock-moves-1') => all(namedFile, `SELECT o.sentence, o.entry_id, o.sense_id FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE o.paper_id = ? AND b.text = ? AND o.surface = 'found' AND o.sentence < 5 ORDER BY 1, 2`, paperId, text).map(row => `${row.sentence} ${row.sense_id ?? row.entry_id}`)
    assert.deepEqual(foundAt(TEXT), ['1 w:find', '1 w:found', '2 w:found#s1', '3 w:find', '3 w:found', '4 w:find', '4 w:found'], 'both candidates are back there, the place not named keeps its sense')
    assert.deepEqual(foundAt('They found a boat.'), ['1 w:find', '1 w:found'], 'the older judgement under an alias does not come up instead')
    const after = tables(namedFile)
    const freshFile = makeFile(after.annotations)
    await (await build(freshFile)).stop()
    assertSame(tables(freshFile), after, 'named places taken back equals a full build')
    auditClean(namedFile, 'after named places')
    assert.equal((await requeue({ expect })).payload.code, 'OTTER_SENSE_REQUEUE_REJECTED', 'a second run finds them gone')
    await execute(named, { action: 'undo', ruleVersion: 'named-t1' })
    await named.reconcile()
    await named.reconcile()
    assertSame(tables(namedFile), start, 'undo restores senses, sources and statistics')
    auditClean(namedFile, 'after undoing named places')
    await named.stop()
    console.log('ok sense moves requeue: only the named places, all or none, equals a full build, undo restores them')
  }
  // Every statement of the planner finds its rows through an index: one pass over the whole annotation table held the
  // write thread for 10-20 s in production while other writes waited.
  withDb(file, db => {
    const used = []
    const spy = { prepare: sql => { used.push(sql); return db.prepare(sql) } }
    const planner = createSenseMovePlanner(spy, { moves: MOVES, match: Object.assign(() => [], { phraseIds: new Set() }) })
    for (const paperId of planner.paperIds()) planner.plan(paperId)
    const scans = used.flatMap(sql => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array((sql.match(/\?/g) ?? []).length).fill(null))
      .map(row => row.detail).filter(detail => /^SCAN (sense_|occurrence|block|a\b)/.test(detail)))
    assert(used.length >= 6, `${used.length} statements seen`)
    assert.deepEqual(scans, [], 'planning reads no whole table')
  })
  // Planned while a paper is being rewritten in steps: the plan waits for the commit, it never reads half a paper.
  {
    const bigId = 'paper-mock-moves-big'
    const big = paperFor(bigId)
    big.groups[0].passage.paragraphs = Array.from({ length: 500 }, (_, i) => ({ paragraphId: `p:${bigId}:${i}`, text: `${TEXT} ${i}` }))
    // Small papers before it: a plan pauses between papers, so the big one's rewrite opens in the middle of a plan.
    for (let i = 3; i < 14; i++) papers.set(`paper-mock-moves-${i}`, paperFor(`paper-mock-moves-${i}`))
    papers.set(bigId, big)
    withDb(bankFile, db => { for (const id of [...papers.keys()].slice(2)) db.prepare("INSERT INTO canonical_paper_publications VALUES (?, 'v1', ?, 'public', 1)").run(id, `sha256:${id}`) })
    const bigFile = makeFile()
    const mid = await build(bigFile)
    const rows = all(bigFile, `SELECT o.paper_id, b.group_id, b.locator, b.block_hash, o.sentence, o.start_cp, o.end_cp, o.entry_id, o.surface FROM occurrence o JOIN block b
      ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.entry_id = 'w:found' AND o.sentence = 1`)
    withDb(bigFile, db => {
      for (const row of rows) {
        db.prepare(`INSERT INTO sense_annotation (${COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'w:found#s4', 'agent', 'agent-v1', '2026-12-01T00:00:00.000Z')`)
          .run(row.paper_id, row.group_id, row.locator, row.sentence, row.start_cp, row.end_cp, row.entry_id, row.surface, row.block_hash)
      }
      db.exec("UPDATE paper_index SET matcher_version = ''")
    })
    let running = true
    const reconciling = mid.reconcile().finally(() => { running = false })
    let plans = 0
    while (running) {
      const { payload } = await call(owner, body({ dryRun: true }), mid)
      assert.deepEqual([payload.counts.rows + payload.remaining.rows, payload.rejected.length], [rows.length, 0], 'a plan made during a reconcile sees whole papers')
      plans++
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    await reconciling
    assert(rows.length > 400 && plans > 1, `${plans} plans of ${rows.length} rows during the reconcile`)
    await mid.stop()
  }
  console.log('ok sense moves undo: restores every table, refuses missing senses, keeps places judged since, runs once')

  // ---- readers: a stored old sense shows where it lives now ----
  const otter = openOtterDictionary(path.resolve(import.meta.dirname, '..'))
  const { moves: real } = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../server/paper-dictionary/otter-data/sense-moves.json'), 'utf8'))
  const pick = test => Object.entries(real).find(([from, to]) => test(from.split('#')[0], to?.split('#')[0] ?? null))
  const cross = pick((from, to) => to && from !== to)
  const same = pick((from, to) => from === to)
  const none = pick((_from, to) => to === null)
  for (const [from, to] of [cross, same, none]) {
    const entryId = from.split('#')[0]
    const word = { start: 0, end: 5, surface: 'found' }
    const { match } = matchSideRows({ word, otter, spans: [{ groupId: 'g', from: 0, to: 5, leaf: { kind: 'paragraph', id: 'p', start: 0, end: 20 }, stream: { streamId: 's', groupId: 'g', role: 'passage-body' } }],
      answers: [{ state: 'ok', rows: [{ entryId, senseId: from, sentenceStart: 0, start: 0, end: 5, surface: 'found', parts: null }] }] })
    assert.equal(match.entry.entryId, to?.split('#')[0] ?? entryId, `click lookup ${from}: the entry the sense lives in`)
    assert.equal(match.senseId ?? null, to, `click lookup ${from}: the sense, or none`)
  }
  assert.equal(siblingKey({ entry_id: cross[0].split('#')[0], sense_id: cross[0] }), siblingKey({ entry_id: cross[1].split('#')[0], sense_id: cross[1] }),
    'review: an old card and a card of the target are one sense')
  assert.equal(siblingKey({ entry_id: same[0].split('#')[0], sense_id: same[0] }), siblingKey({ entry_id: same[0].split('#')[0], sense_id: same[1] }))
  assert.equal(siblingKey({ entry_id: none[0].split('#')[0], sense_id: none[0], lexical_key: 'being', gloss_zh: '正在' }), 'gloss:being|正在',
    'review: no target, matched by the card text')
  console.log('ok sense moves readers: click lookup and review cards follow a moved sense, and show no sense for one without a target')
} finally {
  rmSync(directory, { recursive: true, force: true })
}
