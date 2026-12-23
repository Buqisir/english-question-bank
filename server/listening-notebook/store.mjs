import { recordCommunityUsageSafely } from '../community/usageStore.mjs'
import { randomBytes, randomUUID } from 'node:crypto'
import { createOnce } from '../user-data/createRequests.mjs'

export function ensureListeningNotebookDatabaseShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS listening_notebooks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      share_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_listening_notebooks_user ON listening_notebooks(user_id, updated_at);
    CREATE TABLE IF NOT EXISTS listening_notebook_items (
      id TEXT PRIMARY KEY,
      notebook_id TEXT NOT NULL REFERENCES listening_notebooks(id) ON DELETE CASCADE,
      paper_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      version_name TEXT NOT NULL,
      source_asset_version INTEGER NOT NULL,
      publication_digest TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      position INTEGER NOT NULL,
      added_at TEXT NOT NULL,
      removed_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_listening_notebook_active_source
      ON listening_notebook_items(notebook_id, paper_id, group_id, question_id) WHERE removed_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_listening_notebook_position ON listening_notebook_items(notebook_id, position);
  `)
  const hasShareId = () => db.prepare('PRAGMA table_info(listening_notebooks)').all().some(column => column.name === 'share_id')
  if (!hasShareId()) {
    transaction(db, 'BEGIN IMMEDIATE', () => {
      if (!hasShareId()) db.exec('ALTER TABLE listening_notebooks ADD COLUMN share_id TEXT')
      ensureShareIndex(db)
    })
  } else ensureShareIndex(db)
}

function ensureShareIndex(db) {
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_listening_notebooks_share
    ON listening_notebooks(share_id) WHERE share_id IS NOT NULL`)
}

export function notebookError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

function notFound() {
  return notebookError(404, 'LISTENING_NOTEBOOK_NOT_FOUND', '找不到听力题本或题目。')
}

export function shareUnavailable() {
  return notebookError(409, 'LISTENING_NOTEBOOK_SHARE_UNAVAILABLE', '题本包含暂不能分享的题目，或题目刚刚变更。请刷新后重试。')
}

