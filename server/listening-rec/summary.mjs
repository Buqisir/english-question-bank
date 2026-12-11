// 听力给个人空间的小摘要（个人空间方案第一期，「和三条在做线程对齐」一节）：只数数，不读卷子内容，
// 不调 /api/listening-mistakes 这类重接口。口径和「我的错题」一致（听力相似推荐线程 2026-12-10 核过）：
// - 错题 = currentMistakesFromLog（作答底座 A 上线后和派生表 question_state 算出的「我的错题」逐题一致，这里读日志是因为个人空间只拿只读库、不触发重算）：每道题只看最近一次作答，最近一次还错才算；
// - 没听写 = 其中 dictation 为 null（听写要和那次作答同一版本、并在它之后做，已在 currentMistakes 里算好）；
// - 弱点 = 当前还错着的题里同一类坑 ≥ 2 道（不算 'other'），取题数最多的坑，一样多取最近错的；
//   种子是这个坑里最近一次作答的那道题（听力线程已定：同一个弱点错两次才温和提示一次，Owner 2026-12-08）。
import { TRAP_TYPES } from '../../shared/listening-rec/taxonomy.mjs'
import { currentMistakesFromLog } from './attempts.mjs'

/** 这道错题选的错项掉进了哪类坑；标签版本和作答时的版本不一样就不算（选项字母可能变了）。 */
export function trapOf(snapshot, { paperId, questionId, choice, sourceAssetVersion }) {
  const labels = snapshot?.labels.get(paperId)
  if (!choice || !labels || labels.sourceAssetVersion !== sourceAssetVersion) return null
  const trap = labels.questions[questionId]?.traps[choice]
  return trap && Object.hasOwn(TRAP_TYPES, trap) ? trap : null
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}

const WEAKNESS_MIN = 2

function topTrapOf(snapshot, mistakes) {
  if (!snapshot) return null
  const traps = new Map()
  // mistakes 已按最近作答在前排好，第一次碰到的就是这个坑最近错的那道。
  for (const item of mistakes) {
    const trap = trapOf(snapshot, item)
    if (!trap || trap === 'other') continue
    const entry = traps.get(trap)
    if (entry) entry.count += 1
    else traps.set(trap, { id: trap, count: 1, seed: { paperId: item.paperId, questionId: item.questionId }, at: item.attemptedAt })
  }
  let best = null
  for (const entry of traps.values()) {
    if (entry.count < WEAKNESS_MIN) continue
    if (!best || entry.count > best.count || (entry.count === best.count && entry.at > best.at)) best = entry
  }
  return best ? { id: best.id, label: TRAP_TYPES[best.id], count: best.count, seed: best.seed } : null
}

/**
 * @param db         用户库（只读即可）
 * @param learnerId  算谁的摘要；个人空间现在只传自己的 userId
 * @param snapshot   listeningRecLabelStore.getSnapshot()，没开标签存储时是 null
 * @returns 听力从没用过（表都不在）时返回 null；否则只含数和最近两条题本的名字
 */
export function listeningSummary(db, learnerId, snapshot) {
  const hasAttempts = hasTable(db, 'listening_attempts') && hasTable(db, 'listening_dictations')
  const hasNotebooks = hasTable(db, 'listening_notebooks') && hasTable(db, 'listening_notebook_items')
  if (!hasAttempts && !hasNotebooks) return null

  const mistakes = hasAttempts ? currentMistakesFromLog(db, learnerId, { limit: Infinity }) : []
  const summary = {
    mistakes: mistakes.length,
    undictated: mistakes.filter(item => item.dictation === null).length,
    lastMistakeAt: mistakes[0]?.attemptedAt ?? null,
    topTrap: topTrapOf(snapshot, mistakes),
    notebooks: { count: 0, lastUpdatedAt: null, recent: [] },
    resume: null,
  }
  if (!hasNotebooks) return summary

  const recent = db.prepare(`
    SELECT n.id, n.name, n.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM listening_notebook_items i WHERE i.notebook_id = n.id AND i.removed_at IS NULL) AS itemCount
    FROM listening_notebooks n WHERE n.user_id = ?
    ORDER BY n.updated_at DESC, n.id LIMIT 2
  `).all(learnerId)
  summary.notebooks = {
    count: db.prepare('SELECT COUNT(*) AS count FROM listening_notebooks WHERE user_id = ?').get(learnerId).count,
    lastUpdatedAt: recent[0]?.updatedAt ?? null,
    recent: recent.map(({ id, name, itemCount }) => ({ id, name, itemCount })),
  }
  // 接着做：最近动过、还有没做过的题的那本题本。
  const attempted = hasAttempts
    ? `AND NOT EXISTS (SELECT 1 FROM listening_attempts a
        WHERE a.user_id = n.user_id AND a.paper_id = i.paper_id AND a.question_id = i.question_id)`
    : ''
  const resume = db.prepare(`
    SELECT n.id, n.name, n.updated_at AS updatedAt, COUNT(i.id) AS remaining
    FROM listening_notebooks n
    JOIN listening_notebook_items i ON i.notebook_id = n.id AND i.removed_at IS NULL
    WHERE n.user_id = ? ${attempted}
    GROUP BY n.id ORDER BY n.updated_at DESC, n.id LIMIT 1
  `).get(learnerId)
  summary.resume = resume ? { id: resume.id, name: resume.name, remaining: resume.remaining, updatedAt: resume.updatedAt } : null
  return summary
}
