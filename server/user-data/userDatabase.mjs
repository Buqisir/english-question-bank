// 用户库：打开连接、建表和升级表结构。
import { existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureDraftPaperBlocksShape } from '../draft-paper/draftPaperStore.mjs'
import { ensureWorkshopDocumentsShape } from './workshopDocuments.mjs'
import { ensureMySpaceDatabaseShape } from '../my-space/mySpace.mjs'
import { ensureCommunityRatingsShape } from '../community/ratings.mjs'
import { ensureCreateRequestsShape } from './createRequests.mjs'
import { ensureCommunityUsageShape } from '../community/usageStore.mjs'
import { ensureExportedGroupsShape } from './exportedGroupsSchema.mjs'
import { ensureListeningNotebookDatabaseShape } from '../listening-notebook/store.mjs'
import { ensureListeningDictationShape } from './listeningDictationStore.mjs'
import { ensureListeningAttemptsShape } from '../listening-rec/attempts.mjs'
import { ensureMemberReportsShape } from '../community/reports.mjs'
import { ensureSentenceWishesShape } from './sentenceWishesSchema.mjs'
import { ensureKeepsakesShape } from '../my-space/keepsakes.mjs'
import { ensureLearnerResumeShape } from './learnerResume.mjs'
import { ensureAuthDatabaseShape } from '../auth/auth.mjs'
import { ensureAgentTokenShape } from '../agent-api/agentTokens.mjs'
import { ensureAgentSubmissionShape } from '../agent-api/agentSubmissions.mjs'
import { ensureUserVocabularyShape } from '../vocabulary/vocabularyStore.mjs'
import { dbPath, userDataDbPath } from './bankDatabase.mjs'

// User-data database (draft papers + My Space). Unlike the shared bank database,
// this one is self-healing: deploys never ship this file, so the shape must be
// created on demand rather than requiring scripts/init-db.sh to run first.
// Exported so scripts/create-user.mjs can open the same user database the
// server uses at runtime (plan.md decision 8 — reuse, do not duplicate the
// connection/ensure logic).
// Health check D2 (2026-12-09): the shape check (dozens of CREATE/ALTER/PRAGMA
// statements) used to run on every writable open. It now runs once per database
// file. The file is identified by device, inode and birth time (ext4 reuses an
// inode at once after a delete, birth time tells the new file apart), and any
// open that finds user_version below the shape's version runs it again, so a
// deleted-and-recreated or older file is always repaired. After restoring a backup
// in place over the same file, restart the service (required, not automatic).
// 4 (ADR-0030): users.account_type + account_grants; existing human accounts backfilled to teacher once.
const USER_DATABASE_SHAPE_VERSION = 4
let userDatabaseShapeIdentity = null

// busyTimeoutMs: command-line tools (create-user, grant-account) wait for the
// running service's lock, including during the shape migration below. The service
// itself keeps the default (fail fast, answered as a retryable 409).
export function openUserDatabase({ readOnly = false, busyTimeoutMs = 0 } = {}) {
  mkdirSync(path.dirname(userDataDbPath), { recursive: true })
  const db = new DatabaseSync(userDataDbPath, { readOnly })
  db.exec('PRAGMA foreign_keys = ON')
  if (busyTimeoutMs > 0) db.exec(`PRAGMA busy_timeout = ${Math.floor(busyTimeoutMs)}`)
  if (!readOnly) {
    try {
      const stat = statSync(userDataDbPath)
      const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
      const version = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0)
      if (userDatabaseShapeIdentity !== identity || version < USER_DATABASE_SHAPE_VERSION) {
        ensureUserDatabaseShape(db)
        userDatabaseShapeIdentity = identity
      }
    } catch (error) {
      db.close()
      throw error
    }
  }
  return db
}

