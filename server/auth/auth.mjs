// Auth data shape + pure helpers for the M0-2 invite-login cut.
// Schema, hashing, and session lifecycle live here (single source of truth),
// mirroring the server/my-space/mySpace.mjs precedent: ensure*DatabaseShape is
// exported so both the server startup path and scripts/create-user.mjs share it
// without duplicating the schema.
//
// See docs/cuts/m0-2-invite-login/plan.md decisions 1/3/4/5 and
// docs/adr/0012-invite-login-auth-design.md for the design rationale
// (bootstrap-open mode, random-token sessions over HMAC signing, argon2id,
// PRAGMA user_version as a schema-version anchor).
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import argon2 from 'argon2'
import {
  GRANT_KINDS,
  GRANT_SOURCES,
  LOCKED_CAPABILITY_KEYS,
  computeAccountAccess,
  isAccountTypeKey,
  isCapabilityKey,
  isPackKey,
  normalizeAccountType,
} from '../../shared/capabilities/capabilities.mjs'
import { readEffectivePacks } from '../capabilities/packAdjustmentStore.mjs'

export const SESSION_COOKIE_NAME = 'eqb_session'
const SESSION_TTL_DAYS = 30
const SESSION_RENEW_THRESHOLD_DAYS = 15
const MS_PER_DAY = 24 * 60 * 60 * 1000

// M0-4 user data isolation (docs/cuts/m0-4-user-scope/plan.md decision 1 /
// ADR-0014 decision 1): sentinel user_id for bootstrap-open mode (no users
// table rows). NOT null — SQLite unique indexes treat NULL as distinct from
// itself, which would silently break UNIQUE(user_id, name) and the per-user
// current-draft partial unique index. `users.id` is always `user-<uuid>`
// (see createUser below) so this string can never collide with a real user.
export const LOCAL_USER_ID = 'local'

// Single translation point (plan.md decision 2 / ADR-0014 decision 2): only
// route handlers / api.mjs top-level code may call this. Stores and deeper
// services must receive an explicit required userId parameter and must never
// read context/session themselves (mirrors the isOwnerView single-translation
// convention from ADR-0013). Enforced mode with no session is a bug (these
// routes are never on the auth whitelist), so it throws instead of silently
// falling back to LOCAL_USER_ID.
export function resolveDataUserId(context) {
  if (context?.authMode === 'enforced') {
    const userId = context?.session?.userId
    if (!userId) throw new Error('resolveDataUserId: enforced mode session missing userId')
    return userId
  }
  return LOCAL_USER_ID
}

export function ensureAuthDatabaseShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
      account_kind TEXT NOT NULL DEFAULT 'human' CHECK (account_kind IN ('human', 'import_agent')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  `)
  const userColumns = db.prepare('PRAGMA table_info(users)').all()
  if (!userColumns.some((column) => column.name === 'account_kind')) {
    db.exec(`
      ALTER TABLE users ADD COLUMN account_kind TEXT NOT NULL DEFAULT 'human'
      CHECK (account_kind IN ('human', 'import_agent'));
    `)
  }
  // ADR-0030: 账号类型（能力包名）。故意不加 CHECK：SQLite 改 CHECK 要重建 users 表，
  // 取值在代码里对照 shared/capabilities 校验，不认识的值按学生包算。
  // 现有真人账号回填成 teacher 在 ensureUserDatabaseShape 的 user_version < 4 分支里做（只做一次）。
  if (!userColumns.some((column) => column.name === 'account_type')) {
    db.exec("ALTER TABLE users ADD COLUMN account_type TEXT NOT NULL DEFAULT 'student'")
  }
  // ADR-0030: 授权记录。只追加：续期是新的一行，撤销是一行 withdraw，触发器拒绝改、删和
  // INSERT OR REPLACE 顶掉旧行。user_id 外键没有 ON DELETE：有授权记录的账号删不掉，
  // 以后做注销要另定办法（停用账号走 users.status）。
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_grants (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL,
      target TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      ends_at TEXT,
      source TEXT NOT NULL,
      external_ref TEXT,
      granted_by TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_account_grants_user ON account_grants(user_id, created_at);
    CREATE TRIGGER IF NOT EXISTS account_grants_append_only_update
      BEFORE UPDATE ON account_grants
      BEGIN SELECT RAISE(ABORT, 'account_grants is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS account_grants_append_only_replace
      BEFORE INSERT ON account_grants
      WHEN EXISTS (SELECT 1 FROM account_grants WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'account_grants is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS account_grants_append_only_delete
      BEFORE DELETE ON account_grants
      BEGIN SELECT RAISE(ABORT, 'account_grants is append-only'); END;
  `)
  // 管理台能力表（docs/cuts/capability-table/spec.md）：Owner 对能力包的调整，盖在仓库默认包上。
  // 每行 = 一档（包）的一项能力被改成 有/无 和额度；和默认一样就删行。取值在代码里校验，不加 CHECK。
  // 改动记录只追加（触发器拒绝改和删），全部恢复默认也只是记一行。
  db.exec(`
    CREATE TABLE IF NOT EXISTS capability_pack_adjustments (
      pack TEXT NOT NULL,
      capability TEXT NOT NULL,
      has INTEGER NOT NULL,
      limit_value INTEGER,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (pack, capability)
    );
    CREATE TABLE IF NOT EXISTS capability_pack_adjustment_log (
      id TEXT PRIMARY KEY,
      pack TEXT NOT NULL,
      capability TEXT NOT NULL,
      action TEXT NOT NULL,
      before_has INTEGER,
      before_limit INTEGER,
      after_has INTEGER,
      after_limit INTEGER,
      actor_user_id TEXT NOT NULL,
      actor_username TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_capability_pack_adjustment_log_created ON capability_pack_adjustment_log(created_at);
    CREATE TRIGGER IF NOT EXISTS capability_pack_adjustment_log_append_only_update
      BEFORE UPDATE ON capability_pack_adjustment_log
      BEGIN SELECT RAISE(ABORT, 'capability_pack_adjustment_log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS capability_pack_adjustment_log_append_only_delete
      BEFORE DELETE ON capability_pack_adjustment_log
      BEGIN SELECT RAISE(ABORT, 'capability_pack_adjustment_log is append-only'); END;
  `)
}