function transaction(db, begin, action) {
  db.exec(begin)
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

const notebookSummaries = `SELECT n.id, n.name, n.created_at AS createdAt, n.updated_at AS updatedAt,
  (SELECT COUNT(*) FROM listening_notebook_items i WHERE i.notebook_id = n.id AND i.removed_at IS NULL) AS itemCount
  FROM listening_notebooks n WHERE n.user_id = ?`

function activeItems(db, id) {
  return db.prepare(`SELECT * FROM listening_notebook_items
    WHERE notebook_id = ? AND removed_at IS NULL ORDER BY position`).all(id)
}

export function readSharedNotebook(db, shareId) {
  return transaction(db, 'BEGIN', () => {
    const notebook = db.prepare('SELECT id, name FROM listening_notebooks WHERE share_id = ?').get(shareId)
    if (!notebook) return null
    const rows = activeItems(db, notebook.id)
    return { notebook: { ...notebook, itemCount: rows.length }, rows }
  })
}

export function listeningNotebookStore(db, userId) {
  function notebook(id) {
    const result = db.prepare(`${notebookSummaries} AND n.id = ?`).get(userId, id)
    if (!result) throw notFound()
    return result
  }

  function ownedShareId(id) {
    const row = db.prepare('SELECT share_id FROM listening_notebooks WHERE id = ? AND user_id = ?').get(id, userId)
    if (!row) throw notFound()
    return row.share_id
  }

  function activeSource(id, paperId, groupId, questionId) {
    return db.prepare(`SELECT * FROM listening_notebook_items WHERE notebook_id = ?
      AND paper_id = ? AND group_id = ? AND question_id = ? AND removed_at IS NULL`).get(id, paperId, groupId, questionId)
  }

  function mutateItems(id, action) {
    return transaction(db, 'BEGIN IMMEDIATE', () => {
      notebook(id)
      const timestamp = new Date().toISOString()
      const { result, changed } = action(timestamp)
      if (changed) db.prepare('UPDATE listening_notebooks SET updated_at = ? WHERE id = ? AND user_id = ?')
        .run(timestamp, id, userId)
      return result
    })
  }

  return {
    list: () => db.prepare(`${notebookSummaries} ORDER BY n.updated_at DESC, n.id`).all(userId),
    detail: id => transaction(db, 'BEGIN', () => ({
      notebook: { ...notebook(id), shareId: ownedShareId(id) },
      rows: activeItems(db, id),
    })),
    notebook,
    createShare(id, checkedRows) {
      return transaction(db, 'BEGIN IMMEDIATE', () => {
        const shareId = ownedShareId(id)
        const rows = activeItems(db, id)
        if (rows.length !== checkedRows.length || rows.some((row, index) => row.id !== checkedRows[index].id)) {
          throw shareUnavailable()
        }
        if (shareId) return shareId
        const token = randomBytes(32).toString('base64url')
        db.prepare(`UPDATE listening_notebooks SET share_id = ?
          WHERE id = ? AND user_id = ? AND share_id IS NULL`).run(token, id, userId)
        return token
      })
    },
    revokeShare(id) {
      if (!db.prepare('UPDATE listening_notebooks SET share_id = NULL WHERE id = ? AND user_id = ?')
        .run(id, userId).changes) throw notFound()
    },
    create(name, { requestId = null } = {}) {
      return createOnce(db, { userId, requestId, kind: 'listening-notebook' }, {
        create() {
          const id = randomUUID()
          const timestamp = new Date().toISOString()
          db.prepare('INSERT INTO listening_notebooks (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
            .run(id, userId, name, timestamp, timestamp)
          return { id, name, itemCount: 0, createdAt: timestamp, updatedAt: timestamp }
        },
        load: id => db.prepare(`${notebookSummaries} AND n.id = ?`).get(userId, id),
      }).result
    },
    rename(id, name) {
      return transaction(db, 'BEGIN IMMEDIATE', () => {
        const result = db.prepare('UPDATE listening_notebooks SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?')
          .run(name, new Date().toISOString(), id, userId)
        if (!result.changes) throw notFound()
        return notebook(id)
      })
    },
    delete(id) {
      if (!db.prepare('DELETE FROM listening_notebooks WHERE id = ? AND user_id = ?').run(id, userId).changes) throw notFound()
    },
    add(id, selections) {
      return mutateItems(id, (timestamp) => {
        const next = db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS position
          FROM listening_notebook_items WHERE notebook_id = ?`).get(id)
        let position = next.position
        const insert = db.prepare(`INSERT INTO listening_notebook_items
          (id, notebook_id, paper_id, group_id, question_id, version_name, source_asset_version,
            publication_digest, snapshot_json, position, added_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
        const rows = new Map()
        let addedCount = 0
        for (const selection of selections) {
          const { source, question, paperTitle } = selection
          const { paperId, groupId, questionId, versionName, sourceAssetVersion, publicationDigest } = source
          const existing = activeSource(id, paperId, groupId, questionId)
          const row = existing || insert.get(randomUUID(), id, paperId, groupId, questionId, versionName,
            sourceAssetVersion, publicationDigest, JSON.stringify({ question, paperTitle }), position++, timestamp)
          if (!existing) {
            addedCount++
            // 社区「N 人用过」（ADR-0029）：收进题本算用过这份卷和这个题组。
            recordCommunityUsageSafely(db, { userId, entries: [{ paperId, groupId }], source: 'notebook' })
          }
          rows.set(row.id, { row, selection })
        }
        return { result: { rows: [...rows.values()], addedCount }, changed: addedCount > 0 }
      })
    },
    remove(id, itemId) {
      mutateItems(id, (timestamp) => {
        const remove = db.prepare(`UPDATE listening_notebook_items SET removed_at = ?
          WHERE notebook_id = ? AND id = ? AND removed_at IS NULL`)
        if (!remove.run(timestamp, id, itemId).changes) throw notFound()
        return { changed: true }
      })
    },
    // One item of this user's notebook, removed or not (BUB-554 restore targets).
    item(id, itemId) {
      notebook(id)
      return db.prepare('SELECT * FROM listening_notebook_items WHERE notebook_id = ? AND id = ?').get(id, itemId) ?? null
    },
    restore(id, itemId) {
      return mutateItems(id, () => {
        const row = db.prepare('SELECT * FROM listening_notebook_items WHERE notebook_id = ? AND id = ?').get(id, itemId)
        if (!row) throw notFound()
        if (row.removed_at === null) return { result: row, changed: false }
        if (activeSource(id, row.paper_id, row.group_id, row.question_id)) {
          throw notebookError(409, 'LISTENING_NOTEBOOK_ITEM_ALREADY_ADDED', '这道题已重新加入题本。')
        }
        db.prepare('UPDATE listening_notebook_items SET removed_at = NULL WHERE notebook_id = ? AND id = ?').run(id, itemId)
        return { result: row, changed: true }
      })
    },
    move(id, itemId, direction) {
      return mutateItems(id, () => {
        const orderedPositions = db.prepare(`SELECT id, position FROM listening_notebook_items
          WHERE notebook_id = ? AND removed_at IS NULL ORDER BY position`)
        const rows = orderedPositions.all(id)
        const index = rows.findIndex(row => row.id === itemId)
        if (index === -1) throw notFound()
        const current = rows[index]
        const adjacent = rows[index + (direction === 'up' ? -1 : 1)]
        if (adjacent) {
          const setPosition = db.prepare('UPDATE listening_notebook_items SET position = ? WHERE notebook_id = ? AND id = ?')
          setPosition.run(adjacent.position, id, current.id)
          setPosition.run(current.position, id, adjacent.id)
        }
        const positions = adjacent ? orderedPositions.all(id) : rows
        return { result: positions, changed: Boolean(adjacent) }
      })
    },
  }
}
