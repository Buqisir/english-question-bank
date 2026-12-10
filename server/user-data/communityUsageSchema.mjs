// 社区「N 人用过」台账的建表和回填（ADR-0029）。
// 放在 server/user-data/（AGENTS.md 保护路径）里：改这里的 schema 或回填，部署会按 migration 处理，
// 先拍数据库快照。读写逻辑在 server/community/usageStore.mjs。
import { ownershipReady, ownershipState } from '../paper-canonical/groupOwnership.mjs'
import { hasTable, isCommunityGroupId, isCommunityPaperId, resolveGroupPaperIds } from '../community/usageStore.mjs'

// 回填版本：改了回填口径就加一，下次启动重新补一遍（INSERT OR IGNORE，补不出重复）。
export const USAGE_BACKFILL_VERSION = 1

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
  // 题组归属索引没就绪时不回填、不记「已补」：否则草稿卷里的题组只能补出题组级的行，之后也不会再补。
  if (bankDb && hasTable(userDb, 'draft_paper_items')
    && userDb.prepare('SELECT 1 FROM draft_paper_items LIMIT 1').get()
    && !ownershipReady(ownershipState(bankDb))) {
    return { skipped: true, deferred: true, inserted: 0 }
  }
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
