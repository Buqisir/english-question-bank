import { randomUUID } from 'node:crypto'

import { createOnce } from './createRequests.mjs'

// Teacher toolbox documents (字帖 first; handwriting editor phase 1 B, 2026-12-10).
// One row is one re-editable document: a tool's "recipe" JSON, from which the
// page and the PDF are both computed (shared/copybook). PDFs are not stored:
// they are rendered from the recipe on demand (planning thread decision
// 12-10, so my_space_artifacts stays untouched).
//
// This file sits under server/user-data, which both persistence-authority
// lists name (deploy/eqb-deploy-controller.mjs and scripts/lib/ampOrbDeploy.mjs),
// so a change to the DDL below deploys as a migration.
//
// Every read and write is scoped by user_id; another user's id reads as
// missing (404), never as forbidden.

export const WORKSHOP_TOOLS = Object.freeze(['copybook'])
export const WORKSHOP_RECIPE_MAX_BYTES = 128 * 1024
export const WORKSHOP_DOCUMENTS_PER_USER = 300
export const WORKSHOP_TITLE_MAX_CHARS = 80

export class WorkshopDocumentError extends Error {
  constructor(message, status, code, extra = {}) {
    super(message)
    this.status = status
    this.code = code
    Object.assign(this, extra)
  }
}

export function ensureWorkshopDocumentsShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workshop_documents (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      title TEXT NOT NULL,
      recipe_json TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_workshop_documents_user_updated
      ON workshop_documents(user_id, updated_at DESC, id);
  `)
}

function requireUserId(userId) {
  if (typeof userId !== 'string' || !userId) throw new Error('workshopDocuments: userId is required')
  return userId
}

function nowIso() {
  return new Date().toISOString()
}

function notFound() {
  return new WorkshopDocumentError('这份文档不存在或已删除。', 404, 'workshop_document_not_found')
}

export function normalizeWorkshopTool(tool) {
  if (!WORKSHOP_TOOLS.includes(tool)) {
    throw new WorkshopDocumentError('文档类型无效。', 400, 'workshop_tool_invalid')
  }
  return tool
}

export function normalizeWorkshopTitle(title) {
  const text = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : ''
  if (!text) throw new WorkshopDocumentError('请给文档起个名字。', 400, 'workshop_title_required')
  if ([...text].length > WORKSHOP_TITLE_MAX_CHARS) {
    throw new WorkshopDocumentError(`名字最多 ${WORKSHOP_TITLE_MAX_CHARS} 个字。`, 400, 'workshop_title_too_long')
  }
  return text
}

// `validateRecipe(raw)` is the tool's own validator (shared/copybook for 字帖),
// returning { ok, recipe, errors }. The store only enforces the envelope: a
// JSON object whose tool matches, under the size limit after normalization.
export function serializeWorkshopRecipe(tool, recipe, validateRecipe) {
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) {
    throw new WorkshopDocumentError('文档内容无效。', 400, 'workshop_recipe_invalid')
  }
  if (typeof validateRecipe !== 'function') throw new Error('workshopDocuments: validateRecipe is required')
  const result = validateRecipe(recipe)
  if (!result?.ok) {
    throw new WorkshopDocumentError('文档内容无效。', 400, 'workshop_recipe_invalid', {
      details: Array.isArray(result?.errors) ? result.errors.slice(0, 20) : [],
    })
  }
  if (result.recipe?.tool !== tool) {
    throw new WorkshopDocumentError('文档内容和类型不一致。', 400, 'workshop_recipe_invalid')
  }
  const json = JSON.stringify(result.recipe)
  if (Buffer.byteLength(json, 'utf8') > WORKSHOP_RECIPE_MAX_BYTES) {
    throw new WorkshopDocumentError('文档太大了，请删减一些内容。', 413, 'workshop_recipe_too_large')
  }
  return json
}

function rowToSummary(row) {
  return {
    id: row.id,
    tool: row.tool,
    title: row.title,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToDocument(row) {
  return { ...rowToSummary(row), recipe: JSON.parse(row.recipe_json) }
}

function findRow(db, userId, id) {
  if (typeof id !== 'string' || !id) return null
  return db.prepare('SELECT * FROM workshop_documents WHERE id = ? AND user_id = ?').get(id, userId) || null
}

export function listWorkshopDocuments(db, userId, { tool = null } = {}) {
  requireUserId(userId)
  ensureWorkshopDocumentsShape(db)
  const rows = tool
    ? db.prepare(`SELECT id, tool, title, revision, created_at, updated_at FROM workshop_documents
        WHERE user_id = ? AND tool = ? ORDER BY updated_at DESC, id`).all(userId, normalizeWorkshopTool(tool))
    : db.prepare(`SELECT id, tool, title, revision, created_at, updated_at FROM workshop_documents
        WHERE user_id = ? ORDER BY updated_at DESC, id`).all(userId)
  return rows.map(rowToSummary)
}

// For the personal-space home ("我的东西" entry board): counts only, plus the
// few most recent titles. The board shows only once count > 0.
export function summarizeWorkshopDocuments(db, userId, { recent = 3 } = {}) {
  requireUserId(userId)
  ensureWorkshopDocumentsShape(db)
  const limit = Math.max(0, Math.min(10, Number.isInteger(recent) ? recent : 3))
  const counts = db.prepare(`SELECT tool, COUNT(*) AS count FROM workshop_documents
    WHERE user_id = ? GROUP BY tool`).all(userId)
  const byTool = Object.fromEntries(counts.map(row => [row.tool, Number(row.count)]))
  const total = counts.reduce((sum, row) => sum + Number(row.count), 0)
  const recentRows = limit
    ? db.prepare(`SELECT id, tool, title, revision, created_at, updated_at FROM workshop_documents
        WHERE user_id = ? ORDER BY updated_at DESC, id LIMIT ?`).all(userId, limit)
    : []
  return { total, byTool, recent: recentRows.map(rowToSummary) }
}

export function getWorkshopDocument(db, userId, id) {
  requireUserId(userId)
  ensureWorkshopDocumentsShape(db)
  const row = findRow(db, userId, id)
  if (!row) throw notFound()
  return rowToDocument(row)
}

// Same request id again (its reply was lost): the document made the first time.
export function createWorkshopDocumentOnce(db, userId, requestId, input, options) {
  requireUserId(userId)
  ensureWorkshopDocumentsShape(db)
  const { result, replayed } = createOnce(db, { userId, requestId, kind: 'workshop-document' }, {
    create: () => createWorkshopDocument(db, userId, input, options),
    load: (id) => {
      const row = findRow(db, userId, id)
      return row && rowToDocument(row)
    },
  })
  return { document: result, replayed }
}

export function createWorkshopDocument(db, userId, { tool, title, recipe } = {}, { validateRecipe } = {}) {
  requireUserId(userId)
  ensureWorkshopDocumentsShape(db)
  const normalizedTool = normalizeWorkshopTool(tool)
  const normalizedTitle = normalizeWorkshopTitle(title)
  const recipeJson = serializeWorkshopRecipe(normalizedTool, recipe, validateRecipe)
  const id = `workshop-${randomUUID()}`
  const at = nowIso()
  // The quota check and the insert are one statement, so two concurrent
  // creates cannot both pass a count taken before either wrote.
  const result = db.prepare(`
    INSERT INTO workshop_documents (id, user_id, tool, title, recipe_json, revision, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, 1, ?, ?
    WHERE (SELECT COUNT(*) FROM workshop_documents WHERE user_id = ?) < ?
  `).run(id, userId, normalizedTool, normalizedTitle, recipeJson, at, at, userId, WORKSHOP_DOCUMENTS_PER_USER)
  if (result.changes === 0) {
    throw new WorkshopDocumentError(
      `最多保存 ${WORKSHOP_DOCUMENTS_PER_USER} 份文档，请先删掉一些不用的。`, 409, 'workshop_document_quota')
  }
  return rowToDocument(findRow(db, userId, id))
}

export function updateWorkshopDocument(db, userId, id, { title, recipe, baseRevision } = {}, { validateRecipe } = {}) {
  requireUserId(userId)
  ensureWorkshopDocumentsShape(db)
  const current = findRow(db, userId, id)
  if (!current) throw notFound()
  if (!Number.isInteger(baseRevision) || baseRevision < 1) {
    throw new WorkshopDocumentError('缺少版本号。', 400, 'workshop_base_revision_required')
  }
  const normalizedTitle = title === undefined ? current.title : normalizeWorkshopTitle(title)
  const recipeJson = recipe === undefined
    ? current.recipe_json
    : serializeWorkshopRecipe(current.tool, recipe, validateRecipe)
  const at = nowIso()
  // Optimistic lock: the write only lands on the revision the editor loaded.
  const result = db.prepare(`
    UPDATE workshop_documents
       SET title = ?, recipe_json = ?, revision = revision + 1, updated_at = ?
     WHERE id = ? AND user_id = ? AND revision = ?
  `).run(normalizedTitle, recipeJson, at, id, userId, baseRevision)
  if (result.changes === 0) {
    const latest = findRow(db, userId, id)
    if (!latest) throw notFound()
    throw new WorkshopDocumentError('这份文档已在别处改过，请先看最新版本。', 409, 'workshop_document_conflict', {
      document: rowToDocument(latest),
    })
  }
  return rowToDocument(findRow(db, userId, id))
}

export function deleteWorkshopDocument(db, userId, id) {
  requireUserId(userId)
  ensureWorkshopDocumentsShape(db)
  const result = db.prepare('DELETE FROM workshop_documents WHERE id = ? AND user_id = ?').run(String(id || ''), userId)
  if (result.changes === 0) throw notFound()
}
