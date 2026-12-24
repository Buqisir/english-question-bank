// 听力作答底座（听力题本规划 A，2026-12-10）：三层里的前两层。
//   事件日志（只追加）：practice_sessions、listening_attempts、listening_dictations、listening_dictation_words。
//   派生状态：question_state（每题）、unit_state（每段材料）、listening_skill_state（每个设问类型、陷阱、错因）。
// 派生状态从不「在旧状态上加一笔」：每次写入后，对涉及的题和段、以及这个人的技能格，从日志按（发生时间, rowid）重算。
// 线上写入和整表重建（scripts/listening-state-rebuild.mjs）走同一段代码，结果必然一致；离线补发的旧作答晚到也不会顶掉新的。
// 表名、列名不写死听力（family 列，现在只写 listening），以后阅读、完形纸上做完回来标错也写这里；技能状态表听力专用。
// practice_sessions / question_state / unit_state / practice_state_meta 的建表语句其它题型接入时迁到通用目录。
// 客户端为每道题生成 client_id，(user_id, client_id) 唯一，断网补发重复到达时忽略。
// learner 列现在恒为 'self'（账号本人）；以后老师名册里的学生用别的值，写法和复习线程一致。
// 未核对的选项草稿不在这里（归个人空间 learner_resume_items）。不记 IP、UA。
// 这个文件是这些表的唯一建表出处，登记在 deploy/eqb-deploy-controller.mjs 的 PERSISTENCE_AUTHORITY_PATHS。
import { randomUUID } from 'node:crypto'

export const SELF = 'self'
export const LISTENING = 'listening'
export const SESSION_ENTRIES = Object.freeze(['notebook', 'mistakes', 'similar', 'paper', 'share', 'marked', 'today', 'replay', 'find'])
/** 技能分数的近期加权：这一格每来一次作答，旧的权重乘这个数。 */
export const SKILL_DECAY = 0.85
/** 技能状态的算法版本；改了规则就加一，读的时候发现不一致会对这个人重算。 */
export const SKILL_RULE_VERSION = 2
/** 客户端说的发生时间：不许晚于收到时间，早于收到时间超过这么久的按收到时间记。 */
export const MAX_BACKDATE_MS = 30 * 24 * 60 * 60 * 1000
const DICTATION_CAUSE_KEYS = Object.freeze(['sound', 'vocabulary', 'synonym'])

function addColumn(db, table, column, definition) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(item => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }
}

