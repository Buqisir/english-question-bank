// 「我的进展」听力部分（个人空间方案二期 N4，Owner 2026-12-10 定新建技能条）：按设问类型数「做对 / 做过」。
// 只数数：读 listening_attempts 和离线标签快照，不读卷子内容，结果几百字节，个人空间汇总接口原样转发。
// 口径：
// - 每道题只看最近一次在网站上核对的作答（和「我的错题」一样，重做对了就算对）。
// - 考完自己记的错题（source = 'marked'）不算：那里只记错的，算进来会把正确率压低。
// - 没有设问类型标签、或标签版本和作答时的版本对不上的题不算（这道题属于哪类说不准）。
// - learnerId 是参数（方案「五条边界」第一条）：现在只用来算自己，以后老师经授权看班里学生也走这一个函数。
import { STEM_TYPES } from '../../shared/listening-rec/taxonomy.mjs'

/**
 * @param {import('node:sqlite').DatabaseSync} db 用户库（只读即可）
 * @param {string} learnerId
 * @param {{ labels: Map<string, { sourceAssetVersion: number, questions: Record<string, { stemType: string }> }> } | null | undefined} snapshot
 * @returns {{ attempted: number, correct: number, stemTypes: { id: string, label: string, attempted: number, correct: number }[] }}
 */
export function listeningProgress(db, learnerId, snapshot) {
  // 没有标签快照就分不出类，不必查库。
  if (!snapshot?.labels?.size) return { attempted: 0, correct: 0, stemTypes: [] }
  const rows = db.prepare(`
    WITH latest AS (
      SELECT paper_id, question_id, source_asset_version, correct,
        ROW_NUMBER() OVER (PARTITION BY paper_id, question_id ORDER BY attempted_at DESC, rowid DESC) AS turn
      FROM listening_attempts
      WHERE user_id = ? AND source = 'practice' AND correct IS NOT NULL
    )
    SELECT paper_id, question_id, source_asset_version, correct FROM latest WHERE turn = 1
  `).all(learnerId)
  const counts = new Map()
  for (const row of rows) {
    const labels = snapshot?.labels?.get(row.paper_id)
    if (!labels || labels.sourceAssetVersion !== row.source_asset_version) continue
    const stemType = labels.questions[row.question_id]?.stemType
    if (!Object.hasOwn(STEM_TYPES, stemType)) continue
    const count = counts.get(stemType) ?? { attempted: 0, correct: 0 }
    count.attempted += 1
    count.correct += row.correct ? 1 : 0
    counts.set(stemType, count)
  }
  // 按分类表的顺序给（主旨在前、细节在后），不按正确率排：每次打开同一类在同一个位置，才看得出自己的变化。
  const stemTypes = Object.entries(STEM_TYPES)
    .filter(([id]) => counts.has(id))
    .map(([id, label]) => ({ id, label, ...counts.get(id) }))
  return {
    attempted: stemTypes.reduce((sum, item) => sum + item.attempted, 0),
    correct: stemTypes.reduce((sum, item) => sum + item.correct, 0),
    stemTypes,
  }
}
