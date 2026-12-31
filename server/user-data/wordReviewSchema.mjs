// 单词复习（学生复习）在用户库里的三张表：word_review_cards / word_review_log / word_review_prefs。
// 放在 server/user-data 下，是持久化路径（scripts/lib/ampOrbDeploy.mjs EQB_PERSISTENCE_AUTHORITY_PATHS）：
// 改这里的表结构，部署会先给用户库做快照，回滚不会让旧代码跑在已迁移的库上。
// 读写逻辑在 server/word-review/store.mjs。加列写进下面的 ADDED_COLUMNS，新库和旧库走同一条路。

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
  CREATE INDEX IF NOT EXISTS idx_word_review_log_user ON word_review_log(user_id, reviewed_at);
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

// 獭獭背词（BUB-698，2026-12-24）：只加列。旧代码写库时按列名写，这些列它不知道也照常写、照常读，所以能退回旧版。
// 取值范围在 server/word-review/runtime.mjs 里查，不写进 CHECK：SQLite 改不了已有表的 CHECK，以后加打字答题就要重建表。
const ADDED_COLUMNS = {
  word_review_prefs: {
    daily_minutes: 'INTEGER NOT NULL DEFAULT 12',
    check_mode: "TEXT NOT NULL DEFAULT 'auto'",
    accent: "TEXT NOT NULL DEFAULT 'uk'",
    books_json: `TEXT NOT NULL DEFAULT '["gaokao-core"]'`,
  },
  word_review_log: {
    // choice 三选一 / self 自己想再翻 / quiz 新词小测 / known 早就认识；旧记录是空的。
    answer_mode: 'TEXT',
    // 作答前的卡，撤销时照它恢复。
    before_json: 'TEXT',
  },
}

export function ensureWordReviewShape(db) {
  db.exec(WORD_REVIEW_SHAPE)
  for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
    const present = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(({ name }) => name))
    for (const [column, definition] of Object.entries(columns)) {
      if (present.has(column)) continue
      try {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
      } catch (error) {
        // 另一个连接抢先加好了。
        if (!/duplicate column name/iu.test(error?.message ?? '')) throw error
      }
    }
  }
}