// Exported so scripts/migrate-user-data-split.mjs can build/ensure the user database
// shape without duplicating the schema (single source of truth — plan.md decision 2).
//
// M0-4 user data isolation (docs/cuts/m0-4-user-scope/plan.md decisions 4-6 /
// ADR-0014 decision 5): three-phase shape.
//   1. Main CREATE TABLE IF NOT EXISTS block — always new-form (user_id columns +
//      UNIQUE(user_id, name) on folders). The old global "keep only the latest
//      current marker" dedup UPDATE is NOT here anymore — it is destructive across
//      users and must run at most once, inside the migration branch below.
//   2. Migration branch (`user_version < 3`, never `=== 3` — ADR-0012 §5): column
//      existence guards via PRAGMA table_info because a FRESH database also has
//      user_version 0 before this function ever runs (the version pragma is only
//      written at the end), so version alone can't tell "old db, needs migrating"
//      from "brand new db, already new-form".
//   3. Unconditional post-migration block — (re)creates the per-user current-draft
//      index and the two new secondary indexes, then bumps user_version to 3.
export function ensureUserDatabaseShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS draft_papers (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'local',
      title TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT 'english',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
      current_marker INTEGER NOT NULL DEFAULT 0 CHECK (current_marker IN (0, 1)),
      last_printed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS draft_paper_items (
      id TEXT PRIMARY KEY,
      draft_paper_id TEXT NOT NULL REFERENCES draft_papers(id) ON DELETE CASCADE,
      group_id TEXT NOT NULL,
      source_paper_id TEXT NOT NULL DEFAULT '',
      order_index INTEGER NOT NULL DEFAULT 0,
      page_break_before INTEGER NOT NULL DEFAULT 0 CHECK (page_break_before IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(draft_paper_id, group_id)
    );
    CREATE INDEX IF NOT EXISTS idx_draft_paper_items_draft ON draft_paper_items(draft_paper_id, order_index);
    CREATE INDEX IF NOT EXISTS idx_draft_paper_items_group ON draft_paper_items(group_id);
  `)
  // 草稿卷内容块（单句语法填空等），和题组同级；CREATE IF NOT EXISTS，老库下次写打开时补上。
  ensureDraftPaperBlocksShape(db)
  ensureMySpaceDatabaseShape(db)
  ensureAuthDatabaseShape(db)
  ensureAgentTokenShape(db)
  ensureAgentSubmissionShape(db)
  ensureUserVocabularyShape(db)
  ensureListeningNotebookDatabaseShape(db)
  ensureListeningDictationShape(db)
  ensureListeningAttemptsShape(db)
  ensureLearnerResumeShape(db)
  ensureMemberReportsShape(db)
  ensureSentenceWishesShape(db)
  ensureKeepsakesShape(db)
  ensureCommunityUsageShape(db)
  ensureExportedGroupsShape(db)
  ensureWorkshopDocumentsShape(db)
  ensureCommunityRatingsShape(db)
  ensureCreateRequestsShape(db)

  const userVersionRow = db.prepare('PRAGMA user_version').get()
  const userVersion = Number(userVersionRow?.user_version || 0)

  if (userVersion < 3) {
    const hasColumn = (table, column) =>
      db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column)

    // my_space_folders is handled separately below (full table rebuild, because its
    // UNIQUE constraint also needs to change from global to per-user) — captured
    // BEFORE any ALTER TABLE runs against it, and excluded from this simple
    // add-column loop so the rebuild-vs-already-new-form check stays accurate.
    const foldersHadUserIdBeforeRebuild = hasColumn('my_space_folders', 'user_id')

    for (const table of ['draft_papers', 'my_space_artifacts']) {
      if (!hasColumn(table, 'user_id')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT NOT NULL DEFAULT 'local'`)
      }
    }

    // One-time global dedup: at this point in a real upgrade every row is still
    // 'local' (single-user history), so "keep only the latest current draft
    // globally" and "keep only the latest current draft per user" are the same
    // operation. This must never run again after the version bump below — doing
    // so on every boot (the pre-M0-4 behavior) would wipe other users' current
    // markers in a multi-user world.
    db.exec(`
      UPDATE draft_papers
      SET current_marker = 0
      WHERE current_marker = 1
        AND id NOT IN (
          SELECT id
          FROM draft_papers
          WHERE current_marker = 1
          ORDER BY updated_at DESC, created_at DESC
          LIMIT 1
        );
    `)

    db.exec('DROP INDEX IF EXISTS idx_draft_papers_current_one')

    // my_space_folders.name was an inline UNIQUE (global) column; SQLite cannot
    // ALTER an inline constraint, so a real pre-M0-4 table (no user_id column yet
    // at the top of this branch) must be rebuilt. PA MF-2 hard constraint (plan.md
    // decision 5): PRAGMA foreign_keys OFF/ON must run OUTSIDE any transaction —
    // node:sqlite silently no-ops that PRAGMA inside an active transaction, which
    // would leave the FK check disabled-in-appearance-only during the rebuild.
    // The rebuild body itself (create temp table -> copy -> drop -> rename) is
    // wrapped in exactly one BEGIN...COMMIT so a crash mid-rebuild can never leave
    // a half-migrated (old table dropped, new table not yet renamed) database on
    // disk — SQLite's CREATE TABLE IF NOT EXISTS on next boot would otherwise
    // silently recreate an empty new-form table and the old folder rows would be
    // gone for good.
    if (!foldersHadUserIdBeforeRebuild) {
      db.exec('PRAGMA foreign_keys = OFF')
      db.exec('BEGIN')
      try {
        db.exec(`
          CREATE TABLE my_space_folders__m04_new (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL DEFAULT 'local',
            name TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(user_id, name)
          );
        `)
        db.exec(`
          INSERT INTO my_space_folders__m04_new (id, user_id, name, created_at, updated_at)
          SELECT id, 'local', name, created_at, updated_at FROM my_space_folders;
        `)
        db.exec('DROP TABLE my_space_folders')
        db.exec('ALTER TABLE my_space_folders__m04_new RENAME TO my_space_folders')
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      } finally {
        db.exec('PRAGMA foreign_keys = ON')
      }
      const fkViolations = db.prepare('PRAGMA foreign_key_check').all()
      if (fkViolations.length > 0) {
        throw new Error(`ensureUserDatabaseShape: foreign_key_check found ${fkViolations.length} violation(s) after my_space_folders rebuild`)
      }
    }
  }

  // Unconditional (idempotent): the per-user current-draft index and the two
  // user-scoped secondary indexes must exist regardless of whether the migration
  // branch above ran this boot.
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_draft_papers_current_one
    ON draft_papers(user_id, current_marker)
    WHERE current_marker = 1;
    CREATE INDEX IF NOT EXISTS idx_draft_papers_current ON draft_papers(current_marker, updated_at);
    CREATE INDEX IF NOT EXISTS idx_draft_papers_user_status ON draft_papers(user_id, status, updated_at);
    CREATE INDEX IF NOT EXISTS idx_my_space_artifacts_user ON my_space_artifacts(user_id, generated_at);
  `)

  if (userVersion < USER_DATABASE_SHAPE_VERSION) {
    db.exec('BEGIN IMMEDIATE')
    try {
      // Re-read inside the write lock: another process (create-user.mjs while the
      // service boots) may have migrated and then created a student meanwhile.
      const lockedVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0)
      // ADR-0030: 迁移当天所有真人账号（Owner 和成员）归老师包，能力和今天一样。
      // 只在第一次升到版本 4 时跑一次；之后新建的学生账号不会被改回老师。
      // 导题 Agent 账号留默认值（它们的能力一律为空）。
      if (lockedVersion < 4) {
        db.exec("UPDATE users SET account_type = 'teacher' WHERE account_kind = 'human'")
      }
      if (lockedVersion < USER_DATABASE_SHAPE_VERSION) db.exec(`PRAGMA user_version = ${USER_DATABASE_SHAPE_VERSION}`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

export function warnIfSharedDatabaseStillHasUserTables() {
  if (!existsSync(dbPath)) return
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'draft_papers'")
      .get()
    if (row) {
      console.warn(
        '[warn] question-bank.sqlite 仍带有用户数据表（draft_papers 等）。' +
          '请运行一次性迁移: node scripts/migrate-user-data-split.mjs',
      )
    }
  } finally {
    db.close()
  }
}
