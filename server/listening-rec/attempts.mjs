// 听力作答记录（Spec v2 第一刀）：核对答案时记一笔，只用来
//   ① 推荐时避开做过的材料（或在「做过的同类题」里挑）；② 以后「我的错题」统计常掉的坑；③ 生成听写。
// 不做打卡、不算复习到期。没登录的学生不进这里，作答只留在他自己的浏览器里。
import { randomUUID } from 'node:crypto'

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
}

export function recordAttempts(db, userId, attempts, now = new Date().toISOString()) {
  const insert = db.prepare(`INSERT INTO listening_attempts
    (id, user_id, paper_id, group_id, question_id, segment_id, source_asset_version, choice_label, correct, attempted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const attempt of attempts) {
      insert.run(randomUUID(), userId, attempt.paperId, attempt.groupId, attempt.questionId, attempt.segmentId,
        attempt.sourceAssetVersion, attempt.choice, attempt.correct === null ? null : Number(attempt.correct), now)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return attempts.length
}

/** 做过的材料，键同 rank.mjs 的 materialKey。 */
export function attemptedMaterials(db, userId) {
  return new Set(db.prepare('SELECT DISTINCT paper_id, segment_id FROM listening_attempts WHERE user_id = ?')
    .all(userId).map(row => `${row.paper_id}|${row.segment_id}`))
}