export function ensureListeningAttemptsShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS listening_attempts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      segment_id TEXT NOT NULL,
      source_asset_version INTEGER NOT NULL,
      choice_label TEXT,
      correct INTEGER,
      attempted_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_listening_attempts_user ON listening_attempts(user_id, attempted_at);
    CREATE INDEX IF NOT EXISTS idx_listening_attempts_material ON listening_attempts(user_id, paper_id, segment_id);
  `)
  // 第二刀：学生考完在整卷页自己记的错题（source = 'marked'），和在网站上做的（practice）分开。
  // 第三刀：听写证据句的结果。每道题看最近一次，且要在最近一次作答之后才算这道错题的错因。
  db.exec(`
    CREATE TABLE IF NOT EXISTS listening_dictations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      source_asset_version INTEGER NOT NULL,
      mode TEXT NOT NULL,
      asked INTEGER NOT NULL,
      correct INTEGER NOT NULL,
      missed_json TEXT NOT NULL,
      unknown_json TEXT NOT NULL,
      cause TEXT NOT NULL,
      dictated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_listening_dictations_question ON listening_dictations(user_id, paper_id, question_id, dictated_at);
  `)
  addColumn(db, 'listening_attempts', 'source', "TEXT NOT NULL DEFAULT 'practice'")
  // 底座 A（2026-12-10）：日志只加列，不改名（生产已有这两张表）。recorded_at 是入库时间（排查用）；
  // attempted_at / dictated_at 是发生时间。content_fp 是共享模块 shared/content-fingerprint 算的题目或句子指纹。
  for (const table of ['listening_attempts', 'listening_dictations']) {
    addColumn(db, table, 'family', "TEXT NOT NULL DEFAULT 'listening'")
    addColumn(db, table, 'session_id', 'TEXT')
    addColumn(db, table, 'client_id', 'TEXT')
    addColumn(db, table, 'content_fp', 'TEXT')
    addColumn(db, table, 'recorded_at', 'TEXT')
  }
  addColumn(db, 'listening_attempts', 'choice_fp', 'TEXT')
  addColumn(db, 'listening_attempts', 'response_text', 'TEXT')
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_listening_attempts_client ON listening_attempts(user_id, client_id) WHERE client_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_listening_attempts_question ON listening_attempts(user_id, paper_id, question_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_listening_dictations_client ON listening_dictations(user_id, client_id) WHERE client_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS practice_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      learner TEXT NOT NULL DEFAULT 'self',
      family TEXT NOT NULL DEFAULT 'listening',
      paper_id TEXT NOT NULL,
      unit_id TEXT,
      entry TEXT NOT NULL,
      notebook_id TEXT,
      source_asset_version INTEGER,
      started_at TEXT NOT NULL,
      checked_at TEXT,
      plays INTEGER,
      unlimited INTEGER,
      revealed INTEGER,
      device TEXT,
      recorded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_practice_sessions_user ON practice_sessions(user_id, learner, started_at);
    CREATE INDEX IF NOT EXISTS idx_practice_sessions_unit ON practice_sessions(user_id, learner, family, paper_id, unit_id);

    CREATE TABLE IF NOT EXISTS listening_dictation_words (
      dictation_id TEXT NOT NULL REFERENCES listening_dictations(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      word TEXT NOT NULL,
      kind TEXT NOT NULL,
      unknown INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (dictation_id, position)
    );

    CREATE TABLE IF NOT EXISTS question_state (
      user_id TEXT NOT NULL,
      learner TEXT NOT NULL DEFAULT 'self',
      family TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      group_id TEXT,
      unit_id TEXT,
      source_asset_version INTEGER,
      content_fp TEXT,
      stem_type TEXT,
      last_choice TEXT,
      last_correct INTEGER,
      last_source TEXT,
      last_trap TEXT,
      last_at TEXT,
      last_session_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      wrongs INTEGER NOT NULL DEFAULT 0,
      practice_correct INTEGER,
      practice_at TEXT,
      practice_stem_type TEXT,
      last_dictation_id TEXT,
      last_dictation_version INTEGER,
      last_dictation_at TEXT,
      last_cause TEXT,
      PRIMARY KEY (user_id, learner, family, paper_id, question_id)
    );
    CREATE INDEX IF NOT EXISTS idx_question_state_wrong ON question_state(user_id, learner, family, last_correct, last_at);

    CREATE TABLE IF NOT EXISTS unit_state (
      user_id TEXT NOT NULL,
      learner TEXT NOT NULL DEFAULT 'self',
      family TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      unit_id TEXT NOT NULL,
      sessions INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_at TEXT,
      last_total INTEGER,
      last_wrongs INTEGER,
      dictations INTEGER NOT NULL DEFAULT 0,
      last_dictation_at TEXT,
      listens INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, learner, family, paper_id, unit_id)
    );
    CREATE INDEX IF NOT EXISTS idx_unit_state_recent ON unit_state(user_id, learner, family, last_at);

    CREATE TABLE IF NOT EXISTS listening_skill_state (
      user_id TEXT NOT NULL,
      learner TEXT NOT NULL DEFAULT 'self',
      dimension TEXT NOT NULL CHECK (dimension IN ('stem', 'trap', 'cause')),
      key TEXT NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0,
      wrong INTEGER NOT NULL DEFAULT 0,
      right_w REAL NOT NULL DEFAULT 0,
      wrong_w REAL NOT NULL DEFAULT 0,
      score REAL NOT NULL DEFAULT 0.5,
      updated_at TEXT,
      PRIMARY KEY (user_id, learner, dimension, key)
    );

    CREATE TABLE IF NOT EXISTS practice_state_meta (
      user_id TEXT NOT NULL,
      learner TEXT NOT NULL DEFAULT 'self',
      family TEXT NOT NULL,
      rule_version INTEGER NOT NULL,
      labels_version TEXT,
      computed_at TEXT NOT NULL,
      PRIMARY KEY (user_id, learner, family)
    );
  `)
  // 跑过本分支早期结构的开发库：补上后加的列。
  addColumn(db, 'question_state', 'practice_stem_type', 'TEXT')
}

