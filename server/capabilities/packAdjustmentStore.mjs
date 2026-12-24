// 管理台能力表的读写（表结构在 server/auth/auth.mjs ensureAuthDatabaseShape）。
// 读：每次读会话都要用到盖好调整的包（readEffectivePacks）。调整表很小（最多 4 × 32 行），
// 每次请求查一遍，按行内容缓存展开结果，行没变就不重算；本进程写入时直接清掉缓存，
// 别的进程或命令行直接改库也会因为行变了而在下一次请求重算。没有定时过期。
import { randomUUID } from 'node:crypto'
import { LOCKED_CAPABILITY_KEYS, isCapabilityKey } from '../../shared/capabilities/capabilities.mjs'
import { adjustmentsFromRows, applyCellChange, cellOf, findTier, flattenPacks } from './packTable.mjs'

let cached = { signature: null, packs: null }
let defaultPacks = null

function readRows(db) {
  return db.prepare('SELECT pack, capability, has, limit_value FROM capability_pack_adjustments ORDER BY pack, capability').all()
}

export function readAdjustments(db) {
  try {
    return adjustmentsFromRows(readRows(db))
  } catch (error) {
    // 表还没建（旧库、只读连接先于建表）：按没有调整算。
    if (/no such table/.test(String(error?.message))) return {}
    throw error
  }
}

/** 盖好调整、展开 includes 的包，传给 computeAccountAccess({ packs })。 */
export function readEffectivePacks(db) {
  let rows
  try {
    rows = readRows(db)
  } catch (error) {
    if (!/no such table/.test(String(error?.message))) throw error
    rows = []
  }
  if (!rows.length) return (defaultPacks ||= flattenPacks({}))
  const signature = JSON.stringify(rows)
  if (cached.signature !== signature) cached = { signature, packs: flattenPacks(adjustmentsFromRows(rows)) }
  return cached.packs
}

function nowIso() {
  return new Date().toISOString()
}

const asInt = value => (value === null || value === undefined ? null : value ? 1 : 0)

function appendLog(db, { pack, capability, action, before, after, actor }) {
  db.prepare(`
    INSERT INTO capability_pack_adjustment_log
      (id, pack, capability, action, before_has, before_limit, after_has, after_limit, actor_user_id, actor_username, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(`cap-log-${randomUUID()}`, pack, capability, action,
    asInt(before?.has), before?.limit ?? null, asInt(after?.has), after?.limit ?? null,
    actor.userId, actor.username, nowIso())
}

// 把整张调整表换成 next：删掉不在 next 里的行，写入 next 的每一格。
function writeAdjustments(db, next, actor) {
  const timestamp = nowIso()
  db.prepare('DELETE FROM capability_pack_adjustments').run()
  const insert = db.prepare(`
    INSERT INTO capability_pack_adjustments (pack, capability, has, limit_value, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  for (const [pack, cells] of Object.entries(next)) {
    for (const [capability, value] of Object.entries(cells)) {
      insert.run(pack, capability, value.has ? 1 : 0, value.has ? value.limit ?? null : null, actor.username, timestamp)
    }
  }
}

function inTransaction(db, action) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export class CapabilityTableError extends Error {
  constructor(code, message, status = 409) {
    super(message)
    this.code = code
    this.status = status
  }
}

/** 改一格。action：set（点格子）、reset（这一格恢复默认）、revert（从改动记录改回）。 */
export function changeCell(db, { tier, capability, value, action = 'set', actor }) {
  return inTransaction(db, () => {
    const current = readAdjustments(db)
    let result
    if (action === 'reset') {
      // 和改一格一样先校验，被拒的一律不写（日志只追加，脏行删不掉）。
      const tierDef = findTier(tier)
      if (!tierDef || !isCapabilityKey(capability)) throw new CapabilityTableError('unknown_cell', '没有这一格。', 400)
      if (!tierDef.editable) throw new CapabilityTableError('tier_locked', '这一档不能改。', 409)
      if (LOCKED_CAPABILITY_KEYS.includes(capability)) throw new CapabilityTableError('capability_locked', '这是底线能力，所有账号都有，不能改。', 409)
      if (!current[tier] || !Object.hasOwn(current[tier], capability)) throw new CapabilityTableError('not_adjusted', '这一格没改过，已经是默认值。', 409)
      const next = structuredClone(current)
      if (next[tier]) delete next[tier][capability]
      if (next[tier] && !Object.keys(next[tier]).length) delete next[tier]
      result = { adjustments: next, before: cellOf(current, tier, capability), after: cellOf(next, tier, capability) }
    } else {
      result = applyCellChange(current, tier, capability, value)
      if (result.error) throw new CapabilityTableError(result.error, result.message, result.error === 'unknown_cell' || result.error === 'invalid_limit' ? 400 : 409)
    }
    writeAdjustments(db, result.adjustments, actor)
    invalidatePackCache()
    appendLog(db, { pack: tier, capability, action, before: result.before, after: result.after, actor })
    return result
  })
}

export function resetAll(db, { actor }) {
  return inTransaction(db, () => {
    writeAdjustments(db, {}, actor)
    invalidatePackCache()
    appendLog(db, { pack: '*', capability: '*', action: 'reset-all', before: null, after: null, actor })
  })
}

export function readLogEntry(db, id) {
  return db.prepare('SELECT * FROM capability_pack_adjustment_log WHERE id = ?').get(id) || null
}

export function listLog(db, limit = 50) {
  // Two changes in one millisecond keep the order they were written in; the id is random.
  return db.prepare('SELECT * FROM capability_pack_adjustment_log ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit)
}

/** 每种账号类型现在有几个在用的真人账号（授权带来的不算）。 */
export function countAccountsByType(db) {
  const rows = db.prepare(`
    SELECT account_type, COUNT(*) AS count FROM users
    WHERE account_kind = 'human' AND status = 'active' AND role <> 'owner'
    GROUP BY account_type
  `).all()
  return Object.fromEntries(rows.map(row => [row.account_type, row.count]))
}

function invalidatePackCache() {
  cached = { signature: null, packs: null }
}

/** 测试用：清掉进程内缓存。 */
export function resetPackCacheForTests() {
  invalidatePackCache()
}
