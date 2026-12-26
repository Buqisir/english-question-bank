#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readApiSource } from './lib/apiSource.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

let passed = 0
let failed = 0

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

console.log('C8 verify: draft paper contracts')

// M0-1 user-data split: draft_papers / draft_paper_items schema now lives solely in
// server/user-data/userDatabase.mjs's ensureUserDatabaseShape (single source of truth per ADR-0011 /
// plan.md decision 2) — data/sql/schema.sql must NOT contain these tables anymore.
const schema = read('data/sql/schema.sql')
assert('schema.sql no longer defines draft_papers (moved to user database)', !/CREATE TABLE IF NOT EXISTS draft_papers/.test(schema))
assert('schema.sql no longer defines draft_paper_items (moved to user database)', !/CREATE TABLE IF NOT EXISTS draft_paper_items/.test(schema))

const server = readApiSource()
const draftRoutes = read('server/draft-paper/draftPaperRoutes.mjs')
const draftStore = read('server/draft-paper/draftPaperStore.mjs')
const ensureUserDbStart = server.indexOf('function ensureUserDatabaseShape')
const ensureUserDbEnd = server.indexOf('function warnIfSharedDatabaseStillHasUserTables', ensureUserDbStart)
const ensureUserDbSource = ensureUserDbStart >= 0 && ensureUserDbEnd > ensureUserDbStart
  ? server.slice(ensureUserDbStart, ensureUserDbEnd)
  : ''
assert('ensureUserDatabaseShape source located', Boolean(ensureUserDbSource))
assert('ensureUserDatabaseShape creates draft_papers table', ensureUserDbSource.includes('CREATE TABLE IF NOT EXISTS draft_papers'))
assert('ensureUserDatabaseShape creates draft_paper_items table', ensureUserDbSource.includes('CREATE TABLE IF NOT EXISTS draft_paper_items'))
assert('draft paper has current_marker', /current_marker INTEGER NOT NULL DEFAULT 0/.test(ensureUserDbSource))
// M0-4 (docs/cuts/m0-4-user-scope/plan.md decision 4 / PA SW-6): the current-draft
// unique index is now composite (user_id, current_marker) and lives in the
// unconditional post-migration block, not immediately after CREATE TABLE — window
// re-measured against the current source (was 160 for the old single-column form).
assert('draft papers table carries user_id', /user_id TEXT NOT NULL DEFAULT 'local'/.test(ensureUserDbSource))
assert('draft paper enforces one current marker PER USER (composite index)', /CREATE UNIQUE INDEX IF NOT EXISTS idx_draft_papers_current_one[\s\S]{0,160}ON draft_papers\(user_id, current_marker\)[\s\S]{0,60}WHERE current_marker = 1/.test(ensureUserDbSource))
assert('draft item stores group id (no cross-database FK)', /group_id TEXT NOT NULL,/.test(ensureUserDbSource) && !/group_id TEXT NOT NULL REFERENCES question_groups/.test(ensureUserDbSource))
assert('draft item stores page_break_before', /page_break_before INTEGER NOT NULL DEFAULT 0/.test(ensureUserDbSource))
assert('draft item prevents duplicate group in one draft', /UNIQUE\(draft_paper_id,\s*group_id\)/.test(ensureUserDbSource))
// M0-4 (PA MF-2 / ADR-0012 §5): the global dedup UPDATE moved from the unconditional
// main exec into the one-time `userVersion < 3` migration branch (running it on every
// boot would wipe other users' current markers in a multi-user world) — window
// re-measured (was 260, gap is now ~92 chars after removing the old duplicate index).
assert('migration branch is guarded by user_version < 3 (never === 3, ADR-0012 §5)', /userVersion < 3/.test(ensureUserDbSource) && !/userVersion === 3/.test(ensureUserDbSource))
assert('dedup UPDATE lives inside the migration branch (one-time, not every boot)', /if \(userVersion < 3\)[\s\S]{0,1300}UPDATE draft_papers[\s\S]{0,260}id NOT IN/.test(ensureUserDbSource))
assert('migration branch drops the old single-column current-draft index before recreating it composite', /DROP INDEX IF EXISTS idx_draft_papers_current_one/.test(ensureUserDbSource))
assert('column-existence guard uses PRAGMA table_info (fresh-db-vs-old-db double guard)', /PRAGMA table_info/.test(ensureUserDbSource))
assert('server exposes current draft route', draftRoutes.includes('/api\\/draft-papers\\/current'))
assert('server exposes draft migration route', draftRoutes.includes('/api\\/draft-papers\\/migrate-assembly-basket'))
assert('server exposes draft PDF route', draftRoutes.includes('/print-pdf'))
assert('server updates draft title', /UPDATE draft_papers SET title = \?/.test(draftStore))
assert('server updates item order_index', /UPDATE draft_paper_items\s+SET order_index = \?/.test(draftStore))
assert('server updates page_break_before', /page_break_before = \?/.test(draftStore))
assert('orphaned draft items are tolerated on read (groupMissing)', draftStore.includes('groupMissing'))
assert('export input construction filters out groupMissing items', draftStore.includes('.filter((item) => !item.groupMissing)'))
const getDraftByIdStart = draftRoutes.indexOf("defineRoute('GET', /^\\/api\\/draft-papers\\/([^/]+)$/")
const getDraftByIdEnd = draftRoutes.indexOf("defineRoute('PATCH', /^\\/api\\/draft-papers\\/([^/]+)$/", getDraftByIdStart)
const getDraftByIdRoute = getDraftByIdStart >= 0 && getDraftByIdEnd > getDraftByIdStart
  ? draftRoutes.slice(getDraftByIdStart, getDraftByIdEnd)
  : ''
