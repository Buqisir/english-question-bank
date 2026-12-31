// 新建防重（BUB-630）：回信丢了再发一次，不会多出一份。
//
// 前端给一次「新建」一个编号，放在 Idempotency-Key 请求头里；重发用同一个编号。编号和新建的那份在同一个
// 事务里落库，所以两边要么都有、要么都没有；同一个编号同时到两次，后到的在前一个提交后拿到同一份
// （遇到锁会答 503 数据库正忙，前端用同一编号再发）。
//
// 没带编号就照旧直接新建（还开着的旧页面）。编号按用户分开，别人的编号互不相干。
//
// 本文件在 server/user-data 下，是持久化路径：改这里的表结构，部署会先给用户库做快照。

export const CREATE_REQUEST_HEADER = 'idempotency-key'
export const CREATE_REQUEST_KEEP_DAYS = 30
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/

export class CreateRequestError extends Error {
  constructor(message, status, code) {
    super(message)
    this.name = 'CreateRequestError'
    this.status = status
    this.code = code
  }
}

export function ensureCreateRequestsShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS create_requests (
      user_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, request_id)
    );
    CREATE INDEX IF NOT EXISTS idx_create_requests_created ON create_requests(created_at);
  `)
}

/** 请求头里的编号；没带是 null，带了但不合格就 400。 */
export function createRequestId(request) {
  const raw = request?.headers?.[CREATE_REQUEST_HEADER]
  if (raw === undefined) return null
  if (typeof raw !== 'string' || !REQUEST_ID.test(raw)) {
    throw new CreateRequestError('请求编号无效，请刷新页面再试。', 400, 'CREATE_REQUEST_INVALID')
  }
  return raw
}

/** 这个编号建过的那一份的 id；没建过、没带编号、还没有这张表都是 null。只读库也能问。 */
export function createdTargetId(db, { userId, requestId }) {
  if (!requestId || !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'create_requests'").get()) return null
  return db.prepare('SELECT target_id FROM create_requests WHERE user_id = ? AND request_id = ?').get(userId, requestId)?.target_id ?? null
}

function replay(db, { userId, requestId, kind }, load) {
  const seen = db.prepare('SELECT kind, target_id FROM create_requests WHERE user_id = ? AND request_id = ?')
    .get(userId, requestId)
  if (!seen) return null
  if (seen.kind !== kind) {
    throw new CreateRequestError('这个请求编号已经用在别的新建上，请再点一次。', 409, 'CREATE_REQUEST_MISMATCH')
  }
  const result = load(seen.target_id)
  // 已经建过、现在读不到了，多半是被删了：不替他重建。
  if (!result) throw new CreateRequestError('刚才建好的那份已经不在了，要新的请再点一次。', 409, 'CREATE_REQUEST_GONE')
  return { result, replayed: true }
}

/**
 * 只看这个编号建过没有，不新建：给开工很贵的新建（排版 PDF）先问一遍用。没建过或没带编号回 null。
 */
export function findCreated(db, request, load) {
  if (!request.requestId) return null
  ensureCreateRequestsShape(db)
  return replay(db, request, load)
}

/**
 * 同一个编号只建一次。自己开事务（BEGIN IMMEDIATE），调用方不要再套一层。
 * create() 新建并返回带 id 的那一份；load(id) 按 id 读回，已经没有了就回空。
 */
export function createOnce(db, { userId, requestId = null, kind }, { create, load }) {
  if (typeof userId !== 'string' || !userId) throw new Error('createRequests: userId is required')
  if (requestId) ensureCreateRequestsShape(db)
  db.exec('BEGIN IMMEDIATE')
  try {
    const request = { userId, requestId, kind }
    const seen = requestId ? replay(db, request, load) : null
    const outcome = seen ?? { result: create(), replayed: false }
    if (requestId && !seen) {
      const now = Date.now()
      db.prepare('DELETE FROM create_requests WHERE created_at < ?')
        .run(new Date(now - CREATE_REQUEST_KEEP_DAYS * 86_400_000).toISOString())
      db.prepare('INSERT INTO create_requests (user_id, request_id, kind, target_id, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(userId, requestId, kind, outcome.result.id, new Date(now).toISOString())
    }
    db.exec('COMMIT')
    return outcome
  } catch (error) {
    // COMMIT 自己失败时事务可能已经没了，不让 ROLLBACK 的报错盖住原因。
    if (db.isTransaction !== false) db.exec('ROLLBACK')
    throw error
  }
}
