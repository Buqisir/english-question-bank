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

  function touch(timestamp, ...ids) {
    const update = db.prepare('UPDATE listening_notebooks SET updated_at = ? WHERE id = ? AND user_id = ?')
    for (const id of ids) update.run(timestamp, id, userId)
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
            sourceAssetVersion, publicationDigest,
            // segmentId：题本列表按段画进度格时不用打开卷子（state.mjs notebookUnits）。
            JSON.stringify({ question, paperTitle, segmentId: selection.audio?.segmentId ?? selection.material?.segmentId ?? null }), position++, timestamp)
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
    /** 按给的顺序重排整本。必须正好是现在题本里的全部条目，只在它们占着的位置里换，移出的条目位置不动。 */
    reorder(id, itemIds) {
      return mutateItems(id, () => {
        const rows = activeItems(db, id)
        const wanted = new Set(itemIds)
        if (rows.length !== itemIds.length || rows.some(row => !wanted.has(row.id))) {
          throw notebookError(409, 'LISTENING_NOTEBOOK_ORDER_CONFLICT', '题本刚在别处改过，请重新打开。')
        }
        const setPosition = db.prepare('UPDATE listening_notebook_items SET position = ? WHERE notebook_id = ? AND id = ?')
        const positions = itemIds.map((itemId, index) => ({ id: itemId, position: rows[index].position }))
        const changed = positions.some((item, index) => item.id !== rows[index].id)
        if (changed) for (const item of positions) setPosition.run(item.position, id, item.id)
        return { result: positions, changed }
      })
    },
    /**
     * 换到别的题本：从这本移出、放进那本，一笔做完。to = { notebookId } 或 { name }（新建一本）。
     * 移过去的保持原来的先后，排在那本最后；版本和快照照搬，原题更新过或暂时打不开的也能换。
     * moved 里 newItemId 为 null：那本里本来就有这道题，只从这本移出。
     */
    transfer(id, itemIds, to) {
      return transaction(db, 'BEGIN IMMEDIATE', () => {
        notebook(id)
        const wanted = new Set(itemIds)
        const rows = activeItems(db, id).filter(row => wanted.has(row.id))
        if (rows.length !== wanted.size) throw notebookError(409, 'LISTENING_NOTEBOOK_ORDER_CONFLICT', '题本刚在别处改过，请重新打开。')
        const timestamp = new Date().toISOString()
        const target = to.name === undefined ? notebook(to.notebookId).id : randomUUID()
        if (target === id) throw notebookError(400, 'LISTENING_NOTEBOOK_REQUEST_INVALID', '已经在这本题本里了。')
        if (to.name !== undefined) {
          db.prepare('INSERT INTO listening_notebooks (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
            .run(target, userId, to.name, timestamp, timestamp)
        }
        let position = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM listening_notebook_items WHERE notebook_id = ?').get(target).next
        const insert = db.prepare(`INSERT INTO listening_notebook_items
          (id, notebook_id, paper_id, group_id, question_id, version_name, source_asset_version, publication_digest, snapshot_json, position, added_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        const remove = db.prepare('UPDATE listening_notebook_items SET removed_at = ? WHERE id = ?')
        const moved = rows.map(row => {
          remove.run(timestamp, row.id)
          if (activeSource(target, row.paper_id, row.group_id, row.question_id)) return { itemId: row.id, newItemId: null }
          const newItemId = randomUUID()
          insert.run(newItemId, target, row.paper_id, row.group_id, row.question_id, row.version_name, row.source_asset_version,
            row.publication_digest, row.snapshot_json, position++, timestamp)
          return { itemId: row.id, newItemId }
        })
        touch(timestamp, id, target)
        return { notebook: notebook(target), created: to.name !== undefined, moved }
      })
    },
    /**
     * 撤销换题本：把 transfer 的回执交回来。重复交不报错，也不多删：放回过的跳过，那边已经拿掉的跳过。
     * 那次新建的题本，只有确实是同一笔建的、里面没有别的条目、没分享过，才一并删掉。
     */
    undoTransfer(id, { notebookId: target, created, moved }) {
      return transaction(db, 'BEGIN IMMEDIATE', () => {
        notebook(id)
        const timestamp = new Date().toISOString()
        const itemOf = db.prepare('SELECT * FROM listening_notebook_items WHERE id = ? AND notebook_id = ?')
        const restore = db.prepare('UPDATE listening_notebook_items SET removed_at = NULL WHERE id = ?')
        const remove = db.prepare('UPDATE listening_notebook_items SET removed_at = ? WHERE id = ? AND removed_at IS NULL')
        const book = db.prepare('SELECT * FROM listening_notebooks WHERE id = ? AND user_id = ?').get(target, userId)
        for (const { itemId, newItemId } of moved) {
          const source = itemOf.get(itemId, id)
          if (!source) throw notFound()
          const copy = book && newItemId ? itemOf.get(newItemId, target) : null
          if (copy && (copy.paper_id !== source.paper_id || copy.group_id !== source.group_id || copy.question_id !== source.question_id)) {
            throw notebookError(400, 'LISTENING_NOTEBOOK_REQUEST_INVALID', '撤销的内容对不上。')
          }
          if (source.removed_at !== null) {
            if (activeSource(id, source.paper_id, source.group_id, source.question_id)) {
              throw notebookError(409, 'LISTENING_NOTEBOOK_ITEM_ALREADY_ADDED', '这道题已重新加入题本。')
            }
            restore.run(source.id)
          }
          if (copy) remove.run(timestamp, copy.id)
        }
        const mine = new Set(moved.map(item => item.newItemId))
        const rows = book ? db.prepare('SELECT id, added_at, removed_at FROM listening_notebook_items WHERE notebook_id = ?').all(target) : []
        const deleted = Boolean(book && created && !book.share_id && rows.length
          && rows.every(row => mine.has(row.id) && row.removed_at !== null && row.added_at === book.created_at))
        if (deleted) db.prepare('DELETE FROM listening_notebooks WHERE id = ? AND user_id = ?').run(target, userId)
        touch(timestamp, id, ...(book && !deleted ? [target] : []))
        return { restored: moved.map(item => item.itemId), deleted }
      })
    },
  }
}