assert('server draft-by-id GET route exists', Boolean(getDraftByIdRoute))
assert(
  'server draft-by-id GET opens read-only user + bank DB connections',
  getDraftByIdRoute.includes('openUserDatabase({ readOnly: true })') && getDraftByIdRoute.includes('openDatabase({ readOnly: true })'),
)
assert('server draft-by-id GET does not change current draft marker', !getDraftByIdRoute.includes('markCurrentDraftPaper'))

const domain = read('app/src/domain/questionBank.ts')
assert('QuestionGroupCard has canAddToDraftPaper', /canAddToDraftPaper:\s*boolean/.test(domain))
assert('QuestionGroupCard has draftPaperButtonState', /draftPaperButtonState:\s*'add'\s*\|\s*'in_current_draft'\s*\|\s*'disabled'/.test(domain))
assert('QuestionGroupCard has currentDraftPaperId', /currentDraftPaperId:\s*string\s*\|\s*null/.test(domain))
assert('QuestionGroupCard has printUnavailableReason', /printUnavailableReason:\s*string\s*\|\s*null/.test(domain))
assert('DraftPaper type exists', /export type DraftPaper = DraftPaperSummary/.test(domain))

const service = read('app/src/services/draftPapers.ts')
assert('draft service can fetch current draft', service.includes('fetchCurrentDraftPaper'))
assert('draft service can add group to current draft', service.includes('addGroupToCurrentDraftPaper'))
assert('draft service can migrate assembly basket', service.includes('migrateAssemblyBasketToDraftPaper'))
assert('draft service can download PDF', service.includes('downloadDraftPaperPdf'))

const app = read('app/src/App.tsx')
assert('App has draft-paper route state',
  /switch \(route\.view\) \{[^}]*case 'draft-paper':\s*(?:case '[\w-]+':\s*)*return route\.view/.test(app)
    && app.includes('const view = displayedAppView(route, isOwnerView)')
    && app.includes("if (view === 'draft-paper') {"))
assert('App renders DraftPaperWorkbench', app.includes('<DraftPaperWorkbench'))
assert('App add-to-draft uses server service', app.includes('addGroupToCurrentDraftPaperRequest'))
const addGroupsFn = app.slice(app.indexOf('async function addGroupsToBasket'), app.indexOf('function addToBasket'))
assert(
  'App add does not auto-open draft after successful add',
  !/await refreshQuestionGroups\(\)[\s\S]{0,120}openDraftPaperWorkbench/.test(addGroupsFn),
)
assert('App opens draft for already-added group', /draftPaperButtonState === 'in_current_draft'[\s\S]{0,180}openDraftPaperWorkbench/.test(app))

const card = read('app/src/concierge/ConciergeGroupCard.tsx')
// 走查第四节第 6 条（Owner 2026-11-14）：卡片上的加入键换成共用 DraftAddButton，三种样子的字和停用条件都在它里面；
// 卡片直接交给它含服务端草稿状态的题组。
const draftAdd = read('app/src/shared-ui/DraftAddButton.tsx')
assert('Concierge card hands its group to the shared add button', /<DraftAddButton[\s\S]{0,120}target=\{group\}/.test(card))
assert('Concierge card shows joined draft label', draftAdd.includes('已加入') && /const added = state === 'in_current_draft'/.test(draftAdd))
assert('Concierge card shows add draft label', draftAdd.includes('加入草稿卷'))
assert('Concierge card disables only disabled state', /const unavailable = state === 'disabled' \|\| \(!added && target\.canAddToDraftPaper === false\)/.test(draftAdd))
assert('Concierge card exposes deterministic group id for smoke', /data-group-id=\{group\.id\}/.test(card))

const workbench = read('app/src/features/draft-paper/DraftPaperWorkbench.tsx')
assert('workbench surfaces skipped legacy basket migration count', workbench.includes('skippedCount > 0') && workbench.includes('因不可打印被跳过'))

const basket = read('app/src/paperAssembly/basketPersistence.ts')
assert('legacy basket key remains readable for migration', basket.includes("ASSEMBLY_BASKET_STORAGE_KEY = 'assembly-basket-v1'"))
assert('legacy basket save is no-op', /export function saveAssemblyBasket\(items: BasketItem\[\]\): void \{\s*void items\s*\}/.test(basket))
assert('legacy basket write path removed', !basket.includes('localStorage.setItem'))

assert('DraftPaperWorkbench TSX exists', existsSync(path.join(rootDir, 'app/src/features/draft-paper/DraftPaperWorkbench.tsx')))
assert('DraftPaperWorkbench CSS exists', existsSync(path.join(rootDir, 'app/src/features/draft-paper/DraftPaperWorkbench.css')))

if (failed > 0) {
  console.error(`\nC8 draft paper contracts verify FAILED: ${passed} passed, ${failed} failed`)
  process.exit(1)
}

console.log(`\nC8 draft paper contracts verify passed: ${passed} passed, 0 failed`)
