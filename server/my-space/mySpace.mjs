import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createOnce, findCreated } from '../user-data/createRequests.mjs'
import { mySpacePdfStem, mySpaceRenameTitle } from '../../shared/mySpaceFileName.mjs'
import { matchesReadablePublication, publicationNotFound, requestPublicationReader } from '../paper-canonical/visibility.mjs'

// M0-4 user data isolation (docs/cuts/m0-4-user-scope/plan.md decisions 4-6):
// new-form shape only. my_space_folders.name is per-user unique (UNIQUE(user_id,
// name)) rather than the old global-unique inline constraint — SQLite cannot
// ALTER an inline UNIQUE, so upgrading a real pre-M0-4 table happens via the
// rebuild-table migration branch in server/api.mjs's ensureUserDatabaseShape,
// not here. This CREATE TABLE IF NOT EXISTS only ever fires for a brand-new
// database (fresh install) — an existing old-form table is left untouched by
// this statement (IF NOT EXISTS) and is migrated by the caller instead.
export function ensureMySpaceDatabaseShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS my_space_folders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'local',
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, name)
    );
    CREATE TABLE IF NOT EXISTS my_space_artifacts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'local',
      folder_id TEXT REFERENCES my_space_folders(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      artifact_type TEXT NOT NULL DEFAULT 'student-paper' CHECK (artifact_type IN ('student-paper')),
      source_draft_paper_id TEXT NOT NULL,
      source_publications_json TEXT,
      page_count INTEGER NOT NULL DEFAULT 0,
      generated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_my_space_artifacts_folder ON my_space_artifacts(folder_id, generated_at);
    CREATE INDEX IF NOT EXISTS idx_my_space_artifacts_draft ON my_space_artifacts(source_draft_paper_id);
  `)
  if (!db.prepare('PRAGMA table_info(my_space_artifacts)').all().some(column => column.name === 'source_publications_json')) {
    db.exec('ALTER TABLE my_space_artifacts ADD COLUMN source_publications_json TEXT')
  }
}

export function ensureMySpaceFilesRoot(filesRoot) {
  mkdirSync(filesRoot, { recursive: true })
}

function nowIso() {
  return new Date().toISOString()
}

// M0-4 user data isolation (docs/cuts/m0-4-user-scope/plan.md decision 3): every
// function below that touches my_space_folders / my_space_artifacts now takes a
// required userId — no default, so a caller that forgets to pass it throws instead
// of silently falling back to LOCAL_USER_ID.
function requireUserId(userId) {
  if (typeof userId !== 'string' || !userId) {
    throw new Error('mySpace: userId is required')
  }
  return userId
}

function cleanName(value, fallback) {
  return String(value || '').trim().replace(/\s+/g, ' ') || fallback
}

function mySpaceTransaction(db, write) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = write()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function countPdfPages(buffer) {
  const text = Buffer.isBuffer(buffer) ? buffer.toString('latin1') : String(buffer || '')
  return (text.match(/\/Type\s*\/Page\b/g) || []).length
}

function rowToFolder(row, artifactCount = 0) {
  return {
    id: row.id,
    name: row.name,
    artifactCount,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToArtifact(row) {
  return {
    id: row.id,
    folderId: row.folder_id || null,
    title: row.title,
    fileName: row.file_name,
    fileUrl: `/user-space/files/${encodeURIComponent(row.id)}.pdf`,
    artifactType: row.artifact_type,
    sourceDraftPaperId: row.source_draft_paper_id,
    sourceDraftTitle: row.source_draft_title || '',
    // draft-student-field (E4): live-joined from the source draft (not
    // denormalized onto the artifact row) — same pattern as sourceDraftTitle
    // above. Null once the source draft is gone, matching sourceDraftExists.
    sourceDraftStudentLabel: row.source_draft_student_label || '',
    sourceDraftExists: Number(row.source_draft_exists || 0) === 1,
    pageCount: Number(row.page_count || 0),
    generatedAt: row.generated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

// draft-student-field (E4): draft_papers.student_label is added lazily by
// server/draft-paper/draftPaperStore.mjs's own idempotent guard (this module
// has no writable-connection guarantee here — my-space routes mostly open
// readOnly — and no dependency on that store, so it does not attempt the
// ALTER itself). Until some draft-paper write has run at least once against
// this database file, the column may not exist yet; select a SQL NULL in its
// place rather than referencing a possibly-missing column. Once the column is
// added (by any draft-paper create/update, anywhere in the process), this
// check goes true and every my-space chip lookup after that sees real values —
// no caching here, since callers only need behavioral idempotency, not a hot
// path.
function studentLabelSelectExpr(db) {
  const hasColumn = db.prepare('PRAGMA table_info(draft_papers)').all().some((row) => row.name === 'student_label')
  return hasColumn ? 'dp.student_label' : 'NULL'
}

function validSourcePublications(sources) {
  return Array.isArray(sources) && sources.length > 0 && sources.every(source =>
    typeof source?.paperId === 'string' && source.paperId.length > 0
    && typeof source.versionName === 'string' && /^v[1-9]\d*$/.test(source.versionName)
    && typeof source.publicationDigest === 'string' && /^sha256:[a-f0-9]{64}$/.test(source.publicationDigest))
}

function artifactSourcesReadable(row) {
  // SQL NULL (or an old schema without the column) covers pre-soft-publication files.
  if (row.source_publications_json == null) return true
  let sources
  try {
    sources = JSON.parse(row.source_publications_json)
  } catch {
    return false
  }
  if (!validSourcePublications(sources)) return false
  const reader = requestPublicationReader()
  return sources.every(source => matchesReadablePublication(reader, source))
}

function artifactProjection(db, where) {
  return `
    SELECT a.*, dp.title AS source_draft_title,
      ${studentLabelSelectExpr(db)} AS source_draft_student_label,
      CASE WHEN dp.id IS NULL THEN 0 ELSE 1 END AS source_draft_exists
    FROM my_space_artifacts a
    LEFT JOIN draft_papers dp ON dp.id = a.source_draft_paper_id AND dp.status = 'active' AND dp.user_id = a.user_id
    WHERE ${where}
  `
}

function findArtifactRow(db, userId, artifactId) {
  return db.prepare('SELECT * FROM my_space_artifacts WHERE id = ? AND user_id = ?').get(artifactId, userId)
}

function findArtifact(db, userId, artifactId) {
  return db.prepare(artifactProjection(db, 'a.id = ? AND a.user_id = ?')).get(artifactId, userId)
}

function requireFolder(db, userId, folderId) {
  if (!db.prepare('SELECT id FROM my_space_folders WHERE id = ? AND user_id = ?').get(folderId, userId)) {
    throw new Error('文件夹不存在')
  }
}

export function listMySpace(db, userId, { folderId = null } = {}) {
  requireUserId(userId)
  // PA SW-3 (plan.md decision 3): both sides of the LEFT JOIN are scoped
  // (a.user_id = ? via the WHERE above, dp.user_id = a.user_id here) as an
  // explicit belt-and-suspenders — normal-path artifacts only ever point at a
  // same-user draft, but without this, a cross-user artifact whose
  // source_draft_paper_id happens to collide with another user's draft id could
  // make source_draft_exists misreport true.
  const visibleRows = db.prepare(artifactProjection(db, 'a.user_id = ? ORDER BY a.generated_at DESC, a.created_at DESC'))
    .all(userId).filter(artifactSourcesReadable)
  const artifactCounts = new Map()
  for (const row of visibleRows) {
    if (row.folder_id) artifactCounts.set(row.folder_id, (artifactCounts.get(row.folder_id) || 0) + 1)
  }
  const folders = db.prepare('SELECT * FROM my_space_folders WHERE user_id = ? ORDER BY updated_at DESC, created_at DESC')
    .all(userId).map(row => rowToFolder(row, artifactCounts.get(row.id) || 0))
  const artifacts = visibleRows.filter(row => !folderId || row.folder_id === folderId).map(rowToArtifact)

  return { folders, artifacts }
}

export function createMySpaceFolder(db, userId, input) {
  requireUserId(userId)
  const name = cleanName(input?.name, '')
  if (!name) throw new Error('文件夹名称不能为空')
  const id = `my-folder-${randomUUID()}`
  try {
    db.prepare('INSERT INTO my_space_folders (id, user_id, name) VALUES (?, ?, ?)').run(id, userId, name)
  } catch (error) {
    if (String(error?.message || error).includes('UNIQUE')) throw new Error('文件夹名称已存在')
    throw error
  }
  return rowToFolder(db.prepare('SELECT * FROM my_space_folders WHERE id = ? AND user_id = ?').get(id, userId), 0)
}

export function renameMySpaceFolder(db, userId, folderId, input) {
  requireUserId(userId)
  const name = cleanName(input?.name, '')
  if (!name) throw new Error('文件夹名称不能为空')
  const current = db.prepare('SELECT * FROM my_space_folders WHERE id = ? AND user_id = ?').get(folderId, userId)
  if (!current) throw new Error('文件夹不存在')
  const count = db.prepare('SELECT source_publications_json FROM my_space_artifacts WHERE folder_id = ? AND user_id = ?')
    .all(folderId, userId).filter(artifactSourcesReadable).length
  if (current.name === name) return rowToFolder(current, count)

  let result
  try {
    result = db.prepare('UPDATE my_space_folders SET name = ?, updated_at = datetime(\'now\') WHERE id = ? AND user_id = ?').run(name, folderId, userId)
  } catch (error) {
    if (String(error?.message || error).includes('UNIQUE')) throw new Error('文件夹名称已存在')
    throw error
  }
  if (result.changes === 0) throw new Error('文件夹不存在')
  return rowToFolder(db.prepare('SELECT * FROM my_space_folders WHERE id = ? AND user_id = ?').get(folderId, userId), count)
}

export function deleteMySpaceFolder(db, userId, folderId) {
  requireUserId(userId)
  return mySpaceTransaction(db, () => {
    requireFolder(db, userId, folderId)
    db.prepare("UPDATE my_space_artifacts SET folder_id = NULL, updated_at = datetime('now') WHERE folder_id = ? AND user_id = ?")
      .run(folderId, userId)
    db.prepare('DELETE FROM my_space_folders WHERE id = ? AND user_id = ?').run(folderId, userId)
    return { ok: true }
  })
}

function invalidArtifactUpdate(message) {
  return Object.assign(new Error(message), { code: 'MY_SPACE_INPUT_INVALID' })
}

export function updateMySpaceArtifact(db, userId, artifactId, input) {
  requireUserId(userId)
  const keys = input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : []
  if (!keys.length || keys.some((key) => key !== 'fileName' && key !== 'folderId')) {
    throw invalidArtifactUpdate('只能修改文件名或文件夹')
  }
  const assignments = []
  const values = []
  if (keys.includes('fileName')) {
    if (typeof input.fileName !== 'string') throw invalidArtifactUpdate('文件名必须为文本')
    const title = mySpaceRenameTitle(input.fileName)
    if (title === null) throw invalidArtifactUpdate('文件名不能为空')
    assignments.push('title = ?', 'file_name = ?')
    values.push(title, `${title}.pdf`)
  }
  const move = keys.includes('folderId')
  if (move && input.folderId !== null && (typeof input.folderId !== 'string' || !input.folderId.trim())) {
    throw invalidArtifactUpdate('文件夹无效')
  }

  if (move) {
    assignments.push('folder_id = ?')
    values.push(input.folderId)
  }
  assignments.push("updated_at = datetime('now')")

  return mySpaceTransaction(db, () => {
    const current = findArtifactRow(db, userId, artifactId)
    if (!current || !artifactSourcesReadable(current)) throw new Error('文件不存在')
    if (move && input.folderId !== null) requireFolder(db, userId, input.folderId)
    db.prepare(`UPDATE my_space_artifacts SET ${assignments.join(', ')} WHERE id = ? AND user_id = ?`)
      .run(...values, artifactId, userId)
    return rowToArtifact(findArtifact(db, userId, artifactId))
  })
}

// PA MF-3 (plan.md decision 3, "协作路径点名"): folderId existence check is scoped
// AND user_id = ? (a bare `WHERE id = ?` would let B file an artifact into A's
// folder just by knowing A's folderId). The artifact row's user_id is ALWAYS the
// userId argument the caller passed in — never derived/reversed from draftPaper or
// folderId — so this function cannot be tricked into writing a row for the wrong
// user even if draftPaper or folderId belong to someone else (the caller,
// server/my-space/mySpaceRoutes.mjs's POST /api/my-space/artifacts handler, is
// responsible for having already 404'd on a cross-user draftPaperId via
// exportDraftPaperPdf before this function is ever called).
const ARTIFACT_REQUEST = 'my-space-artifact'

function readableArtifact(db, userId, id) {
  const row = findArtifact(db, userId, id)
  return row && artifactSourcesReadable(row) ? rowToArtifact(row) : null
}

// 这个编号已经存过的那一份（BUB-630）；排版之前先问，回信丢了重发时不用再排一遍。
export function savedMySpaceArtifact(db, userId, requestId) {
  requireUserId(userId)
  return findCreated(db, { userId, requestId, kind: ARTIFACT_REQUEST }, id => readableArtifact(db, userId, id))?.result ?? null
}

export function saveMySpaceArtifact(db, userId, {
  filesRoot,
  draftPaper,
  pdfBody,
  sourcePublications,
  session,
  folderId = null,
  fileName,
  sourcePdfPath = '',
  requestId = null,
}) {
  requireUserId(userId)
  if (!draftPaper?.id) throw new Error('草稿卷不存在')
  ensureMySpaceFilesRoot(filesRoot)

  const selectedFolderId = String(folderId || '').trim() || null
  if (selectedFolderId) requireFolder(db, userId, selectedFolderId)
  if (!validSourcePublications(sourcePublications)) throw new Error('缺少 PDF 来源版本')
  // Recheck the exact result against fresh visibility and the session
  // revalidated after rendering, before committing the bytes and bindings.
  const reader = requestPublicationReader({ refresh: true, session })
  if (reader && !sourcePublications.every(source => matchesReadablePublication(reader, source))) {
    throw publicationNotFound()
  }

  const id = `artifact-${randomUUID()}`
  const title = mySpacePdfStem(fileName || `${draftPaper.title || '英语草稿卷'}-学生卷.pdf`) || '英语草稿卷-学生卷'
  const finalFileName = `${title}.pdf`
  const filePath = path.resolve(filesRoot, `${id}.pdf`)
  const body = Buffer.isBuffer(pdfBody) ? pdfBody : readFileSync(sourcePdfPath)
  mkdirSync(path.dirname(filePath), { recursive: true })
  const pageCount = countPdfPages(body)
  const generatedAt = nowIso()
  writeFileSync(filePath, body)
  let saved
  try {
    saved = createOnce(db, { userId, requestId, kind: ARTIFACT_REQUEST }, {
      create() {
        // The INSERT and target ownership check share one SQLite write statement.
        // A concurrent folder deletion either moves this row or precedes this check.
        const inserted = db.prepare(
          `
          INSERT INTO my_space_artifacts (
            id, user_id, folder_id, title, file_name, file_path, artifact_type,
            source_draft_paper_id, source_publications_json, page_count, generated_at
          )
          SELECT ?, ?, ?, ?, ?, ?, 'student-paper', ?, ?, ?, ?
          WHERE ? IS NULL OR EXISTS (SELECT 1 FROM my_space_folders WHERE id = ? AND user_id = ?)
          `,
        ).run(id, userId, selectedFolderId, title, finalFileName, filePath,
          draftPaper.id, JSON.stringify(sourcePublications), pageCount, generatedAt,
          selectedFolderId, selectedFolderId, userId)
        if (inserted.changes === 0) throw new Error('文件夹不存在')
        return { id }
      },
      load: savedId => readableArtifact(db, userId, savedId),
    })
  } catch (error) {
    rmSync(filePath, { force: true })
    throw error
  }
  // Another send of the same request saved its own file first.
  if (saved.replayed) {
    rmSync(filePath, { force: true })
    return saved.result
  }
  // Past the commit the file belongs to its row, even if reading the row back fails.
  return rowToArtifact(findArtifact(db, userId, id))
}

export function deleteMySpaceArtifact(db, userId, filesRoot, artifactId) {
  requireUserId(userId)
  const row = findArtifactRow(db, userId, artifactId)
  if (!row) throw new Error('文件不存在')
  const file = resolveMySpaceArtifactPath(filesRoot, row.file_path)
  db.prepare('DELETE FROM my_space_artifacts WHERE id = ? AND user_id = ?').run(artifactId, userId)
  rmSync(file, { force: true })
  return { ok: true }
}

export function resolveMySpaceArtifactForDownload(db, userId, filesRoot, artifactId) {
  requireUserId(userId)
  const row = findArtifactRow(db, userId, artifactId)
  if (!row || !artifactSourcesReadable(row)) return null
  const filePath = resolveMySpaceArtifactPath(filesRoot, row.file_path)
  if (!existsSync(filePath) || statSync(filePath).isDirectory()) return null
  return {
    body: readFileSync(filePath),
    fileName: row.file_name,
    outputPath: filePath,
  }
}

export function resolveMySpaceArtifactPath(filesRoot, storedPath) {
  const root = path.resolve(filesRoot)
  const filePath = path.resolve(storedPath)
  if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) {
    throw new Error('Invalid user-space path')
  }
  return filePath
}
