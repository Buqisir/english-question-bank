// 小海湾纪念物（人文关怀 K1，2026-12-10）：用户库一张表 keepsakes，服务端发放，个人空间读。
//
// 规划：Fable 线程「规划全站人文关怀点」，方案 https://claude.ai/artifact/Q1KurPMiXZt3712ZYr1v6o 。
// 八条底线落到数据上：
// - 记事不记分：每行是一件有日期、有来历的事；接口不给总数、等级、进度，也不给「还差什么」。
// - 不预告不可刷：同一人同一来源键只发一次（UNIQUE(user_id, source_key)），有的种类一天最多一件。
// - 只增不减：没有删除和过期；花的样子不存，由种下那天和今天算（shared/keepsakes）。
// - 不比较：只按用户编号存，不带班级字段；没有任何查看别人纪念物的途径，老师和管理台也没有。
// - 发放只在服务端：各功能在自己的事成功之后调 grantKeepsakeSafely()，页面不能申报自己得到了什么。
// - 「一天」按用户本地日：页面在请求头带 IANA 时区，发放时算出 local_day 存下（另存 UTC 的 occurred_at）。
import { createHash, randomUUID } from 'node:crypto'
import {
  COVE_SCENE_MAX,
  KEEPSAKE_FALLBACK_TIME_ZONE,
  KEEPSAKE_KINDS,
  KEEPSAKE_RULE_VERSION,
  KEEPSAKE_TIME_ZONE_HEADER,
  keepsakeDay,
  normalizeTimeZone,
} from '../../shared/keepsakes/keepsakes.mjs'
import { coveField } from '../../shared/keepsakes/coveField.mjs'
import { moonflowerGrantFor, readingFindsFor, thriftGrantFor } from './luckyFinds.mjs'
export { ensureKeepsakesShape } from '../user-data/keepsakesSchema.mjs'

export const KEEPSAKES_SCHEMA = 1
/** 整页一次最多给多少件（一个人一辈子也难到这个数；到了再加翻页）。 */
export const KEEPSAKES_LIST_MAX = 1000
const DETAIL_TEXT_MAX = 120
const SOURCE_KEY = /^[a-z][a-z-]{0,23}(?::[A-Za-z0-9][A-Za-z0-9:._-]{0,399})?$/
const ID = /^[0-9a-f-]{36}$/

/** 请求头里的时区；没有或不合法时回退。 */
export function requestTimeZone(request) {
  const raw = request?.headers?.[KEEPSAKE_TIME_ZONE_HEADER]
  return normalizeTimeZone(Array.isArray(raw) ? raw[0] : raw) ?? KEEPSAKE_FALLBACK_TIME_ZONE
}

/** 给画面算位置用的种子：用户编号的哈希前 8 位，不可逆，同一个人在任何设备上都一样。 */
export function coveSeed(userId) {
  return createHash('sha256').update(`cove:${userId}`).digest('hex').slice(0, 8)
}

function cleanDetail(detail) {
  const out = {}
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return out
  for (const key of ['paperTitle', 'label', 'module', 'word']) {
    if (typeof detail[key] !== 'string') continue
    const text = [...detail[key].replace(/[\u0000-\u001F\u007F]/g, ' ').trim()].slice(0, DETAIL_TEXT_MAX).join('').trim()
    if (text) out[key] = text
  }
  return out
}

// 关联编号只是清单「回到这份卷」用的；格式不对就不存这一项，纪念物照发（不因为它丢一件）。
function optionalId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/.test(value) ? value : null
}

/**
 * 时区来自请求头，用户能改。有每日上限的种类另按真实时间再卡一道：同一种上一件发出后至少隔这么久，
 * 改时区不能在同一个真实日里多拿（eqb-reviewer 12-10 Nit 1）。
 */
export const KEEPSAKE_DAILY_MIN_GAP_HOURS = 12

/**
 * 发一件纪念物。重复的来源键不发（返回 granted: false）；dailyLimit 给了时，这个人这一种在本地这一天已有这么多件也不发，
 * 且离这一种上一件不足 KEEPSAKE_DAILY_MIN_GAP_HOURS 小时也不发。
 * 判断和插入是一条语句，不需要外层事务，也能在别的事务之后直接调。参数不对会抛错；功能代码请用 grantKeepsakeSafely。
 */