// ---------- 从日志重算（线上写入和重建脚本共用） ----------

const noLabels = () => null

/**
 * 一道题的状态：最近一次作答（按发生时间，同一时刻按入库顺序，和旧的「我的错题」查询一致）、
 * 累计作答和错的次数、最近一次听写。没作答过只听写过的题也有一行（last_at 为空，不进错题）。
 * labelOf({ paperId, questionId, sourceAssetVersion, contentFp, choice, choiceFp }) → { stemType, traps: 这题错项上的陷阱[], chosenTrap: 所选项的陷阱 | null } | null
 * （state.mjs 的 labelLookup：有内容指纹时按指纹查，陷阱按所选项的文字指纹，卷子重发、选项换序都不受影响。）
 */
export function recomputeQuestion(db, userId, family, paperId, questionId, labelOf = noLabels) {
  // INDEXED BY：见 recomputeUnit，免得走 (user_id, attempted_at) 索引扫这个人的全部作答。
  const latest = db.prepare(`SELECT * FROM listening_attempts INDEXED BY idx_listening_attempts_question WHERE user_id = ? AND family = ? AND paper_id = ? AND question_id = ?
    ORDER BY attempted_at DESC, rowid DESC LIMIT 1`).get(userId, family, paperId, questionId)
  const counts = db.prepare(`SELECT COUNT(*) AS attempts, COALESCE(SUM(correct = 0), 0) AS wrongs
    FROM listening_attempts INDEXED BY idx_listening_attempts_question WHERE user_id = ? AND family = ? AND paper_id = ? AND question_id = ?`).get(userId, family, paperId, questionId)
  // 最近一次在网站上核对的作答（自记错题不算）：「我的进展」按它数做对 / 做过。
  const practice = db.prepare(`SELECT correct, attempted_at, source_asset_version, content_fp, choice_label, choice_fp FROM listening_attempts INDEXED BY idx_listening_attempts_question WHERE user_id = ? AND family = ? AND paper_id = ?
    AND question_id = ? AND source = 'practice' AND correct IS NOT NULL ORDER BY attempted_at DESC, rowid DESC LIMIT 1`)
    .get(userId, family, paperId, questionId)
  const dictation = db.prepare(`SELECT id, source_asset_version, dictated_at, cause FROM listening_dictations
    WHERE user_id = ? AND family = ? AND paper_id = ? AND question_id = ? ORDER BY dictated_at DESC, rowid DESC LIMIT 1`)
    .get(userId, family, paperId, questionId)
  db.prepare('DELETE FROM question_state WHERE user_id = ? AND learner = ? AND family = ? AND paper_id = ? AND question_id = ?')
    .run(userId, SELF, family, paperId, questionId)
  if (!latest && !dictation) return
  const label = latest ? labelOf({ paperId, questionId, sourceAssetVersion: latest.source_asset_version, contentFp: latest.content_fp,
    choice: latest.choice_label, choiceFp: latest.choice_fp }) : null
  // 「我的进展」按最近一次网站核对那次的版本取设问类型，不跟着之后的自记错题换版本（审查 Nit 3）。
  const practiceStem = practice ? labelOf({ paperId, questionId, sourceAssetVersion: practice.source_asset_version, contentFp: practice.content_fp })?.stemType ?? null : null
  const trap = latest?.correct === 0 && latest.choice_label ? label?.chosenTrap ?? null : null
  db.prepare(`INSERT INTO question_state (user_id, learner, family, paper_id, question_id, group_id, unit_id, source_asset_version,
      content_fp, stem_type, last_choice, last_correct, last_source, last_trap, last_at, last_session_id, attempts, wrongs,
      practice_correct, practice_at, practice_stem_type, last_dictation_id, last_dictation_version, last_dictation_at, last_cause)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(userId, SELF, family, paperId, questionId, latest?.group_id ?? null, latest?.segment_id ?? null,
      latest?.source_asset_version ?? null, latest?.content_fp ?? null, label?.stemType ?? null,
      latest?.choice_label ?? null, latest?.correct ?? null, latest?.source ?? null, trap, latest?.attempted_at ?? null,
      latest?.session_id ?? null, counts.attempts, counts.wrongs, practice?.correct ?? null, practice?.attempted_at ?? null, practiceStem,
      dictation?.id ?? null, dictation?.source_asset_version ?? null, dictation?.dictated_at ?? null, dictation?.cause ?? null)
}

/**
 * 一段材料的状态。一次练习 = 同一个 session（旧数据没有 session 时按同一发生时刻那一批）里核对过的题；
 * 自记错题不算练习。听写按这段材料里的题数；只听（伴听 replay）按 session 数。
 */
export function recomputeUnit(db, userId, family, paperId, unitId) {
  // INDEXED BY：不写的话查询规划器为了省排序会走 (user_id, attempted_at) 索引，把这个人的全部作答扫一遍。
  const rows = db.prepare(`SELECT COALESCE(session_id, 'at:' || attempted_at) AS batch, attempted_at, correct
    FROM listening_attempts INDEXED BY idx_listening_attempts_material
    WHERE user_id = ? AND family = ? AND paper_id = ? AND segment_id = ? AND source = 'practice' AND correct IS NOT NULL
    ORDER BY attempted_at, rowid`).all(userId, family, paperId, unitId)
  const dictations = db.prepare(`SELECT COUNT(*) AS n, MAX(dictated_at) AS last FROM listening_dictations d
    WHERE d.user_id = ? AND d.family = ? AND d.paper_id = ? AND d.question_id IN (
      SELECT DISTINCT question_id FROM listening_attempts WHERE user_id = ? AND family = ? AND paper_id = ? AND segment_id = ?)`)
    .get(userId, family, paperId, userId, family, paperId, unitId)
  const listens = db.prepare(`SELECT COUNT(*) AS n FROM practice_sessions
    WHERE user_id = ? AND learner = ? AND family = ? AND paper_id = ? AND unit_id = ? AND entry = 'replay'`)
    .get(userId, SELF, family, paperId, unitId).n
  db.prepare('DELETE FROM unit_state WHERE user_id = ? AND learner = ? AND family = ? AND paper_id = ? AND unit_id = ?')
    .run(userId, SELF, family, paperId, unitId)
  if (!rows.length && !listens) return
  const last = rows.at(-1)
  const lastBatch = last ? rows.filter(row => row.batch === last.batch) : []
  db.prepare(`INSERT INTO unit_state (user_id, learner, family, paper_id, unit_id, sessions, attempts, last_at, last_total, last_wrongs,
      dictations, last_dictation_at, listens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(userId, SELF, family, paperId, unitId, new Set(rows.map(row => row.batch)).size, rows.length,
      lastBatch.reduce((max, row) => (row.attempted_at > max ? row.attempted_at : max), last?.attempted_at ?? '') || null,
      last ? lastBatch.length : null, last ? lastBatch.filter(row => row.correct === 0).length : null,
      dictations.n, dictations.last, listens)
}

/**
 * 这个人的全部技能格，从日志按时间顺序重算（一个人的日志很小）。
 *   设问类型：网站上核对的每次作答，对 / 错各记一次（自记错题不算，和「我的进展」口径一致）。
 *   陷阱：选错项且错项挂了陷阱 → 那类坑记一次错；做对 → 这道题错项上挂的每类坑各记一次对。
 *   错因：每次听写诊断出的那类记一次错，另两类各记一次对。
 * 分数 = 加一平滑的近期加权正确率：(right_w + 1) / (right_w + wrong_w + 2)，没数据时 0.5。
 * 以后换带猜测项的 Elo 只改这里，表不动。
 */
export function recomputeSkills(db, userId, labelOf = noLabels) {
  const cells = new Map()
  const bump = (dimension, key, correct, at) => {
    const id = `${dimension}|${key}`
    const cell = cells.get(id) ?? { dimension, key, seen: 0, wrong: 0, rightW: 0, wrongW: 0, at }
    cell.seen += 1
    cell.wrong += correct ? 0 : 1
    cell.rightW = cell.rightW * SKILL_DECAY + (correct ? 1 : 0)
    cell.wrongW = cell.wrongW * SKILL_DECAY + (correct ? 0 : 1)
    cell.at = at
    cells.set(id, cell)
  }
  const events = []
  for (const row of db.prepare(`SELECT paper_id, question_id, source_asset_version, content_fp, choice_label, choice_fp, correct, attempted_at
    FROM listening_attempts WHERE user_id = ? AND family = ? AND source = 'practice' AND correct IS NOT NULL
    ORDER BY attempted_at, rowid`).all(userId, LISTENING)) {
    events.push({ at: row.attempted_at, kind: 'attempt', row })
  }
  for (const row of db.prepare(`SELECT cause, dictated_at FROM listening_dictations WHERE user_id = ? AND family = ?
    ORDER BY dictated_at, rowid`).all(userId, LISTENING)) {
    events.push({ at: row.dictated_at, kind: 'dictation', row })
  }
  // 两种事件各自的格互不相干，合并排序只为 updated_at 和以后的跨格规则；稳定排序保住同一时刻的入库顺序。
  events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  for (const { kind, row, at } of events) {
    if (kind === 'dictation') {
      if (!DICTATION_CAUSE_KEYS.includes(row.cause)) continue
      for (const cause of DICTATION_CAUSE_KEYS) bump('cause', cause, cause !== row.cause, at)
      continue
    }
    const label = labelOf({ paperId: row.paper_id, questionId: row.question_id, sourceAssetVersion: row.source_asset_version,
      contentFp: row.content_fp, choice: row.choice_label, choiceFp: row.choice_fp })
    if (!label) continue
    if (label.stemType) bump('stem', label.stemType, row.correct === 1, at)
    const fell = row.correct === 0 && row.choice_label ? label.chosenTrap : null
    if (fell) bump('trap', fell, false, at)
    else if (row.correct === 1) for (const avoided of new Set(label.traps ?? [])) bump('trap', avoided, true, at)
  }
  db.prepare('DELETE FROM listening_skill_state WHERE user_id = ? AND learner = ?').run(userId, SELF)
  const insert = db.prepare(`INSERT INTO listening_skill_state (user_id, learner, dimension, key, seen, wrong, right_w, wrong_w, score, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const cell of cells.values()) {
    insert.run(userId, SELF, cell.dimension, cell.key, cell.seen, cell.wrong, cell.rightW, cell.wrongW,
      (cell.rightW + 1) / (cell.rightW + cell.wrongW + 2), cell.at)
  }
}

function writeMeta(db, userId, family, labelsVersion, now) {
  db.prepare(`INSERT INTO practice_state_meta (user_id, learner, family, rule_version, labels_version, computed_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, learner, family) DO UPDATE SET rule_version = excluded.rule_version,
      labels_version = excluded.labels_version, computed_at = excluded.computed_at`)
    .run(userId, SELF, family, SKILL_RULE_VERSION, labelsVersion ?? null, now)
}

/** 这个人的派生状态是不是按现在的规则和标签算的。 */
export function stateIsCurrent(db, userId, labelsVersion, family = LISTENING) {
  const meta = db.prepare('SELECT rule_version, labels_version FROM practice_state_meta WHERE user_id = ? AND learner = ? AND family = ?')
    .get(userId, SELF, family)
  if (!meta) {
    // 从没写过东西的人不用算。
    return !db.prepare('SELECT 1 FROM listening_attempts WHERE user_id = ? AND family = ? LIMIT 1').get(userId, family)
      && !db.prepare('SELECT 1 FROM listening_dictations WHERE user_id = ? AND family = ? LIMIT 1').get(userId, family)
  }
  return meta.rule_version === SKILL_RULE_VERSION && (meta.labels_version ?? null) === (labelsVersion ?? null)
}

/** 只重建派生表、不动日志：删掉这个人的全部状态行，从日志整人重算。调用方负责事务。 */
export function rebuildUserState(db, userId, { labelOf = noLabels, labelsVersion = null, now = new Date().toISOString(), family = LISTENING } = {}) {
  for (const table of ['question_state', 'unit_state']) {
    db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND learner = ? AND family = ?`).run(userId, SELF, family)
  }
  const questions = db.prepare(`SELECT paper_id, question_id FROM listening_attempts WHERE user_id = ? AND family = ?
    UNION SELECT paper_id, question_id FROM listening_dictations WHERE user_id = ? AND family = ?`).all(userId, family, userId, family)
  for (const row of questions) recomputeQuestion(db, userId, family, row.paper_id, row.question_id, labelOf)
  const units = db.prepare(`SELECT paper_id, segment_id AS unit_id FROM listening_attempts WHERE user_id = ? AND family = ?
    UNION SELECT paper_id, unit_id FROM practice_sessions WHERE user_id = ? AND learner = ? AND family = ? AND unit_id IS NOT NULL`)
    .all(userId, family, userId, SELF, family)
  for (const row of units) recomputeUnit(db, userId, family, row.paper_id, row.unit_id)
  if (family === LISTENING) recomputeSkills(db, userId, labelOf)
  writeMeta(db, userId, family, labelsVersion, now)
  return { questions: questions.length, units: units.length }
}

/** 读之前调：规则或标签变了就对这个人重算（同一事务）。返回是否重算了。 */
export function refreshUserStateIfStale(db, userId, { labelOf = noLabels, labelsVersion = null, now } = {}) {
  if (stateIsCurrent(db, userId, labelsVersion)) return false
  return transaction(db, () => {
    if (stateIsCurrent(db, userId, labelsVersion)) return false
    rebuildUserState(db, userId, { labelOf, labelsVersion, now })
    return true
  })
}

// ---------- 写入 ----------

export function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/**
 * 客户端给的发生时间夹到 [收到时间 − 30 天, 收到时间]；不是时间的按收到时间。
 * 早于 30 天的夹到下限而不是按收到时间：否则一条很旧的作答会变成「最近一次」，盖掉上周的作答（审查 Nit 4）。
 */
export function clampOccurredAt(value, now) {
  const received = Date.parse(now)
  const at = typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isFinite(at)) return now
  return new Date(Math.min(Math.max(at, received - MAX_BACKDATE_MS), received)).toISOString()
}