function nowIso() {
  return new Date().toISOString()
}

function addDaysIso(fromDate, days) {
  return new Date(fromDate.getTime() + days * MS_PER_DAY).toISOString()
}

export function hashToken(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export async function hashPassword(password) {
  return argon2.hash(String(password))
}

export async function verifyPassword(passwordHash, password) {
  try {
    return await argon2.verify(passwordHash, String(password))
  } catch {
    // argon2.verify throws on malformed/foreign hash strings rather than
    // returning false; treat that the same as "password does not match".
    return false
  }
}

// users table row -> public user shape (never leaks password_hash).
// Response contract is { id, username, role } per plan.md decision 6 —
// status stays server-side (disabled users are rejected before this point).
export function rowToUser(row) {
  if (!row) return null
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    accountKind: row.account_kind || 'human',
    // 导题 Agent 账号没有账号类型（ADR-0030 第 5 条）。
    accountType: row.account_kind === 'import_agent' ? null : normalizeAccountType(row.account_type),
  }
}

export function countUsers(db) {
  return db.prepare('SELECT COUNT(*) AS count FROM users').get().count
}

export function findUserByUsername(db, username) {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim())
}

export function findUserById(db, userId) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
}

export function createUser(db, { username, passwordHash, role = 'member', accountType = 'student' }) {
  if (!isAccountTypeKey(accountType)) throw new Error('账号类型无效')
  const trimmedUsername = String(username || '').trim()
  if (!trimmedUsername) throw new Error('用户名不能为空')
  // Belt-and-suspenders (plan.md decision 1): `users.id` is always `user-<uuid>`
  // so it can never collide with LOCAL_USER_ID, but reject a username of
  // 'local' too, in case some future caller keys lookups off username instead.
  if (trimmedUsername === LOCAL_USER_ID) throw new Error("用户名不能为 'local'")
  const id = `user-${randomUUID()}`
  const timestamp = nowIso()
  try {
    db.prepare(
      `
      INSERT INTO users (id, username, password_hash, role, account_type, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
      `,
    ).run(id, trimmedUsername, passwordHash, role, accountType, timestamp, timestamp)
  } catch (error) {
    if (String(error?.message || error).includes('UNIQUE')) throw new Error('用户名已存在')
    throw error
  }
  return findUserById(db, id)
}

export function setUserPasswordHash(db, userId, passwordHash) {
  const result = db
    .prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
    .run(passwordHash, nowIso(), userId)
  if (result.changes === 0) throw new Error('用户不存在')
}

export function setUserStatus(db, userId, status) {
  const result = db
    .prepare("UPDATE users SET status = ?, updated_at = ? WHERE id = ?")
    .run(status, nowIso(), userId)
  if (result.changes === 0) throw new Error('用户不存在')
}

export function setUserAccountKind(db, userId, accountKind) {
  if (!['human', 'import_agent'].includes(accountKind)) {
    throw new Error('账号类型无效')
  }
  const result = db
    .prepare('UPDATE users SET account_kind = ?, updated_at = ? WHERE id = ?')
    .run(accountKind, nowIso(), userId)
  if (result.changes === 0) throw new Error('用户不存在')
}

