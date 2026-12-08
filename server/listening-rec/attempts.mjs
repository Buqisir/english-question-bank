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
  // 第二刀：学生考完在整卷页自己记的错题（source = 'marked'），和在网站上做的（practice）分开。
  if (!db.prepare('PRAGMA table_info(listening_attempts)').all().some(column => column.name === 'source')) {
    db.exec("ALTER TABLE listening_attempts ADD COLUMN source TEXT NOT NULL DEFAULT 'practice'")
  }
}

export function recordAttempts(db, userId, attempts, now = new Date().toISOString()) {
  const insert = db.prepare(`INSERT INTO listening_attempts
    (id, user_id, paper_id, group_id, question_id, segment_id, source_asset_version, choice_label, correct, attempted_at, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const attempt of attempts) {
      insert.run(randomUUID(), userId, attempt.paperId, attempt.groupId, attempt.questionId, attempt.segmentId,
        attempt.sourceAssetVersion, attempt.choice, attempt.correct === null ? null : Number(attempt.correct), now,
        attempt.marked ? 'marked' : 'practice')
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

/**
 * 「我的错题」（Spec v2 第二刀）：每道题只看最近一次作答，最近一次还是错的才算。
 * 同一段材料那次一起核对的其他题的选择也带上，打开时直接回到解析对照。
 */
export function currentMistakes(db, userId, { limit = 300 } = {}) {
  const rows = db.prepare(`
    WITH latest AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY paper_id, question_id ORDER BY attempted_at DESC, rowid DESC) AS turn
      FROM listening_attempts WHERE user_id = ?
    )
    SELECT paper_id, group_id, question_id, segment_id, source_asset_version, choice_label, correct, attempted_at, source
    FROM latest WHERE turn = 1 ORDER BY attempted_at DESC
  `).all(userId)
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
  }))
}
