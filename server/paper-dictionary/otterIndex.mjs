import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isMainThread } from 'node:worker_threads'
import { nounPossessiveBase } from '../../shared/paper-dictionary/nounPossessive.mjs'
import { withoutAccents } from '../../shared/paper-dictionary/spelledForms.mjs'
import { applyNameMarks, blockNames, migrateNameMarks, nameNear as nameNearIn, namedPlaces, placeKey, planNameMarks, sensePlaces, sentenceHasName } from './nameMarks.mjs'
import { applySenseSwitches, migrateSenseSwitch, planSenseSwitches } from './senseSwitch.mjs'
import { indexRangeOf } from '../../shared/paper-selection/indexText.mjs'
import { clozeBlank } from './clozeBlank.mjs'
import { isCutAtTitle } from './exampleRules.mjs'
import { knownTier } from '../../shared/paper-dictionary/strayWord.mjs'
import { CURRICULUM_DERIVED_LIST, CURRICULUM_ROOT_LIST, fold, tokens } from './otterMatch.mjs'
import { coveredByParts, judgedPhraseParts } from './phraseCover.mjs'
import { legacyBlocks, matchMovedBlocks, placeMover, sentenceSpans } from './placeMoves.mjs'
import { changedBlankSentences, createTextMover } from './textMoves.mjs'
import { runStepsSync } from './steps.mjs'

// A continuation-writing heading (「Paragraph 1:」, also 「Paragraph 1 It was…」 with no colon): not indexed
// (otterIndexer isWritingPromptHeading) and dropped from files built before the rule (dropWritingPromptRowsSteps).
// entry.lists_json 只给看板分档用：课标词根（curriculumRoot）在这里带一个标记，levelOf 据此归「词根」档，
// 不改 entry 表结构。matcher 和已知词口径读的是 git 词条本身，不读这一列。
const storedListsOf = entry => [...entry.lists ?? [], ...entry.curriculumRoot ? [CURRICULUM_ROOT_LIST] : [],
  ...knownTier(entry) ? [CURRICULUM_DERIVED_LIST] : []]

export const PARAGRAPH_HEADING = /^\s*paragraph\s+\d+(?:\s*[:：.]|\s)/iu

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
  source_sentence_id TEXT, source_text_sha TEXT, aliases_json TEXT,
  parts_json TEXT, sentence_rule TEXT, PRIMARY KEY (paper_id, block_key));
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
  switched_json TEXT, -- the judgement of the other entry this one took the place of (senseSwitch.mjs), carried along for the undo
  PRIMARY KEY (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id));
-- Misfits (「不是这个词条」, contract §7.5): a matched row that is not this entry. Kept by anchor like sense_annotation,
-- so a re-index drops the row again; status 'revoked' keeps the record. sense_misfit_log keeps every mark and revoke,
-- and every clear of an automatic sense annotation (action 'clear', detail = the cleared sense as JSON). Senses moved
-- to another sense or back to pending (senseMoves.mjs, BUB-561) are there too: 'move', 'move-requeue', 'move-undo',
-- detail = every annotation row deleted, written or changed, which is what an undo restores from. So are senses replaced
-- by a name mark ('name-replace') and their undo ('name-undo', nameMarks.mjs, BUB-564); a judged place moved to the other
-- entry of the same spelling and its undo: 'sense-switch', 'sense-switch-undo' (senseSwitch.mjs, BUB-401).
CREATE TABLE IF NOT EXISTS sense_misfit (
  paper_id TEXT NOT NULL, group_id TEXT NOT NULL, locator TEXT NOT NULL, sentence INTEGER NOT NULL,
  start_cp INTEGER NOT NULL, end_cp INTEGER NOT NULL, entry_id TEXT NOT NULL, surface TEXT, block_hash TEXT,
  status TEXT NOT NULL, reason TEXT, actor TEXT NOT NULL, rule_version TEXT, updated_at TEXT NOT NULL,
  PRIMARY KEY (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id));
CREATE TABLE IF NOT EXISTS sense_misfit_log (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, action TEXT NOT NULL, paper_id TEXT NOT NULL, group_id TEXT NOT NULL,
  locator TEXT NOT NULL, sentence INTEGER NOT NULL, start_cp INTEGER NOT NULL, end_cp INTEGER NOT NULL,
  entry_id TEXT NOT NULL, block_hash TEXT, actor TEXT NOT NULL, reason TEXT, rule_version TEXT, detail TEXT);
-- Judged places carried to another position when their paper was matched again (placeMoves.mjs, BUB-603): its print-line
-- fragments became one block, or the sentence rule changed. kind: 'annotation', 'misfit' or 'name' = the table the row sits in
-- (new_* NULL: the place could not be carried and the row was left at its old position); 'block' = one row per fragment
-- whose places changed (no entry, sentence 0, start/end = its range in the old and the new block);
-- 'annotation-replaced' / 'misfit-replaced' = a row that applied to nothing and gave its place to a carried one.
CREATE TABLE IF NOT EXISTS place_move_log (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, paper_id TEXT NOT NULL, group_id TEXT NOT NULL,
  entry_id TEXT NOT NULL, old_locator TEXT NOT NULL, old_sentence INTEGER NOT NULL, old_start INTEGER NOT NULL,
  old_end INTEGER NOT NULL, old_hash TEXT, new_locator TEXT, new_sentence INTEGER, new_start INTEGER, new_end INTEGER,
  new_hash TEXT, new_group_id TEXT); -- new_group_id: only when the place went to another group (a transcript that hung on the wrong one)
