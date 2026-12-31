// 听力作答底座（规划 A）：只读派生状态表的函数。页面和推荐只读这里，不扫日志。
// 表结构和写入在 attempts.mjs；接口约定 /mnt/project-files/listening-foundation/contract.md。
import { createHash } from 'node:crypto'
import { LISTENING, SELF, refreshUserStateIfStale, stateIsCurrent } from './attempts.mjs'

const labelsVersions = new WeakMap()

/** 标签快照的版本：哪几卷、哪个发布版本、哪版标签。变了就要对读到的人重算派生状态。 */
export function labelsVersionOf(snapshot) {
  if (!snapshot?.labels) return null
  if (!labelsVersions.has(snapshot)) {
    const parts = [...snapshot.labels.entries()].map(([paperId, labels]) => `${paperId}:${labels.sourceAssetVersion}:${labels.labelVersion ?? ''}`).sort()
    labelsVersions.set(snapshot, createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16))
  }
  return labelsVersions.get(snapshot)
}

/**
 * 题目 → 设问类型和陷阱（attempts.mjs 的 labelOf 约定）。
 * 有内容指纹时按指纹查标签快照的 byFingerprint：所选项的陷阱按选项文字指纹找，卷子重发、选项换序都不影响；
 * 指纹对不上（题面改了）就不算。没存指纹的旧行（底座上线前）退回按卷子发布版本 + 选项字母。
 */
export function labelLookup(snapshot) {
  return ({ paperId, questionId, sourceAssetVersion, contentFp, choice, choiceFp }) => {
    if (contentFp) {
      const label = snapshot?.byFingerprint?.get(contentFp)
      if (!label) return null
      const traps = label.traps instanceof Map ? label.traps : new Map(Object.entries(label.traps ?? {}))
      return { stemType: label.stemType ?? null, traps: [...traps.values()], chosenTrap: (choiceFp && traps.get(choiceFp)) || null }
    }
    const labels = snapshot?.labels?.get(paperId)
    if (!labels || labels.sourceAssetVersion !== sourceAssetVersion) return null
    const question = labels.questions?.[questionId]
    if (!question) return null
    const traps = question.traps ?? {}
    return { stemType: question.stemType ?? null, traps: Object.values(traps), chosenTrap: (choice && traps[choice]) || null }
  }
}

/**
 * 读请求里最多替一个人重算这么多行日志（实测 1 万行整人重算约 170 ms，内存库）。超过的先照旧读，
 * 下次这个人写入时（写入发现状态过期会整人重算）再算，不让一次读页面卡住整个服务。
 */
export const READ_REBUILD_MAX_ROWS = 5000

/** 路由用：读之前保证这个人的状态是按现在的规则和标签算的。openWritable 只在要重算时才打开可写库。 */
export function ensureFreshState(db, userId, snapshot, openWritable, { maxRows = READ_REBUILD_MAX_ROWS } = {}) {
  const labelsVersion = labelsVersionOf(snapshot)
  if (stateIsCurrent(db, userId, labelsVersion)) return false
  const rows = db.prepare(`SELECT (SELECT COUNT(*) FROM listening_attempts WHERE user_id = ?)
    + (SELECT COUNT(*) FROM listening_dictations WHERE user_id = ?) AS n`).get(userId, userId).n
  // 从没算过的人（没有 meta 行）不设上限，否则在他下次写入前错题和进度会是空的。
  const computed = db.prepare('SELECT 1 FROM practice_state_meta WHERE user_id = ? LIMIT 1').get(userId)
  if (computed && rows > maxRows) return false
  const writable = openWritable()
  try {
    // 读请求里也会写：别人（重建脚本、另一个写请求）拿着写锁时等一会儿，不直接 500（审查 Nit 5）。
    writable.exec('PRAGMA busy_timeout = 5000')
    return refreshUserStateIfStale(writable, userId, { labelOf: labelLookup(snapshot), labelsVersion }) }
  finally { writable.close?.() }
}

/**
 * 「我的错题」：每道题最近一次作答还是错的。返回形状和旧的 currentMistakes 一样，多了 stemType、trap、contentFp。
 * segmentChoices 是同一段材料、同一版本下每道题最近一次的选择，打开时直接回到解析对照。
 */