export function grantKeepsake(db, userId, input, { now = new Date(), timeZone = KEEPSAKE_FALLBACK_TIME_ZONE } = {}) {
  const { kind, sourceKey, paperId = null, groupId = null, questionId = null, detail = {}, dailyLimit = 0 } = input || {}
  if (typeof userId !== 'string' || !userId) throw new Error('keepsake: userId required')
  if (!KEEPSAKE_KINDS.includes(kind)) throw new Error(`keepsake: unknown kind ${kind}`)
  if (typeof sourceKey !== 'string' || !SOURCE_KEY.test(sourceKey)) throw new Error('keepsake: bad sourceKey')
  if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 0) throw new Error('keepsake: bad dailyLimit')
  const zone = normalizeTimeZone(timeZone) ?? KEEPSAKE_FALLBACK_TIME_ZONE
  const occurredAt = now.toISOString()
  const localDay = keepsakeDay(now, zone)
  const id = randomUUID()
  const values = [id, userId, kind, sourceKey, optionalId(paperId), optionalId(groupId), optionalId(questionId),
    JSON.stringify(cleanDetail(detail)), KEEPSAKE_RULE_VERSION, occurredAt, localDay, zone, occurredAt]
  // INSERT ... SELECT 带 WHERE 时 SQLite 才认 ON CONFLICT（解析歧义），所以没有上限时写 WHERE 1。
  const result = db.prepare(`
    INSERT INTO keepsakes (id, user_id, kind, source_key, paper_id, group_id, question_id, detail_json, rule_version,
      occurred_at, local_day, time_zone, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE ? = 0 OR (
      (SELECT COUNT(*) FROM keepsakes WHERE user_id = ? AND kind = ? AND local_day = ?) < ?
      AND NOT EXISTS (SELECT 1 FROM keepsakes WHERE user_id = ? AND kind = ? AND occurred_at > ?)
    )
    ON CONFLICT (user_id, source_key) DO NOTHING
  `).run(...values, dailyLimit, userId, kind, localDay, dailyLimit, userId, kind,
    new Date(now.getTime() - KEEPSAKE_DAILY_MIN_GAP_HOURS * 3600_000).toISOString())
  return result.changes > 0 ? { granted: true, id, kind } : { granted: false, id: null, kind }
}

/** 功能代码用这个：永远不抛错，发放失败不影响那件事本身（照社区线 recordCommunityUsageSafely 的写法）。 */
export function grantKeepsakeSafely(db, userId, input, options = {}) {
  try {
    // 隔了三周又在晚上回来（昙花）要在记下今天这件之前看；海星是别人用了他的题集，不算他回来。
    if (input?.kind !== 'starfish') {
      const back = moonflowerGrantFor(db, userId, { now: options.now, timeZone: normalizeTimeZone(options.timeZone) ?? KEEPSAKE_FALLBACK_TIME_ZONE })
      if (back) grantKeepsake(db, userId, back, options)
    }
    return grantKeepsake(db, userId, input, options)
  } catch (error) {
    console.warn(`[keepsakes] grant ${input?.kind ?? '?'} skipped: ${error?.message ?? error}`)
    return { granted: false, id: null, kind: input?.kind ?? null }
  }
}

/** 发这只蛤；错得够久的，石头缝里另长一丛海石竹（luckyFinds.mjs）。 */
export function grantClam(db, userId, clam, options = {}) {
  const thrift = thriftGrantFor(db, userId, clam, options)
  grantKeepsakeSafely(db, userId, clam, options)
  if (thrift) grantKeepsakeSafely(db, userId, thrift, options)
}

/** 同一套「开一次用户库、发、关」，给路由用；打开库失败也不抛。 */
export function grantKeepsakeWithContext(context, userId, input, options = {}) {
  let db = null
  try {
    db = context.openUserDatabase({ readOnly: false })
    return grantKeepsakeSafely(db, userId, input, options)
  } catch (error) {
    console.warn(`[keepsakes] grant ${input?.kind ?? '?'} skipped: ${error?.message ?? error}`)
    return { granted: false, id: null, kind: input?.kind ?? null }
  } finally {
    try { db?.close() } catch { /* ignore */ }
  }
}

/** 只给真人账号发（导题 Agent 账号不发）；本地不登录模式照常发。 */
export function keepsakeEligible(context) {
  if (context?.authMode !== 'enforced') return true
  return context.session?.accountKind === 'human'
}

/** 没带时区的请求照这个人上一次用的时区算日子，还没有过就回退。 */
function lastTimeZone(db, userId) {
  return db.prepare('SELECT time_zone FROM keepsakes WHERE user_id = ? ORDER BY occurred_at DESC LIMIT 1').get(userId)?.time_zone
    ?? KEEPSAKE_FALLBACK_TIME_ZONE
}

