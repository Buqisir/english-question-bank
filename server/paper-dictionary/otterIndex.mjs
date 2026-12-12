import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isMainThread } from 'node:worker_threads'
import { fold, tokens } from './otterMatch.mjs'

// 獭獭词典出现索引（方案第 1 期，2026-12-10）。独立的 otter.sqlite：出现位置、计数可由已发布的卷
// 重新算出；判义结果 sense_annotation 按锚点保存，重建索引不丢。接口口径见
// docs/cuts/otter-index/contract.md。表设计不用 SQLite 特有类型，以后可原样搬到 Postgres。
export const OTTER_INDEX_SCHEMA = 'otter-index-v2'
export const GROUP_TYPES = Object.freeze(['reading', 'cloze', 'grammarFill', 'sevenChoices', 'listening', 'writing',
  'errorCorrection', 'other'])
const RECENT_YEARS = 5
const MAX_PAGE = 200

export function otterIndexPath(rootDir, env = process.env) {
  return env.QUESTION_BANK_OTTER_INDEX_PATH || path.join(rootDir, 'data', 'paper-dictionary', 'otter.sqlite')
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS entry (
  entry_id TEXT PRIMARY KEY, kind TEXT NOT NULL, headword TEXT NOT NULL, lists_json TEXT NOT NULL,
  out_of_syllabus INTEGER NOT NULL DEFAULT 0, data_version TEXT);
CREATE TABLE IF NOT EXISTS paper_index (
  paper_id TEXT PRIMARY KEY, version_name TEXT NOT NULL, publication_digest TEXT NOT NULL,
  visibility TEXT NOT NULL, tier TEXT NOT NULL, year INTEGER, title TEXT NOT NULL, short_title TEXT NOT NULL,
  matcher_version TEXT NOT NULL, indexed_at TEXT NOT NULL, status TEXT NOT NULL, error TEXT);
CREATE TABLE IF NOT EXISTS block (
  paper_id TEXT NOT NULL, block_key TEXT NOT NULL, ordinal INTEGER NOT NULL, group_id TEXT NOT NULL,
  group_type TEXT NOT NULL, block_kind TEXT NOT NULL, locator TEXT NOT NULL, paragraph_id TEXT,
  question_id TEXT, option_label TEXT, is_correct INTEGER, text TEXT NOT NULL, block_hash TEXT NOT NULL,
  source_sentence_id TEXT, source_text_sha TEXT, aliases_json TEXT, PRIMARY KEY (paper_id, block_key));
CREATE TABLE IF NOT EXISTS occurrence (
  id INTEGER PRIMARY KEY, paper_id TEXT NOT NULL, block_key TEXT NOT NULL, group_id TEXT NOT NULL,
  group_type TEXT NOT NULL, ordinal INTEGER NOT NULL, sentence INTEGER NOT NULL, sentence_start INTEGER NOT NULL,
  start_cp INTEGER NOT NULL, end_cp INTEGER NOT NULL, surface TEXT NOT NULL, entry_id TEXT NOT NULL,
  sense_id TEXT, sense_source TEXT, role TEXT NOT NULL, ambiguous INTEGER NOT NULL DEFAULT 0,
  candidate_group INTEGER, parts_json TEXT, rep_public INTEGER NOT NULL DEFAULT 1, rep_all INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS occurrence_entry ON occurrence (entry_id, paper_id);
CREATE INDEX IF NOT EXISTS occurrence_paper ON occurrence (paper_id, ordinal, sentence, start_cp);
CREATE INDEX IF NOT EXISTS occurrence_pending ON occurrence (sense_id, entry_id);
CREATE TABLE IF NOT EXISTS sense_annotation (
  paper_id TEXT NOT NULL, group_id TEXT NOT NULL, locator TEXT NOT NULL, sentence INTEGER NOT NULL,
  start_cp INTEGER NOT NULL, end_cp INTEGER NOT NULL, entry_id TEXT NOT NULL, surface TEXT,
  block_hash TEXT, sense_id TEXT NOT NULL, source TEXT NOT NULL, rule_version TEXT, annotated_at TEXT NOT NULL,
  PRIMARY KEY (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id));
CREATE TABLE IF NOT EXISTS entry_stat (
  entry_id TEXT NOT NULL, audience TEXT NOT NULL, gaokao INTEGER NOT NULL, mock INTEGER NOT NULL,
  gaokao_recent5 INTEGER NOT NULL, papers INTEGER NOT NULL, unassigned_gaokao INTEGER NOT NULL,
  unassigned_mock INTEGER NOT NULL, by_year_json TEXT NOT NULL, by_group_type_json TEXT NOT NULL,
  PRIMARY KEY (entry_id, audience));
CREATE INDEX IF NOT EXISTS entry_stat_recent ON entry_stat (audience, gaokao_recent5);
CREATE TABLE IF NOT EXISTS stat_dirty (entry_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS sense_stat (
  sense_id TEXT NOT NULL, audience TEXT NOT NULL, entry_id TEXT NOT NULL, gaokao INTEGER NOT NULL,
  mock INTEGER NOT NULL, PRIMARY KEY (sense_id, audience));
CREATE INDEX IF NOT EXISTS sense_stat_entry ON sense_stat (entry_id, audience);
CREATE TABLE IF NOT EXISTS stray_word (
  paper_id TEXT NOT NULL, block_key TEXT NOT NULL, sentence INTEGER NOT NULL, sentence_start INTEGER NOT NULL,
  start_cp INTEGER NOT NULL, end_cp INTEGER NOT NULL, surface TEXT NOT NULL, fold TEXT NOT NULL, lemma TEXT);
CREATE INDEX IF NOT EXISTS stray_word_paper ON stray_word (paper_id);
CREATE INDEX IF NOT EXISTS stray_word_fold ON stray_word (fold);
CREATE TABLE IF NOT EXISTS sense_gloss (
  sense_id TEXT NOT NULL, lang TEXT NOT NULL, gloss TEXT NOT NULL, short_gloss TEXT, source TEXT NOT NULL,
  review_status TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY (sense_id, lang));
CREATE TABLE IF NOT EXISTS sense_pin (
  sense_id TEXT NOT NULL, paper_id TEXT NOT NULL, block_key TEXT NOT NULL, sentence INTEGER NOT NULL,
  PRIMARY KEY (sense_id, paper_id, block_key, sentence));
CREATE TABLE IF NOT EXISTS entry_match_key (entry_id TEXT PRIMARY KEY, fp TEXT NOT NULL, keys_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS extra_entry (
  entry_id TEXT PRIMARY KEY, lemma TEXT NOT NULL, source TEXT NOT NULL, data_json TEXT NOT NULL,
  version INTEGER NOT NULL, updated_at TEXT NOT NULL);
`

const ROLE_OF = { paragraph: 'passage', transcript: 'passage', stem: 'stem', option: 'option', bank: 'option', answer: 'answer' }
export const roleOf = blockKind => ROLE_OF[blockKind] ?? 'passage'

const audienceOf = viewer => viewer?.staff ? 'all' : 'public'
const visibleSql = (viewer, alias = 'p') => viewer?.staff ? '1 = 1' : `${alias}.visibility = 'public'`
const answerSql = (viewer, alias = 'o') => viewer?.answers ? '1 = 1' : `${alias}.role <> 'answer'`
const parseJson = (text, fallback) => { try { return JSON.parse(text) } catch { return fallback } }
const decodeCursor = cursor => {
  const value = Number.parseInt(Buffer.from(String(cursor || ''), 'base64url').toString('utf8'), 10)
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}
const encodeCursor = offset => Buffer.from(String(offset)).toString('base64url')
const pageSize = (limit, fallback = 50) => Math.max(1, Math.min(MAX_PAGE, Number.parseInt(limit, 10) || fallback))

function blockLocation(row) {
  return {
    blockKey: row.block_key, groupId: row.group_id, groupType: row.group_type, blockKind: row.block_kind,
    paragraphId: row.paragraph_id ?? null, questionId: row.question_id ?? null, optionLabel: row.option_label ?? null,
    sourceSentenceId: row.source_sentence_id ?? null, sourceTextSha: row.source_text_sha ?? null,
  }
}

function occurrenceRow(row, viewer) {
  return {
    entryId: row.entry_id, senseId: row.sense_id ?? null, senseSource: row.sense_source ?? null, surface: row.surface,
    ...blockLocation(row), locator: row.locator,
    sentence: row.sentence, sentenceStart: row.sentence_start, start: row.start_cp, end: row.end_cp,
    parts: row.parts_json ? parseJson(row.parts_json, null) : null, role: row.role,
    isCorrect: viewer?.answers && (row.block_kind === 'option' || row.block_kind === 'bank') && row.is_correct !== null
      ? Boolean(row.is_correct) : null,
    ambiguous: Boolean(row.ambiguous), candidateGroup: row.candidate_group ?? null, blockHash: row.block_hash,
  }
}

function paperSummary(row) {
  return { paperId: row.paper_id, versionName: row.version_name, tier: row.tier, year: row.year ?? null,
    title: row.title, shortTitle: row.short_title, visibility: row.visibility }
}

// Sentence text from the block's original text, using the stored code-point bounds of this
// occurrence's sentence (the sentence ends at the next sentence start or at the block end).
function sentenceFrom(text, sentenceStart, nextStart) {
  const points = [...text]
  return points.slice(sentenceStart, nextStart ?? points.length).join('').trim()
}

// The server calls this at startup: from then on its main thread only reads otter.sqlite; every write goes
// through the writer worker (otterWriterWorker.mjs), so no write's SQLite time lands on the event loop.
let mainThreadWritesForbidden = false
export function forbidMainThreadOtterWrites() { mainThreadWritesForbidden = true }

// manualCheckpoint (the writer's connection): commits never copy the WAL into the big file on this thread;
// the writer runs checkpoints itself, in its worker thread (otterWriter checkpoint). synchronous stays FULL:
// sense annotations written through the API live only in this file, and a commit's fsync of the WAL is a few ms.
export function openOtterIndex({ filePath, readOnly = false, manualCheckpoint = false, now = () => Date.now() } = {}) {
  if (!readOnly && mainThreadWritesForbidden && isMainThread) {
    throw Object.assign(new Error('otter.sqlite is written only by the writer worker in the server'), { code: 'OTTER_MAIN_THREAD_WRITE' })
  }
  if (readOnly && (!filePath || !existsSync(filePath))) return emptyOtterIndex('missing')
  if (!readOnly) mkdirSync(path.dirname(filePath), { recursive: true })
  let db
  try {
    db = new DatabaseSync(filePath, readOnly ? { readOnly: true, timeout: 2000 } : { timeout: 5000 })
    db.exec('PRAGMA busy_timeout = 5000')
    if (readOnly) {
      db.exec('PRAGMA query_only = ON')
      const schema = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()
      if (schema?.value !== OTTER_INDEX_SCHEMA) { db.close(); return emptyOtterIndex('invalid') }
    } else {
      db.exec('PRAGMA journal_mode = WAL')
      // When a writer restarts the WAL from its start, the file is cut back to this size.
      db.exec('PRAGMA journal_size_limit = 67108864')
      if (manualCheckpoint) db.exec('PRAGMA wal_autocheckpoint = 0')
      db.exec(SCHEMA)
      db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO NOTHING").run(OTTER_INDEX_SCHEMA)
      const schema = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()
      if (schema.value !== OTTER_INDEX_SCHEMA) throw new Error(`otter.sqlite schema ${schema.value} is not ${OTTER_INDEX_SCHEMA}`)
      // Added columns (same schema version): the representative flags of the same-text dedupe, filled by the
      // stats recompute that OTTER_STATS_VERSION triggers. Adding a column with a default is instant.
      const columns = new Set(db.prepare('PRAGMA table_info(occurrence)').all().map(column => column.name))
      for (const column of ['rep_public', 'rep_all']) {
        if (!columns.has(column)) db.exec(`ALTER TABLE occurrence ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 1`)
      }
      // Each paper's occurrence count and how many still lack a sense, kept by every write of its rows, so the
      // sense queue's paper list reads ~300 rows instead of the whole occurrence table. NULL until the writer
      // fills it (fillPaperCountsSteps).
      const paperColumns = new Set(db.prepare('PRAGMA table_info(paper_index)').all().map(column => column.name))
      for (const column of ['occurrence_count', 'pending_count']) {
        if (!paperColumns.has(column)) db.exec(`ALTER TABLE paper_index ADD COLUMN ${column} INTEGER`)
      }
      // A new (empty) file gets its list indexes and current stats rules at once. On a file with rows,
      // building them takes seconds, so the service builds them off the main thread (pendingIndexes) and
      // the entry lists answer `pending` until that and the full stats recompute are done.
      if (!db.prepare('SELECT 1 FROM occurrence LIMIT 1').get()) {
        for (const sql of LIST_INDEXES) db.exec(sql)
        db.prepare("INSERT INTO meta (key, value) VALUES ('stats_version', ?) ON CONFLICT(key) DO NOTHING").run(OTTER_STATS_VERSION)
      }
    }
  } catch (error) {
    try { db?.close() } catch { /* already reported */ }
    if (readOnly) return emptyOtterIndex('invalid')
    throw error
  }

  const statements = new Map()
  const q = sql => {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql))
    return statements.get(sql)
  }
  const meta = key => q('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null
  const setMeta = (key, value) => {
    q('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
    listsReadyCache = null
  }
  // Counts committed write transactions, so a recompute spread over several ticks can tell that rows changed
  // under it.
  let writeSeq = 0
  // True while replacePaperSteps holds its transaction open between steps. Reads on this connection would see
  // the half-written paper then, so the service reads from a read-only connection meanwhile (writeOpen()).
  let stepsOpen = false
  const writeOpenError = () => Object.assign(new Error('otter index is writing a paper'), { code: 'OTTER_WRITE_OPEN', status: 503 })
  const transaction = action => {
    if (stepsOpen) throw writeOpenError()
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      db.exec('COMMIT')
      writeSeq++
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const recentFrom = () => new Date(now()).getUTCFullYear() - (RECENT_YEARS - 1)

  // One entry's rows, a page of papers at a time (the generator yields between pages): the same text at the
  // same place counts once per audience, at its best representative (representativeBefore, kept as a running
  // minimum, no sort), while every paper it appears in still counts towards papers.
  // Prepared on first use: a read-only connection to a file from before the flag columns must still open.
  const entryPapers = () => q('SELECT paper_id, COUNT(*) AS n FROM occurrence WHERE entry_id = ? GROUP BY paper_id ORDER BY paper_id')
  const rowsFor = () => q(`SELECT o.id, o.sense_id, o.group_type, o.paper_id, o.block_key, o.sentence, o.start_cp,
      o.end_cp, o.ambiguous, o.role, o.rep_public, o.rep_all, ${DEDUPE_KEY} AS dedupe_key, p.tier, p.year, p.visibility
    FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
    JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.entry_id = ? AND o.paper_id >= ? AND o.paper_id <= ?`)
  function* planEntry(entryId) {
    const best = { public: new Map(), all: new Map() }
    const papers = { public: new Set(), all: new Set() }
    const all = []
    let page = []
    let size = 0
    const pages = []
    for (const paper of entryPapers().all(entryId)) {
      page.push(paper.paper_id)
      size += paper.n
      if (size >= RECOMPUTE_PAGE_ROWS) { pages.push(page); page = []; size = 0 }
    }
    if (page.length) pages.push(page)
    for (const ids of pages) {
      for (const row of rowsFor().all(entryId, ids[0], ids[ids.length - 1])) {
        all.push(row)
        const key = `${row.dedupe_key}\u001f${row.sentence}\u001f${row.start_cp}\u001f${row.end_cp}`
        for (const audience of row.visibility === 'public' ? ['public', 'all'] : ['all']) {
          if (!row.ambiguous && row.role !== 'answer') papers[audience].add(row.paper_id)
          const held = best[audience].get(key)
          if (!held || representativeBefore(row, held) < 0) best[audience].set(key, row)
        }
      }
      yield
    }
    const reps = { public: new Set(best.public.values()), all: new Set(best.all.values()) }
    yield
    // Rows that become representatives first, so a write split over several transactions only ever shows
    // a copy too many for a moment, never a missing row.
    const gains = []
    const losses = []
    for (let at = 0; at < all.length; at++) {
      const row = all[at]
      const rep = [reps.public.has(row) ? 1 : 0, reps.all.has(row) ? 1 : 0]
      if (rep[0] !== row.rep_public || rep[1] !== row.rep_all) {
        (rep[0] < row.rep_public || rep[1] < row.rep_all ? losses : gains).push([rep[0], rep[1], row.id])
      }
      if (at % RECOMPUTE_PAGE_ROWS === RECOMPUTE_PAGE_ROWS - 1) yield
    }
    const flags = [...gains, ...losses]
    const fromYear = recentFrom()
    const totals = { public: blankStat(), all: blankStat() }
    for (const audience of ['public', 'all']) {
      totals[audience].papers = papers[audience]
      for (const row of reps[audience]) if (!row.ambiguous && row.role !== 'answer') addToStat(totals[audience], row, fromYear)
    }
    return { flags, totals }
  }

  // Applies a plan in the caller's transaction: changed flags, and the entry's counts replaced whole.
  const setFlags = flags => {
    const update = q('UPDATE occurrence SET rep_public = ?, rep_all = ? WHERE id = ?')
    for (const flag of flags) update.run(...flag)
  }
  function applyPlan(entryId, { flags, totals }) {
    setFlags(flags)
    writeCounts(entryId, totals)
  }
  function writeCounts(entryId, totals) {
    q('DELETE FROM stat_dirty WHERE entry_id = ?').run(entryId)
    q('DELETE FROM entry_stat WHERE entry_id = ?').run(entryId)
    q('DELETE FROM sense_stat WHERE entry_id = ?').run(entryId)
    for (const [audience, stat] of Object.entries(totals)) {
      if (!stat.gaokao && !stat.mock) continue
      q(`INSERT INTO entry_stat (entry_id, audience, gaokao, mock, gaokao_recent5, papers, unassigned_gaokao,
          unassigned_mock, by_year_json, by_group_type_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(entryId, audience, stat.gaokao, stat.mock, stat.recent, stat.papers.size, stat.unassigned.gaokao,
          stat.unassigned.mock, JSON.stringify(stat.byYear), JSON.stringify(stat.byGroupType))
      for (const [senseId, counts] of stat.senses) {
        q('INSERT INTO sense_stat (sense_id, audience, entry_id, gaokao, mock) VALUES (?, ?, ?, ?, ?)')
          .run(senseId, audience, entryId, counts.gaokao, counts.mock)
      }
    }
  }

  const drain = steps => {
    for (;;) {
      const step = steps.next()
      if (step.done) return step.value
    }
  }
  const runPlan = entryId => drain(planEntry(entryId))

  // Synchronous: used inside a paper's or an annotation's own transaction.
  function recomputeStats(entryIds) {
    const ids = [...new Set(entryIds)].filter(Boolean)
    const write = () => {
      for (const entryId of ids) applyPlan(entryId, runPlan(entryId))
      if (ids.length) bump()
    }
    // Inside replacePaper's own transaction; any other caller waits for that write's last step.
    if (stepsOpen) throw writeOpenError()
    if (db.isTransaction) write()
    else transaction(write)
    return ids.length
  }

  // The same, spread over ticks for the service: yields between pages of rows, and writes each entry in one
  // short transaction, so readers see an entry's old counts and flags or its new ones, never half. An entry
  // whose rows changed while it was being read is left dirty for the next reconcile.
  // Many changed flags (a first recompute, a big new paper) are written a page per transaction, gains first;
  // the counts and the dirty mark go in the last one.
  function* recomputeStatsSteps(entryIds) {
    let bumpedAt = -Infinity
    let unbumped = false
    for (const entryId of [...new Set(entryIds)].filter(Boolean)) {
      let seq = writeSeq
      const steps = planEntry(entryId)
      let step = steps.next()
      while (!step.done) { yield; step = steps.next() }
      const { flags, totals } = step.value
      let at = 0
      let stale = seq !== writeSeq
      for (; !stale && flags.length - at > FLAG_WRITE_ROWS; at += FLAG_WRITE_ROWS) {
        transaction(() => setFlags(flags.slice(at, at + FLAG_WRITE_ROWS)))
        seq = writeSeq
        yield
        stale = seq !== writeSeq
      }
      if (stale) transaction(() => markDirty([entryId]))
      else {
        // generation keys consumers' caches: bumped at most once a second here, and once at the end.
        const bumpNow = performance.now() - bumpedAt > 1000
        transaction(() => { setFlags(flags.slice(at)); writeCounts(entryId, totals); if (bumpNow) bump() })
        if (bumpNow) bumpedAt = performance.now()
        else unbumped = true
      }
      yield
    }
    if (unbumped) transaction(bump)
  }

  // ---- Position deltas (发卷、撤卷、改版、判义写回) ----
  // A write changes one paper's rows. Only the places (slots: entry, dedupe key, sentence, span) those rows sit in
  // can change representative: the paper's own rows plus, for shared text (≥ OTTER_DEDUPE_MIN_CHARS), the rows of
  // the same text in other papers. The counts move by (new representatives) − (old representatives), and an
  // entry's paper count by whether this paper has a counted row for it before and after. Everything runs inside the
  // write's own transaction, so the rows and the counts commit together. A count that would go negative means the
  // stored counts had drifted: that entry is marked dirty and recomputed whole by the next reconcile.
  const scopeColumns = `o.id, o.entry_id, o.sense_id, o.group_type, o.paper_id, o.block_key, o.sentence, o.start_cp,
      o.end_cp, o.ambiguous, o.role, o.rep_public, o.rep_all, ${DEDUPE_KEY} AS dedupe_key,
      length(b.text) >= ${OTTER_DEDUPE_MIN_CHARS} AS shared, b.block_hash, p.tier, p.year, p.visibility
    FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
    JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key`
  const paperScopeRows = () => q(`SELECT ${scopeColumns} WHERE o.paper_id = ?`)
  const positionScopeRows = () => q(`SELECT ${scopeColumns} WHERE o.paper_id = ? AND o.block_key = ? AND o.sentence = ?
    AND o.start_cp = ? AND o.end_cp = ?`)
  // Every row of one shared text, this paper's other copies of it included (the same text twice in one paper).
  const sharedTextRows = () => q(`SELECT ${scopeColumns} WHERE b.block_hash = ? AND length(b.text) >= ${OTTER_DEDUPE_MIN_CHARS}`)
  const memberOf = () => q(`SELECT MAX(p.visibility = 'public') AS pub, COUNT(*) AS n FROM occurrence o
    JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
    WHERE o.entry_id = ? AND o.paper_id = ? AND o.ambiguous = 0 AND o.role <> 'answer'`)
  const slotKey = row => `${row.entry_id}\u001f${row.dedupe_key}\u001f${row.sentence}\u001f${row.start_cp}\u001f${row.end_cp}`
  const counted = row => !row.ambiguous && row.role !== 'answer'
  const audiencesOf = row => row.visibility === 'public' ? ['public', 'all'] : ['all']

  // Membership of one paper per entry: { public, all } booleans, from that paper's rows (whole-paper scope) or
  // from the index (a few positions only).
  function membershipFromRows(rows) {
    const member = new Map()
    for (const row of rows) {
      if (!counted(row)) continue
      const held = member.get(row.entry_id) ?? { public: false, all: false }
      for (const audience of audiencesOf(row)) held[audience] = true
      member.set(row.entry_id, held)
    }
    return member
  }
  function membershipFromIndex(paperId, entryIds) {
    const member = new Map()
    for (const entryId of entryIds) {
      const row = memberOf().get(entryId, paperId)
      member.set(entryId, { public: Boolean(row?.n && row.pub), all: Boolean(row?.n) })
    }
    return member
  }
  const blankDelta = () => ({ public: { ...blankStat(), papers: 0 }, all: { ...blankStat(), papers: 0 } })

  // The rows a write can move, read before it (stored flags) and after it (flags to choose). positions: null for
  // the whole paper, or [[blockKey, sentence, start, end], …].
  function captureScope(paperId, positions) {
    const rows = positions ? positions.flatMap(position => positionScopeRows().all(paperId, ...position)) : paperScopeRows().all(paperId)
    // A few positions: the paper's other rows of these entries count too, so membership comes from the index.
    const member = positions ? membershipFromIndex(paperId, new Set(rows.map(row => row.entry_id))) : membershipFromRows(rows)
    return { rows, member }
  }

  // Generator: yields between pages; returns { entries, flags } after writing flags and counts.
  function* applyScopeDeltaSteps(paperId, positions, before, after) {
    const slots = new Set()
    const hashes = new Set()
    const entries = new Set()
    for (const row of [...before.rows, ...after.rows]) {
      slots.add(slotKey(row))
      entries.add(row.entry_id)
      if (row.shared) hashes.add(row.block_hash)
    }
    const inScope = new Set([...before.rows, ...after.rows].map(row => row.id))
    const others = []
    let read = 0
    for (const hash of hashes) {
      for (const row of sharedTextRows().all(hash)) if (!inScope.has(row.id) && slots.has(slotKey(row))) others.push(row)
      if (++read % 4 === 0) yield
    }
    const deltas = new Map()
    const deltaOf = entryId => {
      if (!deltas.has(entryId)) deltas.set(entryId, blankDelta())
      return deltas.get(entryId)
    }
    const fromYear = recentFrom()
    // Old representatives: the stored flags of this paper's old rows and of the other papers' rows.
    let seen = 0
    const page = () => ++seen % DELTA_PAGE_ROWS === 0
    for (const row of [...before.rows, ...others]) {
      if (page()) yield
      if (!counted(row)) continue
      if (row.rep_public && row.visibility === 'public') addToStat(deltaOf(row.entry_id).public, row, fromYear, -1)
      if (row.rep_all) addToStat(deltaOf(row.entry_id).all, row, fromYear, -1)
    }
    yield
    // New representatives, chosen per place among this paper's new rows and the other papers' rows.
    const best = { public: new Map(), all: new Map() }
    for (const row of [...after.rows, ...others]) {
      if (page()) yield
      const key = slotKey(row)
      for (const audience of audiencesOf(row)) {
        const held = best[audience].get(key)
        if (!held || representativeBefore(row, held) < 0) best[audience].set(key, row)
      }
    }
    const reps = { public: new Set(best.public.values()), all: new Set(best.all.values()) }
    const gains = []
    const losses = []
    for (const row of [...after.rows, ...others]) {
      if (page()) yield
      const rep = [reps.public.has(row) ? 1 : 0, reps.all.has(row) ? 1 : 0]
      if (rep[0] !== row.rep_public || rep[1] !== row.rep_all) {
        (rep[0] < row.rep_public || rep[1] < row.rep_all ? losses : gains).push([rep[0], rep[1], row.id])
      }
      if (!counted(row)) continue
      if (rep[0]) addToStat(deltaOf(row.entry_id).public, row, fromYear, 1)
      if (rep[1]) addToStat(deltaOf(row.entry_id).all, row, fromYear, 1)
    }
    yield
    // Paper counts: this paper counted for an entry before, after, or both.
    // An entry seen on one side only (a candidate that went, a row that came): its membership on the other side
    // is read now, which for a whole paper is never needed (rows are the whole paper on both sides).
    const missing = member => [...entries].filter(entryId => !member.has(entryId))
    const memberBefore = before.member
    const memberAfter = after.member
    if (positions) {
      for (const [entryId, value] of membershipFromIndex(paperId, missing(memberAfter))) memberAfter.set(entryId, value)
    }
    for (const entryId of entries) {
      const was = memberBefore.get(entryId) ?? { public: false, all: false }
      const now = memberAfter.get(entryId) ?? { public: false, all: false }
      for (const audience of ['public', 'all']) {
        const change = Number(now[audience]) - Number(was[audience])
        if (change) deltaOf(entryId)[audience].papers += change
      }
    }
    const flags = [...gains, ...losses]
    for (let at = 0; at < flags.length; at += WRITE_STEP_ROWS) {
      setFlags(flags.slice(at, at + WRITE_STEP_ROWS))
      yield
    }
    let written = 0
    for (const [entryId, delta] of deltas) {
      applyCountDelta(entryId, delta)
      if (++written % 100 === 0) yield
    }
    return { entries: entries.size, flags: flags.length }
  }

  const readStat = (entryId, audience) => {
    const row = q('SELECT * FROM entry_stat WHERE entry_id = ? AND audience = ?').get(entryId, audience)
    if (!row) return null
    return { gaokao: row.gaokao, mock: row.mock, recent: row.gaokao_recent5, papers: row.papers,
      unassigned: { gaokao: row.unassigned_gaokao, mock: row.unassigned_mock },
      byYear: JSON.parse(row.by_year_json), byGroupType: JSON.parse(row.by_group_type_json) }
  }
  const isEmptyDelta = delta => !delta.gaokao && !delta.mock && !delta.recent && !delta.papers && !delta.unassigned.gaokao
    && !delta.unassigned.mock && !Object.values(delta.byYear).some(Boolean) && !Object.values(delta.byGroupType).some(Boolean)
    && ![...delta.senses.values()].some(counts => counts.gaokao || counts.mock)
  // Adds one entry's delta to its stored counts (both audiences), in the caller's transaction.
  function applyCountDelta(entryId, delta) {
    let drifted = false
    for (const audience of ['public', 'all']) {
      const change = delta[audience]
      if (isEmptyDelta(change)) continue
      const stat = readStat(entryId, audience) ?? { gaokao: 0, mock: 0, recent: 0, papers: 0, unassigned: { gaokao: 0, mock: 0 }, byYear: {}, byGroupType: {} }
      // A count that would go below zero is stored as 0 (never shown negative) and the entry is left dirty.
      const add = (object, key, value) => {
        let next = (object[key] ?? 0) + value
        if (next < 0) { drifted = true; next = 0 }
        if (next) object[key] = next
        else delete object[key]
      }
      for (const key of ['gaokao', 'mock', 'recent', 'papers']) add(stat, key, change[key])
      for (const key of ['gaokao', 'mock']) add(stat.unassigned, key, change.unassigned[key])
      for (const [year, value] of Object.entries(change.byYear)) add(stat.byYear, year, value)
      for (const [type, value] of Object.entries(change.byGroupType)) add(stat.byGroupType, type, value)
      for (const key of ['gaokao', 'mock', 'recent', 'papers']) stat[key] ??= 0
      for (const key of ['gaokao', 'mock']) stat.unassigned[key] ??= 0
      if (!stat.gaokao && !stat.mock) {
        q('DELETE FROM entry_stat WHERE entry_id = ? AND audience = ?').run(entryId, audience)
        q('DELETE FROM sense_stat WHERE entry_id = ? AND audience = ?').run(entryId, audience)
        continue
      }
      q(`INSERT INTO entry_stat (entry_id, audience, gaokao, mock, gaokao_recent5, papers, unassigned_gaokao, unassigned_mock,
          by_year_json, by_group_type_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(entry_id, audience) DO UPDATE SET gaokao = excluded.gaokao, mock = excluded.mock,
          gaokao_recent5 = excluded.gaokao_recent5, papers = excluded.papers, unassigned_gaokao = excluded.unassigned_gaokao,
          unassigned_mock = excluded.unassigned_mock, by_year_json = excluded.by_year_json, by_group_type_json = excluded.by_group_type_json`)
        .run(entryId, audience, stat.gaokao, stat.mock, stat.recent, stat.papers, stat.unassigned.gaokao, stat.unassigned.mock,
          JSON.stringify(stat.byYear), JSON.stringify(stat.byGroupType))
      for (const [senseId, counts] of change.senses) {
        if (!counts.gaokao && !counts.mock) continue
        const held = q('SELECT gaokao, mock FROM sense_stat WHERE sense_id = ? AND audience = ?').get(senseId, audience) ?? { gaokao: 0, mock: 0 }
        const next = { gaokao: held.gaokao + counts.gaokao, mock: held.mock + counts.mock }
        if (next.gaokao < 0 || next.mock < 0) {
          drifted = true
          next.gaokao = Math.max(0, next.gaokao)
          next.mock = Math.max(0, next.mock)
        }
        if (!next.gaokao && !next.mock) q('DELETE FROM sense_stat WHERE sense_id = ? AND audience = ?').run(senseId, audience)
        else {
          q(`INSERT INTO sense_stat (sense_id, audience, entry_id, gaokao, mock) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(sense_id, audience) DO UPDATE SET gaokao = excluded.gaokao, mock = excluded.mock`)
            .run(senseId, audience, entryId, next.gaokao, next.mock)
        }
      }
    }
    if (drifted) {
      markDirty([entryId])
      // Counted for the alert watcher (the writer reads it after each reconcile): drift is a bug signal.
      const log = JSON.parse(meta('stat_drift') ?? '{"count":0,"recent":[]}')
      log.count++
      log.recent = [...log.recent, { entryId, at: new Date(now()).toISOString() }].slice(-20)
      setMeta('stat_drift', JSON.stringify(log))
    }
  }

  // ---- Drift audit: an entry recomputed whole, compared with what the deltas left. ----
  const storedCounts = entryId => {
    const stats = q('SELECT * FROM entry_stat WHERE entry_id = ? ORDER BY audience').all(entryId)
      .map(row => ({ ...row, by_year_json: sortedJson(row.by_year_json), by_group_type_json: sortedJson(row.by_group_type_json) }))
    const senses = q('SELECT sense_id, audience, gaokao, mock FROM sense_stat WHERE entry_id = ? ORDER BY sense_id, audience').all(entryId)
    return JSON.stringify({ stats: stats.map(row => ({ ...row })), senses: senses.map(row => ({ ...row })) })
  }
  const plannedCounts = (entryId, totals) => {
    const stats = []
    const senses = []
    for (const audience of ['all', 'public']) {
      const stat = totals[audience]
      if (!stat.gaokao && !stat.mock) continue
      stats.push({ entry_id: entryId, audience, gaokao: stat.gaokao, mock: stat.mock, gaokao_recent5: stat.recent,
        papers: stat.papers.size, unassigned_gaokao: stat.unassigned.gaokao, unassigned_mock: stat.unassigned.mock,
        by_year_json: sortedJson(JSON.stringify(stat.byYear)), by_group_type_json: sortedJson(JSON.stringify(stat.byGroupType)) })
      for (const [senseId, counts] of stat.senses) senses.push({ sense_id: senseId, audience, gaokao: counts.gaokao, mock: counts.mock })
    }
    senses.sort((a, b) => compareText(a.sense_id, b.sense_id) || compareText(a.audience, b.audience))
    return JSON.stringify({ stats, senses })
  }
  // Checks up to `limit` entries after the meta cursor (wrapping), fixing any that differ. Generator: yields
  // between pages of rows; each fix is its own short transaction. Returns { checked, fixed, wrapped }.
  function* auditStatsSteps({ limit = 200 } = {}) {
    const cursor = meta('stat_audit_cursor') ?? ''
    let ids = q('SELECT DISTINCT entry_id FROM occurrence WHERE entry_id > ? ORDER BY entry_id LIMIT ?').all(cursor, limit).map(row => row.entry_id)
    let wrapped = false
    if (ids.length < limit) {
      wrapped = true
      ids = ids.concat(q('SELECT DISTINCT entry_id FROM occurrence WHERE entry_id <= ? ORDER BY entry_id LIMIT ?')
        .all(cursor, limit - ids.length).map(row => row.entry_id))
    }
    // Entries whose counts outlived their rows (an entry_stat row with no occurrence left).
    const orphans = wrapped ? q('SELECT DISTINCT entry_id FROM entry_stat WHERE entry_id NOT IN (SELECT entry_id FROM occurrence)').all().map(row => row.entry_id) : []
    const fixed = []
    let checked = 0
    for (const entryId of [...new Set([...ids, ...orphans])]) {
      const seq = writeSeq
      const steps = planEntry(entryId)
      let step = steps.next()
      while (!step.done) { yield; step = steps.next() }
      if (seq !== writeSeq) continue
      checked++
      const { flags, totals } = step.value
      if (flags.length || plannedCounts(entryId, totals) !== storedCounts(entryId)) {
        fixed.push(entryId)
        transaction(() => applyPlan(entryId, step.value))
      }
      yield
    }
    // One generation bump for the batch: caches drop once, not once per fixed entry.
    if (fixed.length) transaction(bump)
    const last = ids.at(-1)
    transaction(() => setMeta('stat_audit_cursor', wrapped || last === undefined ? '' : last))
    return { checked, fixed, wrapped }
  }

  // List indexes a file with rows still lacks; the service builds them on another connection.
  function pendingIndexes() {
    const have = new Set(q("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(row => row.name))
    return LIST_INDEXES.filter(sql => !have.has(sql.match(/INDEX IF NOT EXISTS (\w+)/)[1]))
  }
  // Entry lists read the stored representative flags, so they wait for the list indexes and for a full
  // recompute under the current rules (stats_version).
  let listsReadyCache = null
  function listsReady() {
    listsReadyCache ??= meta('stats_version') === OTTER_STATS_VERSION && pendingIndexes().length === 0
    return listsReadyCache
  }

  // Every entry that has rows or still has counts, so entries that lost all rows are cleared too.
  function statEntryIds() {
    return q(`SELECT entry_id FROM occurrence UNION SELECT entry_id FROM entry_stat UNION SELECT entry_id FROM sense_stat
      UNION SELECT entry_id FROM stat_dirty`)
      .all().map(row => row.entry_id)
  }

  function recomputeAllStats() {
    const ids = statEntryIds()
    transaction(() => {
      db.exec('DELETE FROM entry_stat; DELETE FROM sense_stat;')
      recomputeStats(ids)
      setMeta('stats_from_year', recentFrom())
      setMeta('stats_version', OTTER_STATS_VERSION)
    })
    return ids.length
  }

  const annotationFor = row => q(`SELECT sense_id, source, block_hash, surface FROM sense_annotation
    WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ? AND end_cp = ? AND entry_id = ?`)
    .get(row.paperId, row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId)
  const annotationApplies = (annotation, row, blockHash) => annotation
    && (annotation.block_hash ? annotation.block_hash === blockHash : annotation.surface === row.surface)
  // A shared option bank (七选五) is one block; older annotations name it once per question
  // (question:…#option=X), so its aliases are tried after its own locator.
  const blockAnnotation = (row, block) => {
    for (const locator of [block.locator, ...(block.aliases ?? [])]) {
      const annotation = annotationFor({ ...row, groupId: block.groupId, locator })
      if (annotationApplies(annotation, row, block.blockHash)) return annotation
    }
    return null
  }

  // Replace one paper's whole index (blocks, occurrences, strays) in one transaction, apply saved
  // sense annotations by anchor, then recompute every entry the old or new rows touch.
  function replacePaper(paper, blocks, rows, strays = [], options = {}) {
    const steps = replacePaperSteps(paper, blocks, rows, strays, options)
    for (;;) {
      const step = steps.next()
      if (step.done) return step.value
    }
  }

  // The same write, yielding every WRITE_STEP_ROWS rows inside one transaction, so the caller can give the event
  // loop back between steps (indexPaperSliced). The transaction commits after the last step; a generator that is
  // abandoned (return/throw) or fails rolls it back, so readers only ever see the whole paper or none of it.
  function* replacePaperSteps(paper, blocks, rows, strays = [], { recompute = true } = {}) {
    if (stepsOpen) throw writeOpenError()
    db.exec('BEGIN IMMEDIATE')
    stepsOpen = true
    let committed = false
    let since = 0
    const tick = () => ++since >= WRITE_STEP_ROWS ? (since = 0, true) : false
    try {
      const before = q('SELECT DISTINCT entry_id FROM occurrence WHERE paper_id = ?').all(paper.paperId).map(r => r.entry_id)
      const scopeBefore = recompute ? captureScope(paper.paperId, null) : null
      yield* deletePaperRowsSteps(paper.paperId)
      q(`INSERT INTO paper_index (paper_id, version_name, publication_digest, visibility, tier, year, title, short_title,
          matcher_version, indexed_at, status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'indexed', NULL)
        ON CONFLICT(paper_id) DO UPDATE SET version_name = excluded.version_name,
          publication_digest = excluded.publication_digest, visibility = excluded.visibility, tier = excluded.tier,
          year = excluded.year, title = excluded.title, short_title = excluded.short_title,
          matcher_version = excluded.matcher_version, indexed_at = excluded.indexed_at, status = 'indexed', error = NULL`)
        .run(paper.paperId, paper.versionName, paper.publicationDigest, paper.visibility, paper.tier, paper.year ?? null,
          paper.title, paper.shortTitle, paper.matcherVersion, new Date(now()).toISOString())
      const byKey = new Map()
      const insertBlock = q(`INSERT INTO block (paper_id, block_key, ordinal, group_id, group_type, block_kind, locator,
        paragraph_id, question_id, option_label, is_correct, text, block_hash, source_sentence_id, source_text_sha, aliases_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      for (const block of blocks) {
        byKey.set(block.blockKey, block)
        insertBlock.run(paper.paperId, block.blockKey, block.ordinal, block.groupId, block.groupType, block.blockKind,
          block.locator, block.paragraphId ?? null, block.questionId ?? null, block.optionLabel ?? null,
          block.isCorrect === null || block.isCorrect === undefined ? null : Number(block.isCorrect), block.text, block.blockHash,
          block.sourceSentenceId ?? null, block.sourceTextSha ?? null, block.aliases?.length ? JSON.stringify(block.aliases) : null)
        if (tick()) yield
      }
      // Ambiguous candidates of one position share a group; a saved annotation for one of them settles it.
      const positions = Map.groupBy(rows, row => JSON.stringify([row.blockKey, row.sentence, row.start, row.end]))
      const insert = q(`INSERT INTO occurrence (paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start,
        start_cp, end_cp, surface, entry_id, sense_id, sense_source, role, ambiguous, candidate_group, parts_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      let group = 0
      for (const candidates of positions.values()) {
        const block = byKey.get(candidates[0].blockKey)
        const annotated = candidates.map(row => blockAnnotation({ ...row, paperId: paper.paperId }, block))
        const ambiguous = candidates.some(row => row.ambiguous)
        const settled = ambiguous ? annotated.findIndex(Boolean) : -1
        const keep = settled >= 0 ? [candidates[settled]] : candidates
        const candidateGroup = ambiguous && settled < 0 ? ++group : null
        for (const row of keep) {
          const annotation = annotated[candidates.indexOf(row)]
          insert.run(paper.paperId, row.blockKey, block.groupId, block.groupType, block.ordinal, row.sentence,
            row.sentenceStart, row.start, row.end, row.surface, row.entryId, annotation?.sense_id ?? null,
            annotation?.source ?? null, roleOf(block.blockKind), Number(ambiguous && settled < 0), candidateGroup,
            row.parts ? JSON.stringify(row.parts) : null)
          if (tick()) yield
        }
      }
      const insertStray = q(`INSERT INTO stray_word (paper_id, block_key, sentence, sentence_start, start_cp, end_cp, surface,
        fold, lemma) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      for (const stray of strays) {
        insertStray.run(paper.paperId, stray.blockKey, stray.sentence, stray.sentenceStart, stray.start, stray.end,
          stray.surface, stray.fold, stray.lemma ?? null)
        if (tick()) yield
      }
      // fillStrayLemmas looks for strays without a lemma only while this is set.
      if (strays.some(stray => !stray.lemma)) setMeta('stray_lemmas_missing', '1')
      const after = new Set(rows.map(row => row.entryId))
      const touched = [...new Set([...before, ...after])]
      if (recompute) yield* applyScopeDeltaSteps(paper.paperId, null, scopeBefore, captureScope(paper.paperId, null))
      else markDirty(touched)
      setMeta('last_indexed_at', new Date(now()).toISOString())
      refreshPaperCounts(paper.paperId)
      bump()
      const result = { touched: touched.length,
        occurrences: q('SELECT occurrence_count AS n FROM paper_index WHERE paper_id = ?').get(paper.paperId).n }
      db.exec('COMMIT')
      committed = true
      writeSeq++
      return result
    } finally {
      stepsOpen = false
      if (!committed) db.exec('ROLLBACK')
    }
  }

  // Entries whose counts still need recomputing, written in the same transaction as the row
  // change, so a restart or an error before the recompute is caught up by the next reconcile.
  function markDirty(ids) {
    const insert = q('INSERT INTO stat_dirty (entry_id) VALUES (?) ON CONFLICT(entry_id) DO NOTHING')
    for (const id of ids) insert.run(id)
  }
  // In the caller's transaction, after the paper's occurrence rows changed (one paper's rows, through its index).
  function refreshPaperCounts(paperId) {
    q(`UPDATE paper_index SET occurrence_count = (SELECT COUNT(*) FROM occurrence WHERE paper_id = ?1),
      pending_count = (SELECT COUNT(*) FROM occurrence WHERE paper_id = ?1 AND sense_id IS NULL) WHERE paper_id = ?1`).run(paperId)
  }
  // Fills the counts of papers indexed before the columns existed: one paper per transaction, a yield after each.
  function* fillPaperCountsSteps() {
    let filled = 0
    if (meta('paper_counts_generation') !== meta('generation')) {
      transaction(() => {
        q('UPDATE paper_index SET occurrence_count = NULL, pending_count = NULL').run()
        setMeta('paper_counts_generation', meta('generation') ?? '0')
      })
      yield
    }
    for (const { paper_id: paperId } of q("SELECT paper_id FROM paper_index WHERE occurrence_count IS NULL AND status = 'indexed'").all()) {
      transaction(() => refreshPaperCounts(paperId))
      filled++
      yield
    }
    return { filled }
  }
  // Bumped by every write, so consumers can key caches on one value.
  // paper_counts_generation follows it: code from before the per-paper counts bumps only generation, so after a
  // rollback and a redeploy the two differ and fillPaperCountsSteps refills every paper.
  const bump = () => {
    const generation = Number(meta('generation') ?? 0) + 1
    setMeta('generation', generation)
    setMeta('paper_counts_generation', generation)
  }
  const dirtyEntryIds = () => q('SELECT entry_id FROM stat_dirty').all().map(row => row.entry_id)

  function deletePaperRows(paperId) {
    for (const _ of deletePaperRowsSteps(paperId)) { /* drain */ }
  }
  // Deletes WRITE_STEP_ROWS rows at a time, yielding between them (inside the caller's transaction).
  function* deletePaperRowsSteps(paperId) {
    for (const table of ['occurrence', 'block', 'stray_word']) {
      const del = q(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE paper_id = ? LIMIT ${WRITE_STEP_ROWS})`)
      while (Number(del.run(paperId).changes) === WRITE_STEP_ROWS) yield
      yield
    }
  }

  function removePaper(paperId, options = {}) {
    const steps = removePaperSteps(paperId, options)
    for (;;) {
      const step = steps.next()
      if (step.done) return step.value
    }
  }

  // Like replacePaperSteps: one transaction, open across the yields between batches of deleted rows.
  function* removePaperSteps(paperId, { recompute = true } = {}) {
    if (stepsOpen) throw writeOpenError()
    db.exec('BEGIN IMMEDIATE')
    stepsOpen = true
    let committed = false
    try {
      const before = q('SELECT DISTINCT entry_id FROM occurrence WHERE paper_id = ?').all(paperId).map(r => r.entry_id)
      const scopeBefore = recompute ? captureScope(paperId, null) : null
      yield
      yield* deletePaperRowsSteps(paperId)
      q('DELETE FROM paper_index WHERE paper_id = ?').run(paperId)
      if (recompute) yield* applyScopeDeltaSteps(paperId, null, scopeBefore, { rows: [], member: new Map() })
      else markDirty(before)
      bump()
      db.exec('COMMIT')
      committed = true
      writeSeq++
      return { touched: before.length }
    } finally {
      stepsOpen = false
      if (!committed) db.exec('ROLLBACK')
    }
  }

  // A paper that fails to index shows nothing (its old rows go, their entries are recomputed later),
  // and records the version that failed so it is retried hourly, not on every reconcile.
  function markPaperFailed(paper, error) {
    transaction(() => {
      markDirty(q('SELECT DISTINCT entry_id FROM occurrence WHERE paper_id = ?').all(paper.paperId).map(r => r.entry_id))
      deletePaperRows(paper.paperId)
      q(`INSERT INTO paper_index (paper_id, version_name, publication_digest, visibility, tier, year, title, short_title,
          matcher_version, indexed_at, status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'failed', ?)
        ON CONFLICT(paper_id) DO UPDATE SET version_name = excluded.version_name,
          publication_digest = excluded.publication_digest, visibility = excluded.visibility,
          matcher_version = excluded.matcher_version, status = 'failed', error = excluded.error, indexed_at = excluded.indexed_at`)
        .run(paper.paperId, paper.versionName ?? '', paper.publicationDigest ?? '', paper.visibility ?? 'staff', paper.tier ?? 'mock',
          paper.year ?? null, paper.title ?? paper.paperId, paper.shortTitle ?? paper.paperId, paper.matcherVersion ?? '',
          new Date(now()).toISOString(), String(error?.message ?? error).slice(0, 500))
      bump()
    })
  }

  // rows: [{ paperId, blockKey | (groupId + locator), sentence, start, end, entryId, senseId, blockHash? }]
  function writeSenseAnnotations(rows, { source, ruleVersion = null, recompute = true } = {}) {
    if (!['agent', 'neighbor', 'single-sense', 'editor', 'legacy', 'legacy-moved'].includes(source)) throw new TypeError(`unknown annotation source ${source}`)
    const accepted = []
    const rejected = []
    const touched = new Set()
    const at = new Date(now()).toISOString()
    const blockOf = input => input.blockKey ? q('SELECT * FROM block WHERE paper_id = ? AND block_key = ?').get(input.paperId, input.blockKey)
      : q('SELECT * FROM block WHERE paper_id = ? AND group_id = ? AND locator = ?').get(input.paperId, input.groupId, input.locator)
    // One paper at a time: its positions are read, written and their counts moved before the next paper's, so a
    // shared text annotated in two papers of one batch is never read half-written.
    const writePaper = paperRows => {
      const positions = new Map()
      if (recompute) {
        for (const input of paperRows) {
          const block = input.paperId && blockOf(input)
          if (!block || ![input.sentence, input.start, input.end].every(Number.isInteger)) continue
          positions.set(JSON.stringify([block.block_key, input.sentence, input.start, input.end]),
            [block.block_key, input.sentence, input.start, input.end])
        }
      }
      const scope = positions.size ? captureScope(paperRows[0].paperId, [...positions.values()]) : null
      for (const input of paperRows) {
        const block = input.blockKey ? q('SELECT * FROM block WHERE paper_id = ? AND block_key = ?').get(input.paperId, input.blockKey)
          : q('SELECT * FROM block WHERE paper_id = ? AND group_id = ? AND locator = ?').get(input.paperId, input.groupId, input.locator)
        const groupId = block?.group_id ?? input.groupId
        const locator = block?.locator ?? input.locator
        if (!groupId || !locator || !input.entryId || typeof input.senseId !== 'string'
          || !input.senseId.startsWith(`${input.entryId}#`)
          || ![input.sentence, input.start, input.end].every(Number.isInteger)) {
          rejected.push({ row: input, reason: 'incomplete' })
          continue
        }
        if (block && input.blockHash && block.block_hash !== input.blockHash) {
          rejected.push({ row: input, reason: 'blockHashMismatch' })
          continue
        }
        q(`INSERT INTO sense_annotation (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, surface, block_hash,
            sense_id, source, rule_version, annotated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id) DO UPDATE SET
            sense_id = excluded.sense_id, source = excluded.source, rule_version = excluded.rule_version,
            block_hash = COALESCE(excluded.block_hash, sense_annotation.block_hash),
            surface = COALESCE(excluded.surface, sense_annotation.surface), annotated_at = excluded.annotated_at`)
          .run(input.paperId, groupId, locator, input.sentence, input.start, input.end, input.entryId, input.surface ?? null,
            input.blockHash ?? block?.block_hash ?? null, input.senseId, source, ruleVersion, at)
        accepted.push(input)
        if (!block) continue
        const position = [input.paperId, block.block_key, input.sentence, input.start, input.end]
        const hit = q(`SELECT id, candidate_group FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ?
          AND start_cp = ? AND end_cp = ? AND entry_id = ?`).get(...position, input.entryId)
        if (!hit) continue
        if (hit.candidate_group !== null) {
          for (const other of q(`SELECT DISTINCT entry_id FROM occurrence WHERE paper_id = ? AND candidate_group = ?`)
            .all(input.paperId, hit.candidate_group)) touched.add(other.entry_id)
          q('DELETE FROM occurrence WHERE paper_id = ? AND candidate_group = ? AND id <> ?').run(input.paperId, hit.candidate_group, hit.id)
        }
        q('UPDATE occurrence SET sense_id = ?, sense_source = ?, ambiguous = 0, candidate_group = NULL WHERE id = ?')
          .run(input.senseId, source, hit.id)
        touched.add(input.entryId)
      }
      if (scope) {
        const paperId = paperRows[0].paperId
        drain(applyScopeDeltaSteps(paperId, [...positions.values()], scope, captureScope(paperId, [...positions.values()])))
      }
      if (paperRows[0].paperId) refreshPaperCounts(paperRows[0].paperId)
    }
    const write = () => {
      for (const paperRows of Map.groupBy(rows, input => input.paperId).values()) writePaper(paperRows)
      if (!recompute) markDirty([...touched])
      if (accepted.length) bump()
    }
    transaction(write)
    return { accepted: accepted.length, rejected, touched: touched.size }
  }

  function syncEntries(entries) {
    for (const _ of syncEntriesSteps(entries)) { /* drain */ }
  }
  // One transaction per WRITE_STEP_ROWS entries, yielding between them; the digest is written last.
  function* syncEntriesSteps(entries) {
    const version = [...entries.values()].map(entry => `${entry.entryId}@${entry.version ?? 0}`).sort().join('|')
    const upsert = q(`INSERT INTO entry (entry_id, kind, headword, lists_json, out_of_syllabus, data_version)
      VALUES (?, ?, ?, ?, 0, ?) ON CONFLICT(entry_id) DO UPDATE SET kind = excluded.kind, headword = excluded.headword,
      lists_json = excluded.lists_json, data_version = excluded.data_version`)
    const all = [...entries.values()]
    for (let at = 0; at < all.length; at += WRITE_STEP_ROWS) {
      transaction(() => {
        for (const entry of all.slice(at, at + WRITE_STEP_ROWS)) {
          upsert.run(entry.entryId, entry.kind, entry.headword, JSON.stringify(entry.lists ?? []), String(entry.version ?? 0))
        }
      })
      yield
    }
    transaction(() => {
      for (const { entry_id: id } of q('SELECT entry_id FROM entry').all()) {
        if (!entries.has(id)) q('DELETE FROM entry WHERE entry_id = ?').run(id)
      }
      setMeta('entries_digest', String(version.length) + ':' + entries.size)
    })
  }

  // ---- reads ----
  const paperRow = (paperId, viewer) => q(`SELECT * FROM paper_index p WHERE p.paper_id = ? AND p.status = 'indexed'
    AND ${visibleSql(viewer)}`).get(paperId)

  function listPaperOccurrences(paperId, { viewer } = {}) {
    const paper = paperRow(paperId, viewer)
    if (!paper) return null
    const blocks = q('SELECT * FROM block WHERE paper_id = ? ORDER BY ordinal').all(paperId)
      .filter(block => viewer?.answers || block.block_kind !== 'answer')
      .map(block => ({ ...blockLocation(block), locator: block.locator, text: block.text, blockHash: block.block_hash }))
    const rows = q(`SELECT o.*, b.block_kind, b.locator, b.paragraph_id, b.question_id, b.option_label, b.is_correct, b.block_hash,
      b.source_sentence_id, b.source_text_sha FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE o.paper_id = ? ORDER BY o.ordinal, o.sentence, o.start_cp, o.end_cp, o.entry_id`).all(paperId)
      .filter(row => viewer?.answers || row.role !== 'answer')
      .map(row => occurrenceRow(row, viewer))
    return { paper: paperSummary(paper), blocks, rows }
  }

  function listPaperStrays(paperId, { viewer } = {}) {
    if (!paperRow(paperId, viewer)) return null
    return q(`SELECT s.*, b.group_id, b.group_type, b.block_kind, b.paragraph_id, b.question_id, b.option_label,
        b.source_sentence_id, b.source_text_sha FROM stray_word s
      JOIN block b ON b.paper_id = s.paper_id AND b.block_key = s.block_key
      WHERE s.paper_id = ? ORDER BY b.ordinal, s.sentence, s.start_cp`).all(paperId)
      .filter(row => viewer?.answers || row.block_kind !== 'answer')
      .map(row => ({ ...blockLocation(row), role: roleOf(row.block_kind), sentence: row.sentence,
        sentenceStart: row.sentence_start, start: row.start_cp, end: row.end_cp, surface: row.surface, fold: row.fold,
        lemma: row.lemma ?? null }))
  }

  function getSentence(paperId, blockKey, sentence, { viewer } = {}) {
    if (!paperRow(paperId, viewer)) return null
    const block = q('SELECT text, block_kind FROM block WHERE paper_id = ? AND block_key = ?').get(paperId, blockKey)
    if (!block || (block.block_kind === 'answer' && !viewer?.answers)) return null
    const bounds = q(`SELECT DISTINCT sentence, sentence_start FROM (
        SELECT sentence, sentence_start FROM occurrence WHERE paper_id = ? AND block_key = ?
        UNION SELECT sentence, sentence_start FROM stray_word WHERE paper_id = ? AND block_key = ?)
      ORDER BY sentence`).all(paperId, blockKey, paperId, blockKey)
    const own = bounds.find(item => item.sentence === sentence)
    if (!own) return null
    const next = bounds.find(item => item.sentence > sentence)
    return sentenceFrom(block.text, own.sentence_start, next?.sentence_start)
  }

  function statOf(row, senses) {
    return {
      gaokao: row.gaokao, mock: row.mock, gaokaoRecent5: row.gaokao_recent5, papers: row.papers,
      byYear: parseJson(row.by_year_json, {}), byGroupType: parseJson(row.by_group_type_json, {}),
      unassigned: { gaokao: row.unassigned_gaokao, mock: row.unassigned_mock }, senses,
    }
  }

  function entryStats(entryIds, { viewer } = {}) {
    const audience = audienceOf(viewer)
    const result = {}
    for (const entryId of new Set(entryIds)) {
      const row = q('SELECT * FROM entry_stat WHERE entry_id = ? AND audience = ?').get(entryId, audience)
      if (!row) continue
      const senses = Object.fromEntries(q('SELECT sense_id, gaokao, mock FROM sense_stat WHERE entry_id = ? AND audience = ?')
        .all(entryId, audience).map(sense => [sense.sense_id, { gaokao: sense.gaokao, mock: sense.mock }]))
      result[entryId] = statOf(row, senses)
    }
    return result
  }

  function entryFilters(entryId, { viewer, tier, yearFrom, yearTo, groupType, senseId, role } = {}) {
    const where = ['o.entry_id = ?', visibleSql(viewer), answerSql(viewer)]
    const params = [entryId]
    if (tier === 'gaokao' || tier === 'mock') { where.push('p.tier = ?'); params.push(tier) }
    if (Number.isInteger(Number(yearFrom)) && yearFrom !== null && yearFrom !== undefined && yearFrom !== '') { where.push('p.year >= ?'); params.push(Number(yearFrom)) }
    if (Number.isInteger(Number(yearTo)) && yearTo !== null && yearTo !== undefined && yearTo !== '') { where.push('p.year <= ?'); params.push(Number(yearTo)) }
    if (GROUP_TYPES.includes(groupType)) { where.push('o.group_type = ?'); params.push(groupType) }
    if (senseId === null) where.push('o.sense_id IS NULL')
    else if (typeof senseId === 'string' && senseId) { where.push('o.sense_id = ?'); params.push(senseId) }
    if (['passage', 'stem', 'option', 'answer'].includes(role)) { where.push('o.role = ?'); params.push(role) }
    return { where: where.join(' AND '), params }
  }

  // Correlated next_start is only worth computing for the rows a page returns, so callers pick ids first.
  const occurrenceSelect = `SELECT o.*, b.block_kind, b.locator, b.paragraph_id, b.question_id, b.option_label, b.is_correct,
      b.block_hash, b.source_sentence_id, b.source_text_sha, b.text AS block_text, p.version_name, p.title, p.short_title, p.tier, p.year, p.visibility,
      (SELECT MIN(n.sentence_start) FROM occurrence n WHERE n.paper_id = o.paper_id AND n.block_key = o.block_key
        AND n.sentence > o.sentence) AS next_start
    FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
    JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key`
  const rowsById = ids => ids.map(id => q(`${occurrenceSelect} WHERE o.id = ?`).get(id)).filter(Boolean)
  const inOrder = (ids, rows) => {
    const byId = new Map(rows.map(row => [row.id, row]))
    return ids.map(id => byId.get(id)).filter(Boolean)
  }

  function withSentence(row, viewer) {
    return {
      paperId: row.paper_id, versionName: row.version_name, paperTitle: row.title, shortTitle: row.short_title,
      tier: row.tier, year: row.year ?? null, visibility: row.visibility,
      ...occurrenceRow(row, viewer),
      sentenceText: sentenceFrom(row.block_text, row.sentence_start, row.next_start ?? undefined),
    }
  }

  // The same text at the same place in several papers is listed once, at its representative: the stats
  // recompute flags it per audience (rep_public, rep_all), chosen before any tier or year filter. alsoIn names
  // the other papers this viewer can see, looked up only for the rows returned.
  const repSql = viewer => viewer?.staff ? 'o.rep_all = 1' : 'o.rep_public = 1'
  const copiesOf = (row, viewer) => q(`SELECT DISTINCT p.paper_id AS paperId, p.short_title AS shortTitle
      FROM block b JOIN occurrence o ON o.paper_id = b.paper_id AND o.block_key = b.block_key
      JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
      WHERE b.block_hash = ? AND +o.entry_id = ? AND o.sentence = ? AND o.start_cp = ? AND o.end_cp = ?
        AND (b.block_kind = 'answer') = ? AND o.paper_id <> ? AND ${visibleSql(viewer)} ORDER BY p.paper_id`)
    .all(row.block_hash, row.entry_id, row.sentence, row.start_cp, row.end_cp, row.block_kind === 'answer' ? 1 : 0, row.paper_id)
  const alsoIn = (row, viewer) => [...row.block_text].length >= OTTER_DEDUPE_MIN_CHARS
    ? copiesOf(row, viewer).map(item => ({ ...item })) : []

  function listEntryOccurrences(entryId, options = {}) {
    if (!listsReady()) return { total: 0, facets: { tier: {}, years: {}, groupTypes: {}, senses: {}, roles: {} }, items: [], nextCursor: null, pending: true }
    const { viewer, cursor, limit } = options
    const filtered = entryFilters(entryId, options)
    const where = `${filtered.where} AND ${repSql(viewer)}`
    const params = filtered.params
    const size = pageSize(limit)
    const offset = decodeCursor(cursor)
    // One scan groups by all five facet columns at once (facets skip ambiguous rows); the few combinations are
    // summed per facet here, and give the total too when no filter narrows the list.
    const base = entryFilters(entryId, { viewer })
    const combos = q(`SELECT p.tier AS tier, p.year AS years, o.group_type AS groupTypes, o.sense_id AS senses,
        o.role AS roles, o.ambiguous AS ambiguous, COUNT(*) AS n FROM occurrence o JOIN paper_index p
        ON p.paper_id = o.paper_id AND p.status = 'indexed' WHERE ${base.where} AND ${repSql(viewer)}
      GROUP BY 1, 2, 3, 4, 5, 6`).all(...base.params)
    const facets = { tier: {}, years: {}, groupTypes: {}, senses: {}, roles: {} }
    for (const combo of combos) {
      if (combo.ambiguous) continue
      for (const name of Object.keys(facets)) {
        const key = combo[name]
        if (key !== null) facets[name][key] = (facets[name][key] ?? 0) + combo.n
      }
    }
    const total = filtered.where === base.where && filtered.params.length === base.params.length
      ? combos.reduce((sum, combo) => sum + combo.n, 0)
      : q(`SELECT COUNT(*) AS n FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id
      AND p.status = 'indexed' WHERE ${where}`).get(...params).n
    const ids = q(`SELECT o.id FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
      WHERE ${where}
      ORDER BY CASE p.tier WHEN 'gaokao' THEN 0 ELSE 1 END, p.year IS NULL, p.year DESC, o.paper_id, o.ordinal,
        o.sentence, o.start_cp LIMIT ? OFFSET ?`).all(...params, size, offset).map(row => row.id)
    const items = inOrder(ids, rowsById(ids)).map(row => ({ ...withSentence(row, viewer), alsoIn: alsoIn(row, viewer) }))
    return { total, facets, items, nextCursor: offset + items.length < total ? encodeCursor(offset + items.length) : null }
  }

  // 一个义项的例句候选，分页（词条页补例句，BUB-479）。按 (sense_id, entry_id) 索引以 id 递增翻页，每页最多读 page 行，
  // 在这一页里按可见性、答案隔离、同文去重、非歧义筛（和 listEntryOccurrences 同口径），只回轻量的行（id、role、tier、year）；
  // 调用方页与页之间让出，凑够了就停。不算分面、不数总数。after 是上一页最后读到的 id，done 表示这个义项读完了。
  function pageSenseOccurrences(entryId, senseId, { viewer, after = 0, page = 200 } = {}) {
    if (!listsReady()) return { pending: true, rows: [], after, done: true }
    if (typeof senseId !== 'string' || !senseId) return { pending: false, rows: [], after, done: true }
    const size = Math.max(1, Math.min(1000, Number(page) || 200))
    const ids = q('SELECT id FROM occurrence WHERE sense_id = ? AND entry_id = ? AND id > ? ORDER BY id LIMIT ?')
      .all(senseId, entryId, Number(after) || 0, size).map(row => row.id)
    if (!ids.length) return { pending: false, rows: [], after, done: true }
    const rows = q(`SELECT o.id, o.role, p.tier, p.year FROM occurrence o
        JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
      WHERE o.id IN (SELECT value FROM json_each(?)) AND o.ambiguous = 0
        AND ${visibleSql(viewer)} AND ${answerSql(viewer)} AND ${repSql(viewer)}`).all(JSON.stringify(ids))
    return { pending: false, rows, after: ids.at(-1), done: ids.length < size }
  }

  // 补例句：把挑中的几行读成带句子的行。可见性、答案隔离再核一遍（不信任调用方给的 id）。
  // 翻页和回读之间会让出：这期间判义写回可能改了某行的义项、重建的卷可能复用了 id，所以回读时再核一次词条和义项。
  function senseOccurrencesById(entryId, senseId, ids, { viewer } = {}) {
    const wanted = (Array.isArray(ids) ? ids : []).filter(Number.isInteger).slice(0, 20)
    if (!wanted.length || typeof senseId !== 'string' || !senseId) return []
    const allowed = new Set(q(`SELECT o.id FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
      WHERE o.id IN (SELECT value FROM json_each(?)) AND o.entry_id = ? AND o.sense_id = ? AND o.ambiguous = 0
        AND ${visibleSql(viewer)} AND ${answerSql(viewer)}`)
      .all(JSON.stringify(wanted), entryId, senseId).map(row => row.id))
    const kept = wanted.filter(id => allowed.has(id))
    return inOrder(kept, rowsById(kept)).map(row => withSentence(row, viewer))
  }

  // One row per question group, counted in SQL; snippets and alsoIn only for the groups returned.
  function listEntryPassages(entryId, { viewer, tier, groupType, yearFrom, limit = 100 } = {}) {
    if (!listsReady()) return { total: 0, items: [], pending: true }
    const filtered = entryFilters(entryId, { viewer, tier, groupType, yearFrom })
    const where = `${filtered.where} AND ${repSql(viewer)} AND o.ambiguous = 0`
    const from = `FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed' WHERE ${where}`
    // All groups come back (one row each, a few thousand at most for the commonest words): their count is the
    // total, and only the first page gets snippets and alsoIn.
    const allGroups = q(`SELECT o.paper_id, o.group_id, MIN(o.group_type) AS group_type, COUNT(*) AS hits,
        MIN(p.tier) AS tier, MIN(p.year) AS year, MIN(p.visibility) AS visibility, MIN(p.title) AS title,
        MIN(p.short_title) AS short_title ${from}
      GROUP BY o.paper_id, o.group_id
      ORDER BY CASE MIN(p.tier) WHEN 'gaokao' THEN 0 ELSE 1 END, MIN(p.year) IS NULL, MIN(p.year) DESC, o.paper_id,
        MIN(o.ordinal)`).all(...filtered.params)
    const total = allGroups.length
    const groups = allGroups.slice(0, pageSize(limit, 100))
    // Snippet: the group's first passage hit, else its first hit.
    const firstOf = q(`SELECT o.id FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
      WHERE ${where} AND o.paper_id = ? AND o.group_id = ?
      ORDER BY o.role <> 'passage', o.ordinal, o.sentence, o.start_cp LIMIT 1`)
    // Other papers (that this viewer can see) holding the same long text at a place this group lists.
    const copiesOfGroup = q(`SELECT DISTINCT p2.paper_id AS paperId, p2.short_title AS shortTitle
      FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
      JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      JOIN block b2 ON b2.block_hash = b.block_hash AND b2.paper_id <> b.paper_id
        AND (b2.block_kind = 'answer') = (b.block_kind = 'answer')
      JOIN occurrence o2 ON o2.paper_id = b2.paper_id AND o2.block_key = b2.block_key AND +o2.entry_id = o.entry_id
        AND o2.sentence = o.sentence AND o2.start_cp = o.start_cp AND o2.end_cp = o.end_cp
      JOIN paper_index p2 ON p2.paper_id = o2.paper_id AND p2.status = 'indexed'
      WHERE ${where} AND o.paper_id = ? AND o.group_id = ?
        AND length(b.text) >= ${OTTER_DEDUPE_MIN_CHARS} AND ${visibleSql(viewer, 'p2')}
      ORDER BY p2.paper_id`)
    const items = groups.map(group => {
      const [first] = rowsById(firstOf.all(...filtered.params, group.paper_id, group.group_id).map(row => row.id))
      const also = new Map(copiesOfGroup.all(...filtered.params, group.paper_id, group.group_id).map(item => [item.paperId, { ...item }]))
      return {
        paperId: group.paper_id, paperTitle: group.title, shortTitle: group.short_title, year: group.year ?? null,
        tier: group.tier, groupId: group.group_id, groupType: group.group_type, hits: group.hits, visibility: group.visibility,
        snippet: sentenceFrom(first.block_text, first.sentence_start, first.next_start ?? undefined),
        alsoIn: [...also.values()].sort((a, b) => a.paperId.localeCompare(b.paperId)),
      }
    })
    return { total, items }
  }

  function frequencyBoard({ viewer, sort = 'recent5', kind = null, entryIds = null, offset = 0, limit = 50 } = {}) {
    const where = ['s.audience = ?']
    const params = [audienceOf(viewer)]
    if (kind === 'word' || kind === 'phrase') { where.push('e.kind = ?'); params.push(kind) }
    if (Array.isArray(entryIds)) { where.push('s.entry_id IN (SELECT value FROM json_each(?))'); params.push(JSON.stringify(entryIds)) }
    const order = { recent5: 's.gaokao_recent5 DESC, s.gaokao DESC, s.mock DESC', gaokao: 's.gaokao DESC, s.gaokao_recent5 DESC, s.mock DESC',
      mock: 's.mock DESC, s.gaokao DESC' }[sort] ?? 's.gaokao_recent5 DESC, s.gaokao DESC, s.mock DESC'
    const from = `FROM entry_stat s LEFT JOIN entry e ON e.entry_id = s.entry_id WHERE ${where.join(' AND ')}`
    const total = q(`SELECT COUNT(*) AS n ${from}`).get(...params).n
    const items = q(`SELECT s.*, e.kind, e.headword ${from} ORDER BY ${order}, s.entry_id LIMIT ? OFFSET ?`)
      .all(...params, pageSize(limit), Math.max(0, Number.parseInt(offset, 10) || 0))
      .map(row => ({ entryId: row.entry_id, headword: row.headword ?? null, kind: row.kind ?? null,
        ...statOf(row, undefined), senses: undefined }))
    return { total, asOf: meta('last_indexed_at'), items }
  }

  // ---- incremental rebuild (contract §8.1): what each entry gives the matcher, and which papers a change reaches ----
  function matchKeys() {
    return new Map(q('SELECT entry_id, fp, keys_json FROM entry_match_key').all()
      .map(row => [row.entry_id, { fp: row.fp, keys: JSON.parse(row.keys_json) }]))
  }
  const hasMatchKeys = () => Boolean(q('SELECT 1 FROM entry_match_key LIMIT 1').get())
  // One transaction: the papers a change reaches are marked stale (the reconcile rebuilds them) together with the
  // new keys, so a crash leaves either both or neither. restamp moves papers built under the old whole-entry-set
  // version to the algorithm version without rebuilding them (the one-time switch to incremental rebuilds).
  function applyMatchKeys(next, { stale = [], algorithm, restamp = null }) {
    const old = matchKeys()
    const upsert = q(`INSERT INTO entry_match_key (entry_id, fp, keys_json) VALUES (?, ?, ?)
      ON CONFLICT(entry_id) DO UPDATE SET fp = excluded.fp, keys_json = excluded.keys_json`)
    const mark = q("UPDATE paper_index SET matcher_version = 'stale' WHERE paper_id = ?")
    transaction(() => {
      for (const paperId of stale) mark.run(paperId)
      if (restamp) q('UPDATE paper_index SET matcher_version = ? WHERE matcher_version = ?').run(algorithm, restamp)
      for (const [id, key] of next) if (old.get(id)?.fp !== key.fp) upsert.run(id, key.fp, JSON.stringify(key.keys))
      for (const id of old.keys()) if (!next.has(id)) q('DELETE FROM entry_match_key WHERE entry_id = ?').run(id)
      setMeta('match_algorithm', algorithm)
    })
  }
  const transcriptPapers = () => q("SELECT DISTINCT paper_id FROM block WHERE block_kind = 'transcript'").all().map(row => row.paper_id)
  // Papers whose text could match any of the key sets: a set matches when the paper has every one of its tokens
  // (cut and folded as the matcher does). A superset of what the matcher finds, so no affected paper is missed.
  // A page of blocks per step; an empty set reaches every paper.
  function* papersWithTokensSteps(sets) {
    if (sets.some(set => set.length === 0)) return new Set(q('SELECT paper_id FROM paper_index').all().map(row => row.paper_id))
    const wanted = new Set(sets.flat())
    const seen = new Map()
    const page = q('SELECT rowid AS r, paper_id, text FROM block WHERE rowid > ? ORDER BY rowid LIMIT 200')
    let after = 0
    for (;;) {
      const rows = page.all(after)
      if (!rows.length) break
      after = rows.at(-1).r
      for (const row of rows) {
        for (const [token] of tokens(row.text)) {
          const word = fold(token)
          if (!wanted.has(word)) continue
          if (!seen.has(row.paper_id)) seen.set(row.paper_id, new Set())
          seen.get(row.paper_id).add(word)
        }
      }
      yield
    }
    return new Set([...seen].filter(([, words]) => sets.some(set => set.every(word => words.has(word)))).map(([paperId]) => paperId))
  }

  function indexedPapers() {
    return new Map(q('SELECT * FROM paper_index').all().map(row => [row.paper_id, {
      versionName: row.version_name, publicationDigest: row.publication_digest, visibility: row.visibility,
      matcherVersion: row.matcher_version, status: row.status,
    }]))
  }

  return {
    get available() { return true },
    get ready() { return meta('index_enabled') === '1' },
    readOnly,
    db,
    meta,
    setMeta: readOnly ? null : setMeta,
    status() {
      return {
        ready: meta('index_enabled') === '1',
        listsReady: listsReady(),
        papers: q("SELECT COUNT(*) AS n FROM paper_index WHERE status = 'indexed'").get().n,
        failed: q("SELECT COUNT(*) AS n FROM paper_index WHERE status = 'failed'").get().n,
        occurrences: q('SELECT COUNT(*) AS n FROM occurrence').get().n,
        matcherVersion: meta('matcher_version'),
        asOf: meta('last_indexed_at'),
        generation: Number(meta('generation') ?? 0),
      }
    },
    get generation() { return Number(meta('generation') ?? 0) },
    replacePaper, replacePaperSteps, writeOpen: () => stepsOpen, removePaper, removePaperSteps, fillPaperCountsSteps, markPaperFailed, recomputeStats, recomputeStatsSteps, recomputeAllStats, auditStatsSteps, writeSenseAnnotations,
    syncEntries, syncEntriesSteps, indexedPapers, matchKeys, hasMatchKeys, applyMatchKeys, transcriptPapers,
    papersWithTokensSteps, recentFrom, statEntryIds, dirtyEntryIds, pendingIndexes, listsReady,
    indexesBuilt() { listsReadyCache = null },
    listPaperOccurrences, listPaperStrays, getSentence, entryStats, listEntryOccurrences, pageSenseOccurrences, senseOccurrencesById, listEntryPassages, frequencyBoard,
    close() { db.close() },
  }
}

// 同一段原文（块哈希相同）在多份卷里只算一次，代表按这个顺序选：真题优先于模拟，公开优先于软发布，
// 年份早的，再按 paperId、块。public 和 all 两套统计各自只在看得到的卷里选代表。已定的行先于歧义行
// （统计只数已定的行，读侧也要选同一个代表）。
// Same order as SQL `o.ambiguous, tier gaokao first, public first, COALESCE(year, 9999), paper_id, block_key,
// sentence, start_cp, end_cp`; strings compare by code point, which is SQLite's byte order for UTF-8.
function compareText(a, b) {
  if (a === b) return 0
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    const x = a.codePointAt(i)
    const y = b.codePointAt(j)
    if (x !== y) return x < y ? -1 : 1
    i += x > 0xffff ? 2 : 1
    j += y > 0xffff ? 2 : 1
  }
  return a.length < b.length ? -1 : a.length > b.length ? 1 : 0
}
function representativeBefore(a, b) {
  return (a.ambiguous - b.ambiguous)
    || ((a.tier === 'gaokao' ? 0 : 1) - (b.tier === 'gaokao' ? 0 : 1))
    || ((a.visibility === 'public' ? 0 : 1) - (b.visibility === 'public' ? 0 : 1))
    || ((a.year ?? 9999) - (b.year ?? 9999))
    || compareText(a.paper_id, b.paper_id) || compareText(a.block_key, b.block_key)
    || (a.sentence - b.sentence) || (a.start_cp - b.start_cp) || (a.end_cp - b.end_cp)
}
// Indexes the entry lists need (representative flags, alsoIn lookups by block hash, next sentence start).
const LIST_INDEXES = [
  'CREATE INDEX IF NOT EXISTS occurrence_rep_public ON occurrence (entry_id, rep_public, paper_id)',
  'CREATE INDEX IF NOT EXISTS occurrence_rep_all ON occurrence (entry_id, rep_all, paper_id)',
  'CREATE INDEX IF NOT EXISTS block_hash ON block (block_hash)',
  'CREATE INDEX IF NOT EXISTS occurrence_block ON occurrence (paper_id, block_key, sentence)',
]
// Rows a recompute reads before yielding (about 3 ms on the 288-paper test index).
// Rows one step of replacePaperSteps writes or deletes before it yields.
const WRITE_STEP_ROWS = 250
const RECOMPUTE_PAGE_ROWS = 500
// Rows a position delta handles in memory before it yields.
const DELTA_PAGE_ROWS = 1000
// Changed flags written per transaction (about 5 ms there).
const FLAG_WRITE_ROWS = 500
export const OTTER_STATS_VERSION = 'stats-5-dedupe-flags'
// 原文不足这么多字符的块（完形、七选五的单词选项等）不参与去重，各卷各算：「当过几次完形选项」要数得对。
export const OTTER_DEDUPE_MIN_CHARS = 40
// Answer text dedupes only against answer text, so one set of flags serves viewers with and without answers.
const DEDUPE_KEY = `CASE WHEN length(b.text) >= ${OTTER_DEDUPE_MIN_CHARS}
    THEN (CASE WHEN b.block_kind = 'answer' THEN 'a' ELSE 't' END) || b.block_hash
  ELSE o.paper_id || char(31) || o.block_key END`

function blankStat() {
  return { gaokao: 0, mock: 0, recent: 0, papers: new Set(), unassigned: { gaokao: 0, mock: 0 }, byYear: {},
    byGroupType: {}, senses: new Map() }
}

// sign -1 takes a row back out (position deltas).
function addToStat(stat, row, fromYear, sign = 1) {
  const tier = row.tier === 'gaokao' ? 'gaokao' : 'mock'
  stat[tier] += sign
  if (!row.sense_id) stat.unassigned[tier] += sign
  else {
    if (!stat.senses.has(row.sense_id)) stat.senses.set(row.sense_id, { gaokao: 0, mock: 0 })
    stat.senses.get(row.sense_id)[tier] += sign
  }
  if (tier !== 'gaokao') return
  if (row.year) stat.byYear[row.year] = (stat.byYear[row.year] ?? 0) + sign
  if (row.year && row.year >= fromYear) stat.recent += sign
  stat.byGroupType[row.group_type] = (stat.byGroupType[row.group_type] ?? 0) + sign
}

// JSON of an object with its keys sorted (counts compared regardless of insertion order).
function sortedJson(text) {
  const object = JSON.parse(text)
  return JSON.stringify(Object.fromEntries(Object.keys(object).sort().map(key => [key, object[key]])))
}

// Before production backfill (Owner authorization) there is no file: every read is empty and
// callers fall back to the dictionary data shipped in git.
export function emptyOtterIndex(reason) {
  const nothing = () => null
  return {
    available: false, ready: false, reason, readOnly: true, db: null,
    status: () => ({ ready: false, papers: 0, failed: 0, occurrences: 0, matcherVersion: null, asOf: null, generation: 0, reason }),
    generation: 0,
    listPaperOccurrences: nothing, listPaperStrays: nothing, getSentence: nothing, entryStats: () => ({}),
    listEntryOccurrences: () => ({ total: 0, facets: { tier: {}, years: {}, groupTypes: {}, senses: {}, roles: {} }, items: [], nextCursor: null }),
    listEntryPassages: () => ({ total: 0, items: [] }),
    pageSenseOccurrences: () => ({ pending: true, rows: [], after: 0, done: true }),
    senseOccurrencesById: () => [],
    frequencyBoard: () => ({ total: 0, asOf: null, items: [] }),
    indexedPapers: () => new Map(),
    listsReady: () => false, pendingIndexes: () => [],
    close() {},
  }
}
