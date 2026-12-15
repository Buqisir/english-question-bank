// 社区共建 C2「卷子和题组的两维评价」（T2，ADR-0029「两维评价」一节）。
//
// 用过才能评（hasUsedPaper / hasUsedGroup，读本人的 community_usage 行）；每人每卷、每人每题组一票，可改，只算最后一次。
// 质量三档、难度五档（以近三年全国卷为参照），可选预设原因标签，没有自由文字。
//
// 跨用户读只出汇总，不出 user_id 和单行：
// - 不到 RATING_DISPLAY_MIN（5）人：只出人数（「已有 N 人评，满 5 人显示」），不出任何分数和分布；
// - 满 5 人：显示值用贝叶斯平均（掺 RATING_PRIOR_WEIGHT 张「假票」），排序用 80% 置信下界；
// - 分布（三档、五档、原因）只给自己评过的人看（评完才看得到大家怎么看，减少跟风）。
// 只数人类成员，口径和「N 人用过」相同（countedUsersJoin）。
//
// 依据（规划文档 C2 一节，调研已核对）：BGG 贝叶斯假票、Evan Miller「How Not To Sort By Average Rating」、
// Reddit _sorts.pyx 的 80% Wilson 下界、Lichess 做过才能投、Steam 买过才能评、Ravelry 难度票不足 5 等于没有。
import { countedUsersJoin, hasTable, isCommunityGroupId, isCommunityPaperId } from './usageStore.mjs'

export { ensureCommunityRatingsShape } from '../user-data/communityRatingsSchema.mjs'

export const RATING_DISPLAY_MIN = 5
/** 掺入的「假票」张数 C。 */
export const RATING_PRIOR_WEIGHT = 5
/** 全站有这么多张票以后，先验才改用全站均值；之前用下面两个固定值。 */
export const RATING_GLOBAL_MIN_VOTES = 200
export const RATING_PRIOR_QUALITY = 0.6
export const RATING_PRIOR_DIFFICULTY = 0
/** 80% 置信（单侧）的 z 值，和 Reddit 排序相同。 */
export const RATING_LOWER_BOUND_Z = 1.28
/** 每个账号 24 小时内最多提交（新评 + 改评）这么多次。 */
export const RATING_DAILY_LIMIT = 30
/** 算法版本：门槛、先验、下界、难度分档口径变了就加一（原始票都在，可以按新版本重算）。 */
export const RATING_ALGORITHM_VERSION = 1

export const RATING_KINDS = Object.freeze(['paper', 'group'])
/** 质量 0/1/2。 */
export const RATING_QUALITY_KEYS = Object.freeze(['notRecommended', 'usable', 'worth'])
/** 难度 -2..2 → 下标 0..4。 */
export const RATING_DIFFICULTY_KEYS = Object.freeze(['muchEasier', 'easier', 'same', 'harder', 'muchHarder'])
/** 预设原因（可选，多选）。录音不清只对听力出，页面管；服务器都收。 */
export const RATING_REASONS = Object.freeze([
  'like_gaokao', 'thinking', 'fresh_topic', 'off_syllabus', 'disputed_answer', 'unclear_audio', 'layout_error',
])

// 汇总接口进程内缓存几分钟；有人评了或改了，就换一代缓存键，下一次汇总重新算（评完回到页面能看到新的人数）。
let summaryEpoch = 0
export function communitySummaryEpoch() {
  return summaryEpoch
}

export function ratingError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

function isTargetId(kind, id) {
  return kind === 'paper' ? isCommunityPaperId(id) : isCommunityGroupId(id)
}

/** 页面送来的一票 → 规整后的值；不对就抛 400。题组评价要带上从哪份卷进来的（paperId）。 */
export function normalizeRatingInput(input) {
  const kind = input?.kind
  if (!RATING_KINDS.includes(kind)) throw ratingError(400, 'COMMUNITY_RATING_INVALID', '评价对象不对。')
  const id = input?.id
  if (!isTargetId(kind, id)) throw ratingError(400, 'COMMUNITY_RATING_INVALID', '卷或题组编号格式不对。')
  const paperId = kind === 'paper' ? id : input?.paperId
  if (!isCommunityPaperId(paperId)) throw ratingError(400, 'COMMUNITY_RATING_INVALID', '卷子编号格式不对。')
  const quality = input?.quality
  if (!Number.isInteger(quality) || quality < 0 || quality > 2) throw ratingError(400, 'COMMUNITY_RATING_INVALID', '请选质量。')
  const difficulty = input?.difficulty
  if (!Number.isInteger(difficulty) || difficulty < -2 || difficulty > 2) throw ratingError(400, 'COMMUNITY_RATING_INVALID', '请选难度。')
  const raw = input?.reasons ?? []
  if (!Array.isArray(raw) || raw.length > RATING_REASONS.length || !raw.every(reason => RATING_REASONS.includes(reason))) {
    throw ratingError(400, 'COMMUNITY_RATING_INVALID', '原因选项不对。')
  }
  // 按固定顺序存，去重。
  const reasons = RATING_REASONS.filter(reason => raw.includes(reason))
  return { kind, id, paperId, quality, difficulty, reasons }
}