const dayTimeZone = (db, request, userId) => (request?.headers?.[KEEPSAKE_TIME_ZONE_HEADER] ? requestTimeZone(request) : lastTimeZone(db, userId))

/** 打开个人空间或小海湾时看一眼昙花。先只读地问，多数时候什么也不用写。 */
export function grantReturn(context, request, userId, { now = new Date() } = {}) {
  if (!keepsakeEligible(context)) return
  let db = null
  try {
    db = context.openUserDatabase({ readOnly: true })
    if (!hasTable(db, 'keepsakes')) return
    const options = { now, timeZone: requestTimeZone(request) }
    if (!moonflowerGrantFor(db, userId, options)) return
    db.close()
    db = context.openUserDatabase({ readOnly: false })
    const grant = moonflowerGrantFor(db, userId, options)
    if (grant) grantKeepsake(db, userId, grant, options)
  } catch (error) {
    console.warn(`[keepsakes] moonflower skipped: ${error?.message ?? error}`)
  } finally {
    try { db?.close() } catch { /* ignore */ }
  }
}

/** 收词以后看一眼有没有碰巧（鲸、四叶草，规则在 luckyFinds.mjs）。永远不抛错。 */
export function grantReadingFinds(context, request, userId, place, { now = new Date() } = {}) {
  if (!keepsakeEligible(context)) return
  let db = null
  try {
    db = context.openUserDatabase({ readOnly: false })
    const options = { now, timeZone: dayTimeZone(db, request, userId) }
    for (const grant of readingFindsFor(db, userId, place, options)) grantKeepsakeSafely(db, userId, grant, options)
  } catch (error) {
    console.warn(`[keepsakes] finds skipped: ${error?.message ?? error}`)
  } finally {
    try { db?.close() } catch { /* ignore */ }
  }
}

/**
 * 花田（BUB-574）：今天做了某一类事（听力 listen、生词 word、题本 notebook、组卷 flatstone、字帖 copybook），记一天。
 * 一天最多记一次；第一次就是坡上的一颗种子，以后是给那株添肥（shared/keepsakes/coveField.mjs）。
 * 各功能在自己的事成功之后调，永远不抛错，也不进它们的事务。
 */
export function grantStudyDay(context, request, userId, kind, { now = new Date() } = {}) {
  if (!keepsakeEligible(context)) return { granted: false, id: null, kind }
  let db = null
  try {
    db = context.openUserDatabase({ readOnly: false })
    const timeZone = dayTimeZone(db, request, userId)
    return grantKeepsakeSafely(db, userId, { kind, sourceKey: `${kind}:${keepsakeDay(now, timeZone)}`, dailyLimit: 1 }, { now, timeZone })
  } catch (error) {
    console.warn(`[keepsakes] grant ${kind} skipped: ${error?.message ?? error}`)
    return { granted: false, id: null, kind }
  } finally {
    try { db?.close() } catch { /* ignore */ }
  }
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}

// —— 一期三处来源 ——

/** 第一次进个人空间：一块石头，一人一块。 */
export const FIRST_VISIT_STONE = Object.freeze({ kind: 'stone', sourceKey: 'first-visit' })

export function hasFirstVisitStone(db, userId) {
  if (!hasTable(db, 'keepsakes')) return false
  return Boolean(db.prepare('SELECT 1 FROM keepsakes WHERE user_id = ? AND source_key = ?').get(userId, FIRST_VISIT_STONE.sourceKey))
}

/**
 * 报告了一处题目问题：一枚扇贝，同一本地日同一份卷合并成一枚。
 * label 是页面拼的「短卷名 + 位置」；页面另给了短卷名且 label 以它开头时拆成 paperTitle + label，清单里卷名单独加「」。
 */
export function scallopGrant({ paperId, label, paperTitle }, localDay) {
  const title = typeof paperTitle === 'string' ? paperTitle.trim() : ''
  const text = typeof label === 'string' ? label.trim() : ''
  const detail = title && text.startsWith(title) && text.length > title.length
    ? { paperTitle: title, label: text.slice(title.length).trim() }
    : { label: text }
  return { kind: 'scallop', sourceKey: `scallop:${paperId}:${localDay}`, paperId, detail }
}

