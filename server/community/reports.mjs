// 成员纠错（社区共建 C3，T3「让成员报告题目问题」，2026-12-10）。
//
// 一张收件表 member_reports，放在用户库：成员在整卷页 / 题组详情页报告一道题的问题，
// 导题 Agent（import_agent 账号）和 Owner 按走查返修流程核对、修好后结案；
// 报告人在个人空间「今天」看到一行回音，卷页底部显示「感谢 N 位成员纠错」（只出人数）。
//
// 规则（规划线程 2026-12-10 定）：
// - 只对这份卷对该账号可读且是 public 的卷开放；每号滚动 24 小时最多 20 条；
//   同人、同卷、同题、同类型还没结案的，合并成一条（后一次覆盖位置和说明，次数 +1）。
// - 说明（note）只有 Owner 和 import_agent 账号读得到；报告人自己的列表里也不回显别人的东西。
// - 回音只在修好的版本真的上线（当前 public 版本 ≥ fixed_in_source_version）以后才出；
//   「核对后没改」（declined）也回一行，不演致谢动效。duplicate 跟着它合并去的那条走，不单独回。
import { randomUUID } from 'node:crypto'

export const MEMBER_REPORT_KINDS = Object.freeze(['answer', 'text', 'audio', 'layout', 'analysis'])
export const MEMBER_REPORT_STATUSES = Object.freeze(['open', 'fixed', 'changed', 'declined', 'duplicate'])
export const MEMBER_REPORT_DAILY_LIMIT = 20
export const MEMBER_REPORT_NOTE_MAX = 200
export const MEMBER_REPORT_QUOTE_MAX = 300
export const MEMBER_REPORT_LABEL_MAX = 80

