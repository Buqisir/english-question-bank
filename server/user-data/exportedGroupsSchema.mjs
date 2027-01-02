// 「我用过的题」（BUB-807）：每人导出过哪些题组。建表和补旧数据放在 server/user-data/（AGENTS.md 保护路径），
// 改这里部署会按 migration 处理，先拍快照。读写逻辑和「怎样算用过」在 server/used-groups/usedGroups.mjs。

export function ensureExportedGroupsShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS exported_groups (
      user_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      first_at TEXT NOT NULL,
      last_at TEXT NOT NULL,
      PRIMARY KEY (user_id, group_id)
    ) WITHOUT ROWID;
  `)
}

// 上线前导出过的草稿卷：last_printed_at 只在真正导出时更新，所以最后一次导出之前就在卷里的题组都导出过
// （含已删的草稿卷）。导出以后又移走或换掉的题没有记录，补不回来。
// INSERT OR IGNORE，可以重复跑：每次启动跑一遍，哪次导出没记上也会在这里补上。
export function backfillExportedGroups(db) {
  return Number(db.prepare(`
    INSERT OR IGNORE INTO exported_groups (user_id, group_id, first_at, last_at)
    SELECT draft.user_id, item.group_id,
      strftime('%Y-%m-%dT%H:%M:%fZ', MIN(draft.last_printed_at)), strftime('%Y-%m-%dT%H:%M:%fZ', MAX(draft.last_printed_at))
    FROM draft_papers draft JOIN draft_paper_items item ON item.draft_paper_id = draft.id
    WHERE draft.last_printed_at IS NOT NULL AND datetime(item.created_at) <= datetime(draft.last_printed_at)
    GROUP BY draft.user_id, item.group_id
  `).run().changes)
}