/**
 * 做错过的题，在更早的某一本地日做错过、今天在网站上做对了：一只敲开的蛤。每道题一辈子一只，一个人一天最多一只。
 * 只看服务器记过的作答（practice）：错的那次和对的这次都要是网站上做的；学生自己标的错题（marked）不算，
 * 否则「先标错、隔天做对」可以刷（规划线程 2026-12-10）。
 * 只算错过的那次早于今天（本地日）开始；同一天错了又对不算「隔天」。
 * attempts: [{ paperId, groupId, questionId, correct, marked, paperTitle?, label? }]（刚记下的这批）。返回要发的那一件（最多一件）或 null。
 * module 写进 detail，文案按它拼（一期只接听力，以后别的题型用同一个函数换 table/module）。
 */
export function clamGrantFor(db, userId, attempts, { now = new Date(), timeZone = KEEPSAKE_FALLBACK_TIME_ZONE, table = 'listening_attempts', module = 'listening' } = {}) {
  if (!hasTable(db, table) || !hasTable(db, 'keepsakes')) return null
  const today = keepsakeDay(now, timeZone)
  // 错的那次按服务器入库时间算（recorded_at；客户端可把 attempted_at 往前报一些），老数据没有 recorded_at 才退回 attempted_at。
  const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name))
  const at = columns.has('recorded_at') ? 'COALESCE(recorded_at, attempted_at)' : 'attempted_at'
  const familyFilter = columns.has('family') ? 'AND family = ?' : ''
  const familyArgs = columns.has('family') ? [module] : []
  const earliestWrong = db.prepare(`SELECT MIN(${at}) AS at FROM ${table}
    WHERE user_id = ? AND paper_id = ? AND question_id = ? AND correct = 0 AND source = 'practice' ${familyFilter}`)
  const already = db.prepare('SELECT 1 FROM keepsakes WHERE user_id = ? AND source_key = ?')
  for (const attempt of attempts) {
    if (attempt.correct !== true || attempt.marked) continue
    if (already.get(userId, `clam:${attempt.paperId}:${attempt.questionId}`)) continue
    const at = earliestWrong.get(userId, attempt.paperId, attempt.questionId, ...familyArgs)?.at
    if (!at) continue
    // 「隔天」既要本地日更早，也要真实时间至少隔 KEEPSAKE_DAILY_MIN_GAP_HOURS 小时（时区头可改，23:59 错 00:01 对不算）。
    if (now.getTime() - new Date(at).getTime() < KEEPSAKE_DAILY_MIN_GAP_HOURS * 3600_000) continue
    const wrongDay = keepsakeDay(at, timeZone)
    if (!wrongDay || wrongDay >= today) continue
    return {
      kind: 'clam',
      sourceKey: `clam:${attempt.paperId}:${attempt.questionId}`,
      paperId: attempt.paperId,
      groupId: attempt.groupId ?? null,
      questionId: attempt.questionId,
      detail: { paperTitle: attempt.paperTitle, label: attempt.label, module },
      dailyLimit: 1,
      wrongAt: at,
    }
  }
  return null
}

// —— 读 ——

/** 潮池里放得下的物件：每样只放最早那一件。 */
const POOL_KINDS = ['stone', 'starfish', 'scallop', 'clam']

/** 坡上的花和潮池里的物件（规则在 shared/keepsakes/coveField.mjs）。按「种类 + 本地日」归并，做得再多也只有几百行。 */
function coveFieldFor(db, userId, seed) {
  const days = db.prepare(`SELECT MIN(id) AS id, kind, MIN(occurred_at) AS occurredAt, local_day AS day FROM keepsakes
    WHERE user_id = ? GROUP BY kind, local_day ORDER BY occurredAt, id`).all(userId)
  const pool = POOL_KINDS.flatMap(kind => {
    const first = days.find(row => row.kind === kind)
    return first ? [{ kind, day: first.day }] : []
  })
  // 石头缝里的海石竹、海上的鲸：只给最近那一天，画面据此决定长到哪儿、今天来不来。
  const finds = ['thrift', 'whale'].flatMap(kind => {
    const last = days.findLast(row => row.kind === kind)
    return last ? [{ kind, day: last.day }] : []
  })
  const plants = coveField(seed, days)
  const clover = plants.find(plant => plant.kind === 'clover')
  if (clover) {
    const { word } = rowDetail(db.prepare("SELECT detail_json FROM keepsakes WHERE user_id = ? AND kind = 'clover' LIMIT 1").get(userId))
    if (word) clover.word = word
  }
  return { plants, pool, finds }
}

function rowDetail(row) {
  try { return JSON.parse(row.detail_json) } catch { return {} }
}

function rowToItem(row, { followUp }) {
  return {
    id: row.id,
    kind: row.kind,
    occurredAt: row.occurred_at,
    day: row.local_day,
    paperId: row.paper_id,
    groupId: row.group_id,
    questionId: row.question_id,
    detail: rowDetail(row),
    followUp: followUp ? followUp(row) : null,
    seen: Boolean(row.seen_at),
  }
}