function insertSession(db, userId, session, now) {
  if (!session) return false
  const inserted = db.prepare(`INSERT OR IGNORE INTO practice_sessions
    (id, user_id, learner, family, paper_id, unit_id, entry, notebook_id, source_asset_version, started_at, checked_at, plays, unlimited, revealed, device, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(session.id, userId, SELF, session.family ?? LISTENING, session.paperId, session.unitId ?? null, session.entry,
      session.notebookId ?? null, session.sourceAssetVersion ?? null, session.startedAt ?? now, session.checkedAt ?? null,
      session.plays ?? null, session.unlimited == null ? null : Number(session.unlimited),
      session.revealed == null ? null : Number(session.revealed), session.device ?? null, now).changes > 0
  if (!inserted) {
    // 同一个 id 已是别人的练习时不能挂到它上面。
    const existing = db.prepare('SELECT user_id FROM practice_sessions WHERE id = ?').get(session.id)
    if (existing?.user_id !== userId) throw Object.assign(new Error('练习编号已被占用。'), { status: 409, code: 'PRACTICE_SESSION_CONFLICT' })
    if (session.checkedAt) {
      db.prepare('UPDATE practice_sessions SET checked_at = COALESCE(checked_at, ?), plays = MAX(COALESCE(plays, 0), COALESCE(?, 0)) WHERE id = ?')
        .run(session.checkedAt, session.plays ?? null, session.id)
    }
  }
  return inserted
}

function writeMetaAfterWrite(db, userId, labelsVersion, now) {
  // 写入只重算了涉及的题和段：只有之前就是按这套规则和标签算的，才能说整个人都是新的。
  const wasCurrent = stateIsCurrent(db, userId, labelsVersion)
  if (wasCurrent || !db.prepare('SELECT 1 FROM practice_state_meta WHERE user_id = ? AND learner = ? AND family = ?').get(userId, SELF, LISTENING)) {
    writeMeta(db, userId, LISTENING, labelsVersion, now)
  }
}

/** 只记一次练习（伴听只听、今日听力进场）。重发同一个 id 不重复算。 */
export function recordSession(db, userId, session, { now = new Date().toISOString(), labelsVersion = null } = {}) {
  return transaction(db, () => {
    const inserted = insertSession(db, userId, session, now)
    if (inserted && session.unitId) recomputeUnit(db, userId, session.family ?? LISTENING, session.paperId, session.unitId)
    return inserted
  })
}

/**
 * 记一批作答，并在同一事务里重算涉及的题、段和这个人的技能格。
 * attempt: { paperId, groupId, questionId, segmentId, sourceAssetVersion, choice, correct, marked?, clientId?, contentFp?, choiceFp?, responseText? }
 * 返回 { recorded, duplicates }。
 */
export function recordAttemptBatch(db, userId, attempts, { now = new Date().toISOString(), occurredAt = now, session = null, labelOf = noLabels, labelsVersion = null } = {}) {
  const at = clampOccurredAt(occurredAt, now)
  return transaction(db, () => {
    const stale = !stateIsCurrent(db, userId, labelsVersion)
    const newSession = insertSession(db, userId, session, now)
    const insert = db.prepare(`INSERT OR IGNORE INTO listening_attempts
      (id, user_id, paper_id, group_id, question_id, segment_id, source_asset_version, choice_label, correct, attempted_at, source,
       family, session_id, client_id, content_fp, choice_fp, response_text, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const fresh = []
    let duplicates = 0
    for (const attempt of attempts) {
      const changes = insert.run(randomUUID(), userId, attempt.paperId, attempt.groupId, attempt.questionId, attempt.segmentId,
        attempt.sourceAssetVersion, attempt.choice, attempt.correct === null ? null : Number(attempt.correct), at,
        attempt.marked ? 'marked' : 'practice', attempt.family ?? LISTENING, session?.id ?? null, attempt.clientId ?? null,
        attempt.contentFp ?? null, attempt.choiceFp ?? null, attempt.responseText ?? null, now).changes
      if (changes) fresh.push(attempt)
      else duplicates += 1
    }
    if (fresh.length) {
      if (stale) rebuildUserState(db, userId, { labelOf, labelsVersion, now })
      else {
        const questions = new Map(fresh.map(item => [`${item.paperId}|${item.questionId}`, item]))
        for (const item of questions.values()) recomputeQuestion(db, userId, item.family ?? LISTENING, item.paperId, item.questionId, labelOf)
        const units = new Map(fresh.map(item => [`${item.paperId}|${item.segmentId}`, item]))
        for (const item of units.values()) recomputeUnit(db, userId, item.family ?? LISTENING, item.paperId, item.segmentId)
        recomputeSkills(db, userId, labelOf)
        writeMetaAfterWrite(db, userId, labelsVersion, now)
      }
    }
    else if (newSession && session.unitId) {
      // 题全是重发的、练习却是新的（比如伴听附在一批旧作答上）：这段的听的次数要算上。
      if (stale) rebuildUserState(db, userId, { labelOf, labelsVersion, now })
      else recomputeUnit(db, userId, session.family ?? LISTENING, session.paperId, session.unitId)
    }
    return { recorded: fresh.length, duplicates }
  })
}

