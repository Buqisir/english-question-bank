// 社区共建 C1「N 人用过」底座（ADR-0029）。
//
// community_usage 每行 = 一位成员对一份卷（或卷里一个题组）做过一次「真实使用」：
// 组进草稿卷、收进题本、下载整卷 PDF。主键 (user_id, paper_id, group_id) 让同一人重复
// 使用只算一次；group_id 为空串表示整卷级动作（下载整卷 PDF）。
//
// 这是第一张允许跨用户「读」的用户库表，只经 readCommunityUsageSummary 读出：只出人数、
// 少于 USAGE_DISPLAY_MIN 人一律返回 null（不出现 0、1、2），从不返回 user_id 或单行记录。
// 写入只按 user_id 写本人的行，和 ADR-0014 一致。
//
// 键是卷编号和题组编号，不钉版本：卷返修后人数不清零。

export const USAGE_DISPLAY_MIN = 3
export const USAGE_RECENT_DAYS = 90
export const USAGE_SOURCES = Object.freeze(['draft', 'notebook', 'pdf'])
// 回填版本：改了回填口径就加一，下次启动重新补一遍（INSERT OR IGNORE，补不出重复）。
export const USAGE_BACKFILL_VERSION = 1
// 云端/本地 Agent 做 QA 用的人类账号（AGENTS.md「Owner QA」），不算成员使用。
const QA_AGENT_USERNAME_PATTERN = 'agent-%'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const GROUP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/

export function ensureCommunityUsageShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS community_usage (
      user_id TEXT NOT NULL,
      paper_id TEXT NOT NULL DEFAULT '',
      group_id TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL CHECK (source IN ('draft', 'notebook', 'pdf')),
      account_type TEXT CHECK (account_type IS NULL OR account_type IN ('student', 'teacher')),
      first_at TEXT NOT NULL,
      last_at TEXT NOT NULL,
      PRIMARY KEY (user_id, paper_id, group_id),
      CHECK (paper_id <> '' OR group_id <> '')
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_community_usage_paper ON community_usage(paper_id, last_at) WHERE paper_id <> '';
    CREATE INDEX IF NOT EXISTS idx_community_usage_group ON community_usage(group_id, last_at) WHERE group_id <> '';
    CREATE TABLE IF NOT EXISTS community_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
}

export function isCommunityPaperId(value) {
  return typeof value === 'string' && PAPER_ID_PATTERN.test(value)
}

export function isCommunityGroupId(value) {
  return typeof value === 'string' && GROUP_ID_PATTERN.test(value)
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name))
}

// 题组 → 所属整卷（canonical 卷编号）。读题库里的归属索引；索引还没建好或没有该题组时
// 返回空，调用方只记题组级的行。一个题组被多份卷声明时每份都记。
export function resolveGroupPaperIds(bankDb, groupIds) {
  const result = new Map()
  const ids = [...new Set(groupIds.filter(isCommunityGroupId))]
  if (!bankDb || !ids.length) return result
  if (!hasTable(bankDb, 'paper_group_ownership_claims') || !hasTable(bankDb, 'paper_group_ownership_coverage')) return result
  for (let start = 0; start < ids.length; start += 400) {
    const batch = ids.slice(start, start + 400)
    const rows = bankDb.prepare(`
      SELECT DISTINCT claim.group_id, cover.paper_id
      FROM paper_group_ownership_claims claim
      JOIN paper_group_ownership_coverage cover ON cover.id = claim.coverage_id
      WHERE cover.source_kind = 'canonical' AND claim.group_id IN (${batch.map(() => '?').join(', ')})
    `).all(...batch)
    for (const row of rows) {
      if (!isCommunityPaperId(row.paper_id)) continue
      if (!result.has(row.group_id)) result.set(row.group_id, [])
      result.get(row.group_id).push(row.paper_id)
    }
  }
  return result
}

function upsertUsage(userDb, { userId, paperId, groupId, source, at }) {
  userDb.prepare(`
    INSERT INTO community_usage (user_id, paper_id, group_id, source, first_at, last_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, paper_id, group_id) DO UPDATE SET last_at = MAX(last_at, excluded.last_at)
  `).run(userId, paperId, groupId, source, at, at)
}