export function ensureMemberReportsShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_reports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      question_id TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('answer', 'text', 'audio', 'layout', 'analysis')),
      location_json TEXT NOT NULL DEFAULT '{}',
      note TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      source_asset_version INTEGER NOT NULL,
      times INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fixed', 'changed', 'declined', 'duplicate')),
      fixed_in_source_version INTEGER,
      resolution_note TEXT NOT NULL DEFAULT '',
      resolved_by TEXT,
      resolved_at TEXT,
      echo_seen_at TEXT,
      -- 提交时的账号类型（student / teacher），账号类型规划还没定，现在不填；纠错代码里不判断身份。
      account_type TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_member_reports_user ON member_reports(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_member_reports_status ON member_reports(status, paper_id);
    CREATE INDEX IF NOT EXISTS idx_member_reports_paper ON member_reports(paper_id, status);
  `)
}

export function memberReportError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

const invalid = message => memberReportError(400, 'MEMBER_REPORT_INVALID', message)

const PAPER_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/
const GROUP_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/
// 题号两种都有：新卷 question:<paperId>:<no>，老卷 q-2026-i-021；服务端另查它确实属于这组题。
const QUESTION_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/
const PARTS = new Set(['stem', 'option', 'passage', 'transcript', 'answer', 'analysis', 'other'])

function cleanText(value, max) {
  if (value == null) return ''
  if (typeof value !== 'string') throw invalid('文字字段格式不对。')
  // 去掉控制字符（换行保留），收掉首尾空白。
  const text = value.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim()
  if ([...text].length > max) throw invalid(`文字太长了（最多 ${max} 字）。`)
  return text
}

/** 按类型只收该收的位置字段；自动带的只限播放器时间、视图、屏宽（规划线程 2026-12-10）。 */
export function normalizeLocation(kind, location = {}) {
  if (location === null || typeof location !== 'object' || Array.isArray(location)) throw invalid('位置格式不对。')
  const out = {}
  if (location.part != null) {
    if (!PARTS.has(location.part)) throw invalid('位置格式不对。')
    out.part = location.part
  }
  if (location.option != null) {
    if (typeof location.option !== 'string' || !/^[A-G]$/.test(location.option)) throw invalid('选项格式不对。')
    out.option = location.option
  }
  const quote = cleanText(location.quote, MEMBER_REPORT_QUOTE_MAX)
  if (quote) out.quote = quote
  if (kind === 'answer' && location.suggestedAnswer != null) {
    const suggested = cleanText(location.suggestedAnswer, 40)
    if (suggested) out.suggestedAnswer = suggested
  }
  if (kind === 'audio' && location.seconds != null) {
    if (!Number.isFinite(location.seconds) || location.seconds < 0 || location.seconds > 36_000) throw invalid('时间格式不对。')
    out.seconds = Math.round(location.seconds * 10) / 10
  }
  if (kind === 'layout') {
    if (location.view != null) {
      if (typeof location.view !== 'string' || !/^[a-z-]{1,24}$/.test(location.view)) throw invalid('视图格式不对。')
      out.view = location.view
    }
    if (location.viewportWidth != null) {
      if (!Number.isSafeInteger(location.viewportWidth) || location.viewportWidth < 200 || location.viewportWidth > 10_000) {
        throw invalid('屏宽格式不对。')
      }
      out.viewportWidth = location.viewportWidth
    }
  }
  return out
}

export function normalizeReportInput(input) {
  const { paperId, groupId, questionId = null, kind, location, note, label } = input || {}
  if (typeof paperId !== 'string' || !PAPER_ID.test(paperId)) throw invalid('缺少卷子。')
  if (typeof groupId !== 'string' || !GROUP_ID.test(groupId)) throw invalid('缺少题组。')
  if (questionId !== null && (typeof questionId !== 'string' || !QUESTION_ID.test(questionId))) throw invalid('题目格式不对。')
  if (!MEMBER_REPORT_KINDS.includes(kind)) throw invalid('请选一种问题类型。')
  return {
    paperId, groupId, questionId, kind,
    location: normalizeLocation(kind, location ?? {}),
    note: cleanText(note, MEMBER_REPORT_NOTE_MAX),
    // 标签是页面拼的展示文字（卷名 + 题号/组名），太长就截断，不拒收。
    label: [...cleanText(typeof label === 'string' ? label.slice(0, 1000) : label, 1000)].slice(0, MEMBER_REPORT_LABEL_MAX).join('').trim(),
  }
}

/**
 * 记一条报告。sourceAssetVersion 是服务器查到的当前 public 版本（不信页面传的）。
 * 返回 { id, merged }。超过每日上限抛 429。
 */
export function submitMemberReport(db, userId, report, { sourceAssetVersion, now = new Date() } = {}) {
  if (!Number.isSafeInteger(sourceAssetVersion) || sourceAssetVersion < 1) throw new Error('sourceAssetVersion required')
  const stamp = now.toISOString()
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString()
  db.exec('BEGIN IMMEDIATE')
  try {
    const existing = db.prepare(`SELECT id, times FROM member_reports
      WHERE user_id = ? AND paper_id = ? AND group_id = ? AND question_id IS ? AND kind = ? AND status = 'open'
      LIMIT 1`).get(userId, report.paperId, report.groupId, report.questionId, report.kind)
    // 每日上限只数新开的报告（created_at）；并进自己已有的 open 那条只加次数，不占名额，结案也不影响。
    const recent = db.prepare(`SELECT COUNT(*) AS n FROM member_reports WHERE user_id = ? AND created_at >= ?`)
      .get(userId, since).n
    if (!existing && recent >= MEMBER_REPORT_DAILY_LIMIT) {
      throw memberReportError(429, 'MEMBER_REPORT_DAILY_LIMIT', `今天已经报告了 ${MEMBER_REPORT_DAILY_LIMIT} 条，明天再来吧。`)
    }
    let id
    let merged = false
    if (existing) {
      id = existing.id
      merged = true
      db.prepare(`UPDATE member_reports SET location_json = ?, note = CASE WHEN ? <> '' THEN ? ELSE note END,
        label = CASE WHEN ? <> '' THEN ? ELSE label END, source_asset_version = ?, times = times + 1, updated_at = ?
        WHERE id = ?`).run(JSON.stringify(report.location), report.note, report.note, report.label, report.label,
        sourceAssetVersion, stamp, id)
    } else {
      id = randomUUID()
      db.prepare(`INSERT INTO member_reports (id, user_id, paper_id, group_id, question_id, kind, location_json, note, label,
        source_asset_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, userId, report.paperId, report.groupId, report.questionId, report.kind, JSON.stringify(report.location),
          report.note, report.label, sourceAssetVersion, stamp, stamp)
    }
    db.exec('COMMIT')
    return { id, merged }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/**
 * 收件箱（只给 Owner / import_agent）：未结案的报告按「卷 → 题 → 类型」归拢，
 * 报告人数多的排前面（同一题同一类型 2 人以上排最前）。带说明；不带报告人账号，只带不可逆的序号。
 */
export function listInbox(db, { status = 'open', paperId = null, limit = 200 } = {}) {
  if (!MEMBER_REPORT_STATUSES.includes(status)) throw invalid('状态不对。')
  // 按卷取时不截（一份卷的 open 报告不会多到哪去，截了会悄悄丢新报告）；跨卷总览才按 limit。
  const rows = db.prepare(`SELECT * FROM member_reports WHERE status = ? AND (? IS NULL OR paper_id = ?)
    ORDER BY created_at LIMIT ?`).all(status, paperId, paperId, paperId ? 5000 : Math.min(Math.max(1, limit | 0), 1000))
  const buckets = new Map()
  for (const row of rows) {
    const key = JSON.stringify([row.paper_id, row.group_id, row.question_id, row.kind])
    if (!buckets.has(key)) {
      buckets.set(key, {
        paperId: row.paper_id, groupId: row.group_id, questionId: row.question_id, kind: row.kind,
        reporters: 0, reports: [],
      })
    }
    const bucket = buckets.get(key)
    bucket.reporters += 1
    bucket.reports.push({
      id: row.id, location: JSON.parse(row.location_json), note: row.note, label: row.label,
      sourceAssetVersion: row.source_asset_version, times: row.times, createdAt: row.created_at, updatedAt: row.updated_at,
    })
  }
  return [...buckets.values()].sort((a, b) => b.reporters - a.reporters
    || a.reports[0].createdAt.localeCompare(b.reports[0].createdAt))
}

