// Similar passages v3 (S5): teacher feedback log, to recalibrate the score lines
// and bonus in VECTOR_CALIBRATIONS later (Spec 第 7 节); vector results carry the
// `ranker` that produced them (absent = the raw-cosine ranking before BUB-383). Append-only JSON lines, one
// file per UTC day, kept 180 days, never in the main database. No student data;
// the session id is an HMAC of the account id under a random key that lives only in
// memory and changes every UTC day (BUB-639: the old sha256(day + id) could be matched
// back by anyone holding the account table). A restart also changes it.
import { createHmac, randomBytes } from 'node:crypto'
import { createDailyJsonLog } from './dailyJsonLog.mjs'

// opened（BUB-480）：老师在站内左键点开一张相似卡进了详情。中键、修饰键开新标签的不记。
export const FEEDBACK_EVENTS = new Set(['shown', 'shadow', 'added', 'replaced', 'undo', 'refresh', 'opened'])
export const CLIENT_FEEDBACK_EVENTS = new Set(['added', 'replaced', 'undo', 'refresh', 'opened'])
const GROUP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/

function createAnonymousSessionId() {
  let current = { day: null, key: null }
  return (userId, day) => {
    if (!userId) return null
    if (current.day !== day) current = { day, key: randomBytes(32) }
    return createHmac('sha256', current.key).update(String(userId)).digest('hex').slice(0, 16)
  }
}

/** Validates a client-sent feedback event; throws { status: 400 } on bad input. */
export function parseClientFeedback(body) {
  const fail = message => { throw Object.assign(new Error(message), { status: 400 }) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求体必须是对象')
  const event = String(body.event || '')
  if (!CLIENT_FEEDBACK_EVENTS.has(event)) fail('event 不支持')
  const seedGroupId = String(body.seedGroupId || '')
  if (!GROUP_ID_PATTERN.test(seedGroupId)) fail('seedGroupId 格式不对')
  const candidateGroupId = body.candidateGroupId == null ? null : String(body.candidateGroupId)
  if (candidateGroupId != null && !GROUP_ID_PATTERN.test(candidateGroupId)) fail('candidateGroupId 格式不对')
  if (event !== 'refresh' && !candidateGroupId) fail('缺少 candidateGroupId')
  const number = (value, min, max) => (value == null || value === '' ? null
    : Number.isFinite(Number(value)) && Number(value) >= min && Number(value) <= max ? Number(value) : fail('数值超出范围'))
  const engine = body.engine == null ? null : String(body.engine)
  if (engine != null && !['rules', 'vector'].includes(engine)) fail('engine 不支持')
  const band = body.band == null ? null : String(body.band)
  if (band != null && !['很像', '相近'].includes(band)) fail('band 不支持')
  return {
    event, seedGroupId, candidateGroupId,
    rank: number(body.rank, 1, 50), similarity: number(body.similarity, -1, 1), band, engine,
  }
}

export function createSimilarFeedbackLog({ dir, retentionDays = 180, now, warn, embeddingVersion = null }) {
  const log = createDailyJsonLog({ dir, prefix: 'similar-feedback', retentionDays, now, warn })
  const anonymousSessionId = createAnonymousSessionId()

  /** Fire-and-forget; never throws into the request. Returns the write promise for tests. */
  function append(entry, { userId = null } = {}) {
    if (!FEEDBACK_EVENTS.has(entry?.event)) return Promise.resolve(false)
    return log.append(day => ({ session: anonymousSessionId(userId, day), embeddingVersion, ...entry }))
  }

  return { append, dir }
}
