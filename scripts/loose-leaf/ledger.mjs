// 活页的小库：哪一版卷拆成了活页，要用 blob 存储里的哪些内容（BUB-759）。
// 放在 import-ops 旁边单独一个库：发布进程写 import-ops 不等锁，往那边加东西会把一次发布撞成「忙」。
// 清理没人用的 blob 时要翻这个库，所以这里只引很轻的模块；清单是文字列，每个校验值带 sha256: 前缀，否则清理认不出来。
import { existsSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** 存过活页的标记，和 .prune-policy.json 放一起。标记在而小库不在，说明小库丢了，清理要整个停下。 */
export const LOOSE_LEAF_MARKER = '.loose-leaf.json'
// 按真实路径找旁边：发布目录里的 import-ops.sqlite 可能只是链接，小库不能落在会换掉的发布目录里。
export const looseLeafDbPath = opsDbPath => path.join(path.dirname(realpathSync(opsDbPath)), 'loose-leaf.sqlite')

const lost = (dbPath, marker) => Object.assign(new Error(
  `存过活页（${marker}），活页的小库 ${dbPath} 却不在。先找回小库；确定不要了，再删标记。`), { code: 'LOOSE_LEAF_LEDGER_MISSING' })

/** 清理要多翻的库。删 blob 的每个脚本都从这里取，别自己拼路径。 */
export function looseLeafBlobRoots({ opsDbPath, filesRoot }) {
  const dbPath = looseLeafDbPath(opsDbPath), marker = path.join(filesRoot, LOOSE_LEAF_MARKER)
  if (existsSync(dbPath)) return [dbPath]
  if (existsSync(marker)) throw lost(dbPath, marker)
  return []
}

const bookOf = row => row && {
  revisionId: row.revision_id, paperId: row.paper_id, state: row.state, reason: row.reason, program: row.program,
  catalog: row.catalog_sha256 && { sha256: row.catalog_sha256, byteLength: row.catalog_bytes }, needs: JSON.parse(row.needs_json),
  splitAt: row.split_at, checkedAt: row.checked_at, checkResult: row.check_result, checkReason: row.check_reason,
}

export function openLedger({ opsDbPath, filesRoot, now = () => new Date() }) {
  const dbPath = looseLeafDbPath(opsDbPath), marker = path.join(filesRoot, LOOSE_LEAF_MARKER)
  if (!existsSync(dbPath) && existsSync(marker)) throw lost(dbPath, marker)
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA busy_timeout=10000')
  // split 拆成了；refused 按规矩拆不了，整本留着；failed 意外出错，下次再试。
  db.exec(`CREATE TABLE IF NOT EXISTS loose_leaf_books (
    revision_id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('split','refused','failed')),
    reason TEXT,
    program TEXT NOT NULL,
    catalog_sha256 TEXT,
    catalog_bytes INTEGER,
    needs_json TEXT NOT NULL,
    split_at TEXT NOT NULL,
    checked_at TEXT,
    check_result TEXT CHECK(check_result IN ('ok','resplit','mismatch')),
    check_reason TEXT,
    CHECK((state = 'split') = (catalog_sha256 IS NOT NULL))
  )`)
  // 先有库再有标记：中途断在这里，也不会出现「标记在、库不在」。
  if (!existsSync(marker)) {
    const partial = `${marker}.${process.pid}.tmp`
    writeFileSync(partial, `${JSON.stringify({ ledger: path.basename(dbPath), at: now().toISOString() })}\n`, { mode: 0o600 })
    renameSync(partial, marker)
  }
  const write = db.prepare(`INSERT OR REPLACE INTO loose_leaf_books
    (revision_id, paper_id, state, reason, program, catalog_sha256, catalog_bytes, needs_json, split_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const get = revisionId => bookOf(db.prepare('SELECT * FROM loose_leaf_books WHERE revision_id = ?').get(revisionId)) ?? null
  return {
    get,
    all: () => db.prepare('SELECT * FROM loose_leaf_books ORDER BY paper_id, revision_id').all().map(bookOf),
    /** `needs` 是装回这一版要用的全部内容：目录、每一页、每页带的原件。 */
    split({ revisionId, paperId, program, catalog, needs }) {
      if (!needs.every(({ sha256 }) => /^sha256:[0-9a-f]{64}$/u.test(sha256))) throw new Error('活页清单里的校验值写法不对')
      if (!needs.some(({ sha256 }) => sha256 === catalog.sha256)) throw new Error('活页清单漏了目录')
      write.run(revisionId, paperId, 'split', null, program, catalog.sha256, catalog.byteLength, JSON.stringify(needs), now().toISOString())
    },
    refused({ revisionId, paperId, program, reason }) {
      write.run(revisionId, paperId, 'refused', reason, program, null, null, '[]', now().toISOString())
    },
    /** 意外出错不动已经拆好的那一份。 */
    failed({ revisionId, paperId, program, reason }) {
      if (get(revisionId)?.state === 'split') return
      write.run(revisionId, paperId, 'failed', reason, program, null, null, '[]', now().toISOString())
    },
    checked(revisionId, { result, reason = null }) {
      db.prepare('UPDATE loose_leaf_books SET checked_at = ?, check_result = ?, check_reason = ? WHERE revision_id = ?')
        .run(now().toISOString(), result, reason, revisionId)
    },
    /** 最久没比对过的排前面，没比过的最前。 */
    toCheck: limit => db.prepare("SELECT * FROM loose_leaf_books WHERE state = 'split' ORDER BY checked_at IS NOT NULL, checked_at, split_at, revision_id LIMIT ?")
      .all(limit).map(bookOf),
    close: () => db.close(),
  }
}
