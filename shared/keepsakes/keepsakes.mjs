// 小海湾纪念物（人文关怀 K1，2026-12-10）：前后端共用的常量和算法。
// 规划：Fable 线程「规划全站人文关怀点」，方案 https://claude.ai/artifact/Q1KurPMiXZt3712ZYr1v6o 。
// 八条底线里和数据有关的几条落在这里：记事不记分（没有总数、等级）、只增不减永不枯（花按日历长，来不来都长）、
// 花的样子不存（由种下那天和今天算出来）。

/** 一期五种 + 二期两种（学期巨藻、老师的扁石）+ 花田四种（2026-12-22：听力、生词、题本、字帖，只种花、没有物件）。只在代码里校验，表上不加 CHECK（SQLite 改 CHECK 要重建表）。 */
export const KEEPSAKE_KINDS = Object.freeze(['stone', 'flower', 'scallop', 'starfish', 'clam', 'kelp', 'flatstone', 'listen', 'word', 'notebook', 'copybook'])

/** 发放规则版本：规则（来源、上限、合并口径）变了就加一，旧纪念物保留当时的版本号。 */
export const KEEPSAKE_RULE_VERSION = 1

/**
 * 「一天」按用户本地日切（同日同卷一枚扇贝、一天最多一只蛤、清单里的日期）：页面在请求头带 IANA 时区，
 * 拿不到或不合法时才回退到这个时区（规划线程 2026-12-10 定：学生也在东南亚和美洲）。
 */
export const KEEPSAKE_FALLBACK_TIME_ZONE = 'Asia/Shanghai'
export const KEEPSAKE_TIME_ZONE_HEADER = 'x-eqb-time-zone'

/** 画里最多放几件（更早的只在清单里）。 */
export const COVE_SCENE_MAX = 24

/** 花：从种下那天起连续长，第 21 天开满，只看日历。 */
export const FLOWER_FULL_DAYS = 21

const dayFormatters = new Map()

/** 合法的 IANA 时区原样返回，否则 null。 */
export function normalizeTimeZone(value) {
  if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(value)) return null
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
  } catch {
    return null
  }
}

/** ISO 时间 → 该时区的 YYYY-MM-DD。 */
export function keepsakeDay(iso, timeZone = KEEPSAKE_FALLBACK_TIME_ZONE) {
  const date = iso instanceof Date ? iso : new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  if (!dayFormatters.has(timeZone)) {
    dayFormatters.set(timeZone, new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }))
  }
  return dayFormatters.get(timeZone).format(date)
}

function dayNumber(day) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '')
  return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000 : null
}

/** 两个 YYYY-MM-DD 相差几天（b - a）。 */
export function daysBetween(a, b) {
  const from = dayNumber(a)
  const to = dayNumber(b)
  return from === null || to === null ? null : to - from
}

/**
 * 花长到哪了：days = 种下以来的天数，t = min(1, days / 21) 给画面用（连续生长）。
 * 只增不减：today 早于种下那天（换了时区、时钟不准）时按 0，永远不会「枯」。
 */
export function flowerGrowth(plantedDay, today) {
  const raw = daysBetween(plantedDay, today)
  const days = raw === null || raw < 0 ? 0 : raw
  return { days, t: Math.min(1, days / FLOWER_FULL_DAYS) }
}

/** 清单文案用的四档：刚冒芽（<6 天）、打苞了（<12）、正在开（<21）、开满了。 */
export function flowerStageLabel(days) {
  if (days < 6) return 'sprout'
  if (days < 12) return 'bud'
  if (days < FLOWER_FULL_DAYS) return 'opening'
  return 'full'
}
