// 成员纠错（社区共建 T3）在用户库里的表 member_reports。
// 放在 server/user-data 下，是持久化路径（scripts/lib/ampOrbDeploy.mjs EQB_PERSISTENCE_AUTHORITY_PATHS）：
// 改这里的表结构，部署会先给用户库做快照，回滚不会让旧代码跑在已迁移的库上。
// 读写逻辑在 server/community/reports.mjs。

export function ensureMemberReportsShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_reports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      question_id TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('answer', 'text', 'audio', 'layout', 'analysis')),
      location_json TEXT NOT NULL DEFAULT '{}',
      note TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      source_asset_version INTEGER NOT NULL,
      times INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fixed', 'changed', 'declined', 'duplicate')),
      fixed_in_source_version INTEGER,
      resolution_note TEXT NOT NULL DEFAULT '',
      resolved_by TEXT,
      resolved_at TEXT,
      echo_seen_at TEXT,
      -- 提交时的账号类型（student / teacher），账号类型规划还没定，现在不填；纠错代码里不判断身份。
      account_type TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_member_reports_user ON member_reports(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_member_reports_status ON member_reports(status, paper_id);
    CREATE INDEX IF NOT EXISTS idx_member_reports_paper ON member_reports(paper_id, status);
  `)
}