/** 旧签名：返回入库条数。 */
export function recordAttempts(db, userId, attempts, now = new Date().toISOString(), options = {}) {
  return recordAttemptBatch(db, userId, attempts, { now, occurredAt: now, ...options }).recorded
}

function writeDictationWords(db, id, missed, unknown) {
  db.prepare('DELETE FROM listening_dictation_words WHERE dictation_id = ?').run(id)
  const insert = db.prepare('INSERT INTO listening_dictation_words (dictation_id, position, word, kind, unknown) VALUES (?, ?, ?, ?, ?)')
  const unknownSet = new Set(unknown)
  missed.forEach((item, index) => insert.run(id, index, item.word, item.kind, unknownSet.has(item.word) ? 1 : 0))
}

function afterDictation(db, userId, row, { labelOf, labelsVersion, now }) {
  if (!stateIsCurrent(db, userId, labelsVersion)) {
    rebuildUserState(db, userId, { labelOf, labelsVersion, now })
    return
  }
  recomputeQuestion(db, userId, LISTENING, row.paperId, row.questionId, labelOf)
  // 这道题作答过的每一段都算（卷子重发后同一题可能落在不同段）。
  for (const unit of db.prepare(`SELECT DISTINCT segment_id FROM listening_attempts WHERE user_id = ? AND family = ? AND paper_id = ? AND question_id = ?`)
    .all(userId, LISTENING, row.paperId, row.questionId)) recomputeUnit(db, userId, LISTENING, row.paperId, unit.segment_id)
  recomputeSkills(db, userId, labelOf)
  writeMetaAfterWrite(db, userId, labelsVersion, now)
}

