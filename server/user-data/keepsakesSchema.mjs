// 小海湾纪念物（人文关怀 K1）在用户库里的表 keepsakes。
// 放在 server/user-data 下，是持久化路径（scripts/lib/ampOrbDeploy.mjs EQB_PERSISTENCE_AUTHORITY_PATHS）：
// 改这里的表结构，部署会先给用户库做快照，回滚不会让旧代码跑在已迁移的库上。
// 发放和读写逻辑在 server/my-space/keepsakes.mjs。

export function ensureKeepsakesShape(db) {
  // kind 不加 CHECK：种类在 shared/keepsakes 里校验，以后加种类不用重建表（规划线程 2026-12-10；
  // 起因：12-09 group_type 的 CHECK 卡住发布）。
  db.exec(`
    CREATE TABLE IF NOT EXISTS keepsakes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      source_key TEXT NOT NULL,
      paper_id TEXT,
      group_id TEXT,
      question_id TEXT,
      detail_json TEXT NOT NULL DEFAULT '{}',
      rule_version INTEGER NOT NULL,
      occurred_at TEXT NOT NULL,
      local_day TEXT NOT NULL,
      time_zone TEXT NOT NULL,
      seen_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (user_id, source_key)
    );
    CREATE INDEX IF NOT EXISTS idx_keepsakes_user ON keepsakes(user_id, occurred_at);
    CREATE INDEX IF NOT EXISTS idx_keepsakes_user_kind_day ON keepsakes(user_id, kind, local_day);
  `)
}
