// 单词复习（学生复习，獭獭词典第三档）的用户库表。
// 一张卡 = 一个复习对象（learner：self 或名册学生 student:<id>）的一个来源（生词本的一处原句，以后加过生词课程词条）。
// FSRS 状态按 ts-fsrs Card 的字段原样存；作答日志单独一张表，客户端编号防重，以后用来按本站学生调参。
// 方案：https://claude.ai/artifact/Bp4y198LBa9uHSnKDBUvsz （线程「做学生复习和多语言释义」，2026-12-10）。

export const WORD_REVIEW_SHAPE = `
  CREATE TABLE IF NOT EXISTS word_review_cards (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    learner TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK (source_kind IN ('notebook', 'course', 'listening')),
    source_id TEXT NOT NULL,
    lexical_key TEXT NOT NULL,
    headword TEXT NOT NULL,
    entry_id TEXT,
    sense_id TEXT,
    card_kind TEXT NOT NULL DEFAULT 'recognize' CHECK (card_kind IN ('recognize', 'cloze', 'dictation', 'listen', 'spell')),
    sentence_text TEXT NOT NULL,
    target_start INTEGER NOT NULL,
    target_end INTEGER NOT NULL,
    anchor_json TEXT NOT NULL,
    source_label TEXT NOT NULL,
    gloss_zh TEXT,
    ipa TEXT,
    due TEXT NOT NULL,
    stability REAL NOT NULL DEFAULT 0,
    difficulty REAL NOT NULL DEFAULT 0,
    elapsed_days INTEGER NOT NULL DEFAULT 0,
    scheduled_days INTEGER NOT NULL DEFAULT 0,
    learning_steps INTEGER NOT NULL DEFAULT 0,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    state INTEGER NOT NULL DEFAULT 0,
    last_review TEXT,
    suspended INTEGER NOT NULL DEFAULT 0 CHECK (suspended IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, learner, source_kind, source_id)
  );
  CREATE INDEX IF NOT EXISTS idx_word_review_cards_due
    ON word_review_cards(user_id, learner, suspended, due);
  CREATE TABLE IF NOT EXISTS word_review_log (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES word_review_cards(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    client_mutation_id TEXT NOT NULL,
    rating INTEGER NOT NULL CHECK (rating IN (1, 2, 3, 4)),
    state_before INTEGER NOT NULL,
    reviewed_at TEXT NOT NULL,
    elapsed_days INTEGER NOT NULL,
    scheduled_days INTEGER NOT NULL,
    duration_ms INTEGER,
    UNIQUE (user_id, client_mutation_id)
  );
  CREATE INDEX IF NOT EXISTS idx_word_review_log_card ON word_review_log(card_id, reviewed_at);
  CREATE TABLE IF NOT EXISTS word_review_prefs (
    user_id TEXT NOT NULL,
    learner TEXT NOT NULL,
    gloss_langs TEXT NOT NULL DEFAULT '["zh-Hans"]',
    daily_new INTEGER NOT NULL DEFAULT 15 CHECK (daily_new BETWEEN 0 AND 100),
    daily_review_max INTEGER NOT NULL DEFAULT 100 CHECK (daily_review_max BETWEEN 10 AND 500),
    auto_from_notebook INTEGER NOT NULL DEFAULT 1 CHECK (auto_from_notebook IN (0, 1)),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, learner)
  );
`

export function ensureWordReviewShape(db) {
  db.exec(WORD_REVIEW_SHAPE)
}

const CARD_STATE_COLUMNS = ['due', 'stability', 'difficulty', 'elapsed_days', 'scheduled_days', 'learning_steps', 'reps', 'lapses', 'state', 'last_review']

export function cardStateFromRow(row) {
  return {
    due: new Date(row.due),
    stability: row.stability,
    difficulty: row.difficulty,
    elapsed_days: row.elapsed_days,
    scheduled_days: row.scheduled_days,
    learning_steps: row.learning_steps,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state,
    last_review: row.last_review ? new Date(row.last_review) : undefined,
  }
}

/** 复习卡来源的筛选：单词复习页只取 notebook/course，今日听力只取 listening。 */
export const WORD_SOURCE_KINDS = Object.freeze(['notebook', 'course'])
export const LISTENING_SOURCE_KINDS = Object.freeze(['listening'])
const ALL_SOURCE_KINDS = new Set(['notebook', 'course', 'listening'])

function kindsClause(kinds) {
  const list = (kinds || WORD_SOURCE_KINDS).filter((kind) => ALL_SOURCE_KINDS.has(kind))
  if (list.length === 0) throw new Error('word review: no source kinds')
  return { sql: `AND source_kind IN (${list.map(() => '?').join(', ')})`, values: list }
}