// ADR-0030: 改账号类型。同一个事务里在授权记录表留一行 account_type（只留痕，不参与计算）。
export function setUserAccountType(db, userId, accountType, { grantedBy, note = '' } = {}) {
  if (!isAccountTypeKey(accountType)) throw new Error('账号类型无效')
  if (!grantedBy) throw new Error('改账号类型要写明是谁改的')
  db.exec('BEGIN IMMEDIATE')
  try {
    const timestamp = nowIso()
    const result = db
      .prepare('UPDATE users SET account_type = ?, updated_at = ? WHERE id = ?')
      .run(accountType, timestamp, userId)
    if (result.changes === 0) throw new Error('用户不存在')
    insertGrantRow(db, {
      userId, kind: 'account_type', target: accountType, startsAt: timestamp, endsAt: null,
      source: 'manual', externalRef: null, grantedBy, note, createdAt: timestamp,
    })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function insertGrantRow(db, row) {
  const id = `grant-${randomUUID()}`
  db.prepare(`
    INSERT INTO account_grants
      (id, user_id, kind, target, starts_at, ends_at, source, external_ref, granted_by, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, row.userId, row.kind, row.target, row.startsAt, row.endsAt, row.source,
    row.externalRef, row.grantedBy, row.note, row.createdAt)
  return id
}

function canonicalIso(value, name) {
  if (value === null || value === undefined || value === '') return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) throw new Error(`${name} 不是有效时间：${value}`)
  return new Date(ms).toISOString()
}

/**
 * ADR-0030: 追加一条授权记录。kind = pack | capability | deny | withdraw。
 * withdraw 的 target 是同一账号之前某条 pack/capability/deny 记录的 id。
 * 返回新记录的 id。现在只由 Owner 在服务器上用 scripts/grant-account.mjs 调用；
 * 以后支付回调、兑换码写的也是同一张表。
 */
export function appendAccountGrant(db, {
  userId, kind, target, startsAt = null, endsAt = null, source, externalRef = null, grantedBy, note = '',
}) {
  if (!Object.hasOwn(GRANT_KINDS, kind) || kind === 'account_type') throw new Error(`授权类型无效：${kind}`)
  if (!Object.hasOwn(GRANT_SOURCES, source)) throw new Error(`授权来源无效：${source}`)
  if (!grantedBy) throw new Error('授权要写明是谁发的')
  if (kind === 'pack' && !isPackKey(target)) throw new Error(`没有这个能力包：${target}`)
  if ((kind === 'capability' || kind === 'deny') && !isCapabilityKey(target)) throw new Error(`没有这项能力：${target}`)
  if (kind === 'deny' && LOCKED_CAPABILITY_KEYS.includes(target)) throw new Error(`底线能力不能收回：${target}`)
  const createdAt = nowIso()
  const starts = canonicalIso(startsAt, '开始时间') ?? createdAt
  const ends = canonicalIso(endsAt, '结束时间')
  if (ends !== null && ends <= starts) throw new Error('结束时间要晚于开始时间')
  db.exec('BEGIN IMMEDIATE')
  try {
    if (!findUserById(db, userId)) throw new Error('用户不存在')
    if (kind === 'withdraw') {
      const withdrawn = db.prepare('SELECT user_id, kind FROM account_grants WHERE id = ?').get(target)
      if (!withdrawn || withdrawn.user_id !== userId || !['pack', 'capability', 'deny'].includes(withdrawn.kind)) {
        throw new Error(`这个账号没有可撤销的记录：${target}`)
      }
    }
    const id = insertGrantRow(db, {
      userId, kind, target, startsAt: starts, endsAt: ends, source, externalRef, grantedBy, note: String(note || ''), createdAt,
    })
    db.exec('COMMIT')
    return id
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function listAccountGrants(db, userId) {
  return db
    .prepare(`
      SELECT id, kind, target, starts_at, ends_at, source, external_ref, granted_by, note, created_at
      FROM account_grants WHERE user_id = ? ORDER BY created_at, id
    `)
    .all(userId)
}

// ADR-0030: 账号的最终能力，每次请求现算。packs（已盖好管理台调整的包）由管理台那条线传入；
// 不传就用 shared/capabilities 里的默认包。
const warnedAccountTypes = new Set()

export function readAccountAccess(db, { userId, role, accountKind, accountType }, { now = Date.now(), packs = null } = {}) {
  if (!isAccountTypeKey(accountType) && accountKind !== 'import_agent' && !warnedAccountTypes.has(accountType)) {
    // 不认识的账号类型按免费学生包算（normalizeAccountType）。每个值只记一次，不刷日志。
    warnedAccountTypes.add(accountType)
    console.warn(`[auth] unknown users.account_type ${JSON.stringify(accountType)}; treated as student`)
  }
  const grants = accountKind === 'import_agent' || role === 'owner' ? [] : listAccountGrants(db, userId)
  return computeAccountAccess({ role, accountKind, accountType, grants, now, packs })
}

export function deleteSessionsForUser(db, userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
}

// Creates a session row and returns the raw (unhashed) token — the only place
// the raw token exists; only its sha256 is ever persisted.
export function createSession(db, userId) {
  const token = randomBytes(32).toString('base64url')
  const tokenHash = hashToken(token)
  const timestamp = nowIso()
  const expiresAt = addDaysIso(new Date(), SESSION_TTL_DAYS)
  db.prepare(
    `
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
    VALUES (?, ?, ?, ?)
    `,
  ).run(tokenHash, userId, timestamp, expiresAt)
  return token
}

// Health check B7 (2026-12-09): expired sessions were never deleted. Reads
// already ignore them, so this only bounds table growth. Runs on login in a
// small batch so it never holds the write lock long.
export function purgeExpiredSessions(db, { limit = 200 } = {}) {
  return db
    .prepare('DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at <= ? LIMIT ?)')
    .run(nowIso(), limit).changes
}

export function destroySessionByToken(db, token) {
  if (!token) return
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
}

// Reads the session cookie from a request's Cookie header, without any web
// framework — this repo has none (plan.md decision 2).
export function parseCookies(request) {
  const header = request.headers?.cookie
  const cookies = {}
  if (!header) return cookies
  for (const part of header.split(';')) {
    const eqIndex = part.indexOf('=')
    if (eqIndex === -1) continue
    const key = part.slice(0, eqIndex).trim()
    const value = part.slice(eqIndex + 1).trim()
    if (!key) continue
    try {
      cookies[key] = decodeURIComponent(value)
    } catch {
      cookies[key] = value
    }
  }
  return cookies
}

export function readSessionTokenFromRequest(request) {
  return parseCookies(request)[SESSION_COOKIE_NAME] || null
}

// Validates a raw token against the sessions/users join (active user, not
// expired). Only this read runs on every gated request; the sliding-renewal
// write (decision 3) is a separate opt-in call so callers control which
// connection does the write.
export function readSession(db, token) {
  if (!token) return null
  const tokenHash = hashToken(token)
  const row = db
    .prepare(
      `
      SELECT s.token_hash, s.user_id, s.expires_at, u.id AS user_id_check,
             u.username, u.role, u.account_kind, u.account_type, u.status
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
        AND s.expires_at > ?
        AND u.status = 'active'
      `,
    )
    .get(tokenHash, nowIso())
  if (!row) return null
  const accountKind = row.account_kind || 'human'
  // ADR-0030: 能力和额度每次读会话时现算（多查一次该用户的授权记录，按 user_id 有索引）。
  const access = readAccountAccess(db, {
    userId: row.user_id, role: row.role, accountKind, accountType: row.account_type,
  }, { packs: readEffectivePacks(db) })
  return {
    tokenHash: row.token_hash,
    userId: row.user_id,
    username: row.username,
    role: row.role,
    accountKind,
    accountType: accountKind === 'import_agent' ? null : access.accountType,
    capabilities: access.capabilities,
    limits: access.limits,
    expiresAt: row.expires_at,
  }
}

// True when the session's remaining TTL has dropped under the renewal
// threshold (decision 3: sliding renewal only when < 15 days remain).
export function sessionNeedsRenewal(session) {
  if (!session) return false
  const remainingMs = new Date(session.expiresAt).getTime() - Date.now()
  return remainingMs < SESSION_RENEW_THRESHOLD_DAYS * MS_PER_DAY
}

export function renewSession(db, tokenHash) {
  const expiresAt = addDaysIso(new Date(), SESSION_TTL_DAYS)
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(expiresAt, tokenHash)
  return expiresAt
}

// Builds the Set-Cookie header value for a login response. `secure` should be
// true only when the incoming request was https (decision 3).
export function buildSessionCookie(token, { secure = false } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${SESSION_TTL_DAYS * 24 * 60 * 60}`,
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function buildExpiredSessionCookie({ secure = false } = {}) {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0']
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function isRequestSecure(request) {
  // No TLS termination info from node:http directly; a reverse proxy (M1)
  // would set this. Local dev is always http, so this stays false until M1.
  const forwardedProto = request.headers?.['x-forwarded-proto']
  if (forwardedProto) return String(forwardedProto).split(',')[0].trim() === 'https'
  return Boolean(request.socket?.encrypted)
}

export const AUTH_COOKIE_NAME = SESSION_COOKIE_NAME
