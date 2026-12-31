// 「想看某句的分析」（BUB-739）：成员在整卷页点一句，写稿的人按句子看有多少人想看，写好以后回信。
// 句子认的是 sentenceKey（只留字母数字），和长难句的稿子对位同一个写法；换一份卷再碰到同一句也算提过。
import { memberReportError } from './reports.mjs'

export const WISH_DAILY_LIMIT = 20
const LABEL_MAX = 80
const PAPER_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/
const GROUP_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/
const KEY_MAX = 2000

const invalid = message => memberReportError(400, 'SENTENCE_WISH_INVALID', message)

export function normalizeKey(value) {
  if (typeof value !== 'string' || !value || value.length > KEY_MAX || !/^[\p{L}\p{N}\p{M}]+$/u.test(value)) throw invalid('句子格式不对。')
  return value
}

export function normalizePaperId(value) {
  if (typeof value !== 'string' || !PAPER_ID.test(value)) throw invalid('缺少卷子。')
  return value
}

/** 页面只说是哪一句（key），原文由服务器从卷面上取，不收页面传来的文字。label 只给本人的回信用。 */
export function normalizeWishInput(input) {
  const { paperId, groupId, key, label } = input || {}
  if (typeof groupId !== 'string' || !GROUP_ID.test(groupId)) throw invalid('缺少题组。')
  const text = typeof label === 'string' ? label.replace(/[\u0000-\u001F\u007F]/g, '').trim() : ''
  return { paperId: normalizePaperId(paperId), groupId, key: normalizeKey(key), label: [...text].slice(0, LABEL_MAX).join('') }
}

/** 记一句；已经提过的不动，返回 { added }。 */
export function addWish(db, userId, wish, now = new Date()) {
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString()
  db.exec('BEGIN IMMEDIATE')
  try {
    const known = db.prepare('SELECT 1 AS ok FROM sentence_wishes WHERE user_id = ? AND sentence_key = ?').get(userId, wish.key)
    if (!known) {
      const recent = db.prepare('SELECT COUNT(*) AS n FROM sentence_wishes WHERE user_id = ? AND created_at >= ?').get(userId, since).n
      if (recent >= WISH_DAILY_LIMIT) throw memberReportError(429, 'SENTENCE_WISH_DAILY_LIMIT', `今天已经提了 ${WISH_DAILY_LIMIT} 句，明天再来吧。`)
      db.prepare(`INSERT INTO sentence_wishes (user_id, sentence_key, paper_id, group_id, sentence, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(userId, wish.key, wish.paperId, wish.groupId, wish.sentence, wish.label, now.toISOString())
    }
    db.exec('COMMIT')
    return { added: !known }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function removeWish(db, userId, key) {
  return { removed: Number(db.prepare('DELETE FROM sentence_wishes WHERE user_id = ? AND sentence_key = ?').run(userId, key).changes) > 0 }
}

/** 我提过的句子，不分卷。 */
export function listMyWishKeys(db, userId) {
  return db.prepare('SELECT sentence_key FROM sentence_wishes WHERE user_id = ? ORDER BY created_at DESC LIMIT 2000').all(userId).map(row => row.sentence_key)
}

/** 写好了、还没看过的。writtenIn(paperId) → Map(句子 → 稿子里的编号)，看不到的卷给空的。 */
export function listWishEchoes(db, userId, { writtenIn, limit = 20 }) {
  const out = []
  for (const row of db.prepare(`SELECT sentence_key, paper_id, group_id, sentence, label FROM sentence_wishes
    WHERE user_id = ? AND echo_seen_at IS NULL ORDER BY created_at DESC LIMIT 200`).all(userId)) {
    const sentenceId = writtenIn(row.paper_id).get(row.sentence_key)
    if (sentenceId === undefined) continue
    out.push({ key: row.sentence_key, paperId: row.paper_id, groupId: row.group_id, label: row.label, sentence: row.sentence, sentenceId })
    if (out.length >= limit) break
  }
  return out
}

export function markWishEchoesSeen(db, userId, keys, now = new Date()) {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > 50) throw invalid('keys 要是 1 到 50 句。')
  const update = db.prepare('UPDATE sentence_wishes SET echo_seen_at = ? WHERE user_id = ? AND sentence_key = ? AND echo_seen_at IS NULL')
  return { changed: keys.map(normalizeKey).reduce((sum, key) => sum + Number(update.run(now.toISOString(), userId, key).changes), 0) }
}

/** 写稿清单：按句子合并，人多的在前，已经写好的不列。不带账号，也不带页面传来的 label。 */
export function listWishesToWrite(db, { paperId = null, writtenIn }) {
  const sentences = new Map()
  for (const row of db.prepare(`SELECT sentence_key, paper_id, group_id, sentence, COUNT(*) AS people, MIN(created_at) AS first_at FROM sentence_wishes
    WHERE ? IS NULL OR paper_id = ? GROUP BY sentence_key, paper_id ORDER BY first_at`).all(paperId, paperId)) {
    if (writtenIn(row.paper_id).has(row.sentence_key)) continue
    const found = sentences.get(row.sentence_key) ?? { key: row.sentence_key, sentence: row.sentence, people: 0, firstAskedAt: row.first_at, places: [] }
    found.people += row.people
    found.places.push({ paperId: row.paper_id, groupId: row.group_id, people: row.people })
    sentences.set(row.sentence_key, found)
  }
  return [...sentences.values()].sort((one, other) => other.people - one.people || one.firstAskedAt.localeCompare(other.firstAskedAt))
}