/**
 * 结案：fixed 要带修好的 sourceAssetVersion（上线以后才回音）；changed = 返修后新版本里按卷面归一化也找不到报告引用的原文，
 * 不能确定是按报告修的，同样带版本号、上线后才回音，但话说「原文已更新，请再看一眼」，也不算进「感谢 N 位成员纠错」；declined 要带一句给报告人看的平和说明可省；
 * duplicate 只是内部归并。只动 open 的；返回真正改了的条数。
 */
export function resolveMemberReports(db, { ids, outcome, fixedInSourceVersion = null, resolutionNote = '', resolvedBy, now = new Date() }) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200 || ids.some(id => typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id))) {
    throw invalid('ids 要是 1 到 200 个报告编号。')
  }
  if (!['fixed', 'changed', 'declined', 'duplicate'].includes(outcome)) throw invalid('outcome 只能是 fixed / changed / declined / duplicate。')
  const versioned = outcome === 'fixed' || outcome === 'changed'
  if (versioned && (!Number.isSafeInteger(fixedInSourceVersion) || fixedInSourceVersion < 1)) {
    throw invalid(`${outcome} 要带修好的版本号 fixedInSourceVersion。`)
  }
  const note = cleanText(resolutionNote, MEMBER_REPORT_NOTE_MAX)
  const stamp = now.toISOString()
  const update = db.prepare(`UPDATE member_reports SET status = ?, fixed_in_source_version = ?, resolution_note = ?,
    resolved_by = ?, resolved_at = ?, updated_at = ? WHERE id = ? AND status = 'open'`)
  let changed = 0
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const id of ids) {
      changed += Number(update.run(outcome, versioned ? fixedInSourceVersion : null, note,
        String(resolvedBy || ''), stamp, stamp, id).changes)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { changed }
}

/**
 * 报告人自己的回音：已结案（fixed / changed 且那个版本已是线上公开版本；declined 立刻出）、还没看过的。
 * 软发布（staff）的版本成员看不到，所以按当前 public 版本现算，不看结案时间。
 * livePublicVersion(paperId) → 当前 public 的 sourceAssetVersion 或 null。
 */
export function listMyEchoes(db, userId, { livePublicVersion, limit = 20 }) {
  const rows = db.prepare(`SELECT id, paper_id, group_id, question_id, kind, label, status, fixed_in_source_version, resolved_at
    FROM member_reports WHERE user_id = ? AND status IN ('fixed', 'changed', 'declined') AND echo_seen_at IS NULL
    ORDER BY resolved_at DESC LIMIT 200`).all(userId)
  const out = []
  for (const row of rows) {
    if (row.status === 'fixed' || row.status === 'changed') {
      const live = livePublicVersion(row.paper_id)
      if (!(Number.isSafeInteger(live) && live >= row.fixed_in_source_version)) continue
    }
    out.push({
      id: row.id, paperId: row.paper_id, groupId: row.group_id, questionId: row.question_id, kind: row.kind,
      label: row.label, outcome: row.status, resolvedAt: row.resolved_at,
    })
    if (out.length >= limit) break
  }
  return out
}

export function markEchoesSeen(db, userId, ids, now = new Date()) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50 || ids.some(id => typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id))) {
    throw invalid('ids 要是 1 到 50 个报告编号。')
  }
  const update = db.prepare(`UPDATE member_reports SET echo_seen_at = ? WHERE id = ? AND user_id = ? AND echo_seen_at IS NULL`)
  let changed = 0
  for (const id of ids) changed += Number(update.run(now.toISOString(), id, userId).changes)
  return { changed }
}

/** 我报告过的（报告人自己看，不含说明以外的东西；说明是自己写的，可以回显）。 */
export function listMine(db, userId, { limit = 50 } = {}) {
  return db.prepare(`SELECT id, paper_id, group_id, question_id, kind, label, note, status, created_at, resolved_at
    FROM member_reports WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`).all(userId, Math.min(Math.max(1, limit | 0), 200))
    .map(row => ({
      id: row.id, paperId: row.paper_id, groupId: row.group_id, questionId: row.question_id, kind: row.kind,
      label: row.label, note: row.note, status: row.status, createdAt: row.created_at, resolvedAt: row.resolved_at,
    }))
}

/** 卷底致谢：修好且已上线的报告，按人去重的人数。不出名字。 */
export function countThankedReporters(db, paperId, liveVersion) {
  if (!Number.isSafeInteger(liveVersion)) return 0
  return Number(db.prepare(`SELECT COUNT(DISTINCT user_id) AS n FROM member_reports
    WHERE paper_id = ? AND status = 'fixed' AND fixed_in_source_version <= ?`).get(paperId, liveVersion).n)
}