function parseReasons(text) {
  try {
    const value = JSON.parse(text)
    return Array.isArray(value) ? value.filter(reason => RATING_REASONS.includes(reason)) : []
  } catch {
    return []
  }
}

/** 本人对这个对象的一票；没评过返回 null。只读本人的行。 */
export function readMyRating(db, userId, kind, id) {
  if (!userId || !hasTable(db, 'community_ratings')) return null
  const row = db.prepare(`SELECT quality, difficulty, reasons_json, created_at, updated_at FROM community_ratings
    WHERE user_id = ? AND target_kind = ? AND target_id = ?`).get(userId, kind, id)
  if (!row) return null
  return {
    quality: Number(row.quality),
    difficulty: Number(row.difficulty),
    reasons: parseReasons(row.reasons_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/**
 * 评或改评。资格（用过）由调用方先查。和上一票完全一样时什么都不写（不占限额）。
 * 返回 { created, changed }：created = 第一次评这个对象。
 */
export function submitRating(db, userId, rating, { now = new Date() } = {}) {
  if (typeof userId !== 'string' || !userId) throw new Error('submitRating: userId is required')
  const at = now.toISOString()
  const reasonsJson = JSON.stringify(rating.reasons)
  db.exec('BEGIN IMMEDIATE')
  try {
    const before = db.prepare(`SELECT quality, difficulty, reasons_json FROM community_ratings
      WHERE user_id = ? AND target_kind = ? AND target_id = ?`).get(userId, rating.kind, rating.id)
    if (before && Number(before.quality) === rating.quality && Number(before.difficulty) === rating.difficulty
      && before.reasons_json === reasonsJson) {
      db.exec('COMMIT')
      return { created: false, changed: false }
    }
    const since = new Date(now.getTime() - 86_400_000).toISOString()
    const recent = Number(db.prepare('SELECT COUNT(*) AS n FROM community_rating_events WHERE user_id = ? AND at > ?').get(userId, since).n)
    if (recent >= RATING_DAILY_LIMIT) {
      throw ratingError(429, 'COMMUNITY_RATING_DAILY_LIMIT', `今天评得太多了（每天最多 ${RATING_DAILY_LIMIT} 次），明天再来吧。`)
    }
    db.prepare(`
      INSERT INTO community_ratings (user_id, target_kind, target_id, paper_id, quality, difficulty, reasons_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, target_kind, target_id) DO UPDATE SET
        paper_id = excluded.paper_id, quality = excluded.quality, difficulty = excluded.difficulty,
        reasons_json = excluded.reasons_json, updated_at = excluded.updated_at
    `).run(userId, rating.kind, rating.id, rating.paperId, rating.quality, rating.difficulty, reasonsJson, at, at)
    db.prepare(`INSERT INTO community_rating_events (user_id, target_kind, target_id, paper_id, quality, difficulty, reasons_json, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(userId, rating.kind, rating.id, rating.paperId, rating.quality, rating.difficulty, reasonsJson, at)
    db.exec('COMMIT')
    summaryEpoch += 1
    return { created: !before, changed: true }
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
}

function emptyStats() {
  return { n: 0, quality: [0, 0, 0], difficulty: [0, 0, 0, 0, 0], reasons: Object.fromEntries(RATING_REASONS.map(key => [key, 0])) }
}

// 一批对象的原始计数（只数算人的账号）。内部用，不出接口。
function rawStats(db, kind, ids) {
  const result = new Map()
  const unique = [...new Set(ids.filter(id => isTargetId(kind, id)))]
  if (!unique.length || !hasTable(db, 'community_ratings')) return result
  const { join, where } = countedUsersJoin(db, 'rating')
  for (let start = 0; start < unique.length; start += 400) {
    const batch = unique.slice(start, start + 400)
    const rows = db.prepare(`
      SELECT rating.target_id AS id, rating.quality, rating.difficulty, rating.reasons_json
      FROM community_ratings rating
      ${join}
      WHERE rating.target_kind = ? AND rating.target_id IN (${batch.map(() => '?').join(', ')}) ${where}
    `).all(kind, ...batch)
    for (const row of rows) {
      if (!result.has(row.id)) result.set(row.id, emptyStats())
      const stats = result.get(row.id)
      stats.n += 1
      stats.quality[Number(row.quality)] += 1
      stats.difficulty[Number(row.difficulty) + 2] += 1
      for (const reason of parseReasons(row.reasons_json)) stats.reasons[reason] += 1
    }
  }
  return result
}

/** 先验：全站算人的票满 RATING_GLOBAL_MIN_VOTES 张后用全站均值，之前用固定值。 */
export function ratingPriors(db) {
  if (!hasTable(db, 'community_ratings')) return { quality: RATING_PRIOR_QUALITY, difficulty: RATING_PRIOR_DIFFICULTY, votes: 0 }
  const { join, where } = countedUsersJoin(db, 'rating')
  const row = db.prepare(`SELECT COUNT(*) AS n, AVG(rating.quality) AS q, AVG(rating.difficulty) AS d
    FROM community_ratings rating ${join} WHERE 1 = 1 ${where}`).get()
  const votes = Number(row?.n ?? 0)
  if (votes < RATING_GLOBAL_MIN_VOTES) return { quality: RATING_PRIOR_QUALITY, difficulty: RATING_PRIOR_DIFFICULTY, votes }
  return { quality: Number(row.q) / 2, difficulty: Number(row.d), votes }
}

const round3 = value => Math.round(value * 1000) / 1000

/**
 * 满门槛的一个对象 → 公开的汇总（列表行那一段字要的）。不满门槛返回 null。
 * - qualityScore：质量 0 / 0.5 / 1 的贝叶斯平均；lowerBound = 它减 1.28 倍标准误（排序、月度精选用）。
 * - worthShare：选「值得做」的人占几成（整数百分比），列表直接显示这个，不显示小数分。
 * - difficulty：贝叶斯平均四舍五入到 -2..2；两端（略易及以下、略难及以上）各有至少四分之一的票时为 'split'（看法不一）。
 */
export function shapeRatingSummary(stats, priors) {
  if (!stats || stats.n < RATING_DISPLAY_MIN) return null
  const n = stats.n
  const C = RATING_PRIOR_WEIGHT
  const qualitySum = stats.quality[1] * 0.5 + stats.quality[2]
  const qualityScore = (C * priors.quality + qualitySum) / (C + n)
  const lowerBound = qualityScore - RATING_LOWER_BOUND_Z * Math.sqrt(qualityScore * (1 - qualityScore) / (C + n))
  const difficultySum = stats.difficulty.reduce((sum, count, index) => sum + count * (index - 2), 0)
  const difficultyScore = (C * priors.difficulty + difficultySum) / (C + n)
  const easy = stats.difficulty[0] + stats.difficulty[1]
  const hard = stats.difficulty[3] + stats.difficulty[4]
  const split = easy * 4 >= n && hard * 4 >= n
  return {
    ratedBy: n,
    worthShare: Math.round((stats.quality[2] / n) * 100),
    // 四舍五入按绝对值（-1.5 → -2，和 1.5 → 2 对称；Math.round 对负数偏向 0）。
    difficulty: split ? 'split' : Math.max(-2, Math.min(2, Math.sign(difficultyScore) * Math.round(Math.abs(difficultyScore)))),
    qualityScore: round3(qualityScore),
    lowerBound: round3(Math.max(0, lowerBound)),
    difficultyScore: round3(difficultyScore),
    algorithm: RATING_ALGORITHM_VERSION,
  }
}

/**
 * 对外的汇总只给列表行那三项。显示值、下界、难度均值不出接口：先验固定时，人数 + 值得做占比 + 显示值能反推出
 * 完整的三档分布（独立审查 2026-12-15），违反「评完才看得到分布」。下界只在 ratingCandidates 里内部用。
 */
export function publicRatingSummary(summary) {
  return summary ? { ratedBy: summary.ratedBy, worthShare: summary.worthShare, difficulty: summary.difficulty } : null
}

/** 满门槛的分布：给评过的本人看「大家怎么看」。 */
export function shapeRatingDistribution(stats) {
  if (!stats || stats.n < RATING_DISPLAY_MIN) return null
  return {
    quality: Object.fromEntries(RATING_QUALITY_KEYS.map((key, index) => [key, stats.quality[index]])),
    difficulty: Object.fromEntries(RATING_DIFFICULTY_KEYS.map((key, index) => [key, stats.difficulty[index]])),
    reasons: RATING_REASONS.filter(key => stats.reasons[key] > 0).map(key => ({ key, count: stats.reasons[key] }))
      .sort((a, b) => b.count - a.count),
  }
}

/** 一个对象：人数（不论门槛）、满门槛时的汇总和分布。给单个对象的接口用；分布给不给由调用方按「本人评过没有」定。 */
export function readRatingTarget(db, kind, id) {
  const stats = rawStats(db, kind, [id]).get(id) ?? emptyStats()
  const priors = stats.n >= RATING_DISPLAY_MIN ? ratingPriors(db) : null
  return {
    ratedBy: stats.n,
    summary: priors ? publicRatingSummary(shapeRatingSummary(stats, priors)) : null,
    distribution: shapeRatingDistribution(stats),
  }
}

/** 跨用户只读汇总（ADR-0029 第 2 条）：一批卷和题组 → 只含满门槛的对象，没有任何个人记录。 */
export function readRatingSummary(db, { paperIds = [], groupIds = [] } = {}) {
  const paperStats = rawStats(db, 'paper', paperIds)
  const groupStats = rawStats(db, 'group', groupIds)
  const any = [...paperStats.values(), ...groupStats.values()].some(stats => stats.n >= RATING_DISPLAY_MIN)
  const priors = any ? ratingPriors(db) : null
  const shape = stats => Object.fromEntries([...stats].flatMap(([id, value]) => {
    const summary = priors ? publicRatingSummary(shapeRatingSummary(value, priors)) : null
    return summary ? [[id, summary]] : []
  }))
  return { threshold: RATING_DISPLAY_MIN, papers: shape(paperStats), groups: shape(groupStats) }
}

/** 题组评价是从哪些卷进来的（汇总接口据此做可见性：卷都读不到，题组也不出数）。 */
export function ratingPaperIdsForGroups(db, groupIds) {
  const result = new Map()
  const ids = [...new Set(groupIds.filter(isCommunityGroupId))]
  if (!ids.length || !hasTable(db, 'community_ratings')) return result
  for (let start = 0; start < ids.length; start += 400) {
    const batch = ids.slice(start, start + 400)
    const rows = db.prepare(`SELECT DISTINCT target_id, paper_id FROM community_ratings
      WHERE target_kind = 'group' AND target_id IN (${batch.map(() => '?').join(', ')})`).all(...batch)
    for (const row of rows) {
      if (!result.has(row.target_id)) result.set(row.target_id, [])
      result.get(row.target_id).push(row.paper_id)
    }
  }
  return result
}

/**
 * 月度（初期按季度）精选的候选单（规划 C2「题组也能评」；只读，官方定稿）：
 * 时间窗 [since, until) 里新评（created_at）的算人票满 RATING_DISPLAY_MIN 张的题组，按质量下界排序，
 * 同分看近 90 天用过人数；exclude 里的（一年内入选过的）不要。只出汇总数。
 */
export function ratingCandidates(db, { since, until, limit = 10, exclude = [], kind = 'group', now = new Date() } = {}) {
  if (!hasTable(db, 'community_ratings')) return []
  const { join, where } = countedUsersJoin(db, 'rating')
  const rows = db.prepare(`
    SELECT rating.target_id AS id, COUNT(*) AS fresh
    FROM community_ratings rating ${join}
    WHERE rating.target_kind = ? AND rating.created_at >= ? AND rating.created_at < ? ${where}
    GROUP BY rating.target_id HAVING COUNT(*) >= ?
  `).all(kind, since, until, RATING_DISPLAY_MIN)
  const skip = new Set(exclude)
  const ids = rows.map(row => row.id).filter(id => !skip.has(id))
  if (!ids.length) return []
  const stats = rawStats(db, kind, ids)
  const priors = ratingPriors(db)
  const recent = new Map()
  if (hasTable(db, 'community_usage')) {
    const usageJoin = countedUsersJoin(db, 'usage')
    const recentSince = new Date(now.getTime() - 90 * 86_400_000).toISOString()
    const column = kind === 'paper' ? 'paper_id' : 'group_id'
    for (const id of ids) {
      const row = db.prepare(`SELECT COUNT(DISTINCT usage.user_id) AS n FROM community_usage usage ${usageJoin.join}
        WHERE usage.${column} = ? AND usage.last_at >= ? ${usageJoin.where}`).get(id, recentSince)
      recent.set(id, Number(row?.n ?? 0))
    }
  }
  const fresh = new Map(rows.map(row => [row.id, Number(row.fresh)]))
  return ids
    .map(id => ({ id, newRatings: fresh.get(id), usedByRecent: recent.get(id) ?? 0, ...shapeRatingSummary(stats.get(id), priors) }))
    .sort((a, b) => b.lowerBound - a.lowerBound || b.usedByRecent - a.usedByRecent || a.id.localeCompare(b.id))
    .slice(0, limit)
}
