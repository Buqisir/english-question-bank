// 「我的进展」听力部分（个人空间方案二期 N4，Owner 2026-12-10 定新建技能条）：按设问类型数「做对 / 做过」。
// 只数数：读 listening_attempts 和离线标签快照，不读卷子内容，结果几百字节，个人空间汇总接口原样转发。
// 口径：
// - 每道题只看最近一次在网站上核对的作答（和「我的错题」一样，重做对了就算对）。
// - 考完自己记的错题（source = 'marked'）不算：那里只记错的，算进来会把正确率压低。
// - 没有设问类型标签、或标签版本和作答时的版本对不上的题不算（这道题属于哪类说不准）。
// - learnerId 是参数（方案「五条边界」第一条）：现在只用来算自己，以后老师经授权看班里学生也走这一个函数。
// 底座 A（2026-12-10）起读派生状态 question_state：practice_correct / practice_stem_type 是最近一次网站核对那次的结果和设问类型（按那次的版本对标签）
// （标签对不上时为空）。签名和返回形状不变；snapshot 只用来保证状态是按现在的标签算的（路由里先 ensureFreshState）。
import { STEM_TYPES } from '../../shared/listening-rec/taxonomy.mjs'
import { LISTENING, SELF } from './attempts.mjs'

/**
 * @param {import('node:sqlite').DatabaseSync} db 用户库（只读即可；调用前已按 snapshot 刷新过状态）
 * @param {string} learnerId
 * @param {unknown} [_snapshot] 旧签名保留
 * @returns {{ attempted: number, correct: number, stemTypes: { id: string, label: string, attempted: number, correct: number }[] }}
 */
export function listeningProgress(db, learnerId, _snapshot) {
  const rows = db.prepare(`SELECT practice_stem_type AS stem_type, COUNT(*) AS attempted, SUM(practice_correct) AS correct FROM question_state
    WHERE user_id = ? AND learner = ? AND family = ? AND practice_correct IS NOT NULL AND practice_stem_type IS NOT NULL
    GROUP BY practice_stem_type`).all(learnerId, SELF, LISTENING)
  const counts = new Map(rows.map(row => [row.stem_type, { attempted: row.attempted, correct: row.correct ?? 0 }]))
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