/**
 * 小海湾整页：这个人的全部纪念物，按发生时间倒序。没有总数字段。
 * followUp(row) → { kind: 'fixed', at } | null（扇贝的「已按你说的改了」由路由按报告和线上版本现算）。
 */
export function listKeepsakes(db, userId, { now = new Date(), timeZone = KEEPSAKE_FALLBACK_TIME_ZONE, followUp = null } = {}) {
  const stored = hasTable(db, 'keepsakes')
  const seed = coveSeed(userId)
  const rows = stored
    ? db.prepare(`SELECT * FROM keepsakes WHERE user_id = ? ORDER BY occurred_at DESC, id LIMIT ?`).all(userId, KEEPSAKES_LIST_MAX)
    : []
  return {
    schemaVersion: KEEPSAKES_SCHEMA,
    coveSeed: seed,
    today: keepsakeDay(now, timeZone),
    ...(stored ? coveFieldFor(db, userId, seed) : { plants: [], pool: [], finds: [] }),
    items: rows.map(row => rowToItem(row, { followUp })),
  }
}

/**
 * 个人空间首页那一条：最近几件，够画就行（最多 COVE_SCENE_MAX），不给总数。没有纪念物就返回 null（overview 缺键）。
 * freshIds：还没在海湾里出现过的几件，只用来进海湾时让它们淡入一次（220ms）。
 * 不得据此画红点、数字、角标或任何提示（八条底线：不催）。
 */
export function coveOverview(db, userId, { now = new Date(), timeZone = KEEPSAKE_FALLBACK_TIME_ZONE } = {}) {
  if (!hasTable(db, 'keepsakes')) return null
  const rows = db.prepare(`SELECT id, kind, occurred_at, local_day, seen_at FROM keepsakes WHERE user_id = ?
    ORDER BY occurred_at DESC, id LIMIT ?`).all(userId, COVE_SCENE_MAX)
  if (!rows.length) return null
  const seed = coveSeed(userId)
  return {
    coveSeed: seed,
    today: keepsakeDay(now, timeZone),
    ...coveFieldFor(db, userId, seed),
    recent: rows.map(row => ({ id: row.id, kind: row.kind, occurredAt: row.occurred_at, day: row.local_day })),
    freshIds: rows.filter(row => !row.seen_at).map(row => row.id),
  }
}

/** 进海湾看过了：只改自己的、还没看过的。 */
export function markKeepsakesSeen(db, userId, ids, now = new Date()) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50 || ids.some(id => typeof id !== 'string' || !ID.test(id))) {
    throw Object.assign(new Error('ids 要是 1 到 50 个纪念物编号。'), { status: 400, code: 'KEEPSAKE_INVALID' })
  }
  const update = db.prepare('UPDATE keepsakes SET seen_at = ? WHERE id = ? AND user_id = ? AND seen_at IS NULL')
  let changed = 0
  for (const id of ids) changed += Number(update.run(now.toISOString(), id, userId).changes)
  return { changed }
}

/**
 * 扇贝的后续：同一本地日、同一份卷、这个人的报告里，有修好（fixed）且那个版本已经公开的，就给 { kind: 'fixed', at, day }（day 是那个人的本地日）。
 * at = 结案时间和该版本最早公开时间里较晚的那个。livePublication(paperId, version) → { at } | null。
 */
export function scallopFollowUps(db, userId, { livePublication }) {
  if (!hasTable(db, 'member_reports')) return () => null
  const fixed = db.prepare(`SELECT paper_id, fixed_in_source_version, resolved_at, created_at FROM member_reports
    WHERE user_id = ? AND status = 'fixed'`).all(userId)
  const cache = new Map()
  return row => {
    if (row.kind !== 'scallop' || !row.paper_id) return null
    let best = null
    for (const report of fixed) {
      if (report.paper_id !== row.paper_id || keepsakeDay(report.created_at, row.time_zone) !== row.local_day) continue
      const key = `${report.paper_id}|${report.fixed_in_source_version}`
      if (!cache.has(key)) cache.set(key, livePublication(report.paper_id, report.fixed_in_source_version))
      const live = cache.get(key)
      if (!live) continue
      const at = [report.resolved_at, live.at].filter(Boolean).sort().at(-1) ?? null
      if (!best || (at && at < best)) best = at
    }
    return best ? { kind: 'fixed', at: best, day: keepsakeDay(best, row.time_zone) } : null
  }
}
