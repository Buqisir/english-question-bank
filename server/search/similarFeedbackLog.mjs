// Similar passages v3 (S5): teacher feedback log, to recalibrate the score lines
// and bonus in VECTOR_CALIBRATIONS later (Spec 第 7 节); vector results carry the
// `ranker` that produced them (absent = the raw-cosine ranking before BUB-383). Append-only JSON lines, one
// file per UTC day, kept 180 days, never in the main database. No student data;
// the session id is a one-way per-day hash of the account id.
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readdir, unlink } from 'node:fs/promises'
import path from 'node:path'

// opened（BUB-480）：老师在站内左键点开一张相似卡进了详情。中键、修饰键开新标签的不记。
export const FEEDBACK_EVENTS = new Set(['shown', 'shadow', 'added', 'replaced', 'undo', 'refresh', 'opened'])
export const CLIENT_FEEDBACK_EVENTS = new Set(['added', 'replaced', 'undo', 'refresh', 'opened'])
const FILE_PATTERN = /^similar-feedback-(\d{4}-\d{2}-\d{2})\.jsonl$/
const GROUP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/

export function anonymousSessionId(userId, day) {
  if (!userId) return null
  return createHash('sha256').update(`similar-feedback:${day}:${userId}`).digest('hex').slice(0, 16)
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

export function createSimilarFeedbackLog({ dir, retentionDays = 180, now = () => new Date(), warn = console.warn, embeddingVersion = null }) {
  let lastPruneDay = null
  let queue = Promise.resolve()

  async function prune(day) {
    if (lastPruneDay === day) return
    lastPruneDay = day
    const cutoff = new Date(`${day}T00:00:00Z`).getTime() - retentionDays * 86_400_000
    for (const name of await readdir(dir).catch(() => [])) {
      const match = FILE_PATTERN.exec(name)
      if (match && new Date(`${match[1]}T00:00:00Z`).getTime() < cutoff) await unlink(path.join(dir, name)).catch(() => {})
    }
  }

  /** Fire-and-forget; never throws into the request. Returns the write promise for tests. */
  function append(entry, { userId = null } = {}) {
    if (!FEEDBACK_EVENTS.has(entry?.event)) return Promise.resolve(false)
    const time = now()
    const day = time.toISOString().slice(0, 10)
    const line = JSON.stringify({
      time: time.toISOString(),
      session: anonymousSessionId(userId, day),
      embeddingVersion,
      ...entry,
    })
    queue = queue.then(async () => {
      await mkdir(dir, { recursive: true })
      await appendFile(path.join(dir, `similar-feedback-${day}.jsonl`), `${line}\n`)
      await prune(day)
      return true
    }).catch(error => {
      warn(`[similar-feedback] 写日志失败：${error?.message || error}`)
      return false
    })
    return queue
  }

  return { append, dir }
}