// 记一次使用。entries: [{ paperId?, groupId? }]；只有 groupId 时用 bankDb 查它属于哪份卷。
// 只写本人的行；参数不合格的条目跳过，不抛错——记数是旁路，不能拦住组卷、收题本、下载。
export function recordCommunityUsage(userDb, { userId, entries, source, bankDb = null, now = new Date() }) {
  if (typeof userId !== 'string' || !userId) throw new Error('recordCommunityUsage: userId is required')
  if (!USAGE_SOURCES.includes(source)) throw new Error(`recordCommunityUsage: unknown source ${source}`)
  const at = now.toISOString()
  const needPaper = entries.filter(entry => !entry?.paperId && isCommunityGroupId(entry?.groupId)).map(entry => entry.groupId)
  const owners = needPaper.length ? resolveGroupPaperIds(bankDb, needPaper) : new Map()
  let written = 0
  for (const entry of entries) {
    const groupId = isCommunityGroupId(entry?.groupId) ? entry.groupId : ''
    const paperIds = isCommunityPaperId(entry?.paperId) ? [entry.paperId] : (groupId ? owners.get(groupId) ?? [] : [])
    if (!groupId && !paperIds.length) continue
    if (!paperIds.length) {
      upsertUsage(userDb, { userId, paperId: '', groupId, source, at })
      written++
      continue
    }
    for (const paperId of paperIds) {
      upsertUsage(userDb, { userId, paperId, groupId, source, at })
      written++
    }
  }
  return written
}

// 旁路记数：失败只记一行警告，不影响调用方的主操作。
export function recordCommunityUsageSafely(userDb, input) {
  try {
    return recordCommunityUsage(userDb, input)
  } catch (error) {
    console.warn(`[community] usage not recorded (${input?.source}): ${error instanceof Error ? error.message : String(error)}`)
    return 0
  }
}

export function hasUsedPaper(userDb, userId, paperId) {
  if (!isCommunityPaperId(paperId) || !userId) return false
  return Boolean(userDb.prepare('SELECT 1 FROM community_usage WHERE user_id = ? AND paper_id = ? LIMIT 1').get(userId, paperId))
}

export function hasUsedGroup(userDb, userId, groupId) {
  if (!isCommunityGroupId(groupId) || !userId) return false
  return Boolean(userDb.prepare('SELECT 1 FROM community_usage WHERE user_id = ? AND group_id = ? LIMIT 1').get(userId, groupId))
}

// 只算人类成员：排除导题账号（account_kind = import_agent）和 Agent QA 账号（agent-*）。
// 有账号的库（强制登录）只数 users 里还在的账号：账号删了，它留下的行不再算人。
// 没有账号的库（开放模式）只有 'local' 一位，照旧算一人。
// TODO（账号类型底座上线后）：改成按账号标记排除 QA 账号，不再靠用户名前缀。
function countedUsersJoin(db) {
  if (!hasTable(db, 'users') || !db.prepare('SELECT 1 FROM users LIMIT 1').get()) return { join: '', where: '' }
  return {
    join: 'JOIN users member ON member.id = usage.user_id',
    where: `AND member.account_kind = 'human' AND member.username NOT LIKE '${QA_AGENT_USERNAME_PATTERN}'`,
  }
}

// 题组在台账里记到过哪些卷（给汇总接口做可见性判断：卷不可读，题组也不出数）。
export function usagePaperIdsForGroups(db, groupIds) {
  const result = new Map()
  const ids = [...new Set(groupIds.filter(isCommunityGroupId))]
  if (!ids.length || !hasTable(db, 'community_usage')) return result
  for (let start = 0; start < ids.length; start += 400) {
    const batch = ids.slice(start, start + 400)
    const rows = db.prepare(`SELECT DISTINCT group_id, paper_id FROM community_usage
      WHERE paper_id <> '' AND group_id IN (${batch.map(() => '?').join(', ')})`).all(...batch)
    for (const row of rows) {
      if (!result.has(row.group_id)) result.set(row.group_id, [])
      result.get(row.group_id).push(row.paper_id)
    }
  }
  return result
}

function shown(count) {
  return count >= USAGE_DISPLAY_MIN ? count : null
}

function summarize(db, column, ids, recentSince) {
  const result = {}
  if (!ids.length || !hasTable(db, 'community_usage')) return result
  const { join, where } = countedUsersJoin(db)
  for (let start = 0; start < ids.length; start += 400) {
    const batch = ids.slice(start, start + 400)
    const rows = db.prepare(`
      SELECT usage.${column} AS id,
        COUNT(DISTINCT usage.user_id) AS total,
        COUNT(DISTINCT CASE WHEN usage.last_at >= ? THEN usage.user_id END) AS recent
      FROM community_usage usage
      ${join}
      WHERE usage.${column} IN (${batch.map(() => '?').join(', ')}) ${where}
      GROUP BY usage.${column}
    `).all(recentSince, ...batch)
    for (const row of rows) {
      const total = shown(Number(row.total))
      if (total === null) continue
      result[row.id] = { usedBy: total, usedByRecent: shown(Number(row.recent)) }
    }
  }
  return result
}

