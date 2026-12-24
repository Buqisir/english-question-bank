// 「我的错题」现在还差几道、哪几道练会了（BUB-648，Owner 2026-12-23 点头的手机听力方案）。
// 凡是学生看得见的错题数都从这里来：错题页、个人空间首页、讲评里「这类坑还错几道」。
//
// 口径（读的时候按作答日志算，不存状态，所以断网补发的晚到了也对）：
// - 起点是最近一次做错（自己记的错题也算）。在它之后自己做对过、而且做对那天比做错那天晚，才算「练会了」；再错就回来。
//   参考间隔练习：刚看完答案马上做对，多半是记住了答案。
// - 看过讲评、答案或原文再重做的那次（practice_sessions.revealed）做对了不算。
// - state：wrong = 错过之后还没做对；again = 做对过，但还是同一天。
// - due：今天已经不是做错的那天，现在做对就算会。
// - 没选就核对的（correct 为空）不算对也不算错。
// 「天」按学习者的当地日，时区取请求头（和小海湾同一套）。
import { KEEPSAKE_FALLBACK_TIME_ZONE, keepsakeDay } from '../../shared/keepsakes/keepsakes.mjs'
import { LISTENING } from './attempts.mjs'

const noLabels = () => null

/**
 * @param db 用户库（只读即可）
 * @param options.labelOf  state.mjs 的 labelLookup(snapshot)；只要数目时可以不给
 * @returns {{ open: object[], mastered: object[] }} 都按最近的在前；条目形状同旧的 currentMistakes，
 *   open 多 state、due，mastered 多 masteredAt
 */
export function mistakeBook(db, userId, { now = new Date(), timeZone = KEEPSAKE_FALLBACK_TIME_ZONE, labelOf = noLabels, family = LISTENING } = {}) {
  const today = keepsakeDay(now, timeZone)
  const rows = db.prepare(`SELECT a.paper_id, a.group_id, a.question_id, a.segment_id, a.source_asset_version, a.choice_label, a.correct,
      a.attempted_at, a.source, a.content_fp, a.choice_fp, COALESCE(s.revealed, 0) AS revealed
    FROM listening_attempts a LEFT JOIN practice_sessions s ON s.id = a.session_id AND s.user_id = a.user_id
    WHERE a.user_id = ? AND a.family = ? ORDER BY a.attempted_at, a.rowid`).all(userId, family)
  const questions = new Map()
  // 同一段、同一版本里每道题最近一次的选择：打开错题时直接回到讲评对照。
  const choices = new Map()
  for (const row of rows) {
    const unit = `${row.paper_id}|${row.segment_id}|${row.source_asset_version}`
    if (!choices.has(unit)) choices.set(unit, {})
    choices.get(unit)[row.question_id] = row.choice_label
    const key = `${row.paper_id}|${row.question_id}`
    if (row.correct === 0) questions.set(key, { wrong: row, right: null, mastered: null })
    else if (row.correct === 1) {
      const entry = questions.get(key)
      if (!entry || row.revealed) continue
      entry.right ??= row
      if (!entry.mastered && keepsakeDay(row.attempted_at, timeZone) > keepsakeDay(entry.wrong.attempted_at, timeZone)) entry.mastered = row
    }
  }
  const dictations = new Map()
  for (const row of db.prepare(`SELECT paper_id, question_id, source_asset_version, cause, missed_json, dictated_at FROM listening_dictations
    WHERE user_id = ? AND family = ? ORDER BY dictated_at, rowid`).all(userId, family)) dictations.set(`${row.paper_id}|${row.question_id}`, row)
  const present = (key, { wrong, right }) => {
    const heard = dictations.get(key)
    const label = labelOf({ paperId: wrong.paper_id, questionId: wrong.question_id, sourceAssetVersion: wrong.source_asset_version,
      contentFp: wrong.content_fp, choice: wrong.choice_label, choiceFp: wrong.choice_fp })
    return {
      paperId: wrong.paper_id, groupId: wrong.group_id, questionId: wrong.question_id, segmentId: wrong.segment_id,
      sourceAssetVersion: wrong.source_asset_version, choice: wrong.choice_label, attemptedAt: wrong.attempted_at, marked: wrong.source === 'marked',
      // 这道题自己回到做错的那次；同段别的题用最近一次。
      segmentChoices: { ...choices.get(`${wrong.paper_id}|${wrong.segment_id}|${wrong.source_asset_version}`), [wrong.question_id]: wrong.choice_label },
      // 听写要是做错之后、同一版本做的，才算这次错的错因。
      dictation: heard && heard.source_asset_version === wrong.source_asset_version && heard.dictated_at >= wrong.attempted_at
        ? { cause: heard.cause, missed: JSON.parse(heard.missed_json), dictatedAt: heard.dictated_at } : null,
      stemType: label?.stemType ?? null, trap: wrong.choice_label ? label?.chosenTrap ?? null : null, contentFp: wrong.content_fp,
      state: right ? 'again' : 'wrong', due: today > keepsakeDay(wrong.attempted_at, timeZone),
    }
  }
  const latestFirst = field => (a, b) => (a[field] < b[field] ? 1 : a[field] > b[field] ? -1 : 0)
  const open = []
  const mastered = []
  for (const [key, entry] of questions) {
    const { state, due, ...item } = present(key, entry)
    if (entry.mastered) mastered.push({ ...item, masteredAt: entry.mastered.attempted_at })
    else open.push({ ...item, state, due })
  }
  return { open: open.sort(latestFirst('attemptedAt')), mastered: mastered.sort(latestFirst('masteredAt')) }
}
