// 换设备不丢（个人空间 N5）：最近打开的题组和听力题本里没做完的作答，本机和服务器各存一份。
// 页面和服务器用这一份规则合并同一条记录，两边结果一致。
//
// 规则（规划线程 2026-12-10 定）：
//  ① 按 touchedAt 新的胜；touchedAt 相同再看服务器收到的时间 updatedAt。
//  ② 分界线是「核对」：listening-answer 只存没核对的草稿选项。一核对（或点「重做」）就写一条墓碑
//     { choice: null }，不删行，免得另一台设备把旧草稿推回来。已核对的作答只以 listening_attempts 和
//     听力线程的表为准，这张表里没有「已核对」。
//  value 只放选项 id，不放题干或原文。listening-answer 可以整个下线，只留 recent-group。

export const LEARNER_RESUME_KINDS = Object.freeze(['recent-group', 'listening-answer'])
export const RECENT_GROUP_CAP = 12
export const LISTENING_ANSWER_CAP = 500
export const LISTENING_ANSWER_TTL_DAYS = 90
export const MAX_BATCH_ITEMS = 50
export const MAX_VALUE_BYTES = 1024
/** 客户端时间最多比服务器超前这么多，再多按服务器时间算。 */
export const MAX_CLOCK_SKEW_MS = 5 * 60_000

export const GROUP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/
export const NOTEBOOK_SCOPE_PATTERN = /^notebook:[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
export const ANSWER_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,99}\|sha256:[a-f0-9]{64}$/
export const OPTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/

const time = value => {
  const parsed = Date.parse(value ?? '')
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 同一条记录的两份（kind、scope、key 相同），返回该留下的那份。
 * 每份形如 { value, touchedAt, updatedAt? }。打平时留 a（调用方把已存的那份放在 a）。
 */
export function pickNewer(a, b) {
  if (!a) return b
  if (!b) return a
  const byTouch = time(b.touchedAt) - time(a.touchedAt)
  if (byTouch !== 0) return byTouch > 0 ? b : a
  return time(b.updatedAt) > time(a.updatedAt) ? b : a
}

/** 把客户端给的时间钳到「服务器当前时间 + 5 分钟」以内；读不懂的时间按现在算。 */
export function clampTouchedAt(touchedAt, now = new Date()) {
  const limit = now.getTime() + MAX_CLOCK_SKEW_MS
  const parsed = time(touchedAt)
  if (!parsed) return now.toISOString()
  return new Date(Math.min(parsed, limit)).toISOString()
}