// 跨用户只读汇总（ADR-0029）：输入卷编号、题组编号，返回满门槛的人数。
// 不满门槛的编号不出现在结果里；结果里没有任何 user_id。
export function readCommunityUsageSummary(userDb, { paperIds = [], groupIds = [], now = new Date() } = {}) {
  const papers = [...new Set(paperIds.filter(isCommunityPaperId))]
  const groups = [...new Set(groupIds.filter(isCommunityGroupId))]
  const recentSince = new Date(now.getTime() - USAGE_RECENT_DAYS * 86_400_000).toISOString()
  return {
    threshold: USAGE_DISPLAY_MIN,
    recentDays: USAGE_RECENT_DAYS,
    papers: summarize(userDb, 'paper_id', papers, recentSince),
    groups: summarize(userDb, 'group_id', groups, recentSince),
  }
}

function toIso(value, fallback) {
  if (typeof value !== 'string' || !value) return fallback
  // SQLite datetime('now') 写的是 'YYYY-MM-DD HH:MM:SS'（UTC），统一成 ISO。
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}.000Z` : value
  return Number.isNaN(Date.parse(iso)) ? fallback : new Date(iso).toISOString()
}

// 上线前的存量：草稿卷里的题组（含已删的草稿卷——组进过就算用过）和听力题本里的题。
// 整卷 PDF 下载以前没有按人留记录，无从回填，从上线起开始记。
// 幂等：INSERT OR IGNORE 只补缺的行，补过一次后按 USAGE_BACKFILL_VERSION 跳过。
export function backfillCommunityUsage(userDb, bankDb, { now = new Date() } = {}) {
  ensureCommunityUsageShape(userDb)
  const done = userDb.prepare("SELECT value FROM community_meta WHERE key = 'usage_backfill_version'").get()
  if (Number(done?.value) >= USAGE_BACKFILL_VERSION) return { skipped: true, inserted: 0 }
  const fallback = now.toISOString()
  const draftRows = hasTable(userDb, 'draft_paper_items') ? userDb.prepare(`
    SELECT d.user_id, i.group_id, MIN(i.created_at) AS first_at, MAX(i.created_at) AS last_at
    FROM draft_paper_items i JOIN draft_papers d ON d.id = i.draft_paper_id
    GROUP BY d.user_id, i.group_id
  `).all() : []
  const notebookRows = hasTable(userDb, 'listening_notebook_items') ? userDb.prepare(`
    SELECT n.user_id, i.paper_id, i.group_id, MIN(i.added_at) AS first_at, MAX(i.added_at) AS last_at
    FROM listening_notebook_items i JOIN listening_notebooks n ON n.id = i.notebook_id
    GROUP BY n.user_id, i.paper_id, i.group_id
  `).all() : []
  const owners = resolveGroupPaperIds(bankDb, draftRows.map(row => row.group_id))
  const insert = userDb.prepare(`
    INSERT OR IGNORE INTO community_usage (user_id, paper_id, group_id, source, first_at, last_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  let inserted = 0
  userDb.exec('BEGIN IMMEDIATE')
  try {
    for (const row of draftRows) {
      if (!row.user_id || !isCommunityGroupId(row.group_id)) continue
      const papers = owners.get(row.group_id) ?? ['']
      for (const paperId of papers) {
        inserted += Number(insert.run(row.user_id, paperId, row.group_id, 'draft',
          toIso(row.first_at, fallback), toIso(row.last_at, fallback)).changes)
      }
    }
    for (const row of notebookRows) {
      if (!row.user_id || !isCommunityPaperId(row.paper_id)) continue
      const groupId = isCommunityGroupId(row.group_id) ? row.group_id : ''
      inserted += Number(insert.run(row.user_id, row.paper_id, groupId, 'notebook',
        toIso(row.first_at, fallback), toIso(row.last_at, fallback)).changes)
    }
    userDb.prepare(`INSERT INTO community_meta (key, value) VALUES ('usage_backfill_version', ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run(String(USAGE_BACKFILL_VERSION))
    userDb.exec('COMMIT')
  } catch (error) {
    userDb.exec('ROLLBACK')
    throw error
  }
  return { skipped: false, inserted, draftPairs: draftRows.length, notebookPairs: notebookRows.length }
}