/**
 * 记一次听写；带 id 且是这个用户的那条时改那条（学生对照后再点「不认识」的词，错因会变）。
 * 带 clientId 的重发返回第一次那条的 id。返回这条的 id。
 */
export function recordDictation(db, userId, dictation, now = new Date().toISOString(), { labelOf = noLabels, labelsVersion = null } = {}) {
  const values = [dictation.mode, dictation.asked, dictation.correct, JSON.stringify(dictation.missed),
    JSON.stringify(dictation.unknown), dictation.cause]
  return transaction(db, () => {
    if (dictation.id) {
      const changed = db.prepare(`UPDATE listening_dictations SET mode = ?, asked = ?, correct = ?, missed_json = ?, unknown_json = ?, cause = ?
        WHERE id = ? AND user_id = ? AND paper_id = ? AND question_id = ? AND source_asset_version = ?`)
        .run(...values, dictation.id, userId, dictation.paperId, dictation.questionId, dictation.sourceAssetVersion).changes
      if (changed) {
        writeDictationWords(db, dictation.id, dictation.missed, dictation.unknown)
        afterDictation(db, userId, dictation, { labelOf, labelsVersion, now })
        return dictation.id
      }
    }
    if (dictation.clientId) {
      const existing = db.prepare('SELECT id FROM listening_dictations WHERE user_id = ? AND client_id = ?').get(userId, dictation.clientId)
      if (existing) return existing.id
    }
    const id = randomUUID()
    db.prepare(`INSERT INTO listening_dictations
      (id, user_id, paper_id, question_id, source_asset_version, mode, asked, correct, missed_json, unknown_json, cause, dictated_at,
       family, session_id, client_id, content_fp, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, userId, dictation.paperId, dictation.questionId, dictation.sourceAssetVersion, ...values,
        clampOccurredAt(dictation.occurredAt ?? now, now),
        LISTENING, dictation.sessionId ?? null, dictation.clientId ?? null, dictation.contentFp ?? null, now)
    writeDictationWords(db, id, dictation.missed, dictation.unknown)
    afterDictation(db, userId, dictation, { labelOf, labelsVersion, now })
    return id
  })
}

// ---------- 旧算法（只留给对账） ----------

/**
 * 「我的错题」的旧算法：直接扫日志。线上读 state.mjs 的 currentMistakes；这里只留给重建脚本对账和测试，
 * 证明状态表算出来的和它一样。每道题只看最近一次作答，最近一次还是错的才算。
 */
export function currentMistakesFromLog(db, userId, { limit = 300 } = {}) {
  const rows = db.prepare(`
    WITH latest AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY paper_id, question_id ORDER BY attempted_at DESC, rowid DESC) AS turn
      FROM listening_attempts WHERE user_id = ?
    )
    SELECT paper_id, group_id, question_id, segment_id, source_asset_version, choice_label, correct, attempted_at, source
    FROM latest WHERE turn = 1 ORDER BY attempted_at DESC
  `).all(userId)
  const dictations = new Map()
  for (const row of db.prepare(`
    SELECT paper_id, question_id, source_asset_version, cause, missed_json, dictated_at FROM listening_dictations
    WHERE user_id = ? ORDER BY dictated_at DESC, rowid DESC
  `).all(userId)) {
    const key = `${row.paper_id}|${row.question_id}`
    if (!dictations.has(key)) dictations.set(key, row)
  }
  const dictationOf = row => {
    const found = dictations.get(`${row.paper_id}|${row.question_id}`)
    // 听写要是这道题最近一次作答之后、同一版本做的，才算这次错的错因。
    if (!found || found.source_asset_version !== row.source_asset_version || found.dictated_at < row.attempted_at) return null
    return { cause: found.cause, missed: JSON.parse(found.missed_json), dictatedAt: found.dictated_at }
  }
  const choices = new Map()
  for (const row of rows) {
    const key = `${row.paper_id}|${row.segment_id}|${row.source_asset_version}`
    if (!choices.has(key)) choices.set(key, {})
    choices.get(key)[row.question_id] = row.choice_label
  }
  return rows.filter(row => row.correct === 0).slice(0, limit).map(row => ({
    paperId: row.paper_id, groupId: row.group_id, questionId: row.question_id, segmentId: row.segment_id,
    sourceAssetVersion: row.source_asset_version, choice: row.choice_label, attemptedAt: row.attempted_at, marked: row.source === 'marked',
    segmentChoices: choices.get(`${row.paper_id}|${row.segment_id}|${row.source_asset_version}`),
    dictation: dictationOf(row),
  }))
}