export function currentMistakes(db, userId, { limit = 300, family = LISTENING } = {}) {
  const rows = db.prepare(`SELECT * FROM question_state WHERE user_id = ? AND learner = ? AND family = ? AND attempts > 0
    ORDER BY last_at DESC`).all(userId, SELF, family)
  const choices = new Map()
  for (const row of rows) {
    const key = `${row.paper_id}|${row.unit_id}|${row.source_asset_version}`
    if (!choices.has(key)) choices.set(key, {})
    choices.get(key)[row.question_id] = row.last_choice
  }
  const missed = db.prepare('SELECT missed_json FROM listening_dictations WHERE id = ?')
  const dictationOf = row => {
    // 听写要是这道题最近一次作答之后、同一版本做的，才算这次错的错因。
    if (!row.last_dictation_id || row.last_dictation_version !== row.source_asset_version || row.last_dictation_at < row.last_at) return null
    return { cause: row.last_cause, missed: JSON.parse(missed.get(row.last_dictation_id)?.missed_json ?? '[]'), dictatedAt: row.last_dictation_at }
  }
  return rows.filter(row => row.last_correct === 0).slice(0, limit).map(row => ({
    paperId: row.paper_id, groupId: row.group_id, questionId: row.question_id, segmentId: row.unit_id,
    sourceAssetVersion: row.source_asset_version, choice: row.last_choice, attemptedAt: row.last_at, marked: row.last_source === 'marked',
    segmentChoices: choices.get(`${row.paper_id}|${row.unit_id}|${row.source_asset_version}`),
    dictation: dictationOf(row),
    stemType: row.stem_type, trap: row.last_trap, contentFp: row.content_fp,
  }))
}

const unitView = row => ({
  sessions: row.sessions, attempts: row.attempts, lastAt: row.last_at, lastTotal: row.last_total, lastWrongs: row.last_wrongs,
  dictations: row.dictations, lastDictationAt: row.last_dictation_at, listens: row.listens,
})

/** 一批材料的进度：键 `${paperId}|${unitId}`；没练过的不在结果里。 */
export function unitStates(db, userId, units, { family = LISTENING } = {}) {
  const read = db.prepare('SELECT * FROM unit_state WHERE user_id = ? AND learner = ? AND family = ? AND paper_id = ? AND unit_id = ?')
  const result = new Map()
  for (const { paperId, unitId } of units) {
    const row = read.get(userId, SELF, family, paperId, unitId)
    if (row) result.set(`${paperId}|${unitId}`, unitView(row))
  }
  return result
}

const unitIndexes = new WeakMap()

/** 题 → 它在当前发布版里属于哪一段，查标签快照，不打开卷子。 */
function segmentLookup(snapshot) {
  if (!snapshot?.materials) return () => null
  if (!unitIndexes.has(snapshot)) {
    unitIndexes.set(snapshot, new Map(snapshot.materials.flatMap(material => material.questionIds.map(id => [`${material.paperId}|${id}`, material.segmentId]))))
  }
  return (paperId, questionId) => unitIndexes.get(snapshot).get(`${paperId}|${questionId}`) ?? null
}

/**
 * 题本里每道题属于哪一段、那一段练到哪。题本列表的进度格和题本页的「上次错 N 题」都从这里来，两处才不会各说各的。
 * 段依次取：作答时的段（unit_state 就是按它记的）→ 收题时记下的段 → 标签快照里的段 → 都没有就这道题自己算一段。
 * @returns {{ items: { id, notebookId, unit: string }[], units: Map<string, object> }} items 按题本里的顺序
 */
export function notebookUnits(db, userId, snapshot, { notebookId = null } = {}) {
  const segmentOf = segmentLookup(snapshot)
  const rows = db.prepare(`SELECT i.id, i.notebook_id, i.paper_id, i.question_id, json_extract(i.snapshot_json, '$.segmentId') AS saved, q.unit_id
    FROM listening_notebooks n JOIN listening_notebook_items i ON i.notebook_id = n.id AND i.removed_at IS NULL
    LEFT JOIN question_state q ON q.user_id = n.user_id AND q.learner = ? AND q.family = ? AND q.paper_id = i.paper_id AND q.question_id = i.question_id
    WHERE n.user_id = ? AND (? IS NULL OR n.id = ?) ORDER BY i.notebook_id, i.position`).all(SELF, LISTENING, userId, notebookId, notebookId)
  const wanted = new Map()
  const items = rows.map(row => {
    const unitId = row.unit_id ?? row.saved ?? segmentOf(row.paper_id, row.question_id)
    const unit = unitId ? `${row.paper_id}|${unitId}` : `item|${row.id}`
    if (unitId) wanted.set(unit, { paperId: row.paper_id, unitId })
    return { id: row.id, notebookId: row.notebook_id, unit }
  })
  return { items, units: unitStates(db, userId, [...wanted.values()]) }
}