CREATE INDEX IF NOT EXISTS place_move_log_paper ON place_move_log (paper_id, id);
-- The blocks of a paper that failed to index or was withdrawn while it holds judged places: the next build carries those
-- places from here (movePlacesSteps) and clears it.
CREATE TABLE IF NOT EXISTS retired_block (
  paper_id TEXT NOT NULL, block_key TEXT NOT NULL, group_id TEXT NOT NULL, locator TEXT NOT NULL, text TEXT NOT NULL,
  block_hash TEXT NOT NULL, aliases_json TEXT, parts_json TEXT, sentence_rule TEXT, PRIMARY KEY (paper_id, block_key));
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
-- Entry list tables (read side, contract §8.3): one row per facet combination of an entry's representative rows
-- (year 0 = none, sense_id '' = unassigned), and one row per question group the entry's non-ambiguous
-- representative rows fall in. Kept by the same writes as entry_stat. One b-tree each (no rowid, no second index):
-- a paper's write touches as few pages as possible; a reader takes an entry's rows by key prefix and sorts them.
CREATE TABLE IF NOT EXISTS entry_facet (
  entry_id TEXT NOT NULL, audience TEXT NOT NULL, tier TEXT NOT NULL, year INTEGER NOT NULL, group_type TEXT NOT NULL,
  sense_id TEXT NOT NULL, role TEXT NOT NULL, ambiguous INTEGER NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (entry_id, audience, tier, year, group_type, sense_id, role, ambiguous)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS entry_group (
  entry_id TEXT NOT NULL, audience TEXT NOT NULL, paper_id TEXT NOT NULL, group_id TEXT NOT NULL, group_type TEXT NOT NULL,
  tier_rank INTEGER NOT NULL, year_key INTEGER NOT NULL, ordinal INTEGER, ordinal_any INTEGER NOT NULL,
  hits INTEGER NOT NULL, answer_hits INTEGER NOT NULL, first_id INTEGER, first_any_id INTEGER NOT NULL,
  stem_hits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (entry_id, audience, paper_id, group_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS entry_match_key (entry_id TEXT PRIMARY KEY, fp TEXT NOT NULL, keys_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS extra_entry (
  entry_id TEXT PRIMARY KEY, lemma TEXT NOT NULL, source TEXT NOT NULL, data_json TEXT NOT NULL,
  version INTEGER NOT NULL, updated_at TEXT NOT NULL);
`

// 卷的待判计数口径：phrase-fixed-1 = 已判短语的固定词不算待判（规划 12-17）。改口径就改这个值，写入线程整列重算。
export const PENDING_RULE = 'phrase-fixed-1'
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

const RETIRED_COLUMNS = 'block_key, group_id, locator, text, block_hash, aliases_json, parts_json, sentence_rule'

function blockLocation(row) {
  return {
    blockKey: row.block_key, groupId: row.group_id, groupType: row.group_type, blockKind: row.block_kind,
    paragraphId: row.paragraph_id ?? null, questionId: row.question_id ?? null, optionLabel: row.option_label ?? null,
    sourceSentenceId: row.source_sentence_id ?? null, sourceTextSha: row.source_text_sha ?? null,
  }
}

const PAPER_ROWS_STEP = 500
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
// The same call (api.mjs is a protected path: no second call added there) also forbids its list reads.
let mainThreadWritesForbidden = false
export function forbidMainThreadOtterWrites() {
  mainThreadWritesForbidden = true
  forbidMainThreadOtterListReads()
}
// The list reads (read switch, contract §8.3): the entry page's passages and occurrences, the frequency board and
// the entry badge run in the insights worker only; from then on one of these on the main thread throws instead of
// reading a common word's rows on the event loop.
let mainThreadListReadsForbidden = false
export function forbidMainThreadOtterListReads() { mainThreadListReadsForbidden = true }
function assertListReadAllowed(name) {
  if (mainThreadListReadsForbidden && isMainThread) {
    throw Object.assign(new Error(`otter ${name} runs in the insights worker, not on the main thread`), { code: 'OTTER_MAIN_THREAD_LIST_READ' })
  }
}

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
      migrateNameMarks(db)
      migrateSenseSwitch(db)
      db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO NOTHING").run(OTTER_INDEX_SCHEMA)
      const schema = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()
      if (schema.value !== OTTER_INDEX_SCHEMA) throw new Error(`otter.sqlite schema ${schema.value} is not ${OTTER_INDEX_SCHEMA}`)
      // Added columns (same schema version): the representative flags of the same-text dedupe, filled by the
      // stats recompute that OTTER_STATS_VERSION triggers. Adding a column with a default is instant.
      const columns = new Set(db.prepare('PRAGMA table_info(occurrence)').all().map(column => column.name))
      for (const column of ['rep_public', 'rep_all']) {
        if (!columns.has(column)) db.exec(`ALTER TABLE occurrence ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 1`)
      }
      // The paper's list order copied onto its rows (tier_rank 0 gaokao / 1 mock, year_key −year or 1 for none), so the
      // list indexes give an entry's rows in display order without reading them. NULL until fillListKeysSteps.
      for (const column of ['tier_rank', 'year_key']) {
        if (!columns.has(column)) db.exec(`ALTER TABLE occurrence ADD COLUMN ${column} INTEGER`)
      }
      // Where a joined paragraph's print fragments sit in the block's text, and the sentence rule its rows were cut by
      // (NULL: splitSentences, before BUB-603).
      const blockColumns = new Set(db.prepare('PRAGMA table_info(block)').all().map(column => column.name))
      for (const column of ['parts_json', 'sentence_rule']) {
        if (!blockColumns.has(column)) db.exec(`ALTER TABLE block ADD COLUMN ${column} TEXT`)
      }
      // The group a carried place went to, when it is not its old one (BUB-779).
      if (!db.prepare('PRAGMA table_info(place_move_log)').all().some(column => column.name === 'new_group_id')) db.exec('ALTER TABLE place_move_log ADD COLUMN new_group_id TEXT')
      // Each paper's occurrence count and how many still lack a sense, kept by every write of its rows, so the
      // sense queue's paper list reads ~300 rows instead of the whole occurrence table. NULL until the writer
      // fills it (fillPaperCountsSteps).
      const paperColumns = new Set(db.prepare('PRAGMA table_info(paper_index)').all().map(column => column.name))
      for (const column of ['occurrence_count', 'pending_count']) {
        if (!paperColumns.has(column)) db.exec(`ALTER TABLE paper_index ADD COLUMN ${column} INTEGER`)
      }
      // 实词待判（规划 12-16）：pending_count 里去掉判义虚词名单（senseSkipList.mjs）的词条。名单进 sense_skip_entry，
      // meta sense_skip_digest 记它的版本；名单没读到时没有 digest，这一列一直是 NULL（不当空名单算）。
      if (!paperColumns.has('pending_content_count')) db.exec('ALTER TABLE paper_index ADD COLUMN pending_content_count INTEGER')
      db.exec('CREATE TABLE IF NOT EXISTS sense_skip_entry (entry_id TEXT PRIMARY KEY)')
      // Question stems in a group (list-tables-2): the passages list and the real-paper counts leave out the stems.
      // The list tables backfill (new version) fills it for every entry; until then the lists answer pending.
      const groupColumns = new Set(db.prepare('PRAGMA table_info(entry_group)').all().map(column => column.name))
      if (!groupColumns.has('stem_hits')) db.exec('ALTER TABLE entry_group ADD COLUMN stem_hits INTEGER NOT NULL DEFAULT 0')
      // A new (empty) file gets its list indexes and current stats rules at once. On a file with rows,
      // building them takes seconds, so the service builds them off the main thread (pendingIndexes) and
      // the entry lists answer `pending` until that and the full stats recompute are done.
      if (!db.prepare('SELECT 1 FROM occurrence LIMIT 1').get()) {
        for (const sql of [...LIST_INDEXES, ...LIST_TABLE_INDEXES, SINGLE_SENSE_INDEX]) db.exec(sql)
        db.prepare("INSERT INTO meta (key, value) VALUES ('stats_version', ?) ON CONFLICT(key) DO NOTHING").run(OTTER_STATS_VERSION)
        const generation = db.prepare("SELECT value FROM meta WHERE key = 'generation'").get()?.value ?? '0'
        for (const [key, value] of [['list_tables_version', OTTER_LIST_TABLES_VERSION], ['list_keys_done', '1'], ['list_tables_generation', generation]]) {
          db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').run(key, value)
        }
      }
    }
  } catch (error) {
    try { db?.close() } catch { /* already reported */ }
    if (readOnly) return emptyOtterIndex('invalid')
    throw error
  }

  const statements = new Map()
  // The last statement fetched: the writer's slow-step line names it (the statement a long slice most likely ran).
  let lastSql = null
  // Steps also end early once they have read a lot from disk (the writer passes how: its thread's read bytes since
  // the step began). On a cold production file a step's time follows its reads (12-13: 6–12 MB, 0.66–1.0 s).
  let heavyStep = () => false
  const heavy = () => heavyStep()
  const q = sql => {
    lastSql = sql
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
  const rowsFor = () => q(`SELECT o.id, o.entry_id, o.sense_id, o.group_type, o.group_id, o.ordinal, o.paper_id, o.block_key,
      o.sentence, o.start_cp, o.end_cp, o.ambiguous, o.role, o.rep_public, o.rep_all, ${DEDUPE_KEY} AS dedupe_key, p.tier, p.year,
      p.visibility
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
    // The list tables: every representative row (answer and ambiguous rows too: the reader filters by role and
    // ambiguous), and the question groups of the non-ambiguous ones.
    const facets = new Map()
    const groups = new Map()
    for (const audience of ['public', 'all']) {
      totals[audience].papers = papers[audience]
      for (const row of reps[audience]) {
        if (!row.ambiguous && row.role !== 'answer') addToStat(totals[audience], row, fromYear)
        addFacet(facets, audience, row, 1)
        addGroupRow(groups, audience, row)
      }
    }
    return { flags, totals, facets, groups }
  }

  // Applies a plan in the caller's transaction: changed flags, and the entry's counts replaced whole.
  const setFlags = flags => {
    const update = q('UPDATE occurrence SET rep_public = ?, rep_all = ? WHERE id = ?')
    for (const flag of flags) update.run(...flag)
  }
  function applyPlan(entryId, plan) {
    setFlags(plan.flags)
    writeCounts(entryId, plan)
  }
  function writeCounts(entryId, { totals, facets, groups }) {
    writeLists(entryId, facets, groups)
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

  // An entry's list rows replaced whole (caller's transaction).
  function writeLists(entryId, facets, groups) {
    q('DELETE FROM entry_facet WHERE entry_id = ?').run(entryId)
    q('DELETE FROM entry_group WHERE entry_id = ?').run(entryId)
    for (const [key, n] of facets) if (n) insertFacet().run(...JSON.parse(key), n)
    for (const group of groups.values()) insertGroup(group)
  }
  const insertFacet = () => q(`INSERT INTO entry_facet (entry_id, audience, tier, year, group_type, sense_id, role, ambiguous, n)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const groupValues = group => [group.entry_id, group.audience, group.paper_id, group.group_id, group.group_type, group.tier_rank,
    group.year_key, group.ordinal, group.ordinal_any, group.hits, group.answer_hits, group.first?.id ?? null, group.firstAny.id, group.stem_hits]
  const insertGroup = group => q(`INSERT OR REPLACE INTO entry_group (entry_id, audience, paper_id, group_id, group_type, tier_rank,
      year_key, ordinal, ordinal_any, hits, answer_hits, first_id, first_any_id, stem_hits) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(...groupValues(group))

  // Which entries' list rows a delta may move: all once the backfill is done, else those it has passed (by entry
  // id, the backfill's order). The others are written whole when the backfill reaches them.
  const listTablesDone = () => meta('list_tables_version') === OTTER_LIST_TABLES_VERSION
  function listTablesFilled(entryId) {
    if (listTablesDone()) return true
    const cursor = meta('list_tables_cursor')
    return Boolean(cursor) && compareText(entryId, cursor) <= 0
  }
  // Facet count changes (key → ±n) added to the stored rows; a count below zero is stored as 0, the entry is
  // left dirty (the next reconcile rewrites it whole) and the drift is counted in meta list_drift.
  function* applyFacetDeltaSteps(deltas) {
    const drifted = new Set()
    let done = 0
    for (const [key, change] of deltas) {
      if (!change) continue
      if (++done % DELTA_WRITE_OPS === 0 || heavy()) yield
      const parts = JSON.parse(key)
      if (!listTablesFilled(parts[0])) continue
      const held = q(`SELECT n FROM entry_facet WHERE entry_id = ? AND audience = ? AND tier = ? AND year = ? AND group_type = ?
        AND sense_id = ? AND role = ? AND ambiguous = ?`).get(...parts)?.n ?? 0
      let next = held + change
      if (next < 0) { drifted.add(parts[0]); next = 0 }
      if (next) {
        q(`INSERT INTO entry_facet (entry_id, audience, tier, year, group_type, sense_id, role, ambiguous, n) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(entry_id, audience, tier, year, group_type, sense_id, role, ambiguous) DO UPDATE SET n = excluded.n`).run(...parts, next)
      } else {
        q(`DELETE FROM entry_facet WHERE entry_id = ? AND audience = ? AND tier = ? AND year = ? AND group_type = ? AND sense_id = ?
          AND role = ? AND ambiguous = ?`).run(...parts)
      }
    }
    if (drifted.size) {
      markDirty([...drifted])
      const log = JSON.parse(meta('list_drift') ?? '{"count":0,"recent":[]}')
      log.count += drifted.size
      log.recent = [...log.recent, ...[...drifted].map(entryId => ({ entryId, at: new Date(now()).toISOString() }))].slice(-20)
      setMeta('list_drift', JSON.stringify(log))
    }
  }
  // The group rows of the given (entry, paper, group) places, rebuilt from the rows' stored flags (caller's
  // transaction, after the flags are written). One read per (entry, paper): a few rows through occurrence_entry.
  const entryPaperRows = () => q(`SELECT ${scopeColumns} WHERE o.entry_id = ? AND o.paper_id = ?`)
  function* rewriteGroupsSteps(places) {
    const byPair = new Map()
    for (const place of places.values()) {
      const pair = `${place.entry_id}\u001f${place.paper_id}`
      if (!byPair.has(pair)) byPair.set(pair, { entry_id: place.entry_id, paper_id: place.paper_id, groups: new Set() })
      byPair.get(pair).groups.add(place.group_id)
    }
    let done = 0
    for (const { entry_id: entryId, paper_id: paperId, groups: groupIds } of byPair.values()) {
      if (++done % DELTA_WRITE_OPS === 0 || heavy()) yield
      const groups = new Map()
      for (const row of entryPaperRows().all(entryId, paperId)) {
        if (!groupIds.has(row.group_id)) continue
        if (row.rep_public && row.visibility === 'public') addGroupRow(groups, 'public', row)
        if (row.rep_all) addGroupRow(groups, 'all', row)
      }
      for (const groupId of groupIds) q('DELETE FROM entry_group WHERE entry_id = ? AND paper_id = ? AND group_id = ?').run(entryId, paperId, groupId)
      for (const group of groups.values()) insertGroup(group)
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
      const { flags } = step.value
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
        transaction(() => { setFlags(flags.slice(at)); writeCounts(entryId, step.value); if (bumpNow) bump() })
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
  const scopeColumns = `o.id, o.entry_id, o.sense_id, o.group_type, o.group_id, o.ordinal, o.paper_id, o.block_key, o.sentence, o.start_cp,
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
  // The slots with a row that is not the same on both sides (ids are kept for unchanged rows and never reused within a
  // write, see writePaperDiffSteps). Everything a count, a facet or the choice of a representative reads is compared.
  const scopeSignature = row => JSON.stringify([slotKey(row), row.block_key, row.sense_id, row.group_type, row.ambiguous,
    row.role, row.tier, row.year, row.visibility])
  function changedSlots(beforeRows, afterRows) {
    const slots = new Set()
    const held = new Map(beforeRows.map(row => [row.id, row]))
    for (const row of afterRows) {
      const old = held.get(row.id)
      held.delete(row.id)
      if (old && scopeSignature(old) === scopeSignature(row)) continue
      slots.add(slotKey(row))
      if (old) slots.add(slotKey(old))
    }
    for (const row of held.values()) slots.add(slotKey(row))
    return slots
  }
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
  // coming: entries about to get a row at these positions that they have none at now; whether the paper already holds
  // them has to be read before the write.
  function captureScope(paperId, positions, coming = []) {
    const rows = positions ? positions.flatMap(position => positionScopeRows().all(paperId, ...position)) : paperScopeRows().all(paperId)
    // A few positions: the paper's other rows of these entries count too, so membership comes from the index.
    const member = positions ? membershipFromIndex(paperId, new Set([...rows.map(row => row.entry_id), ...coming])) : membershipFromRows(rows)
    return { rows, member }
  }

  // Generator: yields between pages; returns { entries, flags } after writing flags and counts.
  function* applyScopeDeltaSteps(paperId, positions, before, after) {
    const slots = new Set()
    const hashes = new Set()
    const entries = new Set()
    // A whole paper: most of its rows are the same before and after (replacePaperSteps keeps them). Only the slots with
    // a row that came, went or changed can move a count or a flag; the rest are left out here.
    const beforeAll = before.rows
    const afterAll = after.rows
    const inScope = new Set([...beforeAll, ...afterAll].map(row => row.id))
    let moved = null
    if (!positions) {
      moved = changedSlots(beforeAll, afterAll)
      before = { ...before, rows: beforeAll.filter(row => moved.has(slotKey(row))) }
      after = { ...after, rows: afterAll.filter(row => moved.has(slotKey(row))) }
      yield
    }
    for (const row of [...before.rows, ...after.rows]) {
      slots.add(slotKey(row))
      entries.add(row.entry_id)
      if (row.shared) hashes.add(row.block_hash)
    }
    const others = []
    let read = 0
    for (const hash of hashes) {
      for (const row of sharedTextRows().all(hash)) if (!inScope.has(row.id) && slots.has(slotKey(row))) others.push(row)
      if (++read % 4 === 0 || heavy()) yield
    }
    const deltas = new Map()
    const deltaOf = entryId => {
      if (!deltas.has(entryId)) deltas.set(entryId, blankDelta())
      return deltas.get(entryId)
    }
    const fromYear = recentFrom()
    // Old representatives: the stored flags of this paper's old rows and of the other papers' rows.
    let seen = 0
    const page = () => ++seen % DELTA_PAGE_ROWS === 0 || heavy()
    // The list facets move the same way, over every representative row (answer and ambiguous rows included).
    const facetDeltas = new Map()
    for (const row of [...before.rows, ...others]) {
      if (page()) yield
      if (row.rep_public && row.visibility === 'public') addFacet(facetDeltas, 'public', row, -1)
      if (row.rep_all) addFacet(facetDeltas, 'all', row, -1)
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
    // Groups whose rows can change: the other papers' rows whose flags change here, and (a few positions) the
    // written rows' own groups. A whole paper's groups are rebuilt from its new rows below.
    const places = new Map()
    const placeOf = row => places.set(`${row.entry_id}\u001f${row.paper_id}\u001f${row.group_id}`, row)
    if (positions) for (const row of [...before.rows, ...after.rows]) placeOf(row)
    const ownGroups = new Map()
    for (const row of [...after.rows, ...others]) {
      if (page()) yield
      const rep = [reps.public.has(row) ? 1 : 0, reps.all.has(row) ? 1 : 0]
      if (rep[0] !== row.rep_public || rep[1] !== row.rep_all) {
        (rep[0] < row.rep_public || rep[1] < row.rep_all ? losses : gains).push([rep[0], rep[1], row.id])
        if (row.paper_id !== paperId || positions) placeOf(row)
      }
      if (rep[0]) addFacet(facetDeltas, 'public', row, 1)
      if (rep[1]) addFacet(facetDeltas, 'all', row, 1)
      if (!positions && row.paper_id === paperId) {
        if (rep[0]) addGroupRow(ownGroups, 'public', row)
        if (rep[1]) addGroupRow(ownGroups, 'all', row)
      }
      if (!counted(row)) continue
      if (rep[0]) addToStat(deltaOf(row.entry_id).public, row, fromYear, 1)
      if (rep[1]) addToStat(deltaOf(row.entry_id).all, row, fromYear, 1)
    }
    // The rows left out above keep their stored flags, and their groups are rebuilt with the changed rows' ones.
    if (!positions) {
      for (const row of afterAll) {
        if (page()) yield
        if (moved.has(slotKey(row))) continue
        if (row.rep_public && row.visibility === 'public') addGroupRow(ownGroups, 'public', row)
        if (row.rep_all) addGroupRow(ownGroups, 'all', row)
      }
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
      if (++written % DELTA_WRITE_OPS === 0 || heavy()) yield
    }
    yield* applyFacetDeltaSteps(facetDeltas)
    yield
    if (!positions) {
      // The paper's old group rows, from its old rows and their stored flags: only the ones that differ are written.
      const old = new Map()
      for (const row of beforeAll) {
        if (page()) yield
        if (row.rep_public && row.visibility === 'public') addGroupRow(old, 'public', row)
        if (row.rep_all) addGroupRow(old, 'all', row)
      }
      const same = (a, b) => a && b && JSON.stringify(groupValues(a)) === JSON.stringify(groupValues(b))
      for (const [key, group] of old) {
        if (ownGroups.has(key)) continue
        q('DELETE FROM entry_group WHERE entry_id = ? AND audience = ? AND paper_id = ? AND group_id = ?')
          .run(group.entry_id, group.audience, paperId, group.group_id)
        if (++written % WRITE_STEP_ROWS === 0 || heavy()) yield
      }
      for (const [key, group] of ownGroups) {
        if (same(old.get(key), group)) continue
        insertGroup(group)
        if (++written % WRITE_STEP_ROWS === 0 || heavy()) yield
      }
    }
    yield* rewriteGroupsSteps(places)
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
  // The list rows, stored and planned, in one order (compared only for entries the backfill has filled).
  const storedLists = entryId => JSON.stringify({
    facets: q(`SELECT audience, tier, year, group_type, sense_id, role, ambiguous, n FROM entry_facet WHERE entry_id = ?
      ORDER BY audience, tier, year, group_type, sense_id, role, ambiguous`).all(entryId).map(row => ({ ...row })),
    groups: q(`SELECT audience, paper_id, group_id, group_type, tier_rank, year_key, ordinal, ordinal_any, hits, answer_hits,
      first_id, first_any_id, stem_hits FROM entry_group WHERE entry_id = ? ORDER BY audience, paper_id, group_id`).all(entryId).map(row => ({ ...row })),
  })
  const plannedLists = ({ facets, groups }) => {
    const facetRows = [...facets].filter(([, n]) => n).map(([key, n]) => {
      const [, audience, tier, year, groupType, senseId, role, ambiguous] = JSON.parse(key)
      return { audience, tier, year, group_type: groupType, sense_id: senseId, role, ambiguous, n }
    })
    const order = (a, b, keys) => { for (const key of keys) { const c = typeof a[key] === 'number' ? a[key] - b[key] : compareText(a[key], b[key]); if (c) return c } return 0 }
    facetRows.sort((a, b) => order(a, b, ['audience', 'tier', 'year', 'group_type', 'sense_id', 'role', 'ambiguous']))
    const groupRows = [...groups.values()].map(group => ({ audience: group.audience, paper_id: group.paper_id, group_id: group.group_id,
      group_type: group.group_type, tier_rank: group.tier_rank, year_key: group.year_key, ordinal: group.ordinal,
      ordinal_any: group.ordinal_any, hits: group.hits, answer_hits: group.answer_hits, first_id: group.first?.id ?? null,
      first_any_id: group.firstAny.id, stem_hits: group.stem_hits }))
    groupRows.sort((a, b) => order(a, b, ['audience', 'paper_id', 'group_id']))
    return JSON.stringify({ facets: facetRows, groups: groupRows })
  }
  // Checks up to `limit` entries after the meta cursor (wrapping), fixing any that differ. Generator: yields
  // between pages of rows; each fix is its own short transaction. Returns { checked, fixed, listsFixed, wrapped }:
  // listsFixed are the entries whose list rows (entry_facet, entry_group) differed.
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
    const orphans = wrapped ? q(`SELECT DISTINCT entry_id FROM entry_stat WHERE entry_id NOT IN (SELECT entry_id FROM occurrence)
      UNION SELECT DISTINCT entry_id FROM entry_facet WHERE entry_id NOT IN (SELECT entry_id FROM occurrence)`).all().map(row => row.entry_id) : []
    const fixed = []
    const listsFixed = []
    let checked = 0
    for (const entryId of [...new Set([...ids, ...orphans])]) {
      const seq = writeSeq
      const steps = planEntry(entryId)
      let step = steps.next()
      while (!step.done) { yield; step = steps.next() }
      if (seq !== writeSeq) continue
      checked++
      const { flags, totals } = step.value
      const countsDiffer = flags.length || plannedCounts(entryId, totals) !== storedCounts(entryId)
      const listsDiffer = listTablesFilled(entryId) && plannedLists(step.value) !== storedLists(entryId)
      if (countsDiffer) fixed.push(entryId)
      if (listsDiffer) listsFixed.push(entryId)
      if (countsDiffer || listsDiffer) transaction(() => applyPlan(entryId, step.value))
      yield
    }
    // One generation bump for the batch: caches drop once, not once per fixed entry.
    if (fixed.length) transaction(bump)
    const last = ids.at(-1)
    transaction(() => setMeta('stat_audit_cursor', wrapped || last === undefined ? '' : last))
    return { checked, fixed, listsFixed, wrapped }
  }

  // List indexes a file with rows still lacks; the service builds them on another connection.
  function pendingIndexes() {
    const have = new Set(q("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(row => row.name))
    return LIST_INDEXES.filter(sql => !have.has(sql.match(/INDEX IF NOT EXISTS (\w+)/)[1]))
  }
  // The sense queue's own index (BUB-604); no entry list waits for it, so it is not part of listsReady.
  function pendingQueueIndexes() {
    return q("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'occurrence_single_sense'").get() ? [] : [SINGLE_SENSE_INDEX]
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
      UNION SELECT entry_id FROM stat_dirty UNION SELECT entry_id FROM entry_facet`)
      .all().map(row => row.entry_id)
  }

  function recomputeAllStats() {
    const ids = statEntryIds()
    transaction(() => {
      db.exec('DELETE FROM entry_stat; DELETE FROM sense_stat; DELETE FROM entry_facet; DELETE FROM entry_group;')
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

  const misfitFor = row => q(`SELECT block_hash, surface FROM sense_misfit WHERE paper_id = ? AND group_id = ? AND locator = ?
    AND sentence = ? AND start_cp = ? AND end_cp = ? AND entry_id = ? AND status = 'active'`)
    .get(row.paperId, row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId)
  // Same anchor rule as annotations: block hash when saved, else the surface; option-bank aliases too.
  const blockMisfit = (row, block) => [block.locator, ...(block.aliases ?? [])]
    .some(locator => annotationApplies(misfitFor({ ...row, groupId: block.groupId, locator }), row, block.blockHash))

  // Replace one paper's whole index (blocks, occurrences, strays) in one transaction, apply saved
  // sense annotations by anchor, then recompute every entry the old or new rows touch.
  function replacePaper(paper, blocks, rows, strays = [], options = {}) {
    const steps = replacePaperSteps(paper, blocks, rows, strays, options)
    for (;;) {
      const step = steps.next()
      if (step.done) return step.value
      // Nobody else can finish the open write while this loop runs.
      if (step.value === WRITE_OPEN_WAIT) { steps.return(); throw writeOpenError() }
    }
  }

  // ---- One paper's rows: the wanted ones, and how they differ from the stored ones ----
  const blockValues = (paper, block) => [paper.paperId, block.blockKey, block.ordinal, block.groupId, block.groupType, block.blockKind,
    block.locator, block.paragraphId ?? null, block.questionId ?? null, block.optionLabel ?? null,
    block.isCorrect === null || block.isCorrect === undefined ? null : Number(block.isCorrect), block.text, block.blockHash,
    block.sourceSentenceId ?? null, block.sourceTextSha ?? null, block.aliases?.length ? JSON.stringify(block.aliases) : null,
    block.parts?.length ? JSON.stringify(block.parts) : null, block.sentenceRule ?? null]
  const strayValues = (paper, stray) => [paper.paperId, stray.blockKey, stray.sentence, stray.sentenceStart, stray.start, stray.end,
    stray.surface, stray.fold, stray.lemma ?? null]
  const insertRow = (table, values) => q(`INSERT INTO ${table} (${PAPER_COLUMNS[table].join(', ')})
    VALUES (${PAPER_COLUMNS[table].map(() => '?').join(', ')})`).run(...values)

  // The occurrence rows a paper gets, as column values, with the saved senses and misfits applied by anchor. One list
  // per position, so candidates of one place stay together.
  function* wantedOccurrenceSteps(paper, blocks, rows) {
    const byKey = new Map(blocks.map(block => [block.blockKey, block]))
    // Ambiguous candidates of one position share a group; a saved annotation for one of them settles it.
    const positions = Map.groupBy(rows, row => positionKey(row.blockKey, row.sentence, row.start, row.end))
    const keys = [tierRank(paper.tier), yearKey(paper.year)]
    const wanted = new Map()
    let group = 0
    let done = 0
    for (const [position, matched] of positions) {
      if (++done % WRITE_STEP_ROWS === 0 || heavy()) yield
      const block = byKey.get(matched[0].blockKey)
      // Rows marked 「不是这个词条」 leave the index; a group left with one candidate is no longer ambiguous.
      const candidates = matched.filter(row => !blockMisfit({ ...row, paperId: paper.paperId }, block))
      if (!candidates.length) continue
      const annotated = candidates.map(row => blockAnnotation({ ...row, paperId: paper.paperId }, block))
      const ambiguous = candidates.length > 1 && candidates.some(row => row.ambiguous)
      const settled = ambiguous ? annotated.findIndex(Boolean) : -1
      const keep = settled >= 0 ? [candidates[settled]] : candidates
      const candidateGroup = ambiguous && settled < 0 ? ++group : null
      wanted.set(position, keep.map(row => {
        const annotation = annotated[candidates.indexOf(row)]
        return [paper.paperId, row.blockKey, block.groupId, block.groupType, block.ordinal, row.sentence,
          row.sentenceStart, row.start, row.end, row.surface, row.entryId, annotation?.sense_id ?? null,
          annotation?.source ?? null, roleOf(block.blockKind), Number(ambiguous && settled < 0), candidateGroup,
          row.parts ? JSON.stringify(row.parts) : null, ...keys]
      }))
    }
    return wanted
  }

  // Carries the paper's saved senses and misfits from the stored blocks to the new ones (placeMoves.mjs), before the rows
  // are matched to them. In the write's transaction: the stored blocks it reads are the ones about to be replaced.
  // A block whose wording changed carries the judged words the edit left alone (textMoves.mjs, BUB-720). What stays behind
  // keeps its row, is logged with the reason ('annotation-left:edited') and shows again if the old wording comes back.
  function* movePlacesSteps(paper, blocks, rows) {
    const blocksIn = table => q(`SELECT ${RETIRED_COLUMNS} FROM ${table} WHERE paper_id = ?`)
      .all(paper.paperId).map(row => ({ blockKey: row.block_key, groupId: row.group_id, locator: row.locator, text: row.text,
        blockHash: row.block_hash, aliases: parseJson(row.aliases_json, []) ?? [], parts: parseJson(row.parts_json, null), sentenceRule: row.sentence_rule }))
    const moved = { annotation: 0, misfit: 0, left: 0, replaced: 0 }
    let stored = blocksIn('block')
    if (!stored.length) stored = blocksIn('retired_block')
    if (!stored.length && hasSavedPlaces(paper.paperId)) stored = legacyBlocks(blocks)
    q('DELETE FROM retired_block WHERE paper_id = ?').run(paper.paperId)
    const pairs = matchMovedBlocks(stored, blocks)
    const byKey = new Map(blocks.map(block => [block.blockKey, block]))
    const whole = new Set(pairs.filter(({ from, to, old }) => from === 0 && to >= [...old.text].length).map(pair => pair.old))
    const reworded = stored.filter(old => byKey.get(old.blockKey)?.text !== old.text && !whole.has(old))
    if (!pairs.length && !reworded.length) return moved
    const saved = {}
    for (const [kind, table] of Object.entries(PLACE_TABLES)) {
      saved[kind] = Map.groupBy(q(`SELECT rowid AS stored_rowid, * FROM ${table} WHERE paper_id = ?`).all(paper.paperId),
        row => JSON.stringify([row.group_id, row.locator]))
    }
    yield
    const writes = []
    const lost = new Map()
    const placed = new Set()
    const changed = []
    for (const pair of pairs) {
      const { old, next } = pair
      const locators = [old.locator, ...old.aliases]
      const rows = Object.keys(PLACE_TABLES).flatMap(kind => locators.flatMap(locator =>
        (saved[kind].get(JSON.stringify([old.groupId, locator])) ?? []).map(row => ({ kind, row }))))
      const chars = [...old.text]
      const spans = sentenceSpans(old.text, old.sentenceRule)
      const same = old.blockKey === next.blockKey && old.blockHash === next.blockHash
        && JSON.stringify(spans) === JSON.stringify(sentenceSpans(next.text, next.sentenceRule))
      if (same) continue
      changed.push(pair)
      const move = placeMover(pair)
      for (const item of rows) {
        const { row } = item
        if (placed.has(`${item.kind}${row.stored_rowid}`)) continue
        const [origin, until] = spans[row.sentence - 1] ?? []
        // Its offsets run past the end of its sentence: saved when the sentence was cut longer, so no row ever took it since.
        // It stays where it is. Carried, it would land on the place of the row that does apply (a few hundred in production).
        if (origin !== undefined && origin + row.end_cp > until) continue
        // Saved for another wording of the block (or a place that no longer reads the same): it did not apply before either.
        if (row.block_hash ? row.block_hash !== old.blockHash
          : origin === undefined || chars.slice(origin + row.start_cp, origin + row.end_cp).join('') !== row.surface) continue
        // Read under another sentence rule than it was saved by (blocks rebuilt from the new ones): it is not this word.
        if (item.kind === 'name' && chars.slice(origin + row.start_cp, origin + row.end_cp).join('') !== row.surface) continue
        const to = move({ locator: row.locator, sentence: row.sentence, start: row.start_cp, end: row.end_cp })
        if (to === null) continue
        if (to === false) { lost.set(`${item.kind}${row.stored_rowid}`, item); continue }
        placed.add(`${item.kind}${row.stored_rowid}`)
        const hash = row.block_hash ? next.blockHash : null
        if (next.groupId === row.group_id && to.locator === row.locator && to.sentence === row.sentence && to.start === row.start_cp && hash === row.block_hash) continue
        writes.push({ ...item, to: { ...to, next }, hash })
      }
      if (heavy()) yield
    }
    const behind = []
    if (reworded.length) {
      const textMove = createTextMover(reworded, stored, blocks)
      const blanks = changedBlankSentences(stored, blocks)
      if (blanks.length) moved.blanks = blanks
      const candidates = new Set(rows.map(row => JSON.stringify([row.blockKey, row.sentence, row.start, row.end, row.entryId])))
      const taken = new Set()
      for (const old of reworded) {
        for (const kind of Object.keys(PLACE_TABLES)) for (const locator of [old.locator, ...old.aliases]) {
          for (const row of saved[kind].get(JSON.stringify([old.groupId, locator])) ?? []) {
            const id = `${kind}${row.stored_rowid}`
            if (placed.has(id) || lost.has(id) || (row.block_hash && row.block_hash !== old.blockHash)) continue
            const to = textMove(old, { sentence: row.sentence, start: row.start_cp, end: row.end_cp, surface: row.surface })
            if (to === null) continue
            placed.add(id)
            let reason = typeof to === 'string' ? to : null
            if (!reason) {
              const place = [to.sentence, to.start, to.end]
              const key = JSON.stringify([kind, to.next.blockKey, ...place, row.entry_id])
              const judged = kind !== 'misfit' && [to.next.locator, ...to.next.aliases ?? []].some(at => (saved[kind].get(JSON.stringify([to.next.groupId, at])) ?? [])
                .some(other => other !== row && other.block_hash === to.next.blockHash && other.sentence === to.sentence && other.start_cp === to.start && other.end_cp === to.end))
              if (judged || taken.has(key)) reason = 'judged'
              // A name's own word is untouched but the rest of the name may not be: then what the card would say is wrong.
              else if (kind === 'name' ? row.whole_text && !sentenceHasName(to.next, to.sentence, row.whole_text)
                : !candidates.has(JSON.stringify([to.next.blockKey, ...place, row.entry_id]))) reason = kind === 'name' ? 'edited' : 'notCandidate'
              else {
                taken.add(key)
                writes.push({ kind, row, to, hash: to.next.blockHash, surface: to.surface })
                if (kind !== 'name') moved.reworded = (moved.reworded ?? 0) + 1
              }
            }
            if (!reason) continue
            behind.push({ kind: `${kind}-left:${reason}`, row })
            // Saved without a wording it would apply wherever the same letters stand at its offsets: tie it to its own.
            if (!row.block_hash) writes.push({ kind, row, to: { locator: row.locator, sentence: row.sentence, start: row.start_cp, end: row.end_cp }, hash: old.blockHash, quiet: true })
          }
        }
        if (heavy()) yield
      }
    }
    const log = q(`INSERT INTO place_move_log (at, kind, paper_id, group_id, entry_id, old_locator, old_sentence, old_start, old_end,
      old_hash, new_locator, new_sentence, new_start, new_end, new_hash, new_group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const otherGroup = (from, to) => to && to !== from ? to : null
    const at = new Date(now()).toISOString()
    const record = ({ kind, row, to, hash }) => log.run(at, kind, row.paper_id, row.group_id, row.entry_id ?? '', row.locator, row.sentence,
      row.start_cp, row.end_cp, row.block_hash, to?.locator ?? null, to?.sentence ?? null, to?.start ?? null, to?.end ?? null, hash ?? null,
      otherGroup(row.group_id, to?.next?.groupId))
    for (const { old, next, from, to, shift } of changed) {
      const end = Math.min(to, [...old.text].length)
      log.run(at, 'block', paper.paperId, old.groupId, '', old.locator, 0, from, end, old.blockHash, next.locator, 0, from + shift, end + shift, next.blockHash,
        otherGroup(old.groupId, next.groupId))
    }
    for (const old of reworded) log.run(at, 'block', paper.paperId, old.groupId, '', old.locator, 0, 0, [...old.text].length, old.blockHash, null, null, null, null, null, null)
    for (const item of behind) {
      record(item)
      const left = item.kind.startsWith('name') ? 'namesBehind' : 'behind'
      moved[left] = (moved[left] ?? 0) + 1
    }
    for (const [key, item] of lost) if (!placed.has(key)) { record(item); moved.left++ }
    // All old rows go first: a sentence that moved up may land on the place another moved row still holds.
    const tables = PLACE_TABLES
    let done = 0
    const page = () => ++done % WRITE_STEP_ROWS === 0 || heavy()
    for (const { kind, row } of writes) {
      q(`DELETE FROM ${tables[kind]} WHERE rowid = ?`).run(row.stored_rowid)
      if (page()) yield
    }
    // The tied ones first: a carried row may land on their place, and then it wins.
    for (const write of [...writes.filter(write => write.quiet), ...writes.filter(write => !write.quiet)]) {
      const { kind, row, to, hash } = write
      const { stored_rowid: _, ...values } = { ...row, group_id: to.next?.groupId ?? row.group_id, locator: to.locator, sentence: to.sentence,
        start_cp: to.start, end_cp: to.end, block_hash: hash, ...(write.surface ? { surface: write.surface } : {}) }
      const columns = Object.keys(values)
      // Only a row that applied to nothing can still hold the place (another wording, a longer sentence): it gives way.
      const held = q(`SELECT * FROM ${tables[kind]} WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ? AND end_cp = ?${kind === 'name' ? '' : ' AND entry_id = ?'}`)
        .get(row.paper_id, values.group_id, to.locator, to.sentence, to.start, to.end, ...(kind === 'name' ? [] : [row.entry_id]))
      if (held) { record({ kind: `${kind}-replaced`, row: held }); moved.replaced++ }
      q(`INSERT OR REPLACE INTO ${tables[kind]} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(values))
      if (page()) yield
      if (write.quiet) continue
      record(write)
      moved[kind] = (moved[kind] ?? 0) + 1
    }
    return moved
  }

  // How the stored rows of a paper differ from the wanted ones, reading only: { table: { insert, update, remove } } with
  // the values of the rows to insert, [rowid, column numbers, values] to update and [rowid, values] to remove. A stored
  // row is the wanted one when it sits at the same key (block key; position with the same candidate entries).
  function* planPaperDiffSteps(paper, blocks, rows, strays) {
    const plan = {}
    const stored = table => q(`SELECT rowid AS stored_rowid, ${PAPER_COLUMNS[table].join(', ')} FROM ${table} WHERE paper_id = ? ORDER BY rowid`)
      .all(paper.paperId).map(row => ({ id: row.stored_rowid, values: PAPER_COLUMNS[table].map(column => row[column]) }))
    const wantedRows = yield* wantedOccurrenceSteps(paper, blocks, rows)
    yield
    const diff = function* (table, heldBy, wantedBy, identity) {
      const change = plan[table] = { insert: [], update: [], remove: [] }
      let done = 0
      for (const [key, wanted] of wantedBy) {
        if (++done % DELTA_PAGE_ROWS === 0) yield
        const held = heldBy.get(key) ?? []
        heldBy.delete(key)
        // Another set of candidates at one position: the whole position is written again, in the wanted order.
        if (held.length !== wanted.length || held.some((row, at) => identity(row.values) !== identity(wanted[at]))) {
          change.remove.push(...held.map(row => [row.id, row.values]))
          change.insert.push(...wanted)
          continue
        }
        held.forEach((row, at) => {
          const columns = row.values.flatMap((value, column) => value === wanted[at][column] ? [] : [column])
          if (columns.length) change.update.push([row.id, columns, wanted[at], row.values])
        })
      }
      for (const held of heldBy.values()) change.remove.push(...held.map(row => [row.id, row.values]))
      yield
    }
    const heldBlocks = Map.groupBy(stored('block'), row => row.values[1])
    yield* diff('block', heldBlocks, Map.groupBy(blocks.map(block => blockValues(paper, block)), values => values[1]), values => values[1])
    const heldRows = Map.groupBy(stored('occurrence'), row => positionKey(row.values[1], row.values[5], row.values[7], row.values[8]))
    plan.entries = new Set([...heldRows.values()].flatMap(list => list.map(row => row.values[10])))
    plan.stored = [...heldRows.values()].reduce((sum, list) => sum + list.length, 0)
    yield
    yield* diff('occurrence', heldRows, wantedRows, values => values[10])
    // Strays are compared whole: any other value is another row.
    const strayKey = values => JSON.stringify(values)
    yield* diff('stray_word', Map.groupBy(stored('stray_word'), row => strayKey(row.values)),
      Map.groupBy(strays.map(stray => strayValues(paper, stray)), strayKey), strayKey)
    return plan
  }

  // Changes with every committed write of rows: writeSeq counts this connection's, data_version moves with any other's (the
  // command-line tools open their own).
  const writeMark = () => `${writeSeq}:${q('PRAGMA data_version').get().data_version}`

  // The stored paper counts under the same tier, year and visibility: only its changed rows can move a count.
  function keepsScope(paper) {
    const held = q("SELECT tier, year, visibility FROM paper_index WHERE paper_id = ? AND status = 'indexed'").get(paper.paperId)
    return Boolean(held) && held.tier === paper.tier && held.year === (paper.year ?? null) && held.visibility === paper.visibility
  }

  // Reads the pages the write of this plan will touch, before its transaction: on a cold file those reads were most of
  // the time a paper held the writer (BUB-591: 235 MB and 8 of 10 s). Reads only, and only a hint: the plan is made again
  // inside the transaction, so a write that lands in between is seen there.
  function* warmPaperDiffSteps(paper, plan) {
    let done = 0
    const page = () => ++done % DELTA_WRITE_OPS === 0 || heavy()
    const held = q("SELECT tier, year, visibility FROM paper_index WHERE paper_id = ? AND status = 'indexed'").get(paper.paperId)
    // Another tier, year or visibility moves every count of the paper, not only the changed rows' ones.
    const whole = held && (held.tier !== paper.tier || held.year !== (paper.year ?? null) || held.visibility !== paper.visibility)
    const { occurrence, block, stray_word: stray } = plan
    const changed = [...occurrence.insert, ...occurrence.remove.map(row => row[1]), ...occurrence.update.flatMap(row => [row[2], row[3]])]
    const entryIds = new Set(whole ? plan.entries : [])
    const groups = new Map()
    const senses = new Map()
    for (const values of changed) {
      entryIds.add(values[10])
      groups.set(`${values[10]}\u001f${values[2]}`, [values[10], values[2]])
      senses.set(`${values[10]}\u001f${values[11]}`, [values[11], values[10]])
    }
    if (whole) {
      for (const row of q('SELECT DISTINCT entry_id, group_id FROM occurrence WHERE paper_id = ?').all(paper.paperId)) {
        groups.set(`${row.entry_id}\u001f${row.group_id}`, [row.entry_id, row.group_id])
      }
    }
    for (const entryId of entryIds) {
      if (page()) yield
      q('SELECT COUNT(*) FROM occurrence INDEXED BY occurrence_entry WHERE entry_id = ? AND paper_id = ?').get(entryId, paper.paperId)
      q('SELECT SUM(gaokao) FROM entry_stat WHERE entry_id = ?').get(entryId)
      q('SELECT SUM(gaokao) FROM sense_stat WHERE entry_id = ?').get(entryId)
      q('SELECT SUM(n) FROM entry_facet WHERE entry_id = ?').get(entryId)
      const keys = [tierRank(paper.tier), yearKey(paper.year), paper.paperId]
      for (const flag of [0, 1]) {
        for (const column of ['rep_public', 'rep_all']) {
          q(`SELECT COUNT(*) FROM occurrence WHERE entry_id = ? AND ${column} = ? AND tier_rank = ? AND year_key = ? AND paper_id = ?`).get(entryId, flag, ...keys)
        }
      }
    }
    for (const [entryId, groupId] of groups.values()) {
      if (page()) yield
      for (const audience of ['public', 'all']) {
        q('SELECT hits FROM entry_group WHERE entry_id = ? AND audience = ? AND paper_id = ? AND group_id = ?').get(entryId, audience, paper.paperId, groupId)
      }
    }
    for (const [senseId, entryId] of senses.values()) {
      if (page()) yield
      q('SELECT MAX(id) FROM occurrence INDEXED BY occurrence_pending WHERE sense_id IS ? AND entry_id = ?').get(senseId, entryId)
    }
    const hashes = new Set([...block.insert, ...block.remove.map(row => row[1]), ...block.update.flatMap(row => [row[2], row[3]])].map(values => values[12]))
    if (whole) for (const row of q('SELECT block_hash FROM block WHERE paper_id = ?').all(paper.paperId)) hashes.add(row.block_hash)
    else {
      const keys = new Set(changed.map(values => values[1]))
      for (const row of q('SELECT block_key, block_hash FROM block WHERE paper_id = ?').all(paper.paperId)) if (keys.has(row.block_key)) hashes.add(row.block_hash)
    }
    for (const hash of hashes) {
      if (page()) yield
      sharedTextRows().all(hash)
    }
    for (const fold of new Set([...stray.insert, ...stray.remove.map(row => row[1])].map(values => values[7]))) {
      if (page()) yield
      q('SELECT MAX(rowid) FROM stray_word INDEXED BY stray_word_fold WHERE fold = ?').get(fold)
    }
  }

  // Writes a plan in the caller's transaction. Rows are inserted before the old ones are deleted, so a new row never
  // takes the id of one that goes (changedSlots compares by id). Blocks first go, then come: their key is unique.
  function* writePaperDiffSteps(plan) {
    let done = 0
    const page = () => ++done % WRITE_STEP_ROWS === 0 || heavy()
    const removeRows = function* (table) {
      for (const [id] of plan[table].remove) {
        q(`DELETE FROM ${table} WHERE rowid = ?`).run(id)
        if (page()) yield
      }
    }
    yield* removeRows('block')
    for (const table of PLAN_TABLES) {
      for (const [id, columns, values] of plan[table].update) {
        q(`UPDATE ${table} SET ${columns.map(column => `${PAPER_COLUMNS[table][column]} = ?`).join(', ')} WHERE rowid = ?`)
          .run(...columns.map(column => values[column]), id)
        if (page()) yield
      }
      for (const values of plan[table].insert) {
        insertRow(table, values)
        if (page()) yield
      }
    }
    yield* removeRows('occurrence')
    yield* removeRows('stray_word')
  }

  // The same write, yielding every WRITE_STEP_ROWS rows inside one transaction, so the caller can give the event
  // loop back between steps (indexPaperSliced). The transaction commits after the last step; a generator that is
  // abandoned (return/throw) or fails rolls it back, so readers only ever see the whole paper or none of it.
  // With recompute (one paper at a time) only the rows that differ are written, and the pages they sit on are read
  // before the transaction opens. Other writes may run between those first steps: one that is still open is waited for
  // (WRITE_OPEN_WAIT steps), and stillCurrent() is asked again right before the transaction; false returns null and
  // writes nothing. Without recompute (bulk) the paper is deleted and written whole, and its entries are left dirty.
  // A paper whose rows and scope are all as wanted (most of a rebuild) only gets its paper_index row and counts written,
  // unless another write committed since its plan began: a withdrawn misfit, say, clears matcher_version and waits for
  // the rows to come back, so the plan is then made again inside the transaction like any other (BUB-788).
  function* replacePaperSteps(paper, blocks, rows, strays = [], { recompute = true, stillCurrent = () => true } = {}) {
    const plannedAt = writeMark()
    const first = recompute ? yield* planPaperDiffSteps(paper, blocks, rows, strays) : null
    const same = Boolean(first) && keepsScope(paper) && PLAN_TABLES.every(table =>
      !first[table].insert.length && !first[table].update.length && !first[table].remove.length)
    if (first && !same) yield* warmPaperDiffSteps(paper, first)
    while (stepsOpen) yield WRITE_OPEN_WAIT
    if (!stillCurrent()) return null
    db.exec('BEGIN IMMEDIATE')
    stepsOpen = true
    let committed = false
    const heldFrom = performance.now()
    let since = 0
    const tick = () => ++since >= WRITE_STEP_ROWS || heavy() ? (since = 0, true) : false
    try {
      const unchanged = same && writeMark() === plannedAt
      const scopeBefore = recompute && !unchanged ? captureScope(paper.paperId, null) : null
      const places = unchanged ? {} : yield* movePlacesSteps(paper, blocks, rows)
      const plan = unchanged ? first : recompute ? yield* planPaperDiffSteps(paper, blocks, rows, strays) : null
      const before = plan?.entries ?? q('SELECT DISTINCT entry_id FROM occurrence WHERE paper_id = ?').all(paper.paperId).map(r => r.entry_id)
      if (!plan) yield* deletePaperRowsSteps(paper.paperId)
      q(`INSERT INTO paper_index (paper_id, version_name, publication_digest, visibility, tier, year, title, short_title,
          matcher_version, indexed_at, status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'indexed', NULL)
        ON CONFLICT(paper_id) DO UPDATE SET version_name = excluded.version_name,
          publication_digest = excluded.publication_digest, visibility = excluded.visibility, tier = excluded.tier,
          year = excluded.year, title = excluded.title, short_title = excluded.short_title,
          matcher_version = excluded.matcher_version, indexed_at = excluded.indexed_at, status = 'indexed', error = NULL`)
        .run(paper.paperId, paper.versionName, paper.publicationDigest, paper.visibility, paper.tier, paper.year ?? null,
          paper.title, paper.shortTitle, paper.matcherVersion, new Date(now()).toISOString())
      if (plan) yield* writePaperDiffSteps(plan)
      else {
        for (const block of blocks) {
          insertRow('block', blockValues(paper, block))
          if (tick()) yield
        }
        for (const list of (yield* wantedOccurrenceSteps(paper, blocks, rows)).values()) {
          for (const values of list) {
            insertRow('occurrence', values)
            if (tick()) yield
          }
        }
        for (const stray of strays) {
          insertRow('stray_word', strayValues(paper, stray))
          if (tick()) yield
        }
      }
      // fillStrayLemmas looks for strays without a lemma only while this is set.
      if (strays.some(stray => !stray.lemma)) setMeta('stray_lemmas_missing', '1')
      const after = new Set(rows.map(row => row.entryId))
      const touched = [...new Set([...before, ...after])]
      if (!recompute) markDirty(touched)
      else if (!unchanged) yield* applyScopeDeltaSteps(paper.paperId, null, scopeBefore, captureScope(paper.paperId, null))
      setMeta('last_indexed_at', new Date(now()).toISOString())
      refreshPaperCounts(paper.paperId)
      bump()
      const result = { touched: touched.length,
        occurrences: q('SELECT occurrence_count AS n FROM paper_index WHERE paper_id = ?').get(paper.paperId).n }
      if (places.annotation || places.misfit || places.name || places.namesBehind || places.left || places.behind || places.blanks) result.places = places
      if (plan) {
        const { insert, update, remove } = plan.occurrence
        result.changed = { inserted: insert.length, updated: update.length, removed: remove.length, stored: plan.stored }
      }
      db.exec('COMMIT')
      committed = true
      writeSeq++
      result.heldMs = Math.round(performance.now() - heldFrom)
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
  // 待判不算已判短语的固定词（phraseCover.mjs，规划 12-17）和标了专名的几处（nameMarks.mjs，BUB-564）：数出这些待判单词行再减掉。
  function refreshPaperCounts(paperId) {
    const covered = coveredPending(paperId)
    q(`UPDATE paper_index SET occurrence_count = (SELECT COUNT(*) FROM occurrence WHERE paper_id = ?1),
      pending_count = (SELECT COUNT(*) FROM occurrence WHERE paper_id = ?1 AND sense_id IS NULL) - ?2 WHERE paper_id = ?1`)
      .run(paperId, covered.all)
    refreshContentPending(paperId, covered)
  }
  function coveredPending(paperId) {
    const parts = judgedPhraseParts(db, paperId)
    const named = namedPlaces({ prepare: q }, paperId)
    const covered = { all: 0, content: 0 }
    if (!parts.size && !named.size) return covered
    for (const row of q(`SELECT o.block_key, o.sentence, o.start_cp, o.end_cp,
        o.entry_id IN (SELECT entry_id FROM sense_skip_entry) AS skipped FROM occurrence o
        LEFT JOIN entry e ON e.entry_id = o.entry_id
      WHERE o.paper_id = ? AND o.sense_id IS NULL AND e.kind IS NOT 'phrase'`).all(paperId)) {
      if (!coveredByParts(parts, row.block_key, row.sentence, row.start_cp, row.end_cp)
        && !named.has(placeKey(row.block_key, row.sentence, row.start_cp, row.end_cp))) continue
      covered.all++
      if (!row.skipped) covered.content++
    }
    return covered
  }
  // 实词待判：名单已同步（有 sense_skip_digest）才算，否则 NULL。和 pending_count 同一个口径，只多去掉名单里的词条。
  function refreshContentPending(paperId, covered = coveredPending(paperId)) {
    q(`UPDATE paper_index SET pending_content_count = CASE WHEN EXISTS (SELECT 1 FROM meta WHERE key = 'sense_skip_digest')
      THEN (SELECT COUNT(*) FROM occurrence WHERE paper_id = ?1 AND sense_id IS NULL
        AND entry_id NOT IN (SELECT entry_id FROM sense_skip_entry)) - ?2 END WHERE paper_id = ?1`).run(paperId, covered.content)
  }
  // 名单变了（digest 不同）：换掉 sense_skip_entry、整列置空，再一卷一个事务补算，每卷后让出。名单读不到（list 为 null）：
  // 删掉 digest 和名单，整列保持 NULL。中途重启时 digest 已写，下一轮接着补 NULL 的卷。
  // pending_content_generation 跟着 generation 走（bump）：回滚到不认这一列的代码期间写过的卷不会更新它，升级回来时
  // 两个 generation 对不上，整列重算（eqb-reviewer 12-16）。
  function* syncSenseSkipSteps(list) {
    const digest = list?.digest ?? null
    if ((meta('sense_skip_digest') ?? null) !== digest || meta('pending_content_generation') !== meta('generation')) {
      transaction(() => {
        q('DELETE FROM sense_skip_entry').run()
        if (digest) {
          const insert = q('INSERT INTO sense_skip_entry (entry_id) VALUES (?) ON CONFLICT(entry_id) DO NOTHING')
          for (const id of list.ids) insert.run(id)
          setMeta('sense_skip_digest', digest)
        } else q("DELETE FROM meta WHERE key = 'sense_skip_digest'").run()
        q('UPDATE paper_index SET pending_content_count = NULL').run()
        setMeta('pending_content_generation', meta('generation') ?? '0')
      })
      yield
    }
    if (!digest) return { filled: 0 }
    let filled = 0
    for (const { paper_id: paperId } of q("SELECT paper_id FROM paper_index WHERE pending_content_count IS NULL AND status = 'indexed'").all()) {
      transaction(() => refreshContentPending(paperId))
      filled++
      yield
    }
    return { filled }
  }
  // Fills the counts of papers indexed before the columns existed: one paper per transaction, a yield after each.
  function* fillPaperCountsSteps() {
    let filled = 0
    // 计数口径变了（PENDING_RULE）也整列重算：两列一起置空，一卷一个事务补。
    // pending_rule_generation 只有懂这个口径的代码的 bump 才跟着走：回滚到旧代码期间写过的卷按旧口径算，
    // 升级回来时它和 generation 对不上，整列重算（eqb-reviewer 12-17）。
    if (meta('paper_counts_generation') !== meta('generation') || meta('pending_rule') !== PENDING_RULE
      || meta('pending_rule_generation') !== meta('generation')) {
      transaction(() => {
        q('UPDATE paper_index SET occurrence_count = NULL, pending_count = NULL, pending_content_count = NULL').run()
        setMeta('paper_counts_generation', meta('generation') ?? '0')
        setMeta('pending_rule', PENDING_RULE)
        setMeta('pending_rule_generation', meta('generation') ?? '0')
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
  // list_tables_generation the same way for the list tables and the rows' list keys. Both follow only while they
  // match: a generation that went ahead without them (older code) stays visible as a mismatch.
  const bump = () => {
    const previous = meta('generation') ?? '0'
    const generation = Number(previous) + 1
    setMeta('generation', generation)
    for (const key of ['paper_counts_generation', 'list_tables_generation', 'pending_content_generation', 'pending_rule_generation']) {
      if ((meta(key) ?? '0') === previous) setMeta(key, generation)
    }
  }

  // ---- List tables backfill (read side): the rows' list keys, the list indexes, then every entry's list rows ----
  // A generation that moved without this code (a rollback, then this code again) starts it all over: the tables are
  // emptied, every paper's keys checked again. Rows written by this code carry their keys and keep the tables.
  // A backfill done under an older OTTER_LIST_TABLES_VERSION left its cursor at the last entry: a new version (a new
  // column, list-tables-2 stem_hits) starts the cursor over, so every entry is written again (eqb-reviewer 12-15).
  function restartStaleListTables() {
    const stored = meta('list_tables_version')
    if (stored && stored !== OTTER_LIST_TABLES_VERSION) {
      transaction(() => q("DELETE FROM meta WHERE key IN ('list_tables_version', 'list_tables_cursor')").run())
    }
  }
  function* fillListKeysSteps({ deadline = Infinity } = {}) {
    restartStaleListTables()
    const generation = meta('generation') ?? '0'
    let reset = false
    if ((meta('list_tables_generation') ?? null) !== generation) {
      // The marks go first, so no delta reads half-emptied tables as filled.
      transaction(() => {
        q("DELETE FROM meta WHERE key IN ('list_tables_version', 'list_keys_done', 'list_tables_cursor')").run()
        setMeta('list_tables_generation', generation)
      })
      for (const table of ['entry_facet', 'entry_group']) {
        const del = q(`DELETE FROM ${table} WHERE entry_id IN (SELECT DISTINCT entry_id FROM ${table} LIMIT 100)`)
        while (transaction(() => Number(del.run().changes)) > 0) yield
      }
      reset = true
      yield
    }
    let keyed = 0
    if (meta('list_keys_done') !== '1') {
      // A paper's rows are written together, so its first and last row (occurrence_paper order) tell whether all have
      // the paper's current keys; a fill cut short leaves its last rows behind and is redone.
      const keysOf = "COALESCE(tier_rank, '') || ',' || COALESCE(year_key, '')"
      const ends = q(`SELECT (SELECT ${keysOf} FROM occurrence WHERE paper_id = ?1 ORDER BY ordinal, sentence, start_cp, id LIMIT 1) AS first,
        (SELECT ${keysOf} FROM occurrence WHERE paper_id = ?1 ORDER BY ordinal DESC, sentence DESC, start_cp DESC, id DESC LIMIT 1) AS last`)
      for (const paper of q("SELECT paper_id, tier, year FROM paper_index WHERE status = 'indexed' ORDER BY paper_id").all()) {
        if (performance.now() > deadline) return { reset, keyed, done: false }
        const want = `${tierRank(paper.tier)},${yearKey(paper.year)}`
        const have = ends.get(paper.paper_id)
        if (have.first === null || (have.first === want && have.last === want)) { yield; continue }
        const ids = q('SELECT id FROM occurrence WHERE paper_id = ? ORDER BY ordinal, sentence, start_cp, id').all(paper.paper_id).map(row => row.id)
        for (let at = 0; at < ids.length; at += LIST_FILL_ROWS) {
          // The paper's keys read in each transaction: a rewrite in between has already written its own.
          transaction(() => {
            const current = q("SELECT tier, year FROM paper_index WHERE paper_id = ? AND status = 'indexed'").get(paper.paper_id)
            if (!current) return
            q('UPDATE occurrence SET tier_rank = ?, year_key = ? WHERE id IN (SELECT value FROM json_each(?)) AND paper_id = ?')
              .run(tierRank(current.tier), yearKey(current.year), JSON.stringify(ids.slice(at, at + LIST_FILL_ROWS)), paper.paper_id)
          })
          yield
        }
        keyed++
      }
      transaction(() => setMeta('list_keys_done', '1'))
    }
    return { reset, keyed, done: true }
  }
  // List indexes still missing (built by the writer, after the keys are filled).
  // Reads a replaced index once, in key order, WARM_INDEX_ROWS index rows per step (keyset on the full index key plus
  // rowid, so a frequent word's run is split too), so DROP INDEX then frees pages already in the page cache: on a cold
  // production file a bare DROP reads every page of it in one step. SQLite seeks on the three index columns and skips
  // rowids within the run, so each page of one long (entry, rep, paper) run rescans it from its start: cached, a few ms.
  function* warmIndexSteps(name) {
    if (!OBSOLETE_INDEXES.includes(name)) return 0
    const rep = name === 'occurrence_rep_public' ? 'rep_public' : 'rep_all'
    const cols = `entry_id, ${rep}, paper_id, rowid`
    const keyOf = row => [row.entry_id, row[rep], row.paper_id, row.rid]
    const pick = `entry_id, ${rep}, paper_id, rowid AS rid`
    const first = q(`SELECT ${pick} FROM occurrence INDEXED BY ${name} ORDER BY ${cols} LIMIT ${WARM_INDEX_ROWS}`)
    const next = q(`SELECT ${pick} FROM occurrence INDEXED BY ${name} WHERE (${cols}) > (?, ?, ?, ?) ORDER BY ${cols} LIMIT ${WARM_INDEX_ROWS}`)
    let rows = 0
    let page = first.all()
    while (page.length) {
      rows += page.length
      if (page.length < WARM_INDEX_ROWS) break
      yield
      page = next.all(...keyOf(page.at(-1)))
    }
    return rows
  }
  // Replaced indexes still in the file, droppable once the list table indexes are there.
  function obsoleteIndexes() {
    if (pendingListIndexes().length) return []
    const have = new Set(q("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(row => row.name))
    return OBSOLETE_INDEXES.filter(name => have.has(name))
  }
  function pendingListIndexes() {
    const have = new Set(q("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(row => row.name))
    return LIST_TABLE_INDEXES.filter(sql => !have.has(sql.match(/INDEX IF NOT EXISTS (\w+)/)[1]))
  }
  // Every entry's list rows, in entry id order from meta list_tables_cursor; each entry is planned whole and written
  // with its cursor in one transaction (its flags and counts too, which only change if they had drifted). An entry
  // that a write changed while it was read is tried again, then left dirty for the reconcile's recompute.
  function* fillListTablesSteps({ deadline = Infinity } = {}) {
    restartStaleListTables()
    if (listTablesDone()) return { entries: 0, done: true }
    if (meta('list_keys_done') !== '1' || pendingListIndexes().length) return { entries: 0, done: false }
    let entries = 0
    let flagged = false
    const next = q('SELECT DISTINCT entry_id FROM occurrence WHERE entry_id > ? ORDER BY entry_id LIMIT 100')
    for (;;) {
      const ids = next.all(meta('list_tables_cursor') ?? '').map(row => row.entry_id)
      if (!ids.length) break
      for (const entryId of ids) {
        if (performance.now() > deadline) {
          if (flagged) transaction(bump)
          return { entries, done: false }
        }
        for (let attempt = 0; ; attempt++) {
          const seq = writeSeq
          const steps = planEntry(entryId)
          let step = steps.next()
          while (!step.done) { yield; step = steps.next() }
          if (seq !== writeSeq && attempt < 2) continue
          const plan = step.value
          transaction(() => {
            if (seq !== writeSeq) markDirty([entryId])
            else { applyPlan(entryId, plan); if (plan.flags.length) flagged = true }
            setMeta('list_tables_cursor', entryId)
          })
          break
        }
        entries++
        yield
      }
    }
    // Rows of entries that no longer have any occurrence.
    transaction(() => {
      q('DELETE FROM entry_facet WHERE entry_id NOT IN (SELECT entry_id FROM occurrence)').run()
      q('DELETE FROM entry_group WHERE entry_id NOT IN (SELECT entry_id FROM occurrence)').run()
      setMeta('list_tables_version', OTTER_LIST_TABLES_VERSION)
      if (flagged) bump()
    })
    return { entries, done: true }
  }
  // The list tables can serve reads: rules current, keys filled, indexes built, every entry written.
  function tablesReady() {
    return listsReady() && listTablesDone() && meta('list_keys_done') === '1'
      && (meta('list_tables_generation') ?? null) === (meta('generation') ?? '0') && pendingListIndexes().length === 0
  }
  const dirtyEntryIds = () => q('SELECT entry_id FROM stat_dirty').all().map(row => row.entry_id)

  const hasSavedPlaces = paperId => Boolean(q('SELECT 1 FROM sense_annotation WHERE paper_id = ? LIMIT 1').get(paperId)
    ?? q('SELECT 1 FROM sense_misfit WHERE paper_id = ? LIMIT 1').get(paperId)
    ?? q('SELECT 1 FROM name_mark WHERE paper_id = ? LIMIT 1').get(paperId))
  // Keeps a paper's blocks for its next build before they go, when it holds judged places. A paper with no blocks (failed
  // again, or withdrawn after failing) keeps what it already has.
  function retireBlocks(paperId) {
    if (!q('SELECT 1 FROM block WHERE paper_id = ? LIMIT 1').get(paperId)) return
    q('DELETE FROM retired_block WHERE paper_id = ?').run(paperId)
    if (hasSavedPlaces(paperId)) q(`INSERT INTO retired_block (paper_id, ${RETIRED_COLUMNS}) SELECT paper_id, ${RETIRED_COLUMNS} FROM block WHERE paper_id = ?`).run(paperId)
  }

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
      retireBlocks(paperId)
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
      retireBlocks(paper.paperId)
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
  // A place whose row already has a sense: another sense is refused ('alreadyJudged') when allowRejudge is false, the
  // same sense is accepted and left as it is. With allowRejudge the row is written either way (source and rule too).
  // accepted = added + rejudged + same. The HTTP route passes allowRejudge: false unless the caller asks (BUB-604).
  // A row with staleSense (a single-sense row asked again) may replace only that very judgement: the row must still come
  // from single-sense and hold that sense, else it goes as without allowRejudge. keepJudged: the caller already ruled it out.
  // candidatesOnly (the HTTP route) refuses an entry with no row at the place: its ambiguous group was settled on another
  // entry since the caller looked. An annotation written there would show nothing now and win at the next re-index.
  function writeSenseAnnotations(rows, { source, ruleVersion = null, recompute = true, allowRejudge = true, candidatesOnly = false } = {}) {
    if (!['agent', 'neighbor', 'single-sense', 'editor', 'legacy', 'legacy-moved'].includes(source)) throw new TypeError(`unknown annotation source ${source}`)
    const accepted = []
    const rejected = []
    const touched = new Set()
    const counts = { added: 0, rejudged: 0, same: 0 }
    let written = 0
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
        // Read inside the transaction, so a row judged since the caller's dry run (or earlier in this batch) counts.
        const hit = block && q(`SELECT id, candidate_group, sense_id, sense_source FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ?
          AND start_cp = ? AND end_cp = ? AND entry_id = ?`)
          .get(input.paperId, block.block_key, input.sentence, input.start, input.end, input.entryId)
        if (candidatesOnly && !hit) { rejected.push({ row: input, reason: 'notACandidate' }); continue }
        const judged = hit?.sense_id ?? null
        const mayReplace = allowRejudge && !input.keepJudged
          && (input.staleSense === undefined || (hit?.sense_source === 'single-sense' && judged === input.staleSense))
        if (!mayReplace && judged !== null && judged !== input.senseId) {
          rejected.push({ row: input, reason: 'alreadyJudged', senseId: judged })
          continue
        }
        counts[judged === null ? 'added' : judged === input.senseId ? 'same' : 'rejudged']++
        if (!mayReplace && judged !== null) { accepted.push(input); continue }
        written++
        q(`INSERT INTO sense_annotation (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, surface, block_hash,
            sense_id, source, rule_version, annotated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id) DO UPDATE SET
            sense_id = excluded.sense_id, source = excluded.source, rule_version = excluded.rule_version,
            block_hash = COALESCE(excluded.block_hash, sense_annotation.block_hash),
            surface = COALESCE(excluded.surface, sense_annotation.surface), annotated_at = excluded.annotated_at`)
          .run(input.paperId, groupId, locator, input.sentence, input.start, input.end, input.entryId, input.surface ?? null,
            input.blockHash ?? block?.block_hash ?? null, input.senseId, source, ruleVersion, at)
        accepted.push(input)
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
      if (written) bump()
    }
    transaction(write)
    return { accepted: accepted.length, ...counts, rejected, touched: touched.size }
  }

  // 有标注的卷，含已不在库里的。沿主键一份一份跳着找，不扫整张表。
  function annotatedPapers() {
    const next = q('SELECT MIN(paper_id) AS id FROM sense_annotation WHERE paper_id > ?')
    const papers = []
    for (let id = next.get('').id; id !== null; id = next.get(id).id) papers.push(id)
    return papers
  }

  // sense-moves.json 的 rehome 表（词条合并）：被并义项的标注按同一位置换到保留词条的义项上，来源、规则版本、判义时间
  // 照抄，旧行删掉；保留词条在该位置已有标注的只删旧行。值为 null（作废）的不动。返回 writeSenseMoves 收的格式。
  // 标注按位置 + 词条存，行还没出现也能先写：之后的增量重建把保留词条的新行直接读成已判（annotationFor），
  // 所以这里不碰出现行、不排重新匹配。
  // 一份卷一份卷地找：一句扫完整张标注表在生产上占住写线程 28 秒（12-24，80 万行，读 458 MB）。
  // 给 paperId 只找那份；不给就找全部（对比新旧结果时用）。
  function rehomePlans(moves, paperId = null) {
    const pairs = Object.entries(moves ?? {}).filter(([from, to]) => typeof to === 'string' && to.includes('#') && from !== to)
    if (!pairs.length) return []
    if (paperId === null) return annotatedPapers().flatMap(id => rehomePlans(moves, id))
    const claimed = new Set()
    const targets = new Map(pairs)
    const has = q(`SELECT 1 FROM sense_annotation WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ?
        AND end_cp = ? AND entry_id = ?`)
    // 先按词条在主键索引里筛（主键末列就是 entry_id），只有被并词条的行才去读整行。
    const items = q(`SELECT * FROM sense_annotation WHERE rowid IN (SELECT rowid FROM sense_annotation
        WHERE paper_id = ? AND entry_id IN (SELECT value FROM json_each(?))) ORDER BY rowid`)
      .all(paperId, JSON.stringify([...new Set(pairs.map(([from]) => from.split('#')[0]))]))
      .filter(row => targets.has(row.sense_id)).map(row => {
        const target = targets.get(row.sense_id)
        const old = { paperId: row.paper_id, groupId: row.group_id, locator: row.locator, sentence: row.sentence, start: row.start_cp,
          end: row.end_cp, entryId: row.entry_id, surface: row.surface, blockHash: row.block_hash, senseId: row.sense_id,
          source: row.source, ruleVersion: row.rule_version, annotatedAt: row.annotated_at }
        const entryId = target.split('#')[0]
        const key = JSON.stringify([row.paper_id, row.group_id, row.locator, row.sentence, row.start_cp, row.end_cp, entryId])
        const kept = Boolean(has.get(row.paper_id, row.group_id, row.locator, row.sentence, row.start_cp, row.end_cp, entryId)) || claimed.has(key)
        claimed.add(key)
        return { paperId: row.paper_id, blockKey: null, groupId: row.group_id, locator: row.locator, sentence: row.sentence,
          start: row.start_cp, end: row.end_cp, blockHash: row.block_hash, entryId: row.entry_id,
          outcome: kept ? 'targetKept' : 'moved', to: target, oldRows: 1,
          ops: [{ op: 'delete', row: old }, ...(kept ? [] : [{ op: 'insert', row: { ...old, entryId, senseId: target } }])],
          occurrence: null, rematch: false, undoRematch: true }
      })
    return items.length ? [{ paperId, items }] : []
  }

  // 义项改挂（senseMoves.mjs 归类好的 plans，每份卷一项）：一次调用一个事务。标注表按 ops 逐行改，日志每处一行；
  // 出现行：同词条原地换义项，换词条和退回的先清掉义项（差额更新统计），再把卷的 matcher_version 置空，
  // 下次对账重新匹配：去处词条的行、判义当时删掉的歧义候选这样才回来。
  function writeSenseMoves(plans, { actor, reason = null, ruleVersion, undo = false } = {}) {
    if (typeof actor !== 'string' || !actor) throw new TypeError('sense move actor is required')
    if (typeof ruleVersion !== 'string' || !ruleVersion) throw new TypeError('sense move ruleVersion is required')
    const at = new Date(now()).toISOString()
    const rematch = []
    let accepted = 0
    transaction(() => {
      const remove = q(`DELETE FROM sense_annotation WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ?
        AND end_cp = ? AND entry_id = ? AND sense_id = ?`)
      const insert = q(`INSERT INTO sense_annotation (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, surface, block_hash,
        sense_id, source, rule_version, annotated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      const change = q(`UPDATE sense_annotation SET sense_id = ? WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ?
        AND start_cp = ? AND end_cp = ? AND entry_id = ? AND sense_id = ?`)
      const log = q(`INSERT INTO sense_misfit_log (at, action, paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id,
        block_hash, actor, reason, rule_version, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      const one = (result, row) => {
        if (result.changes !== 1) throw new Error(`sense move: ${row.paperId} ${row.locator} ${row.senseId} changed under the plan`)
      }
      for (const { paperId, items } of plans) {
        const positions = [...new Map(items.filter(item => item.blockKey && item.occurrence)
          .map(item => [JSON.stringify([item.blockKey, item.sentence, item.start, item.end]), [item.blockKey, item.sentence, item.start, item.end]])).values()]
        const scope = positions.length ? captureScope(paperId, positions) : null
        // 一份卷里先删完再写：一条判义的新位置可能正被这一批里另一条的旧位置占着（reattach.mjs）。
        const placeOf = row => [row.paperId, row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId]
        for (const { op, row } of items.flatMap(item => item.ops)) if (op === 'delete') one(remove.run(...placeOf(row), row.senseId), row)
        for (const item of items) {
          for (const { op, row, to } of item.ops) {
            const place = placeOf(row)
            if (op === 'delete') continue
            if (op === 'sense') one(change.run(to, ...place, row.senseId), row)
            else insert.run(...place, row.surface, row.blockHash, row.senseId, row.source, row.ruleVersion, row.annotatedAt)
          }
          const position = [paperId, item.blockKey, item.sentence, item.start, item.end]
          if (item.occurrence?.op === 'sense') {
            q(`UPDATE occurrence SET sense_id = ? WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ? AND end_cp = ?
              AND entry_id = ? AND sense_id = ?`).run(item.occurrence.to, ...position, item.entryId, item.occurrence.from)
          } else if (item.occurrence?.op === 'clear') {
            for (const entryId of item.occurrence.entries ?? [item.entryId]) {
              q(`UPDATE occurrence SET sense_id = NULL, sense_source = NULL WHERE paper_id = ? AND block_key = ? AND sentence = ?
                AND start_cp = ? AND end_cp = ? AND entry_id = ?`).run(...position, entryId)
            }
          }
          log.run(at, undo ? 'move-undo' : item.outcome === 'requeued' ? 'move-requeue' : 'move', paperId, item.groupId,
            item.locator ?? item.ops[0].row.locator, item.sentence, item.start, item.end, item.entryId, item.blockHash, actor, reason, ruleVersion,
            JSON.stringify(undo ? { undoes: item.undoes } : { outcome: item.outcome, reason: item.reason ?? null, to: item.to ?? null,
              blockKey: item.blockKey, ops: item.ops, occurrence: item.occurrence, rematch: item.undoRematch ?? item.rematch }))
          accepted++
        }
        if (scope) {
          drain(applyScopeDeltaSteps(paperId, positions, scope, captureScope(paperId, positions)))
          refreshPaperCounts(paperId)
        }
        if (items.some(item => item.rematch)) {
          q("UPDATE paper_index SET matcher_version = '' WHERE paper_id = ?").run(paperId)
          rematch.push(paperId)
        }
      }
      if (accepted) bump()
    })
    return { accepted, rematch }
  }

  // 误配标记 / 撤销（契约 §7.5）。expect: 预演返回的 { rows, digest }，重算对不上就整批拒绝、什么也不写。
  // 标记：每份卷 captureScope → 记 sense_misfit + 日志 → 删这一处这个词条的出现行（歧义组只剩一个候选就不再歧义）
  // → 差额更新统计和小表 → 卷计数。撤销：改 revoked + 日志，把卷的 matcher_version 置空，下次对账重新匹配放回。
  function writeSenseMisfits(rows, { action, actor, reason = null, ruleVersion = null, expect = null, sources = null } = {}) {
    if (typeof actor !== 'string' || !actor) throw new TypeError('misfit actor is required')
    const at = new Date(now()).toISOString()
    let result = null
    const write = () => {
      const plan = planSenseMisfits(db, rows, action, { sources })
      if (expect && (plan.rows !== expect.rows || plan.digest !== expect.digest)) {
        throw Object.assign(new Error(`误配预演对不上：现在 ${plan.rows} 行（${plan.digest}），预演 ${expect.rows} 行（${expect.digest}），请重新预演`),
          { status: 409, code: 'OTTER_MISFIT_PLAN_CHANGED' })
      }
      const log = q(`INSERT INTO sense_misfit_log (at, action, paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id,
        block_hash, actor, reason, rule_version, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      const rematch = []
      let removed = 0
      for (const paperRows of Map.groupBy(plan.accepted, row => row.paperId).values()) {
        const paperId = paperRows[0].paperId
        if (action === 'clear') {
          // 判义结果删掉、出现行退回待判（差额更新统计），再整卷重新匹配：定案时删掉的歧义候选这样才回来。
          const positions = [...new Map(paperRows.map(row => [JSON.stringify([row.blockKey, row.sentence, row.start, row.end]),
            [row.blockKey, row.sentence, row.start, row.end]])).values()]
          const scope = captureScope(paperId, positions)
          for (const row of paperRows) {
            q(`DELETE FROM sense_annotation WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ?
              AND end_cp = ? AND entry_id = ?`).run(paperId, row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId)
            log.run(at, 'clear', paperId, row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId, row.blockHash, actor,
              reason, ruleVersion, JSON.stringify(row.cleared))
            removed += q(`UPDATE occurrence SET sense_id = NULL, sense_source = NULL WHERE paper_id = ? AND block_key = ? AND sentence = ?
              AND start_cp = ? AND end_cp = ? AND entry_id = ?`).run(paperId, row.blockKey, row.sentence, row.start, row.end, row.entryId).changes
          }
          drain(applyScopeDeltaSteps(paperId, positions, scope, captureScope(paperId, positions)))
          refreshPaperCounts(paperId)
          q("UPDATE paper_index SET matcher_version = '' WHERE paper_id = ?").run(paperId)
          rematch.push(paperId)
          continue
        }
        if (action === 'revoke') {
          for (const row of paperRows) {
            q(`UPDATE sense_misfit SET status = 'revoked', actor = ?, reason = ?, rule_version = ?, updated_at = ?
              WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ? AND end_cp = ? AND entry_id = ?`)
              .run(actor, reason, ruleVersion, at, paperId, row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId)
            log.run(at, 'revoke', paperId, row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId, row.blockHash, actor, reason, ruleVersion, null)
          }
          q("UPDATE paper_index SET matcher_version = '' WHERE paper_id = ?").run(paperId)
          rematch.push(paperId)
          continue
        }
        const positions = [...new Map(paperRows.map(row => [JSON.stringify([row.blockKey, row.sentence, row.start, row.end]),
          [row.blockKey, row.sentence, row.start, row.end]])).values()]
        const scope = captureScope(paperId, positions)
        for (const row of paperRows) {
          q(`INSERT INTO sense_misfit (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, surface, block_hash, status,
              reason, actor, rule_version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?,
              (SELECT surface FROM occurrence WHERE id = ?), ?, 'active', ?, ?, ?, ?)
            ON CONFLICT(paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id) DO UPDATE SET status = 'active',
              surface = excluded.surface, block_hash = excluded.block_hash, reason = excluded.reason, actor = excluded.actor,
              rule_version = excluded.rule_version, updated_at = excluded.updated_at`)
            .run(paperId, row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId, row.occurrenceId, row.blockHash,
              reason, actor, ruleVersion, at)
          log.run(at, 'mark', paperId, row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId, row.blockHash, actor, reason, ruleVersion, null)
          const hit = q('SELECT candidate_group FROM occurrence WHERE id = ?').get(row.occurrenceId)
          removed += q('DELETE FROM occurrence WHERE id = ?').run(row.occurrenceId).changes
          if (hit?.candidate_group === null || hit?.candidate_group === undefined) continue
          const left = q('SELECT id FROM occurrence WHERE paper_id = ? AND candidate_group = ?').all(paperId, hit.candidate_group)
          if (left.length === 1) q('UPDATE occurrence SET ambiguous = 0, candidate_group = NULL WHERE id = ?').run(left[0].id)
        }
        drain(applyScopeDeltaSteps(paperId, positions, scope, captureScope(paperId, positions)))
        refreshPaperCounts(paperId)
      }
      if (plan.rows) bump()
      result = { action, accepted: plan.rows, rejected: plan.rejected, removed, rematch, digest: plan.digest }
    }
    transaction(write)
    return result
  }

  // 专名标记 / 替换 / 整批撤（契约 §7.9）。rows：planNameMarks 接受的行，执行前在同一个事务里再核一遍。单纯标记只动 name_mark 和
  // 这几份卷的待判数，出现行和统计没变，不改 generation；替换和撤回替换会动义项，统计按这几处的差额更新，generation 加 1。
  function writeNameMarks(rows, { action, actor, reason = null, ruleVersion, senseUsable }) {
    if (typeof actor !== 'string' || !actor) throw new TypeError('name mark actor is required')
    return transaction(() => {
      const plan = planNameMarks(db, rows, { action, ruleVersion, senseUsable })
      const at = new Date(now()).toISOString()
      let accepted = 0
      let senses = 0
      for (const [paperId, paperRows] of Map.groupBy(plan.accepted, row => row.paperId)) {
        const positions = sensePlaces(paperRows)
        const scope = positions.length ? captureScope(paperId, positions) : null
        accepted += applyNameMarks(db, paperRows, { action, actor, reason, ruleVersion, at })
        if (scope) drain(applyScopeDeltaSteps(paperId, positions, scope, captureScope(paperId, positions)))
        refreshPaperCounts(paperId)
        senses += positions.length
      }
      if (senses) bump()
      return { accepted, rejected: plan.rejected, senses, ...(plan.notRestored ? { notRestored: plan.notRestored } : {}) }
    })
  }

  // 换词条 / 整批撤（契约 §7.10）。rows：planSenseSwitches 接受的行，执行前在同一个事务里再核一遍。两边词条的统计按这几处的差额更新。
  function writeSenseSwitches(rows, { action, actor, reason = null, ruleVersion, senseUsable, shared }) {
    if (typeof actor !== 'string' || !actor) throw new TypeError('sense switch actor is required')
    return transaction(() => {
      const plan = planSenseSwitches(db, rows, { action, ruleVersion, senseUsable, shared })
      const at = new Date(now()).toISOString()
      let accepted = 0
      for (const [paperId, paperRows] of Map.groupBy(plan.accepted, row => row.paperId)) {
        const positions = paperRows.map(row => [row.blockKey, row.sentence, row.start, row.end])
        const scope = captureScope(paperId, positions, paperRows.map(row => row.to.split('#')[0]))
        accepted += applySenseSwitches(db, paperRows, { action, actor, reason, ruleVersion, at })
        drain(applyScopeDeltaSteps(paperId, positions, scope, captureScope(paperId, positions)))
        refreshPaperCounts(paperId)
      }
      if (accepted) bump()
      return { accepted, rejected: plan.rejected, ...(plan.notRestored ? { notRestored: plan.notRestored } : {}) }
    })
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
          upsert.run(entry.entryId, entry.kind, entry.headword, JSON.stringify(storedListsOf(entry)), String(entry.version ?? 0))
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

  const listPaperOccurrences = (paperId, options) => runStepsSync(listPaperOccurrencesSteps(paperId, options))

  // 分步（BUB-554）：库在头一步里读完（strays：连游离词一起读），后面几步只整理读出来的行。
  // 几条查询不在同一个读事务里，写线程可能在中间提交：要给人看或存下来的，读的一方算完再核一次代次。
  function* listPaperOccurrencesSteps(paperId, { viewer, strays = false } = {}) {
    const paper = paperRow(paperId, viewer)
    if (!paper) return null
    const blocks = paperBlocks(paperId, viewer)
    const stored = q(`SELECT o.*, b.block_kind, b.locator, b.paragraph_id, b.question_id, b.option_label, b.is_correct, b.block_hash,
      b.source_sentence_id, b.source_text_sha FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE o.paper_id = ? ORDER BY o.ordinal, o.sentence, o.start_cp, o.end_cp, o.entry_id`).all(paperId)
    const found = strays ? listPaperStrays(paperId, { viewer }) ?? [] : null
    const rows = []
    for (let at = 0; at < stored.length; at += PAPER_ROWS_STEP) {
      yield at ? 'rows' : 'read-index'
      for (const row of stored.slice(at, at + PAPER_ROWS_STEP)) if (viewer?.answers || row.role !== 'answer') rows.push(occurrenceRow(row, viewer))
    }
    return { paper: paperSummary(paper), blocks, rows, ...(found ? { strays: found } : {}) }
  }

  const paperBlocks = (paperId, viewer) => q('SELECT * FROM block WHERE paper_id = ? ORDER BY ordinal').all(paperId)
    .filter(block => viewer?.answers || block.block_kind !== 'answer')
    .map(block => ({ ...blockLocation(block), locator: block.locator, text: block.text, blockHash: block.block_hash,
      sentenceRule: block.sentence_rule ?? null }))

  // 只看一处的调用方（生词本）用这两个：整份卷的出现行有三四千条，第一次读要占主线程两三百毫秒，
  // 同时发出的点词因此等不到底座的回包（BUB-587，生产 12-22 实测）。
  function listPaperBlocks(paperId, { viewer } = {}) {
    return paperRow(paperId, viewer) ? paperBlocks(paperId, viewer) : null
  }

  function listBlockOccurrences(paperId, blockKey, { viewer } = {}) {
    if (!paperRow(paperId, viewer)) return null
    return q(`SELECT o.*, b.block_kind, b.locator, b.paragraph_id, b.question_id, b.option_label, b.is_correct, b.block_hash,
      b.source_sentence_id, b.source_text_sha FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE o.paper_id = ? AND o.block_key = ? ORDER BY o.sentence, o.start_cp, o.end_cp, o.entry_id`).all(paperId, blockKey)
      .filter(row => viewer?.answers || row.role !== 'answer')
      .map(row => occurrenceRow(row, viewer))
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

  // 卷面点词、划选（规划线程 12-19）：一份卷里几块各取一段的出现行。块按（题组, 定位）找，块哈希对不上（卷返修后还没重建）
  // 回 stale；卷没索引好回 notIndexed，读者看不到的卷回 hidden，都不给行。答案块只给看得到答案的读者。
  // spans: [{ groupId, locator, blockHash, from, to, page? }]，from/to 是块内 code point；行的偏移照表里存的（句内，另给 sentenceStart）。
  // parts（合段的各截，形状同 span）：整段对不上、各截都对得上时按截回，{ state: 'ok', via: 'parts', parts: [每截一份] }。
  // page（卷面文字 + 空的区间）：带空、带中文注释的块两边写法不同，对着这一块的原文换算，at 是换好的区间；还有别的字不同就仍是 stale。
  function occurrencesAt(paperId, spans, { viewer } = {}) {
    const paper = q('SELECT visibility, status FROM paper_index WHERE paper_id = ?').get(paperId)
    if (!paper || paper.status !== 'indexed') return { state: 'notIndexed', spans: [] }
    if (!viewer?.staff && paper.visibility !== 'public') return { state: 'hidden', spans: [] }
    const answerOf = span => {
      const block = q('SELECT block_key, block_hash, block_kind, text, sentence_rule FROM block WHERE paper_id = ? AND group_id = ? AND locator = ?')
        .get(paperId, String(span.groupId), String(span.locator))
      if (!block || (block.block_kind === 'answer' && !viewer?.answers)) return { state: 'noBlock', rows: [] }
      let { from, to } = span
      const stale = span.blockHash && span.blockHash !== block.block_hash
      if (stale) {
        const at = span.page ? indexRangeOf(span.page, block.text, from, to) : null
        if (!at) return { state: 'stale', rows: [] }
        ;[from, to] = at
      }
      const rows = q(`SELECT sentence, sentence_start, start_cp, end_cp, surface, entry_id, sense_id, sense_source, ambiguous,
          candidate_group, parts_json FROM occurrence WHERE paper_id = ? AND block_key = ? ORDER BY sentence, start_cp, end_cp`)
        .all(paperId, block.block_key)
        .filter(row => row.sentence_start + row.start_cp < to && row.sentence_start + row.end_cp > from)
        .map(row => ({ sentence: row.sentence, sentenceStart: row.sentence_start, start: row.start_cp, end: row.end_cp,
          surface: row.surface, entryId: row.entry_id, senseId: row.sense_id ?? null, senseSource: row.sense_source ?? null,
          ambiguous: Boolean(row.ambiguous), candidateGroup: row.candidate_group ?? null,
          parts: row.parts_json ? JSON.parse(row.parts_json) : null }))
      const names = blockNames({ prepare: q }, paperId, { groupId: String(span.groupId), locator: String(span.locator), block, from, to })
      return { state: 'ok', ...(stale ? { at: [from, to] } : {}), rows, ...(names.length ? { names } : {}) }
    }
    return { state: 'ok', spans: spans.map(span => {
      const answer = answerOf(span)
      if (answer.state === 'ok' || !span.parts?.length) return answer
      const parts = span.parts.map(answerOf)
      return parts.every(part => part.state === 'ok') ? { state: 'ok', via: 'parts', parts, rows: [] } : answer
    }) }
  }

  // 听力练习页、题本页点的词是不是专名、在不在判过的短语里（nameMarks.mjs 的 nameNear）：看得到这份卷才给。
  function nameNear(paperId, place, { viewer } = {}) {
    const paper = q('SELECT visibility, status FROM paper_index WHERE paper_id = ?').get(paperId)
    if (paper?.status !== 'indexed' || (!viewer?.staff && paper.visibility !== 'public')) return { nameMark: null, phrase: null }
    return nameNearIn({ prepare: q }, paperId, place)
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
        o.sentence, o.start_cp, o.end_cp, o.id LIMIT ? OFFSET ?`).all(...params, size, offset).map(row => row.id)
    const items = inOrder(ids, rowsById(ids)).map(row => ({ ...withSentence(row, viewer), alsoIn: alsoIn(row, viewer) }))
    return { total, facets, items, nextCursor: offset + items.length < total ? encodeCursor(offset + items.length) : null }
  }

  // 一个义项的例句候选，分页（词条页补例句，BUB-479）。按 (sense_id, entry_id) 索引以 id 递增翻页，每页最多读 page 行，
  // 在这一页里按可见性、答案隔离、同文去重、非歧义筛，去掉短文改错的错句（和 listEntryOccurrences 同口径），只回轻量的行（id、role、tier、year）；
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
        AND o.group_type <> 'errorCorrection'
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
    return inOrder(kept, rowsById(kept)).map(row => {
      const item = withSentence(row, viewer)
      const block = [...row.block_text]
      return { ...item, cutAtTitle: isCutAtTitle(item.sentenceText, block.slice(0, row.sentence_start).join(''),
        block.slice(row.sentence_start + [...item.sentenceText].length).join('')) }
    })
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
      ORDER BY o.role <> 'passage', o.ordinal, o.sentence, o.start_cp, o.end_cp, o.id LIMIT 1`)
    const copiesOfGroup = groupCopies(where, viewer)
    const items = groups.map(group => {
      const [first] = rowsById(firstOf.all(...filtered.params, group.paper_id, group.group_id).map(row => row.id))
      return passageItem(group, first, copiesOfGroup.all(...filtered.params, group.paper_id, group.group_id), group.hits)
    })
    return { total, items }
  }
  // Other papers (that this viewer can see) holding the same long text at a place this group lists.
  const groupCopies = (where, viewer) => q(`SELECT DISTINCT p2.paper_id AS paperId, p2.short_title AS shortTitle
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
  function passageItem(group, first, copies, hits) {
    const also = new Map(copies.map(item => [item.paperId, { ...item }]))
    return {
      paperId: group.paper_id, paperTitle: group.title, shortTitle: group.short_title, year: group.year ?? null,
      tier: group.tier, groupId: group.group_id, groupType: group.group_type, hits, visibility: group.visibility,
      snippet: sentenceFrom(first.block_text, first.sentence_start, first.next_start ?? undefined),
      alsoIn: [...also.values()].sort((a, b) => a.paperId.localeCompare(b.paperId)),
    }
  }

  // ---- The same two lists from the list tables (read side step 2; not on a route yet) ----
  // Same answers as listEntryOccurrences / listEntryPassages, row for row (verify-otter-list-tables), reading the
  // entry's facet rows, its group rows and one page of the list index instead of every row of the entry.
  function listFilters({ tier, yearFrom, yearTo, groupType, senseId, role } = {}) {
    const year = value => Number.isInteger(Number(value)) && value !== null && value !== undefined && value !== '' ? Number(value) : null
    return { tier: tier === 'gaokao' || tier === 'mock' ? tier : null, yearFrom: year(yearFrom), yearTo: year(yearTo),
      groupType: GROUP_TYPES.includes(groupType) ? groupType : null,
      senseId: senseId === null ? null : typeof senseId === 'string' && senseId ? senseId : undefined,
      role: ['passage', 'stem', 'option', 'answer'].includes(role) ? role : null }
  }
  // An entry left dirty (a bulk write, a failed paper, a delta that went below zero) has stale flags and list rows
  // until its recompute (the next reconcile; the writer alerts past 10 minutes). Its lists answer `updating` meanwhile
  // (contract §8.3): no reading the entry's rows the old way, which on a frequent word reads hundreds of MB cold.
  const UPDATING_OCCURRENCES = () => ({ total: 0, facets: { tier: {}, years: {}, groupTypes: {}, senses: {}, roles: {} }, items: [],
    nextCursor: null, pending: true, updating: true })
  const UPDATING_PASSAGES = () => ({ total: 0, items: [], pending: true, updating: true })
  const isDirty = entryId => Boolean(q('SELECT 1 FROM stat_dirty WHERE entry_id = ?').get(entryId))
  function listEntryOccurrencesFast(entryId, options = {}) {
    assertListReadAllowed('listEntryOccurrencesFast')
    const facets = { tier: {}, years: {}, groupTypes: {}, senses: {}, roles: {} }
    if (!tablesReady()) return { total: 0, facets, items: [], nextCursor: null, pending: true }
    if (isDirty(entryId)) return UPDATING_OCCURRENCES()
    const { viewer, cursor, limit } = options
    const filter = listFilters(options)
    const visible = q(`SELECT tier, year, group_type, sense_id, role, ambiguous, n FROM entry_facet WHERE entry_id = ? AND audience = ?`)
      .all(entryId, audienceOf(viewer)).filter(row => viewer?.answers || row.role !== 'answer')
    let total = 0
    for (const row of visible) {
      if (!row.ambiguous) {
        facets.tier[row.tier] = (facets.tier[row.tier] ?? 0) + row.n
        if (row.year) facets.years[row.year] = (facets.years[row.year] ?? 0) + row.n
        facets.groupTypes[row.group_type] = (facets.groupTypes[row.group_type] ?? 0) + row.n
        if (row.sense_id) facets.senses[row.sense_id] = (facets.senses[row.sense_id] ?? 0) + row.n
        facets.roles[row.role] = (facets.roles[row.role] ?? 0) + row.n
      }
      const year = row.year || null
      if ((filter.tier && row.tier !== filter.tier) || (filter.groupType && row.group_type !== filter.groupType)
        || (filter.role && row.role !== filter.role)
        || (filter.yearFrom !== null && !(year !== null && year >= filter.yearFrom))
        || (filter.yearTo !== null && !(year !== null && year <= filter.yearTo))
        || (filter.senseId === null && row.sense_id) || (filter.senseId && row.sense_id !== filter.senseId)) continue
      total += row.n
    }
    const rep = viewer?.staff ? 'all' : 'public'
    const where = [`entry_id = ?`, `rep_${rep} = 1`]
    const params = [entryId]
    if (!viewer?.answers) where.push("role <> 'answer'")
    if (filter.tier) { where.push('tier_rank = ?'); params.push(tierRank(filter.tier)) }
    if (filter.yearFrom !== null) { where.push('year_key <= ?'); params.push(-filter.yearFrom) }
    if (filter.yearTo !== null) { where.push('year_key >= ? AND year_key <> 1'); params.push(-filter.yearTo) }
    if (filter.groupType) { where.push('group_type = ?'); params.push(filter.groupType) }
    if (filter.senseId === null) where.push('sense_id IS NULL')
    else if (filter.senseId) { where.push('sense_id = ?'); params.push(filter.senseId) }
    if (filter.role) { where.push('role = ?'); params.push(filter.role) }
    const size = pageSize(limit)
    const offset = decodeCursor(cursor)
    const ids = q(`SELECT id FROM occurrence INDEXED BY occurrence_list_${rep} WHERE ${where.join(' AND ')}
      ORDER BY tier_rank, year_key, paper_id, ordinal, sentence, start_cp, end_cp, id LIMIT ? OFFSET ?`)
      .all(...params, size, offset).map(row => row.id)
    const items = inOrder(ids, rowsById(ids)).map(row => ({ ...withSentence(row, viewer), alsoIn: alsoIn(row, viewer) }))
    return { total, facets, items, nextCursor: offset + items.length < total ? encodeCursor(offset + items.length) : null }
  }
  function listEntryPassagesFast(entryId, { viewer, tier, groupType, yearFrom, limit = 100 } = {}) {
    assertListReadAllowed('listEntryPassagesFast')
    if (!tablesReady()) return { total: 0, items: [], pending: true }
    if (isDirty(entryId)) return UPDATING_PASSAGES()
    const filter = listFilters({ tier, groupType, yearFrom })
    const answers = Boolean(viewer?.answers)
    const where = ['g.entry_id = ?', 'g.audience = ?', answers ? 'g.hits + g.answer_hits > 0' : 'g.hits > 0']
    const params = [entryId, audienceOf(viewer)]
    if (filter.tier) { where.push('g.tier_rank = ?'); params.push(tierRank(filter.tier)) }
    if (filter.groupType) { where.push('g.group_type = ?'); params.push(filter.groupType) }
    if (filter.yearFrom !== null) { where.push('g.year_key <= ?'); params.push(-filter.yearFrom) }
    const all = q(`SELECT g.*, p.tier, p.year, p.visibility, p.title, p.short_title FROM entry_group g
        JOIN paper_index p ON p.paper_id = g.paper_id AND p.status = 'indexed'
      WHERE ${where.join(' AND ')} ORDER BY g.tier_rank, g.year_key, g.paper_id, ${answers ? 'g.ordinal_any' : 'g.ordinal'}`).all(...params)
    const groups = all.slice(0, pageSize(limit, 100))
    const filtered = entryFilters(entryId, { viewer, tier, groupType, yearFrom })
    const copies = groupCopies(`${filtered.where} AND ${repSql(viewer)} AND o.ambiguous = 0`, viewer)
    const firsts = groups.map(group => rowsById([answers ? group.first_any_id : group.first_id])[0])
    // A group row whose first row is gone means the tables are behind the rows: updating until the entry is redone.
    if (firsts.some(first => !first)) return UPDATING_PASSAGES()
    const items = groups.map((group, at) => {
      const first = firsts[at]
      return passageItem(group, first, copies.all(...filtered.params, group.paper_id, group.group_id),
        answers ? group.hits + group.answer_hits : group.hits)
    })
    return { total: all.length, items }
  }

  function frequencyBoard({ viewer, sort = 'recent5', kind = null, entryIds = null, offset = 0, limit = 50 } = {}) {
    assertListReadAllowed('frequencyBoard')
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

  // Rows indexed before the writing-prompt rule (otterIndexer WRITING_PROMPT_RULE): the paragraph headings of
  // continuation-writing prompts. Dropped in one transaction, their entries marked dirty (the writer recomputes them
  // whole) and their papers' counts refreshed: the same rows a rebuild under the rule would not make.
  // One paper per transaction, a yield after each (12-15 prod snapshot: 561 rows in 281 papers took 23 s as one
  // transaction, mostly the per-paper counts). The entries are marked dirty first, so reads answer 「更新中」 until the
  // reconcile's recompute; each paper's rows, counts and generation bump go together.
  function* dropWritingPromptRowsSteps() {
    // The same test as the indexer's (isWritingPromptHeading), on the sentence's first 24 code points.
    const rows = q(`SELECT o.id, o.entry_id, o.paper_id, substr(b.text, o.sentence_start + 1, 24) AS head FROM entry e
        JOIN occurrence o ON o.entry_id = e.entry_id JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE lower(e.headword) = 'paragraph' AND o.group_type = 'writing' AND o.start_cp = 0 AND lower(o.surface) = 'paragraph'`).all()
      .filter(row => PARAGRAPH_HEADING.test(row.head ?? ''))
    if (!rows.length) return { rows: 0, entries: 0, papers: 0 }
    const entries = [...new Set(rows.map(row => row.entry_id))]
    const byPaper = Map.groupBy(rows, row => row.paper_id)
    transaction(() => markDirty(entries))
    yield
    const drop = q('DELETE FROM occurrence WHERE id = ?')
    for (const [paperId, paperRows] of byPaper) {
      transaction(() => {
        for (const row of paperRows) drop.run(row.id)
        markDirty(entries)
        refreshPaperCounts(paperId)
        bump()
      })
      yield
    }
    return { rows: rows.length, entries: entries.length, papers: byPaper.size }
  }

  // ---- Read switch (contract §8.3): the entry badge, the frequency board and the passages, from the counts and
  // list tables (no entry's rows read whole). Run in the insights worker (otterReads.mjs shapes them). ----
  // Counts of one entry per audience: the stored stats (non-ambiguous, non-answer representatives, judged or not),
  // the gaokao papers it is in (its group rows with tier_rank 0: gaokao ids are paper-gaokao-… or paper-2024-…,
  // so no id range picks them) and its option hits in gaokao papers (the facet rows).
  // What a student reads (planning 12-10, restated 12-15): passages, transcripts and options; not question stems,
  // not answers, not ambiguous places. Counted off the facet rows, which keep the role (entry_stat does not).
  const gaokaoPapersOf = () => q(`SELECT COUNT(DISTINCT paper_id) AS n FROM entry_group WHERE entry_id = ? AND audience = ?
    AND tier_rank = 0 AND hits > stem_hits`)
  // The mock groups it is in, counted as the passages list counts them (entryPassageGroups), so the badge and the
  // 模拟 filter under it show the same number (BUB-523).
  const mockGroupsOf = () => q(`SELECT COUNT(*) AS n FROM entry_group g JOIN paper_index p ON p.paper_id = g.paper_id AND p.status = 'indexed'
    WHERE g.entry_id = ? AND g.audience = ? AND g.tier_rank <> 0 AND g.hits > g.stem_hits`)
  const readFacetsOf = () => q(`SELECT tier, year, group_type, role, n FROM entry_facet WHERE entry_id = ? AND audience = ?
    AND ambiguous = 0 AND role IN ('passage', 'option')`)
  const blankCounts = () => ({ real: 0, recent: 0, mock: 0, papers: 0, options: 0, byYear: {}, byType: {} })
  function addReadFacet(counts, row, fromYear) {
    if (row.tier !== 'gaokao') { counts.mock += row.n; return }
    counts.real += row.n
    if (row.role === 'option') counts.options += row.n
    if (row.year) {
      counts.byYear[row.year] = (counts.byYear[row.year] ?? 0) + row.n
      if (row.year >= fromYear) counts.recent += row.n
    }
    counts.byType[row.group_type] = (counts.byType[row.group_type] ?? 0) + row.n
  }
  const statsFromYear = () => Number(meta('stats_from_year') ?? recentFrom())
  function countsOf(entryId, audience) {
    const counts = blankCounts()
    const fromYear = statsFromYear()
    for (const row of readFacetsOf().all(entryId, audience)) addReadFacet(counts, row, fromYear)
    if (counts.real) counts.papers = gaokaoPapersOf().get(entryId, audience).n
    return counts
  }
  // The real papers a viewer can see, and every year with a real paper (the bars cover the same years for all).
  function realPapers({ viewer } = {}) {
    assertListReadAllowed('realPapers')
    const rows = q(`SELECT year, visibility, COUNT(*) AS n FROM paper_index WHERE status = 'indexed' AND tier = 'gaokao'
      GROUP BY year, visibility`).all()
    const visible = rows.filter(row => viewer?.staff || row.visibility === 'public').reduce((sum, row) => sum + row.n, 0)
    const known = rows.map(row => row.year).filter(Boolean)
    const years = []
    if (known.length) for (let year = Math.min(...known); year <= Math.max(...known); year++) years.push(year)
    return { realPapers: visible, years, recentFrom: statsFromYear() }
  }
  function entrySummaries(entryIds, { viewer } = {}) {
    assertListReadAllowed('entrySummaries')
    if (!tablesReady()) return { pending: true, entries: {} }
    const audience = audienceOf(viewer)
    const entries = {}
    for (const entryId of new Set(entryIds)) {
      if (isDirty(entryId)) { entries[entryId] = { updating: true }; continue }
      const counts = countsOf(entryId, audience)
      entries[entryId] = { counts: { ...counts, mockGroups: counts.mock ? mockGroupsOf().get(entryId, audience).n : 0 } }
    }
    return { entries }
  }
  // The judged places of one entry per sense (BUB-552), counted as the passages list counts them. all: papers and
  // hits over every paper, for the order the senses are shown in; own: the hits this viewer can list. A covering
  // index range per entry: 1 ms median on the production disk.
  function entrySenseUses(entryId, { viewer } = {}) {
    assertListReadAllowed('entrySenseUses')
    if (!tablesReady() || isDirty(entryId)) return null
    const all = {}, own = {}
    for (const row of q(`SELECT sense_id, tier_rank = 0 AS gaokao, COUNT(*) AS n, COUNT(DISTINCT paper_id) AS papers
        FROM occurrence INDEXED BY occurrence_list_all WHERE entry_id = ? AND rep_all = 1 AND ambiguous = 0
        AND role IN ('passage', 'option') AND sense_id IS NOT NULL GROUP BY 1, 2`).all(entryId)) {
      const use = all[row.sense_id] ??= { gaokaoPapers: 0, gaokao: 0, mockPapers: 0, mock: 0 }
      if (row.gaokao) Object.assign(use, { gaokaoPapers: row.papers, gaokao: row.n })
      else Object.assign(use, { mockPapers: row.papers, mock: row.n })
    }
    for (const row of q(`SELECT sense_id, tier, TOTAL(n) AS n FROM entry_facet WHERE entry_id = ? AND audience = ? AND ambiguous = 0
        AND role IN ('passage', 'option') AND sense_id <> '' GROUP BY sense_id, tier`).all(entryId, audienceOf(viewer))) {
      (own[row.sense_id] ??= { gaokao: 0, mock: 0 })[row.tier === 'gaokao' ? 'gaokao' : 'mock'] += row.n
    }
    return { all, own }
  }
  // Every entry with its counts for one audience (the board), in steps. The gaokao papers per entry are one key-range
  // read per entry (12-15 prod snapshot: 82 MB cold for 4,000 entries), so the caller keeps them between boards and
  // passes them back while the papers have not changed (papersStamp): sense writes, which move the generation many
  // times an hour, do not change which papers an entry is in. A step per entry, its facet rows by key (they lie in
  // entry order, so it reads the same pages a scan does): one scan in one step held the worker 2.8 s on a cold disk,
  // with an entry page waiting behind it (BUB-653).
  // A misfit mark (§7.5) can take an entry out of a paper, so the last misfit log id is part of the stamp too.
  const papersStampNow = () => {
    const row = q("SELECT COUNT(*) AS n, TOTAL(LENGTH(paper_id)) AS len, MAX(indexed_at) AS at FROM paper_index WHERE status = 'indexed'").get()
    const misfit = q('SELECT MAX(id) AS id FROM sense_misfit_log').get()
    return `${row.n}|${row.len}|${row.at}|${misfit.id ?? 0}`
  }
  function* boardRowsSteps({ viewer, gaokaoPapers = null } = {}) {
    assertListReadAllowed('boardRows')
    const audience = audienceOf(viewer)
    const papersStamp = papersStampNow()
    // Taken first: what is written while the steps run shows as newer than this table.
    const generation = Number(meta('generation') ?? 0)
    const fromYear = statsFromYear()
    const papers = gaokaoPapers?.stamp === papersStamp ? gaokaoPapers.byEntry : new Map()
    const reuse = papers.size > 0 || gaokaoPapers?.stamp === papersStamp
    const rows = []
    for (const entry of q('SELECT entry_id, kind, headword, lists_json FROM entry ORDER BY entry_id').all()) {
      yield
      const counts = blankCounts()
      for (const row of readFacetsOf().all(entry.entry_id, audience)) addReadFacet(counts, row, fromYear)
      if (counts.real) {
        if (!reuse) papers.set(entry.entry_id, gaokaoPapersOf().get(entry.entry_id, audience).n)
        counts.papers = papers.get(entry.entry_id) ?? 0
      }
      rows.push({ entryId: entry.entry_id, headword: entry.headword, kind: entry.kind === 'phrase' ? 'phrase' : 'word',
        lists: parseJson(entry.lists_json, []), counts })
    }
    return { rows, dirty: dirtyEntryIds().length, generation,
      gaokaoPapers: { stamp: papersStamp, byEntry: papers } }
  }
  // An entry's question groups, real papers first and newer first (the group rows' order), each with up to
  // `sentences` of its places (non-ambiguous, not in answers): the passages list. senseId keeps the groups with a
  // place judged so (read off the list index, then only the matching rows). Sense facets are places, not groups.
  const entryPassageGroups = (entryId, options) => runStepsSync(entryPassageGroupsSteps(entryId, options))
  // In steps, one group at a time: up to 0.9 s on a cold disk, with the word lookups waiting behind it (BUB-765).
  function* entryPassageGroupsSteps(entryId, { viewer, tier = null, groupType = null, senseId = null, limit = 50, sentences = 5 } = {}) {
    assertListReadAllowed('entryPassageGroups')
    if (!tablesReady()) return { pending: true, groups: [], facets: null, total: 0 }
    if (isDirty(entryId)) return { pending: true, updating: true, groups: [], facets: null, total: 0 }
    const audience = audienceOf(viewer)
    const rep = viewer?.staff ? 'all' : 'public'
    // Groups where the entry is in what students read (hits beyond the question stems).
    const all = q(`SELECT g.paper_id, g.group_id, g.group_type, g.tier_rank, g.year_key, g.ordinal, g.hits - g.stem_hits AS hits, p.year
        FROM entry_group g JOIN paper_index p ON p.paper_id = g.paper_id AND p.status = 'indexed'
      WHERE g.entry_id = ? AND g.audience = ? AND g.hits > g.stem_hits ORDER BY g.tier_rank, g.year_key, g.paper_id, g.ordinal`).all(entryId, audience)
    const facets = { source: { real: 0, mock: 0 }, type: {}, years: {}, senses: {} }
    for (const row of q(`SELECT sense_id, TOTAL(n) AS n FROM entry_facet WHERE entry_id = ? AND audience = ? AND ambiguous = 0
      AND role IN ('passage', 'option') AND sense_id <> '' GROUP BY sense_id`).all(entryId, audience)) {
      facets.senses[row.sense_id] = row.n
    }
    let senseGroups = null
    if (typeof senseId === 'string' && senseId) {
      senseGroups = new Set(q(`SELECT DISTINCT paper_id || char(31) || group_id AS k FROM occurrence INDEXED BY occurrence_list_${rep}
        WHERE entry_id = ? AND rep_${rep} = 1 AND sense_id = ? AND ambiguous = 0 AND role IN ('passage', 'option')`).all(entryId, senseId).map(row => row.k))
    }
    const kept = []
    for (const group of all) {
      const source = group.tier_rank === 0 ? 'real' : 'mock'
      facets.source[source] += 1
      if ((tier === 'gaokao' && source !== 'real') || (tier === 'mock' && source !== 'mock')) continue
      facets.type[group.group_type] = (facets.type[group.group_type] ?? 0) + 1
      if (GROUP_TYPES.includes(groupType) && group.group_type !== groupType) continue
      if (senseGroups && !senseGroups.has(`${group.paper_id}\u001f${group.group_id}`)) continue
      if (group.year) facets.years[group.year] = (facets.years[group.year] ?? 0) + 1
      kept.push(group)
    }
    // Named index: left to itself SQLite takes occurrence_paper (its order fits the ORDER BY) and reads every row of
    // the paper, for each of up to 50 groups: 6–8 s on a cold disk, with the word lookups waiting behind it (BUB-653).
    const placesOf = q(`SELECT o.id FROM occurrence o INDEXED BY occurrence_entry WHERE o.entry_id = ? AND o.paper_id = ? AND o.group_id = ? AND o.rep_${rep} = 1
      AND o.ambiguous = 0 AND o.role IN ('passage', 'option') ${senseGroups ? 'AND o.sense_id = ?' : ''}
      ORDER BY o.ordinal, o.sentence, o.start_cp LIMIT ?`)
    // 考点：这组里在选项、选项库出现过（git 版同口径）。
    const testedIn = q(`SELECT 1 AS t FROM occurrence INDEXED BY occurrence_entry WHERE entry_id = ? AND paper_id = ? AND group_id = ? AND role = 'option'
      AND ambiguous = 0 LIMIT 1`)
    const groups = []
    for (const group of kept.slice(0, pageSize(limit, 50))) {
      yield
      const ids = placesOf.all(entryId, group.paper_id, group.group_id, ...(senseGroups ? [senseId] : []), Math.max(1, Math.min(10, sentences)))
        .map(row => row.id)
      groups.push({ paperId: group.paper_id, groupId: group.group_id, groupType: group.group_type, source: group.tier_rank === 0 ? 'real' : 'mock',
        year: group.year ?? null, hits: group.hits, tested: Boolean(testedIn.get(entryId, group.paper_id, group.group_id)),
        places: withClozeBlanks(inOrder(ids, rowsById(ids))) })
    }
    // 筛完以后真题、模拟各几篇：列表里两组的小标题用（facets.source 是没筛题型和意思前的）。
    const real = kept.filter(group => group.tier_rank === 0).length
    return { total: kept.length, bySource: { real, mock: kept.length - real }, facets, groups }
  }
  // A cloze option is a word or two on its own: it also gets the sentence its blank is in. block_key is
  // [group, kind, id] as JSON, so the range reads the paragraphs of this one group off the primary key.
  function withClozeBlanks(rows) {
    let texts = null
    return rows.map(row => {
      const place = placeOf(row)
      if (row.group_type !== 'cloze' || row.block_kind !== 'option') return place
      const key = JSON.stringify([row.group_id, 'paragraph']).slice(0, -1)
      texts ??= q('SELECT text FROM block WHERE paper_id = ? AND block_key >= ? AND block_key < ?')
        .all(row.paper_id, `${key},`, `${key}-`).map(block => block.text)
      const blank = clozeBlank(texts, row.question_id)
      return blank ? { ...place, blank } : place
    })
  }
  // A place as the passages list shows it: its sentence and where the entry is in it (code point ranges of the
  // trimmed sentence, as the entry examples give them).
  function placeOf(row) {
    const points = [...row.block_text]
    const end = row.next_start ?? points.length
    const raw = points.slice(row.sentence_start, end)
    let lead = 0
    while (lead < raw.length && /\s/u.test(raw[lead])) lead++
    const text = raw.join('').trim()
    const length = [...text].length
    const parts = (row.parts_json ? parseJson(row.parts_json, null) : null) ?? [[row.start_cp, row.end_cp]]
    // start_cp / end_cp (and parts) count from the sentence start (otterMatch envelope), before the trim.
    const offset = lead
    const clamp = cp => Math.max(0, Math.min(length, cp))
    const ranges = parts.map(([a, b]) => [clamp(a - offset), clamp(b - offset)]).filter(([a, b]) => b > a)
    return { sentenceText: text, highlightRanges: ranges.length ? ranges : null, senseId: row.sense_id ?? null,
      paragraphId: row.paragraph_id ?? null, questionId: row.question_id ?? null, sentence: row.sentence,
      sentenceStart: row.sentence_start, blockHash: row.block_hash, role: row.role }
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
  // 有语法填空题组的卷：和匹配器的判断一致，按 group_id 里的 grammar-fill（otterMatch empty）。
  const grammarFillPapers = () => q("SELECT DISTINCT paper_id FROM block WHERE group_id LIKE '%grammar-fill%'").all().map(row => row.paper_id)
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
          // author's 也归到 author（otterMatch）：author 的写法变了，只有 author's 的卷也要重配。
          const base = nounPossessiveBase(word)
          for (const form of [word, base, withoutAccents(word), withoutAccents(base)]) {
            if (form === null || !wanted.has(form)) continue
            if (!seen.has(row.paper_id)) seen.set(row.paper_id, new Set())
            seen.get(row.paper_id).add(form)
          }
        }
      }
      yield
    }
    return new Set([...seen].filter(([, words]) => sets.some(set => set.every(word => words.has(word)))).map(([paperId]) => paperId))
  }

  // 卷名原文，出处显示用（BUB-646）：按主键读一行。没有这份卷给 null。
  function paperTitle(paperId) {
    return q('SELECT title FROM paper_index WHERE paper_id = ?').get(paperId)?.title ?? null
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
    replacePaper, replacePaperSteps, writeOpen: () => stepsOpen, removePaper, removePaperSteps, fillPaperCountsSteps, syncSenseSkipSteps, markPaperFailed, recomputeStats, recomputeStatsSteps, recomputeAllStats, auditStatsSteps, writeSenseAnnotations, annotatedPapers, rehomePlans, writeSenseMoves, writeSenseMisfits, writeNameMarks, writeSenseSwitches,
    syncEntries, syncEntriesSteps, indexedPapers, matchKeys, hasMatchKeys, applyMatchKeys, transcriptPapers, grammarFillPapers,
    papersWithTokensSteps, recentFrom, statEntryIds, dirtyEntryIds, pendingIndexes, pendingQueueIndexes, obsoleteIndexes, listsReady,
    setHeavyStep: fn => { heavyStep = fn ?? (() => false) }, warmIndexSteps,
    indexesBuilt() { listsReadyCache = null },
    fillListKeysSteps, pendingListIndexes, fillListTablesSteps, tablesReady, lastSql: () => lastSql,
    listPaperOccurrences, listPaperOccurrencesSteps, listPaperBlocks, listBlockOccurrences, listPaperStrays, getSentence, occurrencesAt, nameNear, entryStats, paperTitle, pageSenseOccurrences, senseOccurrencesById, frequencyBoard,
    dropWritingPromptRowsSteps, listEntryOccurrencesFast, listEntryPassagesFast, realPapers, entrySummaries, entrySenseUses, boardRowsSteps, entryPassageGroups, entryPassageGroupsSteps,
    // Test oracle only (verify-otter-index, verify-otter-stat-deltas): reads every row of the entry, no list index
    // behind it. No route or service read calls it (verify-otter-index checks server/ for it).
    reference: { listEntryOccurrences, listEntryPassages },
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
// Indexes the entry lists need (alsoIn lookups by block hash, next sentence start).
const LIST_INDEXES = [
  'CREATE INDEX IF NOT EXISTS block_hash ON block (block_hash)',
  'CREATE INDEX IF NOT EXISTS occurrence_block ON occurrence (paper_id, block_key, sentence)',
]
// The entry lists' own indexes (read side, contract §8.3): an entry's representative rows in list order, with every
// column a filter reads, so a page of ids comes from the index alone. Built by the writer after the keys are filled.
const LIST_TABLE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS occurrence_list_public ON occurrence (entry_id, rep_public, tier_rank, year_key, paper_id, ordinal,
    sentence, start_cp, end_cp, role, group_type, sense_id, ambiguous)`,
  `CREATE INDEX IF NOT EXISTS occurrence_list_all ON occurrence (entry_id, rep_all, tier_rank, year_key, paper_id, ordinal,
    sentence, start_cp, end_cp, role, group_type, sense_id, ambiguous)`,
]
// Rows written by the single-sense shortcut (BUB-604): the queue list counts, per paper, those whose entry has gained a
// sense since. Partial and covering (~50,000 of 1.17 million rows), so other writes do not touch it.
const SINGLE_SENSE_INDEX = `CREATE INDEX IF NOT EXISTS occurrence_single_sense ON occurrence (entry_id, surface, paper_id)
  WHERE sense_source = 'single-sense'`
// Indexes the list table indexes replaced (12-13, planning thread): (entry_id, rep_x, paper_id) only served the old
// entry readers, which the list indexes (same prefix) serve too; no write or audit statement uses them (EXPLAIN over
// every statement the otter checks run). Each row write kept them up to date for nothing, so the writer drops them
// once the list table indexes exist.
const OBSOLETE_INDEXES = ['occurrence_rep_public', 'occurrence_rep_all']
// Index rows read per step when warming a replaced index before its DROP (about 100–200 KB of index pages).
const WARM_INDEX_ROWS = 2000
// 误配（「不是这个词条」，契约 §7.5）的校验和预演：只读，主线程的只读连接也能跑。
// rows: [{ paperId, blockKey, sentence, start, end, entryId, blockHash }]；action 'mark' 去掉这一处的这个词条，
// 'revoke' 撤销已有标记（这份卷要重新匹配才放回）。返回接受的行、拒收原因、会去掉的出现行数和预演指纹
// （执行时重算，必须一致：执行量不会超过预演量）。
// 'clear'：清掉自动判义的结果，这一处退回待判；整卷排重新匹配，歧义组恢复。默认只认 neighbor / single-sense；
// 旧数据 legacy 要调用方显式写进 sources 才清（按类清理，12-21 指导验收定）；agent、editor 任何时候都不清。
export const MISFIT_ACTIONS = Object.freeze(['mark', 'revoke', 'clear'])
export const CLEARABLE_SOURCES = Object.freeze(['neighbor', 'single-sense'])
export const OPT_IN_CLEARABLE_SOURCES = Object.freeze(['legacy'])
export const NEVER_CLEARABLE_SOURCES = Object.freeze(['agent', 'editor'])
// clear 的 sources：省略 = 默认两种；只能从默认两种加 legacy 里挑，去重排序（指纹按这个算）。不合法就抛 400。
export function clearSourcesOf(sources) {
  if (sources === undefined || sources === null) return [...CLEARABLE_SOURCES]
  const allowed = [...CLEARABLE_SOURCES, ...OPT_IN_CLEARABLE_SOURCES]
  if (!Array.isArray(sources) || sources.length === 0 || !sources.every(source => allowed.includes(source))) {
    throw Object.assign(new Error(`sources 只能从 ${allowed.join('、')} 里选（${NEVER_CLEARABLE_SOURCES.join('、')} 不能清）`), { status: 400 })
  }
  return [...new Set(sources)].sort()
}
// The tables of places kept by anchor: a re-index carries their rows along (movePlacesSteps). name_mark has no entry_id.
const PLACE_TABLES = Object.freeze({ annotation: 'sense_annotation', misfit: 'sense_misfit', name: 'name_mark' })
const isDefaultClearSources = sources => sources.length === CLEARABLE_SOURCES.length && CLEARABLE_SOURCES.every(source => sources.includes(source))
// revoke / clear 让整卷排重新匹配。对账一次超过 20 份卷（otterWriter BULK_THRESHOLD）就走整库重算（生产十几分钟、
// 快读全返回 updating），所以等重新匹配的卷（含之前批次还没跑完的）最多 15 份，留 5 份余量给同时发卷；
// 超出的行预演时就拒收为 tooManyPapers，分批再来。
export const MISFIT_REMATCH_MAX_PAPERS = 15
export function planSenseMisfits(db, rows, action, { sources } = {}) {
  if (!MISFIT_ACTIONS.includes(action)) throw new TypeError(`unknown misfit action ${action}`)
  if (action !== 'clear' && sources !== undefined && sources !== null) throw Object.assign(new Error('sources 只用于 clear'), { status: 400 })
  const clearable = action === 'clear' ? clearSourcesOf(sources) : []
  const blockAt = db.prepare('SELECT group_id, locator, block_hash FROM block WHERE paper_id = ? AND block_key = ?')
  const hitAt = db.prepare(`SELECT id, sense_source FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ?
    AND end_cp = ? AND entry_id = ?`)
  const markAt = db.prepare(`SELECT status FROM sense_misfit WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ?
    AND start_cp = ? AND end_cp = ? AND entry_id = ?`)
  const annotationAt = db.prepare(`SELECT sense_id, source, rule_version FROM sense_annotation WHERE paper_id = ? AND group_id = ?
    AND locator = ? AND sentence = ? AND start_cp = ? AND end_cp = ? AND entry_id = ?`)
  const accepted = []
  const rejected = []
  const seen = new Set()
  for (const row of rows) {
    const valid = row && typeof row.paperId === 'string' && typeof row.blockKey === 'string' && typeof row.entryId === 'string'
      && [row.sentence, row.start, row.end].every(Number.isInteger) && typeof row.blockHash === 'string' && row.blockHash.length >= 8
    if (!valid) { rejected.push({ row, reason: 'incomplete' }); continue }
    const key = JSON.stringify([row.paperId, row.blockKey, row.sentence, row.start, row.end, row.entryId])
    if (seen.has(key)) { rejected.push({ row, reason: 'duplicate' }); continue }
    seen.add(key)
    const block = blockAt.get(row.paperId, row.blockKey)
    if (!block) { rejected.push({ row, reason: 'unknownBlock' }); continue }
    if (block.block_hash !== row.blockHash) { rejected.push({ row, reason: 'blockHashMismatch' }); continue }
    const mark = markAt.get(row.paperId, block.group_id, block.locator, row.sentence, row.start, row.end, row.entryId)
    const anchor = { paperId: row.paperId, blockKey: row.blockKey, groupId: block.group_id, locator: block.locator,
      sentence: row.sentence, start: row.start, end: row.end, entryId: row.entryId, blockHash: block.block_hash }
    if (action === 'clear') {
      const annotation = annotationAt.get(row.paperId, block.group_id, block.locator, row.sentence, row.start, row.end, row.entryId)
      if (!annotation) { rejected.push({ row, reason: 'notAnnotated' }); continue }
      if (NEVER_CLEARABLE_SOURCES.includes(annotation.source) || !clearable.includes(annotation.source)) {
        rejected.push({ row, reason: 'protectedSource' }); continue
      }
      accepted.push({ ...anchor, cleared: { senseId: annotation.sense_id, source: annotation.source, ruleVersion: annotation.rule_version } })
    } else if (action === 'mark') {
      if (mark?.status === 'active') { rejected.push({ row, reason: 'alreadyMarked' }); continue }
      // 已判义的一处不能直接标误配：歧义组靠这条判义定下时，只删这一行，组里其他候选在重新匹配前回不来，统计会和整卷重建不一致。
      // 自动判义先 clear（整卷重新匹配、歧义组恢复），再 mark。
      if (annotationAt.get(row.paperId, block.group_id, block.locator, row.sentence, row.start, row.end, row.entryId)) {
        rejected.push({ row, reason: 'annotated' }); continue
      }
      const hit = hitAt.get(row.paperId, row.blockKey, row.sentence, row.start, row.end, row.entryId)
      if (!hit) { rejected.push({ row, reason: 'notACandidate' }); continue }
      // 七选五 aliases 锚点下的判义也会定下歧义组：命中的这一行已带判义（不论挂在哪个锚点）同样拒收。
      if (hit.sense_source) { rejected.push({ row, reason: 'annotated' }); continue }
      accepted.push({ ...anchor, occurrenceId: hit.id })
    } else {
      if (mark?.status !== 'active') { rejected.push({ row, reason: 'notMarked' }); continue }
      accepted.push(anchor)
    }
  }
  if (action !== 'mark') {
    const waiting = new Set(db.prepare("SELECT paper_id FROM paper_index WHERE matcher_version = ''").all().map(row => row.paper_id))
    for (let i = 0; i < accepted.length; i++) {
      const paperId = accepted[i].paperId
      if (waiting.has(paperId)) continue
      if (waiting.size < MISFIT_REMATCH_MAX_PAPERS) { waiting.add(paperId); continue }
      const [row] = accepted.splice(i--, 1)
      rejected.push({ row: { paperId: row.paperId, blockKey: row.blockKey, sentence: row.sentence, start: row.start, end: row.end,
        entryId: row.entryId, blockHash: row.blockHash }, reason: 'tooManyPapers' })
    }
  }
  const keys = accepted.map(row => JSON.stringify([row.paperId, row.blockKey, row.sentence, row.start, row.end, row.entryId, row.blockHash])).sort()
  // 默认 sources 的指纹和改动前一样；显式加了 legacy 的预演指纹不同，拿默认预演的 expect 去执行会 409。
  const header = action === 'clear' && !isDefaultClearSources(clearable) ? `${action} sources=${clearable.join(',')}` : action
  const digest = `sha256:${createHash('sha256').update(`${header}\n${keys.join('\n')}`).digest('hex')}`
  return { action, accepted, rejected, rows: accepted.length, papers: [...new Set(accepted.map(row => row.paperId))].length, digest,
    ...(action === 'clear' ? { sources: clearable } : {}) }
}

// Bumped when the list rows' meaning changes: the backfill writes every entry again.
// list-tables-2 (12-15): entry_group.stem_hits, so the read switch can leave question stems out (planning 12-10 rule).
export const OTTER_LIST_TABLES_VERSION = 'list-tables-2'
// Rows the list backfill updates or deletes per transaction.
const LIST_FILL_ROWS = 500
// List order of a paper, copied onto its rows: gaokao first, then the latest year, papers without a year last.
const tierRank = tier => tier === 'gaokao' ? 0 : 1
const yearKey = year => year === null || year === undefined ? 1 : -year
// Rows a recompute reads before yielding (about 3 ms on the 288-paper test index).
// Rows one step of replacePaperSteps writes or deletes before it yields.
const WRITE_STEP_ROWS = 100
// The tables a paper's plan compares, in the order they are written.
const PLAN_TABLES = ['block', 'occurrence', 'stray_word']
// The step replacePaperSteps yields while another paper's write is open: drive that one, or pause, then go on.
const WRITE_OPEN_WAIT = 'write-open'
// The columns replacePaperSteps writes, in the order of its value lists (its plan refers to them by number).
const PAPER_COLUMNS = {
  block: ['paper_id', 'block_key', 'ordinal', 'group_id', 'group_type', 'block_kind', 'locator', 'paragraph_id', 'question_id',
    'option_label', 'is_correct', 'text', 'block_hash', 'source_sentence_id', 'source_text_sha', 'aliases_json', 'parts_json', 'sentence_rule'],
  occurrence: ['paper_id', 'block_key', 'group_id', 'group_type', 'ordinal', 'sentence', 'sentence_start', 'start_cp', 'end_cp',
    'surface', 'entry_id', 'sense_id', 'sense_source', 'role', 'ambiguous', 'candidate_group', 'parts_json', 'tier_rank', 'year_key'],
  stray_word: ['paper_id', 'block_key', 'sentence', 'sentence_start', 'start_cp', 'end_cp', 'surface', 'fold', 'lemma'],
}
const positionKey = (blockKey, sentence, start, end) => JSON.stringify([blockKey, sentence, start, end])
const RECOMPUTE_PAGE_ROWS = 500
// Rows a position delta handles in memory before it yields.
const DELTA_PAGE_ROWS = 400
// Entries (counts), facet keys or (entry, paper) group rebuilds a delta writes before it yields.
const DELTA_WRITE_OPS = 25
// Changed flags written per transaction (about 5 ms there).
const FLAG_WRITE_ROWS = 500
export const OTTER_STATS_VERSION = 'stats-5-dedupe-flags'
// 原文不足这么多字符的块（完形、七选五的单词选项等）不参与去重，各卷各算：「当过几次完形选项」要数得对。
export const OTTER_DEDUPE_MIN_CHARS = 40
// Answer text dedupes only against answer text, so one set of flags serves viewers with and without answers.
const DEDUPE_KEY = `CASE WHEN length(b.text) >= ${OTTER_DEDUPE_MIN_CHARS}
    THEN (CASE WHEN b.block_kind = 'answer' THEN 'a' ELSE 't' END) || b.block_hash
  ELSE o.paper_id || char(31) || o.block_key END`

// One representative row in an entry's facet counts (key: the entry_facet primary key, year 0 / sense '' for none).
function addFacet(facets, audience, row, sign) {
  const key = JSON.stringify([row.entry_id, audience, row.tier, row.year ?? 0, row.group_type, row.sense_id ?? '', row.role,
    row.ambiguous ? 1 : 0])
  facets.set(key, (facets.get(key) ?? 0) + sign)
}
// The snippet order of listEntryPassages: passage rows first, then by place.
const firstBefore = (a, b) => (Number(a.role !== 'passage') - Number(b.role !== 'passage')) || (a.ordinal - b.ordinal)
  || (a.sentence - b.sentence) || (a.start_cp - b.start_cp) || (a.end_cp - b.end_cp) || (a.id - b.id)
// One representative row in its question group's entry_group row (ambiguous rows are not listed by group). Answer
// rows are kept apart: ordinal, hits and first_id are without them, *_any and answer_hits for viewers with answers.
function addGroupRow(groups, audience, row) {
  if (row.ambiguous) return
  const key = `${row.entry_id}\u001f${audience}\u001f${row.paper_id}\u001f${row.group_id}`
  let group = groups.get(key)
  if (!group) {
    group = { entry_id: row.entry_id, audience, paper_id: row.paper_id, group_id: row.group_id, group_type: row.group_type,
      tier_rank: tierRank(row.tier), year_key: yearKey(row.year), ordinal: null, ordinal_any: row.ordinal, hits: 0,
      answer_hits: 0, stem_hits: 0, first: null, firstAny: row }
    groups.set(key, group)
  }
  if (compareText(row.group_type, group.group_type) < 0) group.group_type = row.group_type
  group.ordinal_any = Math.min(group.ordinal_any, row.ordinal)
  if (firstBefore(row, group.firstAny) < 0) group.firstAny = row
  if (row.role === 'answer') { group.answer_hits++; return }
  group.hits++
  if (row.role === 'stem') group.stem_hits++
  group.ordinal = group.ordinal === null ? row.ordinal : Math.min(group.ordinal, row.ordinal)
  if (!group.first || firstBefore(row, group.first) < 0) group.first = row
}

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
    listPaperOccurrences: nothing, listPaperOccurrencesSteps: function* () { return null }, listPaperBlocks: nothing, listBlockOccurrences: nothing, listPaperStrays: nothing, getSentence: nothing, paperTitle: nothing, entryStats: () => ({}),
    pageSenseOccurrences: () => ({ pending: true, rows: [], after: 0, done: true }),
    senseOccurrencesById: () => [],
    frequencyBoard: () => ({ total: 0, asOf: null, items: [] }),
    indexedPapers: () => new Map(),
    listEntryOccurrencesFast: () => ({ total: 0, facets: { tier: {}, years: {}, groupTypes: {}, senses: {}, roles: {} }, items: [], nextCursor: null }),
    listEntryPassagesFast: () => ({ total: 0, items: [] }),
    realPapers: () => ({ realPapers: 0, years: [], recentFrom: null }),
    entrySummaries: () => ({ pending: true, entries: {} }),
    entrySenseUses: () => null,
    boardRowsSteps: function* () { return { rows: [], dirty: 0, generation: 0 } },
    entryPassageGroups: () => ({ pending: true, groups: [], facets: null, total: 0 }),
    entryPassageGroupsSteps: () => (function* () { return { pending: true, groups: [], facets: null, total: 0 } })(),
    listsReady: () => false, pendingIndexes: () => [], pendingQueueIndexes: () => [], obsoleteIndexes: () => [], tablesReady: () => false,
    close() {},
  }
}
