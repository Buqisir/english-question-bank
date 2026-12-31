// 换设备不丢（个人空间 N5，2026-12-10）：用户库表 learner_resume_items。
//
// 存什么（kind 白名单，其他 kind 拒收）：
//   recent-group      首页「接着做」最近打开的题组。scope = ''，item_key = 题组 id，value = {}。
//                     每人最多 RECENT_GROUP_CAP 条，多了删最旧。
//   listening-answer  听力题本里一题的作答状态。scope = 'notebook:<题本 id>'，
//                     item_key = '<题本条目 id>|<publicationDigest>'，
//                     value = { choice: 选项 id | null }。只存没核对的草稿；核对或「重做」后写 choice: null 的墓碑。
//                     已核对的作答不在这里，以 listening_attempts 和听力线程的表为准。
//                     这个 kind 可以整个下线（从白名单去掉，删掉它的行），recent-group 不受影响。
//                     每人最多 LISTENING_ANSWER_CAP 条；超过 LISTENING_ANSWER_TTL_DAYS 天没动的行在写入时清掉。
// 字段：user_id（只按人存，不带班级字段）、kind、scope、item_key、value_json（≤ 1 KB，不放题干或原文）、
//   touched_at（客户端操作时间，钳到服务器时间 + 5 分钟以内）、updated_at（服务器收到的时间，打平用）。
// 合并规则见 shared/learner-resume/merge.mjs。
// 以后「我的数据」导出 / 删除、账号删除都要覆盖这张表（deleteLearnerResume）。
// 学习者是参数（个人空间五条边界）：函数都收 learnerId，路由现在只传本人。
import { LEARNER_RESUME_KINDS, RECENT_GROUP_CAP, clampTouchedAt, pickNewer } from '../../shared/learner-resume/merge.mjs'

// 删行的规则放在这里（受保护的持久化路径），改它们要过持久化审查。最近打开的 12 条和页面共用 shared 的 RECENT_GROUP_CAP。
// 作答上限放宽到 2000：墓碑很小，上限太紧会先删掉墓碑，离线设备补推的旧草稿就可能复活。
export const LISTENING_ANSWER_CAP = 2000
export const LISTENING_ANSWER_TTL_DAYS = 90

// kind 白名单只在代码里（LEARNER_RESUME_KINDS），不写进表的 CHECK：SQLite 改不了已有表的 CHECK，
// 以后加 kind 或下线 listening-answer 不用重建表。
export function ensureLearnerResumeShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS learner_resume_items (
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT '',
      item_key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      touched_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, kind, scope, item_key)
    );
    CREATE INDEX IF NOT EXISTS idx_learner_resume_touched ON learner_resume_items(user_id, kind, touched_at);
  `)
}

const CAPS = { 'recent-group': RECENT_GROUP_CAP, 'listening-answer': LISTENING_ANSWER_CAP }

function rowCopy(row) {
  return { value: JSON.parse(row.value_json), touchedAt: row.touched_at, updatedAt: row.updated_at }
}

/**
 * 写一批（同一个学习者）。逐条和已存的按共用规则比，新的才写。
 * 返回每条最后留下的那份（页面现在不用它，下次打开时 GET 再合并）。
 */
export function writeLearnerResume(db, learnerId, items, now = new Date()) {
  for (const item of items) {
    if (!LEARNER_RESUME_KINDS.includes(item.kind)) throw new Error(`unknown learner resume kind ${item.kind}`)
  }
  const updatedAt = now.toISOString()
  const read = db.prepare(`SELECT value_json, touched_at, updated_at FROM learner_resume_items
    WHERE user_id = ? AND kind = ? AND scope = ? AND item_key = ?`)
  const upsert = db.prepare(`INSERT INTO learner_resume_items (user_id, kind, scope, item_key, value_json, touched_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, kind, scope, item_key) DO UPDATE SET
      value_json = excluded.value_json, touched_at = excluded.touched_at, updated_at = excluded.updated_at`)
  const kept = []
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const item of items) {
      const incoming = { value: item.value, touchedAt: clampTouchedAt(item.touchedAt, now), updatedAt }
      const row = read.get(learnerId, item.kind, item.scope, item.key)
      const stored = row ? rowCopy(row) : null
      const winner = pickNewer(stored, incoming)
      if (winner === incoming) {
        upsert.run(learnerId, item.kind, item.scope, item.key, JSON.stringify(incoming.value), incoming.touchedAt, updatedAt)
      }
      kept.push({ kind: item.kind, scope: item.scope, key: item.key, ...winner })
    }
    for (const kind of new Set(items.map(item => item.kind))) prune(db, learnerId, kind, now)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return kept
}

function prune(db, learnerId, kind, now) {
  if (kind === 'listening-answer') {
    const cutoff = new Date(now.getTime() - LISTENING_ANSWER_TTL_DAYS * 86_400_000).toISOString()
    db.prepare('DELETE FROM learner_resume_items WHERE user_id = ? AND kind = ? AND touched_at < ?').run(learnerId, kind, cutoff)
  }
  db.prepare(`DELETE FROM learner_resume_items WHERE rowid IN (
    SELECT rowid FROM learner_resume_items WHERE user_id = ? AND kind = ?
    ORDER BY touched_at DESC, updated_at DESC LIMIT -1 OFFSET ?)`).run(learnerId, kind, CAPS[kind])
}

/** 读一个 scope 的全部记录（最近打开 scope 为 ''），新的在前。 */
export function readLearnerResume(db, learnerId, kind, scope) {
  if (!LEARNER_RESUME_KINDS.includes(kind)) throw new Error(`unknown learner resume kind ${kind}`)
  return db.prepare(`SELECT item_key, value_json, touched_at, updated_at FROM learner_resume_items
    WHERE user_id = ? AND kind = ? AND scope = ? ORDER BY touched_at DESC, updated_at DESC LIMIT ?`)
    .all(learnerId, kind, scope, CAPS[kind])
    .map(row => ({ key: row.item_key, ...rowCopy(row) }))
}

/** 账号删除、「我的数据」删除时调用。 */
export function deleteLearnerResume(db, learnerId) {
  return Number(db.prepare('DELETE FROM learner_resume_items WHERE user_id = ?').run(learnerId).changes)
}
