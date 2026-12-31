#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { ensureCanonicalPublicationDatabaseShape } from '../server/paper-canonical/publication.mjs'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { readApiSource } from './lib/apiSource.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

let passed = 0
let failed = 0
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
function throwsMessage(run, pattern) {
  try { run(); return false } catch (error) { return pattern.test(error.message) }
}

function read(relPath) {
  return readFileSync(path.join(rootDir, relPath), 'utf8')
}

function assert(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

function git(args) {
  return execFileSync('git', args, {
    cwd: rootDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

const SCOPE_BASELINE = '68bceba08c13cf68c92ae90d81a7463230a38c92'

function scopeBaseline() {
  const base = process.env.BASELINE_REF ?? SCOPE_BASELINE
  const head = git(['rev-parse', 'HEAD'])
  if (base !== SCOPE_BASELINE || git(['merge-base', base, head]) !== base) {
    throw new Error(`BUB-330 scope requires the fixed base ${SCOPE_BASELINE} and a descendant checkout`)
  }
  if (base === head && !git(['status', '--porcelain'])) {
    throw new Error('Scope is unverified: the worktree is still the unchanged base')
  }
  return base
}

console.log('C8 verify: My Space artifact contracts')

// M0-1 user-data split: my_space_folders / my_space_artifacts schema now lives solely in
// server/my-space/mySpace.mjs's ensureMySpaceDatabaseShape (single source of truth per
// ADR-0011 / plan.md decision 2) — data/sql/schema.sql must NOT contain these tables.
const schema = read('data/sql/schema.sql')
assert('schema.sql no longer defines my_space_folders (moved to user database)', !/CREATE TABLE IF NOT EXISTS my_space_folders/.test(schema))
assert('schema.sql no longer defines my_space_artifacts (moved to user database)', !/CREATE TABLE IF NOT EXISTS my_space_artifacts/.test(schema))

const mySpaceModuleSourceForShape = read('server/my-space/mySpace.mjs')
assert('ensureMySpaceDatabaseShape creates my_space_folders table', /CREATE TABLE IF NOT EXISTS my_space_folders/.test(mySpaceModuleSourceForShape))
assert('ensureMySpaceDatabaseShape creates my_space_artifacts table', /CREATE TABLE IF NOT EXISTS my_space_artifacts/.test(mySpaceModuleSourceForShape))
assert('artifact stores file path', /file_path TEXT NOT NULL/.test(mySpaceModuleSourceForShape))
const mySpaceArtifactsTableBody = mySpaceModuleSourceForShape.match(/CREATE TABLE IF NOT EXISTS my_space_artifacts[\s\S]*?\);/)?.[0]
assert('my_space_artifacts table body located (BLOB check is not vacuous)', Boolean(mySpaceArtifactsTableBody))
assert('artifact does not store PDF blob', Boolean(mySpaceArtifactsTableBody) && !/pdf_blob|file_blob|BLOB/i.test(mySpaceArtifactsTableBody))
assert('artifact stores source draft id', /source_draft_paper_id TEXT NOT NULL/.test(mySpaceModuleSourceForShape))
assert('folder index exists', /idx_my_space_artifacts_folder/.test(mySpaceModuleSourceForShape))
assert('draft index exists', /idx_my_space_artifacts_draft/.test(mySpaceModuleSourceForShape))

// M0-4 user data isolation (docs/cuts/m0-4-user-scope/plan.md decisions 4-6): folders
// are now per-user unique (not globally unique) and both tables carry user_id.
const mySpaceFoldersTableBody = mySpaceModuleSourceForShape.match(/CREATE TABLE IF NOT EXISTS my_space_folders[\s\S]*?\);/)?.[0]
assert('my_space_folders table body located', Boolean(mySpaceFoldersTableBody))
assert('folder name is per-user unique, not globally unique', Boolean(mySpaceFoldersTableBody) && /UNIQUE\(user_id,\s*name\)/.test(mySpaceFoldersTableBody) && !/name TEXT NOT NULL UNIQUE/.test(mySpaceFoldersTableBody))
assert('folders table carries user_id', Boolean(mySpaceFoldersTableBody) && /user_id TEXT NOT NULL DEFAULT 'local'/.test(mySpaceFoldersTableBody))
assert('artifacts table carries user_id', Boolean(mySpaceArtifactsTableBody) && /user_id TEXT NOT NULL DEFAULT 'local'/.test(mySpaceArtifactsTableBody))

// The v2->v3 migration (rebuild + dedup-UPDATE + column ADDs) lives in server/api.mjs's
// ensureUserDatabaseShape, not here — mySpace.mjs only ever defines the new-form shape.
const apiSourceForMigration = read('server/user-data/userDatabase.mjs')
const ensureUserDbStartForMySpace = apiSourceForMigration.indexOf('function ensureUserDatabaseShape')
const ensureUserDbEndForMySpace = apiSourceForMigration.indexOf('function warnIfSharedDatabaseStillHasUserTables', ensureUserDbStartForMySpace)
const ensureUserDbSourceForMySpace = ensureUserDbStartForMySpace >= 0 && ensureUserDbEndForMySpace > ensureUserDbStartForMySpace
  ? apiSourceForMigration.slice(ensureUserDbStartForMySpace, ensureUserDbEndForMySpace)
  : ''
assert('ensureUserDatabaseShape source located (for my_space_folders rebuild assertions)', Boolean(ensureUserDbSourceForMySpace))
assert('my_space_folders rebuild guarded by user_version < 3 (never === 3)', /userVersion < 3/.test(ensureUserDbSourceForMySpace) && !/userVersion === 3/.test(ensureUserDbSourceForMySpace))
assert('my_space_folders rebuild wraps CREATE/INSERT/DROP/RENAME in a single BEGIN...COMMIT', /PRAGMA foreign_keys = OFF[\s\S]{0,100}BEGIN[\s\S]{0,900}COMMIT/.test(ensureUserDbSourceForMySpace))
assert('PRAGMA foreign_keys OFF/ON run outside the transaction (not between BEGIN/COMMIT)', (() => {
  const beginIndex = ensureUserDbSourceForMySpace.indexOf("db.exec('BEGIN')")
  const commitIndex = ensureUserDbSourceForMySpace.indexOf("db.exec('COMMIT')")
  const offIndex = ensureUserDbSourceForMySpace.indexOf("PRAGMA foreign_keys = OFF")
  const onIndex = ensureUserDbSourceForMySpace.indexOf("PRAGMA foreign_keys = ON")
  return beginIndex > 0 && commitIndex > beginIndex && offIndex >= 0 && offIndex < beginIndex && onIndex > commitIndex
})())
assert('rebuild verifies foreign_key_check after my_space_folders swap', /PRAGMA foreign_key_check/.test(ensureUserDbSourceForMySpace))
assert('post-migration index block creates per-user my_space_artifacts index', /idx_my_space_artifacts_user/.test(ensureUserDbSourceForMySpace) && /ON my_space_artifacts\(user_id, generated_at\)/.test(ensureUserDbSourceForMySpace))

const server = readApiSource()
const mySpaceRoutes = read('server/my-space/mySpaceRoutes.mjs')
assert('server imports My Space module', server.includes("from './my-space/mySpace.mjs'"))
assert('server resolves user-space root env', server.includes('QUESTION_BANK_USER_SPACE_ROOT'))
assert('server creates user-space files root on boot', server.includes('ensureMySpaceFilesRoot(userSpaceFilesDir)'))
assert('server exposes My Space list route', mySpaceRoutes.includes('/api\\/my-space$'))
assert('server exposes folder create route', mySpaceRoutes.includes('/api\\/my-space\\/folders$'))
assert('server exposes folder item route', mySpaceRoutes.includes('/api\\/my-space\\/folders\\/([^/]+)$'))
assert('server exposes artifact create route', mySpaceRoutes.includes('/api\\/my-space\\/artifacts$'))
assert('server exposes artifact item route', mySpaceRoutes.includes('/api\\/my-space\\/artifacts\\/([^/]+)$'))
assert('server exposes artifacts list alias', mySpaceRoutes.includes('/api\\/my-space\\/artifacts$') && mySpaceRoutes.includes('{ artifacts: snapshot.artifacts }'))
assert('server exposes static user-space route', mySpaceRoutes.includes('/user-space\\/files\\/[^/]+\\.pdf'))
assert('static route requires pdf suffix', mySpaceRoutes.includes('^\\/user-space\\/files\\/([^/]+)\\.pdf$'))
assert('static route rejects invalid artifact id', mySpaceRoutes.includes("Invalid artifact id"))
// draft-desk-b step4 (SW-5 retirement, plan.md "步4"): save-to-space no longer
// passes `preferRecent: true` to exportDraftPaperPdf — that option only ever
// governed the now-retired recentDraftPdfExports 30s-TTL cache. The underlying
// behavior this assertion originally cared about ("saving to My Space right
// after an export/preview shouldn't force a second render") still holds — it is
// now satisfied by exportDraftPaperPdf itself routing through
// getDraftPaperPagination's own signature cache (see draftPaperStore.mjs's doc
// comment on exportDraftPaperPdf) — so this checks for that call instead, and
// `reusedRecentPdf` (the response field surfacing whether that cache was hit)
// stays exactly as-is (API surface unchanged).
// draft-paper-v2 step 1: My Space saves a draft product (学生卷 or 答案) and
// returns its page count.
assert('save-to-space exports via exportDraftPaperPdf and surfaces reuse status', mySpaceRoutes.includes('exportDraftPaperPdf(userId, draftPaperId, { product })') && mySpaceRoutes.includes('requireDraftPaperProduct(input.product)') && mySpaceRoutes.includes('reusedRecentPdf') && mySpaceRoutes.includes('pageCount: result.pageCount'))

const moduleSource = read('server/my-space/mySpace.mjs')
assert('My Space module writes PDF to disk', moduleSource.includes('writeFileSync(filePath, body)'))
assert('My Space module removes file on artifact delete', moduleSource.includes("rmSync(file, { force: true })"))
assert('My Space module removes partial file on DB failure', moduleSource.includes("rmSync(filePath, { force: true })"))
assert('My Space path guard compares resolved root', moduleSource.includes('path.resolve(filesRoot)') && moduleSource.includes("startsWith(`${root}${path.sep}`)"))
assert('unsupported nested folders by schema shape', !/parent_folder_id|parentId/.test(schema + moduleSource))

const vite = read('app/vite.config.ts')
assert('Vite proxies user-space static files', vite.includes("'/user-space'"))

const service = read('app/src/services/mySpace.ts')
assert('frontend can fetch My Space', service.includes('fetchMySpace'))
assert('frontend can create folders', service.includes('createMySpaceFolder'))
assert('frontend can rename folders', service.includes('renameMySpaceFolder'))
assert('frontend can delete folders', service.includes('deleteMySpaceFolder'))
assert('frontend can save draft paper artifact', service.includes('saveDraftPaperToMySpace'))
assert('frontend can download artifact', service.includes('downloadMySpaceArtifact'))

const workbench = read('app/src/features/draft-paper/DraftPaperWorkbench.tsx')
assert('Draft workbench names the saved My Space product in the dialog title', workbench.includes('title={`保存${DRAFT_PAPER_PRODUCTS[spaceProduct]}到个人空间`}'))
assert('Draft workbench has compact save dialog', workbench.includes('draft-save-space-dialog'))
assert('Draft workbench creates folder from dialog', workbench.includes('createFolderInDialog'))
assert('Draft workbench does not print source metadata in A4', !workbench.includes('显示来源'))

const mySpacePage = read('app/src/features/my-space/MySpacePage.tsx')
assert('My Space route page exists', mySpacePage.includes('export function MySpacePage'))
assert('My Space page has one-level folder list', mySpacePage.includes('my-space-folders') && !/parentFolderId|folder.children/.test(mySpacePage))
assert('My Space page downloads artifacts', mySpacePage.includes('downloadMySpaceArtifact'))
assert('My Space page opens source draft', mySpacePage.includes('onOpenDraft'))
assert('My Space page handles missing source draft', mySpacePage.includes('原草稿卷已删除，PDF 仍可下载'))
// my-space-shelf (docs/cuts/my-space-shelf/plan.md): window.confirm was
// replaced with a self-built confirm modal (verify-my-space-shelf.mjs owns
// the full contract for it) — this assertion now checks its absence plus
// the presence of the custom dialog, instead of asserting window.confirm.
assert('My Space page deletes artifacts with a custom confirm dialog, not window.confirm', !mySpacePage.includes('window.confirm') && mySpacePage.includes('<Dialog') && mySpacePage.includes("tone={deleting ? 'alert' : 'dialog'}"))

const app = read('app/src/App.tsx')
assert('App branches on the parsed my-space route',
  /switch \(route\.view\) \{[^}]*case 'my-space':\s*(?:case '[\w-]+':\s*)*return route\.view/.test(app)
    && app.includes('const view = displayedAppView(route, isOwnerView)')
    && app.includes("if (view === 'my-space') {"))
assert('App renders MySpacePage', app.includes('<MySpacePage'))
assert('App can navigate from draft to My Space', app.includes('onOpenMySpace={openMySpace}'))

const gitignore = read('.gitignore')
assert('user-space generated PDFs are gitignored', gitignore.includes('data/user-space/files/'))

const forbidden = [
  'app/src/shared-ui/papersurface/',
  'shared/papersurface/',
  'app/src/features/reading-analysis/',
  'app/public/paper-assets/',
  'app/public/reports/',
  'server/print-renderer.mjs',
]
if (process.argv.includes('--scope-bub330')) {
  const changed = [
    ...git(['diff', '--name-only', scopeBaseline()]).split('\n').filter(Boolean),
    ...git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean),
  ]
  for (const prefix of forbidden) {
    assert(`forbidden scope untouched: ${prefix}`, !changed.some((file) => file.startsWith(prefix) || file === prefix))
  }
} else {
  console.log(`SKIP BUB-330 fixed history scope (${forbidden.length} checks). Run with --scope-bub330 in the candidate worktree.`)
}

const modulePath = path.join(rootDir, 'server/my-space/mySpace.mjs')
const mySpace = await import(modulePath)
const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-my-space-'))
const filesRoot = path.join(tempRoot, 'files')
const db = new DatabaseSync(path.join(tempRoot, 'test.sqlite'))
const USER_ID = 'local'

try {
  // M0-4 (docs/cuts/m0-4-user-scope/plan.md): draft_papers now carries user_id too
  // (fixture built by hand here, not via ensureUserDatabaseShape, since this file
  // only exercises server/my-space/mySpace.mjs in isolation).
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE draft_papers (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'local',
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
    );
    INSERT INTO draft_papers (id, user_id, title, status) VALUES ('draft-1', 'local', '0523 英语草稿卷', 'active');
  `)
  mySpace.ensureMySpaceDatabaseShape(db)
  mySpace.ensureMySpaceFilesRoot(filesRoot)
  assert('ensureMySpaceFilesRoot creates files root', existsSync(filesRoot))

  const folder = mySpace.createMySpaceFolder(db, USER_ID, { name: '高三一轮' })
  assert('createMySpaceFolder returns folder id', /^my-folder-/.test(folder.id))
  const renamed = mySpace.renameMySpaceFolder(db, USER_ID, folder.id, { name: '高三二轮' })
  assert('renameMySpaceFolder updates name', renamed.name === '高三二轮')

  const body = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n2 0 obj\n<< /Type /Page >>\nendobj\n%%EOF')
  const source = { paperId: 'paper-fixture', versionName: 'v1', publicationDigest: `sha256:${'a'.repeat(64)}` }
  ensureCanonicalPublicationDatabaseShape(db)
  db.prepare(`INSERT INTO canonical_paper_publications
    (paper_id, version_name, source_asset_version, publication_digest, is_current) VALUES (?, ?, 1, ?, 1)`)
    .run(source.paperId, source.versionName, source.publicationDigest)
  const readArtifact = action => withPublicationReader(null, () => ({ prepare: sql => db.prepare(sql), close() {} }), {}, action)
  const artifact = mySpace.saveMySpaceArtifact(db, USER_ID, {
    filesRoot,
    draftPaper: { id: 'draft-1', title: '0523 英语草稿卷' },
    folderId: folder.id,
    fileName: '0523 学生卷.pdf',
    pdfBody: body,
    sourcePublications: [source],
  })
  assert('saveMySpaceArtifact returns artifact id', /^artifact-/.test(artifact.id))
  assert('saveMySpaceArtifact returns static pdf URL', artifact.fileUrl === `/user-space/files/${artifact.id}.pdf`)
  assert('saveMySpaceArtifact counts PDF pages', artifact.pageCount === 2)
  const row = db.prepare('SELECT * FROM my_space_artifacts WHERE id = ?').get(artifact.id)
  assert('artifact row stores file path on disk', typeof row.file_path === 'string' && row.file_path.endsWith(`${artifact.id}.pdf`))
  assert('artifact row stores user_id', row.user_id === USER_ID)
  assert('artifact file exists on disk', existsSync(row.file_path))
  assert('artifact row does not store PDF body column', !Object.keys(row).some((key) => /blob|body/i.test(key)))

  const download = await readArtifact(() => mySpace.resolveMySpaceArtifactForDownload(db, USER_ID, filesRoot, artifact.id))
  assert('resolveMySpaceArtifactForDownload returns body', Buffer.isBuffer(download?.body) && download.body.length === body.length)
  const downloadWrongUser = mySpace.resolveMySpaceArtifactForDownload(db, 'someone-else', filesRoot, artifact.id)
  assert('resolveMySpaceArtifactForDownload scopes by userId (cross-user = null)', downloadWrongUser === null)

  let traversalBlocked = false
  try {
    mySpace.resolveMySpaceArtifactPath(filesRoot, path.join(tempRoot, 'evil.pdf'))
  } catch {
    traversalBlocked = true
  }
  assert('resolveMySpaceArtifactPath blocks traversal outside root', traversalBlocked)

  const target = mySpace.createMySpaceFolder(db, USER_ID, { name: '移动目标' })
  const rename = await readArtifact(() => mySpace.updateMySpaceArtifact(db, USER_ID, artifact.id, { fileName: '重/命名 .PDF' }))
  assert('PATCH rename trims the stem after removing the PDF extension', rename.title === '重-命名' && rename.fileName === '重-命名.pdf' && rename.folderId === folder.id)
  const moved = await readArtifact(() => mySpace.updateMySpaceArtifact(db, USER_ID, artifact.id, { folderId: target.id }))
  assert('moving only changes the folder', moved.folderId === target.id && moved.fileName === rename.fileName)
  await readArtifact(() => mySpace.updateMySpaceArtifact(db, USER_ID, artifact.id, { fileName: '第二次改名' }))
  const movedBack = await readArtifact(() => mySpace.updateMySpaceArtifact(db, USER_ID, artifact.id, { folderId: folder.id }))
  assert('move retry does not overwrite a newer name', movedBack.fileName === '第二次改名.pdf')
  const renamedDownload = await readArtifact(() => mySpace.resolveMySpaceArtifactForDownload(db, USER_ID, filesRoot, artifact.id))
  assert('rename updates the download name and preserves original bytes', renamedDownload.fileName === '第二次改名.pdf' && sha256(renamedDownload.body) === sha256(body))

  for (const input of [{}, [], { filepath: 'bad' }, { fileName: 42 }, { fileName: ' // .pdf ' }, { folderId: '' }, { folderId: 42 }]) {
    assert(`PATCH rejects invalid input ${JSON.stringify(input)}`, throwsMessage(
      () => mySpace.updateMySpaceArtifact(db, USER_ID, artifact.id, input), /只能修改|文件名|文件夹无效/,
    ))
  }

  const hidden = mySpace.saveMySpaceArtifact(db, USER_ID, {
    filesRoot, draftPaper: { id: 'draft-1' }, pdfBody: body, folderId: folder.id,
    sourcePublications: [{ ...source, publicationDigest: `sha256:${'b'.repeat(64)}` }],
  })
  const checkFolder = await readArtifact(() => mySpace.listMySpace(db, USER_ID))
  assert('folder counts exclude hidden source files', checkFolder.folders.find((item) => item.id === folder.id).artifactCount === 1)
  await readArtifact(() => assert('PATCH refuses an unreadable artifact', throwsMessage(
    () => mySpace.updateMySpaceArtifact(db, USER_ID, hidden.id, { folderId: null }), /文件不存在/,
  )))

  db.exec("CREATE TEMP TRIGGER refuse_folder_delete BEFORE DELETE ON my_space_folders BEGIN SELECT RAISE(ABORT, 'test rollback'); END")
  assert('folder delete rolls back updates if the final delete fails', throwsMessage(
    () => mySpace.deleteMySpaceFolder(db, USER_ID, folder.id), /test rollback/,
  ) && db.prepare('SELECT folder_id FROM my_space_artifacts WHERE id = ?').get(artifact.id).folder_id === folder.id)
  db.exec('DROP TRIGGER refuse_folder_delete; PRAGMA foreign_keys = OFF')

  const otherDb = new DatabaseSync(path.join(tempRoot, 'test.sqlite'), { enableForeignKeyConstraints: false })
  try {
    const saveOptions = {
      filesRoot, draftPaper: { id: 'draft-1' }, pdfBody: body, folderId: folder.id, sourcePublications: [source],
    }
    const savedFirst = mySpace.saveMySpaceArtifact(otherDb, USER_ID, saveOptions)
    const result = mySpace.deleteMySpaceFolder(db, USER_ID, folder.id)
    assert('folder delete exposes no physical migration count', JSON.stringify(result) === '{"ok":true}')
    for (const id of [artifact.id, hidden.id, savedFirst.id]) {
      const kept = otherDb.prepare('SELECT * FROM my_space_artifacts WHERE id = ?').get(id)
      assert(`non-empty folder deletion retains ${id} with external FK off`,
        kept?.folder_id === null && kept.id === id && sha256(readFileSync(kept.file_path)) === sha256(body))
    }
    const migrated = otherDb.prepare('SELECT * FROM my_space_artifacts WHERE id = ?').get(artifact.id)
    assert('migration leaves storage path and publication binding intact', migrated.file_path === row.file_path
      && migrated.source_publications_json === row.source_publications_json)
    assert('second connection observes folder removal', !otherDb.prepare('SELECT id FROM my_space_folders WHERE id = ?').get(folder.id))

    const raceFolder = mySpace.createMySpaceFolder(db, USER_ID, { name: '并发测试' })
    const filesBefore = readdirSync(filesRoot).sort().join(',')
    // Schedule the deletion on the second real connection after the first
    // save's initial lookup and file write, immediately before its write transaction
    // (from BEGIN IMMEDIATE on, the write lock keeps the deletion out).
    const saveConnection = {
      exec(sql) {
        if (sql === 'BEGIN IMMEDIATE') mySpace.deleteMySpaceFolder(otherDb, USER_ID, raceFolder.id)
        db.exec(sql)
      },
      prepare: (sql) => db.prepare(sql),
    }
    assert('deletion between save preflight and insert rejects the save', throwsMessage(
      () => mySpace.saveMySpaceArtifact(saveConnection, USER_ID, { ...saveOptions, folderId: raceFolder.id }), /文件夹不存在/,
    ))
    assert('failed save cleans only the new PDF', readdirSync(filesRoot).sort().join(',') === filesBefore)

    const lockedFolder = mySpace.createMySpaceFolder(db, USER_ID, { name: '写锁测试' })
    let secondWriterRejected = false
    const deletingConnection = {
      exec: (sql) => db.exec(sql),
      prepare(sql) {
        if (sql.startsWith('UPDATE my_space_artifacts SET folder_id')) {
          secondWriterRejected = throwsMessage(() => mySpace.saveMySpaceArtifact(
            otherDb, USER_ID, { ...saveOptions, folderId: lockedFolder.id },
          ), /locked|busy/i)
        }
        return db.prepare(sql)
      },
    }
    mySpace.deleteMySpaceFolder(deletingConnection, USER_ID, lockedFolder.id)
    assert('a second save connection cannot insert while the deletion write lock is held', secondWriterRejected)
    assert('the second writer leaves no PDF or dangling row', readdirSync(filesRoot).sort().join(',') === filesBefore
      && !otherDb.prepare('SELECT id FROM my_space_artifacts WHERE folder_id = ?').get(lockedFolder.id))

    const projectionFailure = {
      exec: (sql) => db.exec(sql),
      prepare(sql) {
        if (sql.includes('PRAGMA table_info(draft_papers)')) throw new Error('test response projection failure')
        return db.prepare(sql)
      },
    }
    assert('post-commit projection failure still surfaces', throwsMessage(
      () => mySpace.saveMySpaceArtifact(projectionFailure, USER_ID, {
        ...saveOptions, folderId: null, fileName: ' .pdf ',
      }), /test response projection failure/,
    ))
    const committed = otherDb.prepare("SELECT * FROM my_space_artifacts WHERE file_name = '英语草稿卷-学生卷.pdf' AND folder_id IS NULL ORDER BY rowid DESC LIMIT 1").get()
    assert('post-commit failure retains committed row and PDF with the legacy default file name', committed?.folder_id === null
      && sha256(readFileSync(committed.file_path)) === sha256(body))
  } finally {
    otherDb.close()
  }

  db.prepare("UPDATE draft_papers SET status = 'deleted' WHERE id = 'draft-1'").run()
  const afterSourceGone = await readArtifact(() => mySpace.listMySpace(db, USER_ID).artifacts.find((item) => item.id === artifact.id))
  assert('artifact survives source draft deletion', afterSourceGone.sourceDraftExists === false && existsSync(row.file_path))

  mySpace.deleteMySpaceArtifact(db, USER_ID, filesRoot, artifact.id)
  assert('deleteMySpaceArtifact removes row', !db.prepare('SELECT id FROM my_space_artifacts WHERE id = ?').get(artifact.id))
  assert('deleteMySpaceArtifact removes PDF file', !existsSync(row.file_path))
  assert('deleteMySpaceArtifact does not delete source draft row', !!db.prepare("SELECT id FROM draft_papers WHERE id = 'draft-1'").get())

  mySpace.deleteMySpaceFolder(db, USER_ID, target.id)
  assert('deleteMySpaceFolder removes empty folder', !db.prepare('SELECT id FROM my_space_folders WHERE id = ?').get(target.id))
} finally {
  db.close()
  rmSync(tempRoot, { recursive: true, force: true })
}

if (failed > 0) {
  console.error(`\nC8 My Space contracts verify FAILED: ${passed} passed, ${failed} failed`)
  process.exit(1)
}

console.log(`\nC8 My Space contracts verify passed: ${passed} passed, 0 failed`)
