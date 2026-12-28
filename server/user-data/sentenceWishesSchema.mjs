// 「想看某句的分析」在用户库里的表 sentence_wishes（BUB-739）。
// 放在 server/user-data 下，是持久化路径（同 memberReportsSchema.mjs）：改这里的表结构，部署会先给用户库做快照。
// 一人一句只有一行，撤销就删这一行。写没写好不存，直接看长难句的稿子里有没有这一句。
// 回滚代码不用动表：旧代码不认识它，留着也不碍事。真要删，先 DROP TRIGGER trg_sentence_wishes_user_deleted 再 DROP TABLE，
// 倒过来的话中间删不了账号。
// 读写逻辑在 server/community/wishes.mjs。

export function ensureSentenceWishesShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sentence_wishes (
      user_id TEXT NOT NULL,
      sentence_key TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      sentence TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      echo_seen_at TEXT,
      PRIMARY KEY (user_id, sentence_key)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_sentence_wishes_paper ON sentence_wishes(paper_id);
    CREATE INDEX IF NOT EXISTS idx_sentence_wishes_user ON sentence_wishes(user_id, created_at);
    -- 删账号时一起删。没有用外键：不开登录时记在 'local' 名下，users 里没有这个人。
    CREATE TRIGGER IF NOT EXISTS trg_sentence_wishes_user_deleted AFTER DELETE ON users
      BEGIN DELETE FROM sentence_wishes WHERE user_id = OLD.id; END;
  `)
}
