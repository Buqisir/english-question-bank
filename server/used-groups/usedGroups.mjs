// 找题「不看用过的」（BUB-807）：本人用过哪些题。只按 user_id 读写本人的行（ADR-0014）。

// 草稿卷导出成功时记一笔。旁路：记不上只警告，不影响导出（下次启动的 backfillExportedGroups 会补）。
export function recordExportedGroupsSafely(db, { userId, groupIds, now = new Date() }) {
  try {
    const at = now.toISOString()
    // 一条语句写完：要么全记上，要么全没记，不会只记一部分。
    db.prepare(`
      INSERT INTO exported_groups (user_id, group_id, first_at, last_at)
      SELECT DISTINCT ?, value, ?, ? FROM json_each(?) WHERE value <> ''
      ON CONFLICT (user_id, group_id) DO UPDATE SET last_at = MAX(last_at, excluded.last_at)
    `).run(userId, at, at, JSON.stringify(groupIds.filter(Boolean)))
  } catch (error) {
    console.warn(`[used-groups] export not recorded: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// 「怎样算用过」只写在这一处。现在：题组随草稿卷导出过，或者下载过它所在整卷的 PDF（paperIds 里的卷，整卷的题都算）。
// 只放进草稿卷不算。要改成「放进草稿卷就算」，把 groupIds 的来源换成 community_usage 里 source = 'draft' 的行。
export function readUsedGroups(db, userId) {
  return {
    groupIds: db.prepare('SELECT group_id FROM exported_groups WHERE user_id = ? ORDER BY group_id').all(userId).map(row => row.group_id),
    paperIds: db.prepare(`SELECT paper_id FROM community_usage
      WHERE user_id = ? AND group_id = '' AND source = 'pdf' ORDER BY paper_id`).all(userId).map(row => row.paper_id),
  }
}