export function createWordReviewStore(db) {
  const insertCard = db.prepare(`
    INSERT INTO word_review_cards
      (id, user_id, learner, source_kind, source_id, lexical_key, entry_id, sense_id, headword, card_kind, sentence_text, target_start, target_end,
       anchor_json, source_label, gloss_zh, ipa, due, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, learner, source_kind, source_id) DO NOTHING
  `)
  const refreshCard = db.prepare(`
    UPDATE word_review_cards
        SET lexical_key = ?, entry_id = ?, sense_id = ?, headword = ?, sentence_text = ?, target_start = ?, target_end = ?, anchor_json = ?,
            source_label = ?, gloss_zh = ?, ipa = ?, updated_at = ?
        WHERE user_id = ? AND learner = ? AND source_kind = ? AND source_id = ?
          AND (lexical_key IS NOT ? OR entry_id IS NOT ? OR sense_id IS NOT ? OR headword IS NOT ? OR sentence_text IS NOT ? OR target_start IS NOT ? OR target_end IS NOT ?
            OR anchor_json IS NOT ? OR source_label IS NOT ? OR gloss_zh IS NOT ? OR ipa IS NOT ?)
      `)
  return {
    insertCard(card, nowIso) {
      return insertCard.run(
        card.id, card.userId, card.learner, card.sourceKind, card.sourceId, card.lexicalKey, card.entryId ?? null, card.senseId ?? null,
        card.headword, card.cardKind || 'recognize', card.sentenceText,
        card.targetStart, card.targetEnd, JSON.stringify(card.anchor), card.sourceLabel, card.glossZh ?? null, card.ipa ?? null,
        nowIso, nowIso, nowIso,
      ).changes
    },
    /** 只改内容字段（词头、键、原句、出处、释义、音标），排程字段不动；内容没变就不写。 */
    refreshCardContent(card, nowIso) {
      return refreshCard.run(
        card.lexicalKey, card.entryId ?? null, card.senseId ?? null, card.headword, card.sentenceText, card.targetStart, card.targetEnd,
        JSON.stringify(card.anchor), card.sourceLabel, card.glossZh ?? null, card.ipa ?? null, nowIso,
        card.userId, card.learner, card.sourceKind, card.sourceId,
        card.lexicalKey, card.entryId ?? null, card.senseId ?? null, card.headword, card.sentenceText, card.targetStart, card.targetEnd,
        JSON.stringify(card.anchor), card.sourceLabel, card.glossZh ?? null, card.ipa ?? null,
      ).changes
    },
    cardSourceIds(userId, learner, sourceKind) {
      return new Set(db.prepare(`
        SELECT source_id FROM word_review_cards WHERE user_id = ? AND learner = ? AND source_kind = ?
      `).all(userId, learner, sourceKind).map((row) => row.source_id))
    },
    deleteCardsBySource(userId, learner, sourceKind, sourceIds) {
      const remove = db.prepare('DELETE FROM word_review_cards WHERE user_id = ? AND learner = ? AND source_kind = ? AND source_id = ?')
      let removed = 0
      for (const sourceId of sourceIds) removed += remove.run(userId, learner, sourceKind, sourceId).changes
      return removed
    },
    getCard(userId, cardId) {
      return db.prepare('SELECT * FROM word_review_cards WHERE user_id = ? AND id = ?').get(userId, cardId) || null
    },
    dueCards(userId, learner, untilIso, limit, kinds) {
      const k = kindsClause(kinds)
      return db.prepare(`
        SELECT * FROM word_review_cards
        WHERE user_id = ? AND learner = ? AND suspended = 0 AND state != 0 AND due <= ? ${k.sql}
        ORDER BY due, id LIMIT ?
      `).all(userId, learner, untilIso, ...k.values, limit)
    },
    newCards(userId, learner, limit, kinds) {
      const k = kindsClause(kinds)
      return db.prepare(`
        SELECT * FROM word_review_cards
        WHERE user_id = ? AND learner = ? AND suspended = 0 AND state = 0 ${k.sql}
        ORDER BY created_at, id LIMIT ?
      `).all(userId, learner, ...k.values, limit)
    },
    /** 今天（复习对象所在时区的自然日起点之后）第一次作答的新卡数，用来扣每日新卡额度。 */
    newCardsStartedSince(userId, learner, sinceIso) {
      return db.prepare(`
        SELECT COUNT(*) AS n FROM word_review_log l JOIN word_review_cards c ON c.id = l.card_id
        WHERE l.user_id = ? AND c.learner = ? AND l.state_before = 0 AND l.reviewed_at >= ?
      `).get(userId, learner, sinceIso).n
    },
    reviewsSince(userId, learner, sinceIso) {
      return db.prepare(`
        SELECT COUNT(*) AS n FROM word_review_log l JOIN word_review_cards c ON c.id = l.card_id
        WHERE l.user_id = ? AND c.learner = ? AND l.state_before != 0 AND l.reviewed_at >= ?
      `).get(userId, learner, sinceIso).n
    },
    /** 今天这个来源作答过的卡数（同一张卡答几次只算一张）。 */
    answeredCardsSince(userId, learner, sinceIso, kinds) {
      const k = kindsClause(kinds)
      return db.prepare(`
        SELECT COUNT(DISTINCT l.card_id) AS n FROM word_review_log l JOIN word_review_cards c ON c.id = l.card_id
        WHERE l.user_id = ? AND c.learner = ? AND l.reviewed_at >= ? ${k.sql.replace('source_kind', 'c.source_kind')}
      `).get(userId, learner, sinceIso, ...k.values).n
    },
    /** 按词聚合卡的进度：每个 entry_id 或 lexical_key 一行。 */
    masteryRows(userId, learner, keys, kinds) {
      const k = kindsClause(kinds)
      const marks = keys.map(() => '?').join(',')
      const select = (column) => `
        SELECT ${column === 'entry_id' ? 'entry_id, NULL AS lexical_key' : 'NULL AS entry_id, lexical_key'},
          COUNT(*) AS cards,
          SUM(CASE WHEN state = 2 AND stability >= 21 THEN 1 ELSE 0 END) AS known,
          SUM(CASE WHEN reps > 0 OR state != 0 THEN 1 ELSE 0 END) AS started
        FROM word_review_cards
        WHERE user_id = ? AND learner = ? AND suspended = 0 AND ${column} IN (${marks}) ${k.sql}
        GROUP BY ${column}`
      return [
        ...db.prepare(select('entry_id')).all(userId, learner, ...keys, ...k.values),
        ...db.prepare(select('lexical_key')).all(userId, learner, ...keys, ...k.values),
      ]
    },
    counts(userId, learner, untilIso, kinds) {
      const k = kindsClause(kinds)
      return db.prepare(`
        SELECT
          SUM(CASE WHEN state != 0 AND due <= ? THEN 1 ELSE 0 END) AS due,
          SUM(CASE WHEN state = 0 THEN 1 ELSE 0 END) AS fresh,
          SUM(CASE WHEN state IN (1, 3) OR (state = 2 AND stability < 21) THEN 1 ELSE 0 END) AS learning,
          SUM(CASE WHEN state = 2 AND stability >= 21 THEN 1 ELSE 0 END) AS known,
          COUNT(*) AS total
        FROM word_review_cards WHERE user_id = ? AND learner = ? AND suspended = 0 ${k.sql}
      `).get(untilIso, userId, learner, ...k.values)
    },
    hasLog(userId, clientMutationId) {
      return Boolean(db.prepare('SELECT 1 FROM word_review_log WHERE user_id = ? AND client_mutation_id = ?').get(userId, clientMutationId))
    },
    saveAnswer({ userId, cardId, clientMutationId, rating, stateBefore, reviewedAt, next, cardKind, durationMs, logId, nowIso }) {
      const sets = CARD_STATE_COLUMNS.map((column) => `${column} = ?`).join(', ')
      db.prepare(`UPDATE word_review_cards SET ${sets}, card_kind = ?, updated_at = ? WHERE user_id = ? AND id = ?`).run(
        next.due.toISOString(), next.stability, next.difficulty, next.elapsed_days, next.scheduled_days, next.learning_steps ?? 0,
        next.reps, next.lapses, next.state, next.last_review ? next.last_review.toISOString() : null,
        cardKind, nowIso, userId, cardId,
      )
      db.prepare(`
        INSERT INTO word_review_log (id, card_id, user_id, client_mutation_id, rating, state_before, reviewed_at, elapsed_days, scheduled_days, duration_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(logId, cardId, userId, clientMutationId, rating, stateBefore, reviewedAt, next.elapsed_days, next.scheduled_days, durationMs ?? null)
    },
    prefs(userId, learner) {
      return db.prepare('SELECT * FROM word_review_prefs WHERE user_id = ? AND learner = ?').get(userId, learner) || null
    },
    savePrefs(userId, learner, prefs, nowIso) {
      db.prepare(`
        INSERT INTO word_review_prefs (user_id, learner, gloss_langs, daily_new, daily_review_max, auto_from_notebook, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, learner) DO UPDATE SET
          gloss_langs = excluded.gloss_langs, daily_new = excluded.daily_new, daily_review_max = excluded.daily_review_max,
          auto_from_notebook = excluded.auto_from_notebook, updated_at = excluded.updated_at
      `).run(userId, learner, JSON.stringify(prefs.glossLangs), prefs.dailyNew, prefs.dailyReviewMax, prefs.autoFromNotebook ? 1 : 0, nowIso)
    },
  }
}
