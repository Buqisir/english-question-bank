// 社区 C2「卷子和题组的两维评价」的表（社区共建 T2，ADR-0029「两维评价」一节）。
// 放在 server/user-data/（AGENTS.md 保护路径）：改这里的表结构，部署按 migration 处理，先拍用户库快照。
// 读写逻辑在 server/community/ratings.mjs。
//
// community_ratings：每人对一份卷（target_kind = 'paper'）或一个题组（'group'）一行，可改，只算最后一次。
// community_rating_events：每次提交（新评或改评）追加一行，不删不改。用来限流，也让「原始票永不删除、
// 算法带版本号、规则改了可以重算」做得到。
// 质量、难度、原因只用代码里校验过的值；质量 0/1/2 = 不推荐/可以用/值得做，难度 -2..2 = 比高考容易很多..难很多。
// 原因标签不加 CHECK（以后要增删标签，SQLite 改 CHECK 要重建表）。

export function ensureCommunityRatingsShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS community_ratings (
      user_id TEXT NOT NULL,
      target_kind TEXT NOT NULL CHECK (target_kind IN ('paper', 'group')),
      target_id TEXT NOT NULL,
      -- 评的时候是从哪份卷进来的（题组评价用它判断可见性）；卷评价时等于 target_id。
      paper_id TEXT NOT NULL,
      quality INTEGER NOT NULL CHECK (quality IN (0, 1, 2)),
      difficulty INTEGER NOT NULL CHECK (difficulty BETWEEN -2 AND 2),
      reasons_json TEXT NOT NULL DEFAULT '[]',
      -- 账号类型（student / teacher）：账号类型底座定下来后再填，现在留空；评价代码里不判断身份。
      account_type TEXT CHECK (account_type IS NULL OR account_type IN ('student', 'teacher')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, target_kind, target_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_community_ratings_target ON community_ratings(target_kind, target_id);
    CREATE TABLE IF NOT EXISTS community_rating_events (
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      quality INTEGER NOT NULL,
      difficulty INTEGER NOT NULL,
      reasons_json TEXT NOT NULL DEFAULT '[]',
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_community_rating_events_user ON community_rating_events(user_id, at);
    CREATE INDEX IF NOT EXISTS idx_community_rating_events_target ON community_rating_events(target_kind, target_id, at);
  `)
}