/** 题本列表上每本的进度格：Map notebookId → { units, practised, wrong, marks }，marks 一段一格，按题本里的顺序。 */
export function notebookProgress(db, userId, snapshot) {
  const { items, units } = notebookUnits(db, userId, snapshot)
  const books = new Map()
  for (const { notebookId, unit } of items) {
    if (!books.has(notebookId)) books.set(notebookId, new Set())
    books.get(notebookId).add(unit)
  }
  return new Map([...books].map(([notebookId, keys]) => {
    const marks = [...keys].map(key => { const last = units.get(key); return !last?.sessions ? 'new' : last.lastWrongs ? 'wrong' : 'right' })
    return [notebookId, { units: marks.length, practised: marks.filter(mark => mark !== 'new').length,
      wrong: marks.filter(mark => mark === 'wrong').length, marks }]
  }))
}

/** 练过（核对过题）的材料，最近的在前。今日听力挑「重听」、伴听连播列表用。 */
export function practicedUnits(db, userId, { limit = 200, family = LISTENING } = {}) {
  return db.prepare(`SELECT * FROM unit_state WHERE user_id = ? AND learner = ? AND family = ? AND sessions > 0
    ORDER BY last_at DESC LIMIT ?`).all(userId, SELF, family, limit)
    .map(row => ({ paperId: row.paper_id, unitId: row.unit_id, ...unitView(row) }))
}

/** 技能格：{ stem, trap, cause: [{ key, seen, wrong, score }] }，每组按分数从低到高。 */
export function skillStates(db, userId) {
  const result = { stem: [], trap: [], cause: [] }
  for (const row of db.prepare(`SELECT dimension, key, seen, wrong, score FROM listening_skill_state WHERE user_id = ? AND learner = ?
    ORDER BY score, seen DESC, key`).all(userId, SELF)) {
    result[row.dimension]?.push({ key: row.key, seen: row.seen, wrong: row.wrong, score: row.score })
  }
  return result
}

/**
 * 推荐的「最弱格加分」：某一维（stem 或 trap）里作答够 minSeen 次的格，弱度 = 1 − 分数。
 * 返回 Map key → 弱度（0–1），交给 rank.mjs 的 weakness 选项。
 */
export function weaknessOf(db, userId, dimension = 'stem', { minSeen = 3 } = {}) {
  return new Map(db.prepare(`SELECT key, score FROM listening_skill_state WHERE user_id = ? AND learner = ? AND dimension = ? AND seen >= ?`)
    .all(userId, SELF, dimension, minSeen).map(row => [row.key, 1 - row.score]))
}

/** 最弱的设问类型（作答够 minSeen 次的里分数最低的），没有就 null。今日听力挑「最弱项新材料」用。 */
export function weakestStem(db, userId, { minSeen = 3 } = {}) {
  return db.prepare(`SELECT key FROM listening_skill_state WHERE user_id = ? AND learner = ? AND dimension = 'stem' AND seen >= ?
    ORDER BY score, seen DESC, key LIMIT 1`).get(userId, SELF, minSeen)?.key ?? null
}

/** 个人空间 overview 用的只数数摘要：几百字节，不读卷子。 */
export function listeningOverviewCounts(db, userId, { now = new Date() } = {}) {
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const units = db.prepare(`SELECT COUNT(*) AS n, MAX(last_at) AS last FROM unit_state WHERE user_id = ? AND learner = ? AND family = ? AND sessions > 0`)
    .get(userId, SELF, LISTENING)
  const latest = db.prepare(`SELECT paper_id, unit_id FROM unit_state WHERE user_id = ? AND learner = ? AND family = ? AND sessions > 0
    ORDER BY last_at DESC LIMIT 1`).get(userId, SELF, LISTENING)
  return {
    practicedUnits: units.n,
    openMistakes: db.prepare(`SELECT COUNT(*) AS n FROM question_state WHERE user_id = ? AND learner = ? AND family = ? AND last_correct = 0`)
      .get(userId, SELF, LISTENING).n,
    sessions7d: db.prepare(`SELECT COUNT(*) AS n FROM practice_sessions WHERE user_id = ? AND learner = ? AND family = ? AND started_at >= ?
      AND entry <> 'replay'`).get(userId, SELF, LISTENING, weekAgo).n,
    lastAt: units.last ?? null,
    lastUnit: latest ? { paperId: latest.paper_id, unitId: latest.unit_id } : null,
  }
}

/** 做过的材料（自记错题的段也算做过），键同 rank.mjs 的 materialKey。 */
export function attemptedMaterials(db, userId, { family = LISTENING } = {}) {
  return new Set(db.prepare(`SELECT DISTINCT paper_id, unit_id FROM question_state
    WHERE user_id = ? AND learner = ? AND family = ? AND attempts > 0 AND unit_id IS NOT NULL`)
    .all(userId, SELF, family).map(row => `${row.paper_id}|${row.unit_id}`))
}
