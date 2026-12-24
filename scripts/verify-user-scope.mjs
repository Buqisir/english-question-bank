#!/usr/bin/env node
// M0-4 verify: user data isolation contract (docs/cuts/m0-4-user-scope/plan.md
// "验收" 1-3). Hermetic: every one of the 4 env-path vars the plan's Forbidden
// section names (QUESTION_BANK_DB / USER_DATA_DB / QUESTION_BANK_PAPER_ASSET_ROOT /
// QUESTION_BANK_USER_SPACE_ROOT) is pointed at a throwaway temp dir, plus a
// dedicated port — same discipline as scripts/verify-owner-gate.mjs (M0-3's
// hermeticity fix landed after that cut shipped without the paper-assets override).
// No vivliostyle dependency: artifact rows for the My Space assertions are inserted
// directly into a temp user-data DB via a short-lived DatabaseSync connection rather
// than going through the real PDF export pipeline.
//
// Three fixtures, matching plan.md verification 1/2/3:
//   1. Open-mode regression: empty users table, full draft/my-space CRUD flow,
//      then a direct DB check that every touched row's user_id = 'local'.
//   2. Two-user isolation: CLI-created owner A + member B, logged in, cross-user
//      404s on drafts/items/print-html/artifacts (incl. PA MF-3's "borrow A's
//      draftId through the export route" vector), folder same-name-per-user vs.
//      same-name-within-user, and owner-has-no-private-data-privilege.
//   3. Migration: hand-built v2-shape DB (no user_id columns, user_version=2, one
//      current_marker=1 row) -> ensure -> assert columns/backfill/index/version;
//      re-run ensure -> idempotent; separately, a hand-built half-migrated DB
//      (draft_papers already has user_id, my_space_folders does not,
//      user_version still 2) -> ensure -> converges to v3 with folder data intact
//      (PA MF-2 crash-reentry path).
import { createHash, randomUUID } from 'node:crypto'
import { draftEditFingerprint } from '../shared/draftEditFingerprint.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrateGroupOwnershipFixture, rebuildGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { DatabaseSync } from 'node:sqlite'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import { seedBankDatabaseWithConfirmedCanonicalGroups } from '../test-fixtures/paper-canonical/confirmedBankFixture.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

let passed = 0
let failed = 0

function assert(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

// ── Shared server-process harness (same shape as verify-owner-gate.mjs) ──────────

const children = []

function startServer(env) {
  const child = spawn('node', ['server/api.mjs'], {
    cwd: rootDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  let logBuffer = ''
  child.stdout.on('data', (chunk) => {
    logBuffer += chunk.toString()
  })
  child.stderr.on('data', (chunk) => {
    logBuffer += chunk.toString()
  })
  child.getLog = () => logBuffer
  return child
}

async function waitForLog(child, text, timeoutMs = 60_000) {
  const startedAt = Date.now()
  while (!child.getLog().includes(text)) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`Timed out waiting for the server to log ${text}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function waitForHttp(url, timeoutMs = 20_000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url)
      if (response.status) return
    } catch {
      // keep waiting for the server to come up
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function makeReq(apiPort) {
  return async function req(urlPath, { method = 'GET', body, cookie, origin } = {}) {
    const headers = {}
    if (origin) headers.origin = origin
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (cookie) headers.cookie = cookie
    const response = await fetch(`http://127.0.0.1:${apiPort}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const setCookie = response.headers.get('set-cookie')
    let json = null
    try {
      json = await response.json()
    } catch {
      // some responses are not JSON (e.g. print-html)
    }
    return { status: response.status, json, setCookie, cacheControl: response.headers.get('cache-control'),
      serverTiming: response.headers.get('server-timing') || '' }
  }
}

function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['scripts/create-user.mjs', ...args], {
      cwd: rootDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk.toString()))
    child.stderr.on('data', (chunk) => (output += chunk.toString()))
    child.on('close', (code) => {
      if (code === 0) resolve(output)
      else reject(new Error(`create-user.mjs ${args.join(' ')} exited with code ${code}\n${output}`))
    })
  })
}

function cookieHeaderFrom(setCookieValue) {
  return setCookieValue.split(';')[0]
}

// Seeds a bank DB with the full production schema plus one raw printable Cloze
// fixture. Ticket 34 requires this unpublished family to be rejected at the
// public draft seam; the isolation assertions then use empty current drafts.
function seedBankDatabaseWithPrintableGroup(dbPath, groupId, paperAssetsDir) {
  const db = new DatabaseSync(dbPath)
  db.exec(readFileSync(path.join(rootDir, 'data/sql/schema.sql'), 'utf8'))
  db.exec(`
    INSERT INTO sources (id, source_type, year, region, paper_name, section, note)
    VALUES ('src-user-scope-verify', 'self_made', 2026, 'M0-4', 'User Scope Verify', '完形填空', 'verify-user-scope fixture');
    INSERT INTO passages (id, source_id, title, material_text, summary, theme, discourse_type, difficulty)
    VALUES (
      'passage-user-scope-verify',
      'src-user-scope-verify',
      'User scope verify passage',
      'This passage exists only to make the group print-ready. __1__ __2__ __3__ __4__ __5__ for the verify-user-scope hermetic fixture.',
      'User scope verify passage',
      '人与自我',
      'cloze',
      'medium'
    );
    INSERT INTO question_groups (id, passage_id, group_type, title, instruction, display_order, default_score, difficulty, note)
    VALUES ('${groupId}', 'passage-user-scope-verify', 'cloze', 'User scope verify group', 'Choose the best answer.', 1, 1, 'medium', 'verify fixture');
  `)
  const insertQuestion = db.prepare(`
    INSERT INTO questions (id, group_id, question_no, question_type, stem, answer, explanation, difficulty, score, display_order, note)
    VALUES (?, ?, ?, '完形语义', ?, 'A', 'verify fixture', 'medium', 1, ?, '')
  `)
  const insertOption = db.prepare(`
    INSERT INTO options (id, question_id, label, content, display_order)
    VALUES (?, ?, ?, ?, ?)
  `)
  for (let i = 1; i <= 5; i += 1) {
    const qid = `${groupId}-q${i}`
    insertQuestion.run(qid, groupId, String(i), `Verify stem ${i} with printable content.`, i)
    for (const [optionIndex, label] of ['A', 'B', 'C', 'D'].entries()) {
      insertOption.run(`${qid}-${label}`, qid, label, `Option ${label}`, optionIndex + 1)
    }
  }
  migrateGroupOwnershipFixture(db, paperAssetsDir)
  db.close()
}

function makeTempFixture(prefix) {
  const tempRoot = mkdtempSync(path.join(tmpdir(), prefix))
  const dbPath = path.join(tempRoot, 'question-bank.sqlite')
  const userDataDbPath = path.join(tempRoot, 'user-data.sqlite')
  const paperAssetsDir = path.join(tempRoot, 'paper-assets')
  const userSpaceRoot = path.join(tempRoot, 'user-space-files')
  mkdirSync(paperAssetsDir, { recursive: true })
  mkdirSync(userSpaceRoot, { recursive: true })
  return { tempRoot, dbPath, userDataDbPath, paperAssetsDir, userSpaceRoot }
}

function envFor(fixture, port) {
  return {
    ...process.env, ...checkDataRoots(fixture.tempRoot),
    QUESTION_BANK_DB: fixture.dbPath,
    USER_DATA_DB: fixture.userDataDbPath,
    QUESTION_BANK_PAPER_ASSET_ROOT: fixture.paperAssetsDir,
    QUESTION_BANK_USER_SPACE_ROOT: fixture.userSpaceRoot,
    // Startup migrations require the Review leader. Independent fixture DBs
    // must not lose that migration to another verifier's host-wide lock.
    EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT: path.join(fixture.tempRoot, 'review-locks'),
    QUESTION_BANK_API_PORT: String(port),
    QUESTION_BANK_QUESTION_GROUPS_PREWARM_MS: '0',
    QUESTION_BANK_OTTER_INSIGHTS_WARM_MS: '0',
    // BUB-487: the full list builds in slices; yield at every step so requests interleave.
    QUESTION_BANK_QUESTION_GROUPS_SLICE_MS: '0',
    QUESTION_BANK_SQLITE_JOURNAL: 'wal', // slices only run on a WAL bank, as in production
  }
}

async function stopServerAndCleanup(fixture) {
  for (const child of children.splice(0, children.length)) child.kill()
  await new Promise((resolve) => setTimeout(resolve, 150))
  rmSync(fixture.tempRoot, { recursive: true, force: true })
}

// ── Fixture 1: open-mode regression ───────────────────────────────────────────────

async function verifyOpenModeRegression() {
  const fixture = makeTempFixture('eqb-verify-user-scope-open-')
  const groupId = 'g-user-scope-open'
  seedBankDatabaseWithPrintableGroup(fixture.dbPath, groupId, fixture.paperAssetsDir)
  const apiPort = 9931
  const env = envFor(fixture, apiPort)
  const req = makeReq(apiPort)
  const server = startServer(env)

  try {
    await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`)

    const addResult = await req('/api/draft-papers/current/items', {
      method: 'POST',
      body: { groupId },
    })
    assert('1. open mode: raw Cloze add rejects without a Canonical publication', addResult.status === 400 && /CANONICAL_SOURCE_PAPER_ID_UNAVAILABLE/.test(addResult.json?.error || ''), `status=${addResult.status} body=${JSON.stringify(addResult.json)}`)

    const absentCurrent = await req('/api/draft-papers/current')
    assert('1. open mode: rejected raw Cloze add creates no current draft', absentCurrent.status === 404, `status=${absentCurrent.status} body=${JSON.stringify(absentCurrent.json)}`)

    const currentResult = await req('/api/draft-papers/current?create=1')
    assert('1. open mode: empty current draft creation succeeds', currentResult.status === 200 && currentResult.json?.draftPaper?.items?.length === 0, `status=${currentResult.status} body=${JSON.stringify(currentResult.json)}`)
    const draftPaperId = currentResult.json?.draftPaper?.id

    const folderResult = await req('/api/my-space/folders', {
      method: 'POST',
      body: { name: '开放模式文件夹' },
    })
    assert('1. open mode: folder create succeeds', folderResult.status === 201, `status=${folderResult.status}`)

    // BUB-477: the server builds the list at startup, so the first visitor never builds it. Wait for that
    // build to report: on a busy machine a visitor can arrive before its turn comes (BUB-559, BUB-676).
    await waitForLog(server, '"question-groups-prewarm"')
    const listResult = await req('/api/question-groups')
    assert('1. open mode: list question groups succeeds (getDraftSearchContext w/ local userId)', listResult.status === 200)
    assert('1. open mode: first list request is served from the startup prewarm', /qg_cache_hit/.test(listResult.serverTiming), listResult.serverTiming)
    const secondList = await req('/api/question-groups')
    assert('1. open mode: the next list request is a cache hit', /qg_cache_hit/.test(secondList.serverTiming), secondList.serverTiming)
    const card = listResult.json?.questionGroups?.find((g) => g.id === groupId)
    assert('1. open mode: rejected raw group is never marked in the current draft', card?.draftPaperButtonState !== 'in_current_draft', JSON.stringify(card))

    // Direct DB check: every touched row's user_id must be 'local' (decision 1).
    const userDb = new DatabaseSync(fixture.userDataDbPath, { readOnly: true })
    try {
      const draftRows = userDb.prepare('SELECT user_id FROM draft_papers').all()
      assert('1. open mode: all draft_papers rows are user_id=local', draftRows.length > 0 && draftRows.every((row) => row.user_id === 'local'), JSON.stringify(draftRows))
      const folderRows = userDb.prepare('SELECT user_id FROM my_space_folders').all()
      assert('1. open mode: all my_space_folders rows are user_id=local', folderRows.length > 0 && folderRows.every((row) => row.user_id === 'local'), JSON.stringify(folderRows))
    } finally {
      userDb.close()
    }

    assert('1. open mode: draftPaperId resolved for downstream sanity', typeof draftPaperId === 'string' && draftPaperId.length > 0)
  } finally {
    await stopServerAndCleanup(fixture)
  }
}

// ── Fixture 2: two-user isolation ─────────────────────────────────────────────────

async function verifyTwoUserIsolation() {
  const fixture = makeTempFixture('eqb-verify-user-scope-multi-')
  const { groupIds: [, canonicalGrammarFillGroupId], sourcePublication } = seedBankDatabaseWithConfirmedCanonicalGroups(
    fixture.dbPath,
    fixture.paperAssetsDir,
  )

  const apiPort = 9932
  const env = envFor(fixture, apiPort)
  const req = makeReq(apiPort)
  startServer(env)

  try {
    await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`)

    await runCli(['--username', 'verify-scope-owner-a', '--password', 'Verify-Pass-123', '--role', 'owner'], env)
    await runCli(['--username', 'verify-scope-member-b', '--password', 'Verify-Pass-123', '--role', 'member', '--account-type', 'teacher'], env)

    const loginA = await req('/api/auth/login', { method: 'POST', body: { username: 'verify-scope-owner-a', password: 'Verify-Pass-123' } })
    assert('2. A (owner) login succeeds', loginA.status === 200 && Boolean(loginA.setCookie))
    const cookieA = cookieHeaderFrom(loginA.setCookie)

    const loginB = await req('/api/auth/login', { method: 'POST', body: { username: 'verify-scope-member-b', password: 'Verify-Pass-123' } })
    assert('2. B (member) login succeeds', loginB.status === 200 && Boolean(loginB.setCookie))
    const cookieB = cookieHeaderFrom(loginB.setCookie)

    const summaryPath = '/api/draft-papers/current?summary=1'
    const assertSummary = async (label, cookie, summary) => {
      const actual = await req(summaryPath, { cookie })
      assert(`2. ${label}`, actual.status === 200 && actual.cacheControl === 'private, no-store'
        && JSON.stringify(actual.json) === JSON.stringify({ draftSummary: summary }),
      `status=${actual.status} cache=${actual.cacheControl} body=${JSON.stringify(actual.json)}`)
    }
    await assertSummary('no current draft yields explicit null without creating a row', cookieB, null)
    const anonymousSummary = await req(summaryPath)
    assert('2. anonymous summary is gated and private', anonymousSummary.status === 401
      && anonymousSummary.cacheControl === 'private, no-store' && !Object.hasOwn(anonymousSummary.json ?? {}, 'draftSummary'))
    for (const query of ['summary=1&create=1', 'summary=0', 'summary=1&summary=1']) {
      const result = await req('/api/draft-papers/current?' + query, { cookie: cookieA })
      assert(`2. summary rejects ambiguous parameters (${query})`,
        result.status === 400 && result.cacheControl === 'private, no-store')
    }
    await assertSummary('invalid parameters do not create a current draft', cookieA, null)
    await runCli(['--username', 'verify-scope-agent', '--password', 'Verify-Pass-123', '--role', 'member',
      '--account-kind', 'import_agent'], env)
    const agentLogin = await req('/api/auth/login', { method: 'POST', body: {
      username: 'verify-scope-agent', password: 'Verify-Pass-123',
    } })
    const agentSummary = await req(summaryPath, { cookie: cookieHeaderFrom(agentLogin.setCookie) })
    assert('2. import agent cannot read a draft summary and its denial is private', agentLogin.status === 200
      && agentSummary.status === 403 && agentSummary.cacheControl === 'private, no-store'
      && !Object.hasOwn(agentSummary.json ?? {}, 'draftSummary'))

    const coldUserId = loginA.json.user.id
    const coldDb = new DatabaseSync(fixture.userDataDbPath)
    try {
      coldDb.prepare("INSERT INTO draft_papers (id, user_id, title, current_marker) VALUES ('scope-cold', ?, 'Cold draft', 1)").run(coldUserId)
      coldDb.exec(`INSERT INTO draft_paper_items (id, draft_paper_id, group_id, order_index)
        VALUES ('scope-cold-item', 'scope-cold', 'fixture-missing-group', 1)`)
      const hasLateColumns = () => coldDb.prepare('PRAGMA table_info(draft_papers)').all()
        .some(row => row.name === 'student_label' || row.name === 'print_form')
      assert('2. cold summary begins before lazy metadata columns', !hasLateColumns())
      await assertSummary('cold summary counts a missing group without loading its card', cookieA, { id: 'scope-cold', count: 1 })
      assert('2. a cold summary leaves the schema untouched', !hasLateColumns())
      coldDb.exec("DELETE FROM draft_paper_items WHERE draft_paper_id = 'scope-cold'; DELETE FROM draft_papers WHERE id = 'scope-cold'")
    } finally {
      coldDb.close()
    }


    // A and B each create an empty current draft without colliding on the
    // composite (user_id, current_marker) unique index.
    const addA = await req('/api/draft-papers/current?create=1', { cookie: cookieA })
    assert('2. A creates an empty current draft (no UNIQUE collision)', addA.status === 200, `status=${addA.status} body=${JSON.stringify(addA.json)}`)
    const draftIdA = addA.json?.draftPaper?.id

    const addB = await req('/api/draft-papers/current?create=1', { cookie: cookieB })
    assert('2. B creates an empty current draft (no UNIQUE collision)', addB.status === 200, `status=${addB.status} body=${JSON.stringify(addB.json)}`)
    const draftIdB = addB.json?.draftPaper?.id

    assert('2. A and B got different draft ids', draftIdA && draftIdB && draftIdA !== draftIdB)

    const addCanonicalA = await req('/api/draft-papers/current/items', {
      method: 'POST',
      body: { groupId: canonicalGrammarFillGroupId },
      cookie: cookieA,
    })
    const itemIdA = addCanonicalA.json?.draftPaper?.items?.[0]?.id
    assert(
      '2. A adds a real confirmed Canonical child item',
      addCanonicalA.status === 201 && typeof itemIdA === 'string',
      `status=${addCanonicalA.status} body=${JSON.stringify(addCanonicalA.json)}`,
    )

    const currentA = await req('/api/draft-papers/current', { cookie: cookieA })
    assert('2. GET current for A returns A\'s own draft', currentA.status === 200 && currentA.json?.draftPaper?.id === draftIdA)
    const currentB = await req('/api/draft-papers/current', { cookie: cookieB })
    assert('2. GET current for B returns B\'s own draft', currentB.status === 200 && currentB.json?.draftPaper?.id === draftIdB)

    await assertSummary('owner sees own populated summary only', cookieA, { id: draftIdA, count: 1 })
    await assertSummary('member sees own empty summary only', cookieB, { id: draftIdB, count: 0 })

    // B's list only shows B's own draft (listDraftPapers scoped by userId).
    const listB = await req('/api/draft-papers', { cookie: cookieB })
    assert(
      '2. B\'s draft list only contains B\'s own draft',
      listB.status === 200 && listB.json?.draftPapers?.length === 1 && listB.json.draftPapers[0].id === draftIdB,
      JSON.stringify(listB.json),
    )

    // B uses A's draft id -> 404 on GET/PATCH/DELETE-items/print-html.
    const getByB = await req(`/api/draft-papers/${draftIdA}`, { cookie: cookieB })
    assert('2. B GET A\'s draftId -> 404', getByB.status === 404, `status=${getByB.status}`)

    const patchByB = await req(`/api/draft-papers/${draftIdA}`, { method: 'PATCH', body: { title: 'hijacked' }, cookie: cookieB })
    assert('2. B PATCH A\'s draftId -> 404', patchByB.status === 404, `status=${patchByB.status} body=${JSON.stringify(patchByB.json)}`)

    const conditionalPatchByB = await req(`/api/draft-papers/${draftIdA}`, {
      method: 'PATCH', body: { expectedFingerprint: 'stale', items: [] }, cookie: cookieB,
    })
    assert('2. B gets an ownership 404 before A’s fingerprint can be checked',
      conditionalPatchByB.status === 404 && conditionalPatchByB.json?.error === 'Draft paper not found')
    const patchItemByB = await req(`/api/draft-papers/${draftIdA}/items/${itemIdA}`, { method: 'PATCH', body: { pageBreakBefore: true }, cookie: cookieB })
    assert('2. B PATCH A\'s existing item -> 404 by ownership', patchItemByB.status === 404, `status=${patchItemByB.status} body=${JSON.stringify(patchItemByB.json)}`)

    const deleteItemByB = await req(`/api/draft-papers/${draftIdA}/items/${itemIdA}`, { method: 'DELETE', cookie: cookieB })
    assert('2. B DELETE A\'s existing item -> 404 by ownership', deleteItemByB.status === 404, `status=${deleteItemByB.status} body=${JSON.stringify(deleteItemByB.json)}`)

    const replaceByB = await req(`/api/draft-papers/${draftIdA}/items/${itemIdA}/replace`, {
      method: 'POST',
      body: {
        targetGroupId: 'group-2026-i-reading-a',
        replacementItemId: `draft-item-${randomUUID()}`,
        expectedFingerprint: draftEditFingerprint(currentA.json.draftPaper),
      },
      cookie: cookieB,
    })
    assert('2. B cannot replace A’s existing item (owned-item 404)',
      replaceByB.status === 404 && replaceByB.json?.error === 'Draft paper not found', JSON.stringify(replaceByB))
    const deleteDraftByB = await req(`/api/draft-papers/${draftIdA}`, { method: 'DELETE', cookie: cookieB })
    assert('2. B DELETE A\'s whole draft -> 404 by ownership', deleteDraftByB.status === 404, `status=${deleteDraftByB.status} body=${JSON.stringify(deleteDraftByB.json)}`)
    const crossOriginDeleteByA = await req(`/api/draft-papers/${draftIdA}`, { method: 'DELETE', cookie: cookieA, origin: 'https://evil.example' })
    assert('2. cross-origin DELETE of A\'s own draft -> 403', crossOriginDeleteByA.status === 403, `status=${crossOriginDeleteByA.status}`)
    const shelfB = await req('/api/my-space/drafts', { cookie: cookieB })
    assert('2. B\'s draft shelf never lists A\'s draft',
      shelfB.status === 200 && !shelfB.json?.draftPapers?.some((draft) => draft.id === draftIdA), JSON.stringify(shelfB.json))
    const overviewB = await req('/api/my-space/overview', { cookie: cookieB })
    assert('2. B\'s personal space home never shows A\'s draft',
      overviewB.status === 200 && !JSON.stringify(overviewB.json).includes(draftIdA), JSON.stringify(overviewB.json))
    const overviewForA = await req('/api/my-space/overview?learner=someone-else', { cookie: cookieB })
    assert('2. personal space home refuses another learner -> 403', overviewForA.status === 403, `status=${overviewForA.status}`)
    const aAfterCrossUserMutations = await req(`/api/draft-papers/${draftIdA}`, { cookie: cookieA })
    assert(
      '2. B item mutations leave A\'s existing Canonical child unchanged',
      aAfterCrossUserMutations.status === 200
        && aAfterCrossUserMutations.json?.draftPaper?.items?.length === 1
        && aAfterCrossUserMutations.json?.draftPaper?.items?.[0]?.id === itemIdA
        && aAfterCrossUserMutations.json?.draftPaper?.items?.[0]?.groupId === canonicalGrammarFillGroupId,
      `status=${aAfterCrossUserMutations.status} body=${JSON.stringify(aAfterCrossUserMutations.json)}`,
    )

    const printHtmlByB = await req(`/api/draft-papers/${draftIdA}/print-html?product=student`, { cookie: cookieB })
    assert('2. B GET A\'s print-html -> 404', printHtmlByB.status === 404, `status=${printHtmlByB.status}`)

    const paginationByB = await req(`/api/draft-papers/${draftIdA}/pagination?product=student`, { cookie: cookieB })
    assert("2. B cannot join or reuse A's student pagination", paginationByB.status === 404)

    // owner has no private-data privilege: A (owner) using B's draftId also 404s.
    const getAOnB = await req(`/api/draft-papers/${draftIdB}`, { cookie: cookieA })
    assert('2. A (owner) GET B\'s draftId -> 404 (no owner privilege on private data)', getAOnB.status === 404, `status=${getAOnB.status}`)

    // Folders: A and B can each create a folder with the SAME name; a second folder
    // with the same name for the SAME user still collides.
    const folderA = await req('/api/my-space/folders', { method: 'POST', body: { name: '共享名称文件夹' }, cookie: cookieA })
    assert('2. A creates folder "共享名称文件夹"', folderA.status === 201, `status=${folderA.status}`)
    const folderB = await req('/api/my-space/folders', { method: 'POST', body: { name: '共享名称文件夹' }, cookie: cookieB })
    assert('2. B creates a folder with the SAME name (per-user unique, not global)', folderB.status === 201, `status=${folderB.status} body=${JSON.stringify(folderB.json)}`)
    const folderADupe = await req('/api/my-space/folders', { method: 'POST', body: { name: '共享名称文件夹' }, cookie: cookieA })
    assert('2. A creating a SECOND folder with the same name still collides (within-user unique)', folderADupe.status === 400 && /已存在/.test(folderADupe.json?.error || ''), JSON.stringify(folderADupe.json))

    // Artifacts: hermetic (no vivliostyle — plan.md verify-user-scope requirement).
    // A "saves a draft to My Space" without running the real PDF export pipeline: a
    // fake PDF is inserted directly via saveMySpaceArtifact against the SAME temp
    // user-data DB file the running server is using (a second short-lived SQLite
    // connection to the same file is safe here — the server isn't writing to this
    // artifact row concurrently). saveMySpaceArtifact needs A's REAL resolved
    // userId (session.userId) so the folderId-ownership check inside it (and the
    // download-route ownership check below) line up against A's own folder row.
    const meA = await req('/api/auth/me', { cookie: cookieA })
    const userIdA = meA.json?.user?.id
    assert('2. resolved A\'s real userId via /api/auth/me', typeof userIdA === 'string' && userIdA.length > 0)

    const mySpaceModule = await import(path.join(rootDir, 'server/my-space/mySpace.mjs'))
    const artifactDb = new DatabaseSync(fixture.userDataDbPath)
    let artifactIdA
    let downloadUrlA
    try {
      const fakePdfBody = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF')
      const artifact = mySpaceModule.saveMySpaceArtifact(artifactDb, userIdA, {
        filesRoot: fixture.userSpaceRoot,
        draftPaper: { id: draftIdA, title: 'A\'s draft' },
        pdfBody: fakePdfBody,
        sourcePublications: [sourcePublication],
        folderId: folderA.json.folder.id,
        fileName: 'A-draft.pdf',
      })
      artifactIdA = artifact.id
      downloadUrlA = artifact.fileUrl
    } finally {
      artifactDb.close()
    }

    const downloadByBResponse = await fetch(`http://127.0.0.1:${apiPort}${downloadUrlA}`, { headers: { cookie: cookieB } })
    assert('2. B downloads A\'s artifact PDF -> 404', downloadByBResponse.status === 404, `status=${downloadByBResponse.status}`)
    const downloadByAResponse = await fetch(`http://127.0.0.1:${apiPort}${downloadUrlA}`, { headers: { cookie: cookieA } })
    assert('2. A downloads her own artifact PDF -> 200', downloadByAResponse.status === 200, `status=${downloadByAResponse.status}`)

    const deleteArtifactByB = await req(`/api/my-space/artifacts/${artifactIdA}`, { method: 'DELETE', cookie: cookieB })
    assert('2. B DELETE A\'s artifact -> 404', deleteArtifactByB.status === 404, `status=${deleteArtifactByB.status}`)

    // PA MF-3: B borrows A's draftId through the export/save-to-space route. This
    // 404s inside exportDraftPaperPdf's ownership check (via getDraftPaperPagination
    // -> getDraftPaper, both gated on (id, user_id) — draft-desk-b step4), BEFORE
    // the paged.js/Chromium pipeline is ever invoked — safe to exercise as a real
    // HTTP call in this hermetic script.
    const borrowByB = await req('/api/my-space/artifacts', { method: 'POST', body: { draftPaperId: draftIdA, product: 'student' }, cookie: cookieB })
    assert('2. B borrows A\'s draftId via POST /api/my-space/artifacts -> 404 (PA MF-3)', borrowByB.status === 404, `status=${borrowByB.status} body=${JSON.stringify(borrowByB.json)}`)

    // B tries to file an artifact into A's folder id. Exercised directly against
    // saveMySpaceArtifact (not the real POST route) to stay hermetic — going through
    // the route would require a genuine PDF export via vivliostyle for B's own
    // draft first, which this script deliberately does not run.
    const meB = await req('/api/auth/me', { cookie: cookieB })
    const userIdB = meB.json?.user?.id
    assert('2. resolved B\'s real userId via /api/auth/me', typeof userIdB === 'string' && userIdB.length > 0)
    const misfileDb = new DatabaseSync(fixture.userDataDbPath)
    let misfileRejected = false
    try {
      mySpaceModule.saveMySpaceArtifact(misfileDb, userIdB, {
        filesRoot: fixture.userSpaceRoot,
        draftPaper: { id: draftIdB, title: 'B\'s draft' },
        pdfBody: Buffer.from('%PDF-1.4\n%%EOF'),
        sourcePublications: [sourcePublication],
        folderId: folderA.json.folder.id,
        fileName: 'B-misfile.pdf',
      })
    } catch (error) {
      misfileRejected = /文件夹不存在/.test(error?.message || '')
    } finally {
      misfileDb.close()
    }
    assert('2. B files an artifact into A\'s folderId -> saveMySpaceArtifact rejects (PA MF-3 folderId ownership check)', misfileRejected)

    const patchPath = `/api/my-space/artifacts/${artifactIdA}`
    const memberFolderId = folderB.json.folder.id
    const ownerFolderId = folderA.json.folder.id
    const sameOrigin = `http://127.0.0.1:${apiPort}`
    const artifactPatch = (cookie, body, origin) => req(patchPath, { method: 'PATCH', cookie, body, origin })
    assert('2. member cannot rename another account’s artifact',
      (await artifactPatch(cookieB, { fileName: '不可改名' })).status === 404)
    assert('2. owner cannot move an artifact to a member’s folder',
      (await artifactPatch(cookieA, { folderId: memberFolderId })).status === 404)
    assert('2. artifact PATCH rejects unauthorized fields',
      (await artifactPatch(cookieA, { fileName: '不应改名', userId: userIdB })).status === 400)
    const crossSite = 'https://unrelated.test'
    assert('2. cross-site artifact PATCH is forbidden',
      (await artifactPatch(cookieA, { fileName: '不应改名' }, crossSite)).status === 403)
    assert('2. cross-site artifact DELETE is forbidden',
      (await req(patchPath, { method: 'DELETE', cookie: cookieA, origin: crossSite })).status === 403)
    assert('2. cross-site folder DELETE is forbidden',
      (await req(`/api/my-space/folders/${ownerFolderId}`, { method: 'DELETE', cookie: cookieA, origin: crossSite })).status === 403)
    const neighboringOrigin = `http://127.0.0.1:${apiPort + 1}`
    assert('2. same host on an unconfigured different port is rejected',
      (await artifactPatch(cookieA, { fileName: '不应改名' }, neighboringOrigin)).status === 403)
    for (const origin of [crossSite, neighboringOrigin]) {
      assert(`2. export and save rejects ${origin} before rendering`,
        (await req('/api/my-space/artifacts', {
          method: 'POST', cookie: cookieA, origin, body: { draftPaperId: draftIdA, product: 'student' },
        })).status === 403)
    }
    assert('2. malformed artifact DELETE route id is a bad request',
      (await req('/api/my-space/artifacts/%E0%A4%A', { method: 'DELETE', cookie: cookieA, origin: sameOrigin })).status === 400)
    const renamedA = await artifactPatch(cookieA, { fileName: '改名后', folderId: null }, sameOrigin)
    assert('2. same-origin PATCH updates both file name and folder',
      renamedA.status === 200 && renamedA.json?.artifact?.title === '改名后' && renamedA.json?.artifact?.folderId === null)
    const renamedDownload = await fetch(`${sameOrigin}${downloadUrlA}`, { headers: { cookie: cookieA } })
    assert('2. download headers reflect the new name', renamedDownload.headers.get('x-file-name') === encodeURIComponent('改名后.pdf')
      && renamedDownload.headers.get('content-disposition')?.includes(`filename*=UTF-8''${encodeURIComponent('改名后.pdf')}`))
    const sha = async (response) => createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex')
    assert('2. download SHA survives metadata updates', await sha(downloadByAResponse) === await sha(renamedDownload))

    const memberDb = new DatabaseSync(fixture.userDataDbPath)
    let memberArtifact
    let hiddenArtifact
    try {
      const memberSave = {
        filesRoot: fixture.userSpaceRoot, draftPaper: { id: draftIdB, title: 'B draft' },
        pdfBody: Buffer.from('%PDF-1.4\n%%EOF'), folderId: memberFolderId,
      }
      memberArtifact = mySpaceModule.saveMySpaceArtifact(memberDb, userIdB, { ...memberSave, sourcePublications: [sourcePublication] })
      hiddenArtifact = mySpaceModule.saveMySpaceArtifact(memberDb, userIdB, {
        ...memberSave, sourcePublications: [{ ...sourcePublication, publicationDigest: `sha256:${'0'.repeat(64)}` }],
      })
    } finally {
      memberDb.close()
    }
    const memberPath = `/api/my-space/artifacts/${memberArtifact.id}`
    const memberFolderPath = `/api/my-space/folders/${memberFolderId}`
    assert('2. owner cannot edit member artifact',
      (await req(memberPath, { method: 'PATCH', cookie: cookieA, body: { fileName: '不可改名' } })).status === 404)
    assert('2. owner cannot delete member folder',
      (await req(memberFolderPath, { method: 'DELETE', cookie: cookieA })).status === 404)
    assert('2. member cannot edit own unreadable-source artifact',
      (await req(`/api/my-space/artifacts/${hiddenArtifact.id}`, { method: 'PATCH', cookie: cookieB, body: { fileName: '不可改名' } })).status === 404)
    const memberRename = await req(memberPath, { method: 'PATCH', cookie: cookieB, body: { fileName: '成员试卷' }, origin: sameOrigin })
    assert('2. member renames own artifact', memberRename.status === 200 && memberRename.json?.artifact?.fileName === '成员试卷.pdf')
    const memberSnapshot = await req('/api/my-space', { cookie: cookieB })
    assert('2. member sees only visible accounts and publications', memberSnapshot.json?.artifacts?.length === 1
      && memberSnapshot.json?.folders?.find((folder) => folder.id === memberFolderId)?.artifactCount === 1)
    const memberDelete = await req(memberFolderPath, { method: 'DELETE', cookie: cookieB, origin: sameOrigin })
    assert('2. member removes own non-empty folder with no hidden count', memberDelete.status === 200 && JSON.stringify(memberDelete.json) === '{"ok":true}')
    const memberAfter = await req('/api/my-space', { cookie: cookieB })
    assert('2. member rename and folder removal survive reread', memberAfter.json?.artifacts?.some((item) =>
      item.id === memberArtifact.id && item.fileName === '成员试卷.pdf' && item.folderId === null))
    assert('2. member folder removal leaves owner’s folder intact',
      (await req('/api/my-space', { cookie: cookieA })).json?.folders?.some((folder) => folder.id === ownerFolderId))

    const publicationDb = new DatabaseSync(fixture.dbPath)
    const draftDb = new DatabaseSync(fixture.userDataDbPath)
    try {
      // The ordinary fixture models a legacy source without a file reference.
      // Bind this group's source to the publication for the legacy-key check.
      publicationDb.prepare(`
        UPDATE sources SET file_ref = ? WHERE id = (
          SELECT p.source_id FROM passages p JOIN question_groups g ON g.passage_id = p.id WHERE g.id = ?
        )
      `).run(`paper-assets/${sourcePublication.paperId}/versions/${sourcePublication.versionName}/paper-asset.json`, canonicalGrammarFillGroupId)
      draftDb.prepare(`
        INSERT INTO draft_paper_items (id, draft_paper_id, group_id, source_paper_id, order_index)
        VALUES ('scope-summary-member-item', ?, ?, 'legacy-source-key', 1)
      `).run(draftIdB, canonicalGrammarFillGroupId)
      // BUB-477: the whole question-group list is cached per (staff | reader) and per bank state.
      // Warm both entries, flip the paper to staff, then read each twice (miss, then hit).
      const listHas = async (cookie) => {
        const result = await req('/api/question-groups', { cookie })
        return { has: result.status === 200 && result.json.questionGroups.some((g) => g.id === canonicalGrammarFillGroupId), cacheControl: result.cacheControl }
      }
      assert('2. list cache: public paper is listed for owner and member before the flip',
        (await listHas(cookieA)).has && (await listHas(cookieB)).has)
      publicationDb.prepare("UPDATE canonical_paper_publications SET visibility = 'staff' WHERE paper_id = ?").run(sourcePublication.paperId)
      assert('2. list cache: ownership follows the flip', rebuildGroupOwnershipFixture(publicationDb, fixture.paperAssetsDir).ready === true)
      for (const round of ['miss', 'hit']) {
        // On the miss both sliced builds run at the same time, each under its own reader.
        const [ownerList, memberList] = await Promise.all([listHas(cookieA), listHas(cookieB)])
        assert(`2. list cache ${round}: owner still lists the staff paper with a private no-store response`,
          ownerList.has && ownerList.cacheControl === 'private, no-store', JSON.stringify(ownerList))
        assert(`2. list cache ${round}: member never gets the staff paper from the shared cache`, !memberList.has, JSON.stringify(memberList))
      }
      await assertSummary('human owner can see the staff publication count', cookieA, { id: draftIdA, count: 1 })
      // Owner 2026-12-10 (spec S7): an item whose paper went staff-only stays in the draft, offline.
      // The summary counts the member's own items; the item itself carries no card (verify-soft-publication-reads).
      await assertSummary('member keeps the count of an offline item through a legacy group source binding', cookieB, { id: draftIdB, count: 1 })
      draftDb.prepare(`
        UPDATE draft_paper_items SET group_id = 'fixture-missing-group', source_paper_id = ?
        WHERE id = 'scope-summary-member-item'
      `).run(sourcePublication.paperId)
      await assertSummary('member keeps the count of an offline item through the stored paper id of a missing group', cookieB, { id: draftIdB, count: 1 })
      publicationDb.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(sourcePublication.paperId)
      await assertSummary('archived-only publication keeps the owner count', cookieA, { id: draftIdA, count: 1 })
      await assertSummary('archived-only publication keeps the member count', cookieB, { id: draftIdB, count: 1 })
      draftDb.prepare('UPDATE draft_papers SET current_marker = 0 WHERE id = ?').run(draftIdB)
      await assertSummary('existing drafts without a current marker stay null', cookieB, null)
    } finally {
      draftDb.close()
      publicationDb.close()
    }

  } finally {
    await stopServerAndCleanup(fixture)
  }
}

function snapshotDraftMutationState(fixture) {
  const userBytes = readFileSync(fixture.userDataDbPath)
  const userDb = new DatabaseSync(fixture.userDataDbPath, { readOnly: true })
  try {
    return {
      bytes: userBytes.toString('base64'),
      userVersion: userDb.prepare('PRAGMA user_version').get().user_version,
      drafts: userDb.prepare('SELECT * FROM draft_papers ORDER BY id').all(),
      items: userDb.prepare('SELECT * FROM draft_paper_items ORDER BY id').all(),
      artifacts: userDb.prepare('SELECT * FROM my_space_artifacts ORDER BY id').all(),
      userSpaceEntries: readdirSync(fixture.userSpaceRoot).sort(),
    }
  } finally {
    userDb.close()
  }
}

function disableCanonicalPublication(fixture, mode) {
  if (mode === 'corrupt') {
    const canonicalGroupsPath = path.join(
      fixture.paperAssetsDir,
      'paper-2026-i',
      'versions',
      'v1',
      'canonical',
      'canonical-question-groups-v1.json',
    )
    writeFileSync(
      canonicalGroupsPath,
      `${readFileSync(canonicalGroupsPath, 'utf8')} `,
    )
    return
  }
  const bankDb = new DatabaseSync(fixture.dbPath)
  try {
    if (mode === 'missing') {
      bankDb.exec('DELETE FROM canonical_paper_publications')
    } else {
      bankDb.exec('UPDATE canonical_paper_publications SET is_current = 0')
    }
    rebuildGroupOwnershipFixture(bankDb, fixture.paperAssetsDir)
  } finally {
    bankDb.close()
  }
}

// ── Fixture 3: prospective Canonical draft preflight ──────────────────────────────

async function verifyCanonicalDraftMutationPreflight() {
  for (const mode of ['missing', 'corrupt', 'unconfirmed']) {
    const fixture = makeTempFixture(`eqb-verify-draft-canonical-${mode}-`)
    const { groupIds: [clozeGroupId, grammarFillGroupId] } = seedBankDatabaseWithConfirmedCanonicalGroups(
      fixture.dbPath,
      fixture.paperAssetsDir,
    )
    const apiPort = mode === 'missing' ? 9933 : mode === 'corrupt' ? 9934 : 9935
    const env = envFor(fixture, apiPort)
    const req = makeReq(apiPort)
    startServer(env)
    try {
      await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`)
      const current = await req('/api/draft-papers/current?create=1')
      const draftPaperId = current.json?.draftPaper?.id
      assert(
        `3.${mode}: empty public draft setup succeeds`,
        current.status === 200 && typeof draftPaperId === 'string',
        `status=${current.status} body=${JSON.stringify(current.json)}`,
      )
      const addGrammar = await req('/api/draft-papers/current/items', {
        method: 'POST',
        body: { groupId: grammarFillGroupId },
      })
      const addCloze = await req('/api/draft-papers/current/items', {
        method: 'POST',
        body: { groupId: clozeGroupId },
      })
      const addDuplicate = await req('/api/draft-papers/current/items', {
        method: 'POST', body: { groupId: grammarFillGroupId },
      })
      const addedGrammar = addGrammar.json?.draftPaper?.items.find(item => item.groupId === grammarFillGroupId)
      assert(`3.${mode}: add receipt identifies only a row inserted by this transaction`,
        typeof addedGrammar?.id === 'string' && addGrammar.json?.addedItemId === addedGrammar.id
          && addDuplicate.status === 201 && addDuplicate.json?.addedItemId === null
          && addDuplicate.json?.draftPaper?.items.some(item => item.id === addedGrammar.id))
      const clozeItemId = addCloze.json?.draftPaper?.items?.find(
        (item) => item.groupId === clozeGroupId,
      )?.id
      assert(
        `3.${mode}: valid Canonical add succeeds before publication invalidation`,
        addGrammar.status === 201
          && addCloze.status === 201
          && typeof clozeItemId === 'string',
        `cloze=${JSON.stringify(addCloze.json)} grammar=${JSON.stringify(addGrammar.json)}`,
      )

      const directDraftId = `draft-canonical-add-${mode}`
      const userDb = new DatabaseSync(fixture.userDataDbPath)
      try {
        userDb.prepare(`
          INSERT INTO draft_papers (
            id, user_id, title, subject, status, current_marker, print_form,
            created_at, updated_at
          ) VALUES (?, 'local', ?, 'english', 'active', 0, 'a4', datetime('now'), datetime('now'))
        `).run(directDraftId, `Canonical add preflight ${mode}`)
      } finally {
        userDb.close()
      }
      const directValidAdd = await req(`/api/draft-papers/${directDraftId}/items`, {
        method: 'POST',
        body: { groupId: grammarFillGroupId },
      })
      const directGrammarItemId = directValidAdd.json?.draftPaper?.items?.[0]?.id
      assert(
        `3.${mode}: valid per-draft add succeeds before publication invalidation`,
        directValidAdd.status === 201 && typeof directGrammarItemId === 'string',
        `status=${directValidAdd.status} body=${JSON.stringify(directValidAdd.json)}`,
      )

      const validUpdate = await req(`/api/draft-papers/${draftPaperId}`, {
        method: 'PATCH',
        body: { title: 'validated Canonical update' },
      })
      assert(
        `3.${mode}: valid Canonical update succeeds before publication invalidation`,
        validUpdate.status === 200 && validUpdate.json?.draftPaper?.title === 'validated Canonical update',
        `status=${validUpdate.status} body=${JSON.stringify(validUpdate.json)}`,
      )
      const validPatch = await req(`/api/draft-papers/${draftPaperId}/items/${clozeItemId}`, {
        method: 'PATCH',
        body: { pageBreakBefore: true },
      })
      assert(
        `3.${mode}: valid Canonical item patch succeeds before publication invalidation`,
        validPatch.status === 200
          && validPatch.json?.draftPaper?.items?.find((item) => item.id === clozeItemId)?.pageBreakBefore === true,
        `status=${validPatch.status} body=${JSON.stringify(validPatch.json)}`,
      )
      const staleOrder = validUpdate.json.draftPaper
      const staleResult = await req(`/api/draft-papers/${draftPaperId}`, {
        method: 'PATCH',
        body: { expectedFingerprint: draftEditFingerprint(staleOrder), items: [...staleOrder.items].reverse() },
      })
      assert(`3.${mode}: delayed ordering PATCH cannot overwrite the newer page break`,
        staleResult.status === 409 && staleResult.json?.code === 'DRAFT_EDIT_CONFLICT', JSON.stringify(staleResult.json))
      for (const expectedFingerprint of ['', null]) {
        const invalid = await req(`/api/draft-papers/${draftPaperId}`, {
          method: 'PATCH', body: { expectedFingerprint, items: [] },
        })
        assert(`3.${mode}: explicit invalid fingerprint ${JSON.stringify(expectedFingerprint)} is HTTP 400`, invalid.status === 400)
      }
      const afterStale = await req(`/api/draft-papers/${draftPaperId}`)
      assert(`3.${mode}: rejected ordering writes preserve the exact edit state`,
        draftEditFingerprint(afterStale.json.draftPaper) === draftEditFingerprint(validPatch.json.draftPaper))

      const liveFingerprint = draftEditFingerprint(directValidAdd.json.draftPaper)
      const concurrentTitles = ['Concurrent first', 'Concurrent second']
      const concurrentResults = await Promise.all(concurrentTitles.map(title => req(`/api/draft-papers/${directDraftId}`, {
        method: 'PATCH', body: { title, expectedFingerprint: liveFingerprint, items: [{ id: directGrammarItemId, pageBreakBefore: true }] },
      })))
      const winner = concurrentResults.find(result => result.status === 200)
      const loser = concurrentResults.find(result => result.status === 409)
      assert(`3.${mode}: two simultaneous conditional writes allow one winner and one conflict`,
        Boolean(winner && loser?.json?.code === 'DRAFT_EDIT_CONFLICT'), JSON.stringify(concurrentResults.map(result => result.status)))
      const directCurrent = (await req(`/api/draft-papers/${directDraftId}`)).json.draftPaper
      assert(`3.${mode}: the committed state matches the sole winning request`,
        winner && draftEditFingerprint(directCurrent) === draftEditFingerprint(winner.json.draftPaper))

      const replacementBody = {
        targetGroupId: clozeGroupId,
        replacementItemId: `draft-item-${randomUUID()}`,
        expectedFingerprint: draftEditFingerprint(directCurrent),
      }
      const directItemPath = `/api/draft-papers/${directDraftId}/items/${directGrammarItemId}/replace`
      const missingCondition = await req(directItemPath, {
        method: 'POST', body: { ...replacementBody, expectedFingerprint: null },
      })
      assert(`3.${mode}: replacement requires a nonempty precondition`, missingCondition.status === 400)
      const replacementResults = await Promise.all([
        req(directItemPath, { method: 'POST', body: replacementBody }),
        req(directItemPath, { method: 'POST', body: replacementBody }),
      ])
      const replaced = replacementResults.find(result => result.status === 200)
      const lateReplacement = replacementResults.find(result => result.status === 409)
      const committed = replaced?.json?.draftPaper
      assert(`3.${mode}: concurrent atomic replacement commits the exact new item once`,
        committed?.items?.length === 1 && committed.items[0].id === replacementBody.replacementItemId
        && committed.items[0].groupId === clozeGroupId && committed.items[0].pageBreakBefore === true
        && lateReplacement?.json?.code === 'DRAFT_EDIT_CONFLICT',
        JSON.stringify(replacementResults.map(result => ({ status: result.status, code: result.json?.code }))))
      const missingItem = await req(directItemPath, {
        method: 'POST', body: { ...replacementBody, expectedFingerprint: committed ? draftEditFingerprint(committed) : 'unavailable' },
      })
      assert(`3.${mode}: owner with the latest fingerprint sees 404 for the gone item`,
        missingItem.status === 404 && missingItem.json?.error === 'Draft item not found', JSON.stringify(missingItem.json))
      const reverted = await req(`/api/draft-papers/${directDraftId}/items/${replacementBody.replacementItemId}/replace`, {
        method: 'POST',
        body: {
          targetGroupId: grammarFillGroupId,
          replacementItemId: `draft-item-${randomUUID()}`,
          expectedFingerprint: committed ? draftEditFingerprint(committed) : 'unavailable',
        },
      })
      assert(`3.${mode}: undo uses the same single atomic mutation`,
        reverted.status === 200 && reverted.json?.draftPaper?.items[0]?.groupId === grammarFillGroupId, JSON.stringify(reverted.json))

      const validDelete = await req(`/api/draft-papers/${directDraftId}/items/${reverted.json?.draftPaper?.items[0]?.id ?? directGrammarItemId}`, {
        method: 'DELETE',
      })
      assert(
        `3.${mode}: valid Canonical item delete succeeds before publication invalidation`,
        validDelete.status === 200 && validDelete.json?.draftPaper?.items?.length === 0,
        `status=${validDelete.status} body=${JSON.stringify(validDelete.json)}`,
      )

      const duplicate = await req(`/api/draft-papers/${draftPaperId}/items/${clozeItemId}/replace`, {
        method: 'POST',
        body: {
          expectedFingerprint: draftEditFingerprint(validPatch.json.draftPaper),
          replacementItemId: `draft-item-${randomUUID()}`,
          targetGroupId: grammarFillGroupId,
        },
      })
      assert(`3.${mode}: replacement target already in another row is 409`, duplicate.status === 409, JSON.stringify(duplicate.json))
      const probe = await req(`/api/draft-papers/${directDraftId}/items`, {
        method: 'POST', body: { groupId: grammarFillGroupId },
      })
      assert(`3.${mode}: separate single-item replacement probe is ready`, probe.status === 201)
      disableCanonicalPublication(fixture, mode)
      const before = snapshotDraftMutationState(fixture)
      const assertRejectedWithoutMutation = async (label, response) => {
        assert(
          `3.${mode}: ${label} rejects unavailable Canonical publication`,
          response.status === 400,
          `status=${response.status} body=${JSON.stringify(response.json)}`,
        )
        const after = snapshotDraftMutationState(fixture)
        assert(
          `3.${mode}: ${label} preserves exact user bytes, rows, version, and artifacts`,
          JSON.stringify(after) === JSON.stringify(before),
          `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`,
        )
      }

      const replacementAcrossInvalidation = await req(`/api/draft-papers/${directDraftId}/items/${probe.json.draftPaper.items[0].id}/replace`, {
        method: 'POST',
        body: {
          expectedFingerprint: draftEditFingerprint(probe.json.draftPaper),
          replacementItemId: `draft-item-${randomUUID()}`,
          targetGroupId: clozeGroupId,
        },
      })
      assert(`3.${mode}: unavailable publication cannot enter via replacement`,
        [400, 404].includes(replacementAcrossInvalidation.status)
          && replacementAcrossInvalidation.json?.error !== 'Not found',
        `${replacementAcrossInvalidation.status}: ${JSON.stringify(replacementAcrossInvalidation.json)}`)
      assert(`3.${mode}: unavailable replacement preserves original state`,
        JSON.stringify(snapshotDraftMutationState(fixture)) === JSON.stringify(before))
      await assertRejectedWithoutMutation(
        'add',
        await req(`/api/draft-papers/${directDraftId}/items`, {
          method: 'POST',
          body: { groupId: clozeGroupId },
        }),
      )
      await assertRejectedWithoutMutation(
        'update',
        await req(`/api/draft-papers/${draftPaperId}`, {
          method: 'PATCH',
          body: { title: 'must not persist' },
        }),
      )
      await assertRejectedWithoutMutation(
        'patch item',
        await req(`/api/draft-papers/${draftPaperId}/items/${clozeItemId}`, {
          method: 'PATCH',
          body: { pageBreakBefore: true },
        }),
      )
      await assertRejectedWithoutMutation(
        'delete item',
        await req(`/api/draft-papers/${draftPaperId}/items/${clozeItemId}`, {
          method: 'DELETE',
        }),
      )
    } finally {
      await stopServerAndCleanup(fixture)
    }
  }
}

// ── Fixture 4: migration ──────────────────────────────────────────────────────────

function buildV2ShapeUserDb(dbPath) {
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE draft_papers (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT 'english',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
      current_marker INTEGER NOT NULL DEFAULT 0 CHECK (current_marker IN (0, 1)),
      last_printed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE draft_paper_items (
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
    CREATE UNIQUE INDEX idx_draft_papers_current_one ON draft_papers(current_marker) WHERE current_marker = 1;
    CREATE TABLE my_space_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE my_space_artifacts (
      id TEXT PRIMARY KEY,
      folder_id TEXT REFERENCES my_space_folders(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      artifact_type TEXT NOT NULL DEFAULT 'student-paper' CHECK (artifact_type IN ('student-paper')),
      source_draft_paper_id TEXT NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 0,
      generated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL
    );
    INSERT INTO draft_papers (id, title, current_marker) VALUES ('mig-d1', 'Migrated Draft 1', 1);
    INSERT INTO draft_papers (id, title, current_marker) VALUES ('mig-d2', 'Migrated Draft 2', 0);
    INSERT INTO draft_paper_items (id, draft_paper_id, group_id) VALUES ('mig-i1', 'mig-d1', 'g1');
    INSERT INTO my_space_folders (id, name) VALUES ('mig-f1', 'Migrated Folder');
    INSERT INTO my_space_artifacts (id, folder_id, title, file_name, file_path, source_draft_paper_id)
      VALUES ('mig-a1', 'mig-f1', 'Migrated Artifact', 'mig.pdf', '/tmp/mig.pdf', 'mig-d1');
    PRAGMA user_version = 2;
  `)
  db.close()
}

// PA MF-2 crash-reentry fixture: simulates a boot that crashed AFTER the
// draft_papers/my_space_artifacts ADD COLUMN loop but BEFORE the my_space_folders
// rebuild — draft_papers/my_space_artifacts already have user_id, my_space_folders
// does not, user_version is still stuck at 2 (never reached the final bump).
function buildHalfMigratedUserDb(dbPath) {
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE draft_papers (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT 'english',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
      current_marker INTEGER NOT NULL DEFAULT 0 CHECK (current_marker IN (0, 1)),
      last_printed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      user_id TEXT NOT NULL DEFAULT 'local'
    );
    CREATE TABLE draft_paper_items (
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
    CREATE UNIQUE INDEX idx_draft_papers_current_one ON draft_papers(current_marker) WHERE current_marker = 1;
    CREATE TABLE my_space_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE my_space_artifacts (
      id TEXT PRIMARY KEY,
      folder_id TEXT REFERENCES my_space_folders(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      artifact_type TEXT NOT NULL DEFAULT 'student-paper' CHECK (artifact_type IN ('student-paper')),
      source_draft_paper_id TEXT NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 0,
      generated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      user_id TEXT NOT NULL DEFAULT 'local'
    );
    CREATE TABLE users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL
    );
    INSERT INTO draft_papers (id, title, current_marker, user_id) VALUES ('half-d1', 'Half-migrated Draft', 1, 'local');
    INSERT INTO my_space_folders (id, name) VALUES ('half-f1', 'Half-migrated Folder');
    PRAGMA user_version = 2;
  `)
  db.close()
}

// Health check D2: the shape check runs once per database file, but a file that is
// deleted and recreated while the server runs (ext4 reuses its inode at once) or a
// file below the shape version must still be repaired on its next writable open.
function verifyShapeOncePerFile() {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-user-shape-once-'))
  const dbPath = path.join(tempRoot, 'user-data.sqlite')
  try {
    const probe = `
      import { rmSync } from 'node:fs'
      import { DatabaseSync } from 'node:sqlite'
      const api = await import(process.argv[1])
      const tables = () => { const db = api.openUserDatabase(); try { return db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('users', 'draft_papers')").get().n } finally { db.close() } }
      const out = [tables()]
      for (let i = 0; i < 3; i += 1) { rmSync(process.env.USER_DATA_DB); out.push(tables()) }
      const raw = new DatabaseSync(process.env.USER_DATA_DB); raw.exec('DROP TABLE draft_papers; PRAGMA user_version = 0'); raw.close()
      out.push(tables())
      console.log(JSON.stringify(out)); process.exit(0)`
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', probe, path.join(rootDir, 'server/api.mjs')], {
      cwd: rootDir, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, ...checkDataRoots(tempRoot), USER_DATA_DB: dbPath, QUESTION_BANK_DB: path.join(tempRoot, 'missing-bank.sqlite'), NODE_ENV: 'development' },
    })
    const line = result.stdout.trim().split('\n').filter(row => row.startsWith('[')).pop()
    assert('D2. user database shape is repaired after delete-and-recreate and below its version',
      line === JSON.stringify([2, 2, 2, 2, 2]), `${line} ${result.stderr.slice(-400)}`)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

// Health check D1: QUESTION_BANK_SQLITE_JOURNAL switches the three databases at
// startup, keeps their rows, and switches back; unset or invalid leaves them alone.
function verifyJournalModeSwitch() {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-journal-mode-'))
  const files = ['bank', 'users', 'ops'].map(name => path.join(tempRoot, `${name}.sqlite`))
  try {
    for (const file of files) {
      const db = new DatabaseSync(file)
      db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('kept')")
      db.close()
    }
    const probe = `
      import { DatabaseSync } from 'node:sqlite'
      const api = await import(process.argv[1])
      const files = JSON.parse(process.argv[2])
      const modes = () => files.map(file => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare('PRAGMA journal_mode').get().journal_mode + ':' + db.prepare('SELECT v FROM t').get().v } finally { db.close() } })
      const out = []
      api.applyConfiguredJournalMode({}); out.push(modes())
      api.applyConfiguredJournalMode({ QUESTION_BANK_SQLITE_JOURNAL: 'bogus' }); out.push(modes())
      api.applyConfiguredJournalMode({ QUESTION_BANK_SQLITE_JOURNAL: 'WAL' }); out.push(modes())
      api.applyConfiguredJournalMode({ QUESTION_BANK_SQLITE_JOURNAL: 'delete' }); out.push(modes())
      console.log(JSON.stringify(out)); process.exit(0)`
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', probe, path.join(rootDir, 'server/api.mjs'), JSON.stringify(files)], {
      cwd: rootDir, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, ...checkDataRoots(tempRoot), QUESTION_BANK_DB: files[0], USER_DATA_DB: files[1], QUESTION_BANK_IMPORT_OPS_DB: files[2], NODE_ENV: 'development' },
    })
    const line = result.stdout.trim().split('\n').filter(row => row.startsWith('[')).pop()
    const row = mode => [mode, mode, mode].map(m => `${m}:kept`)
    assert('D1. journal mode switches to WAL and back at startup, keeps rows, ignores unset/invalid',
      line === JSON.stringify([row('delete'), row('delete'), row('wal'), row('delete')]), `${line} ${result.stderr.slice(-400)}`)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

async function verifyMigration() {
  const { ensureUserDatabaseShape } = await import(path.join(rootDir, 'server/api.mjs'))

  // --- v2-shape database ---
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-user-scope-migration-v2-'))
  const dbPath = path.join(tempRoot, 'user-data.sqlite')
  try {
    buildV2ShapeUserDb(dbPath)
    const db = new DatabaseSync(dbPath)
    try {
      ensureUserDatabaseShape(db)

      const userVersion = db.prepare('PRAGMA user_version').get().user_version
      assert('3. v2 migration: user_version bumped to current (4, ADR-0030)', userVersion === 4, `got ${userVersion}`)

      const draftCols = db.prepare('PRAGMA table_info(draft_papers)').all().map((row) => row.name)
      assert('3. v2 migration: draft_papers has user_id column', draftCols.includes('user_id'))
      const folderCols = db.prepare('PRAGMA table_info(my_space_folders)').all().map((row) => row.name)
      assert('3. v2 migration: my_space_folders has user_id column', folderCols.includes('user_id'))
      const artifactCols = db.prepare('PRAGMA table_info(my_space_artifacts)').all().map((row) => row.name)
      assert('3. v2 migration: my_space_artifacts has user_id column', artifactCols.includes('user_id'))
      const migratedArtifact = db.prepare("SELECT * FROM my_space_artifacts WHERE id = 'mig-a1'").get()
      assert('3. v2 migration: historical PDF retains NULL source publications', migratedArtifact?.source_publications_json === null)

      const draftRows = db.prepare('SELECT id, user_id, current_marker FROM draft_papers ORDER BY id').all()
      assert('3. v2 migration: existing draft rows backfilled to user_id=local', draftRows.every((row) => row.user_id === 'local'), JSON.stringify(draftRows))
      const folderRow = db.prepare("SELECT * FROM my_space_folders WHERE id = 'mig-f1'").get()
      assert('3. v2 migration: folder row survives the rebuild', folderRow?.name === 'Migrated Folder' && folderRow?.user_id === 'local')

      const indexDef = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_draft_papers_current_one'").get()
      assert('3. v2 migration: current-draft index is now composite (user_id, current_marker)', /user_id,\s*current_marker/.test(indexDef?.sql || ''), indexDef?.sql)
      const indexInfo = db.prepare("PRAGMA index_info('idx_draft_papers_current_one')").all()
      assert('3. v2 migration: PRAGMA index_info reports 2 indexed columns', indexInfo.length === 2, JSON.stringify(indexInfo))

      // Old rows can still be read through the open-mode API surface (userId='local').
      const draftPaperStoreModule = await import(path.join(rootDir, 'server/draft-paper/draftPaperStore.mjs'))
      const store = draftPaperStoreModule.createDraftPaperStore({
        exportDir: tempRoot,
        getQuestionGroupDetail: () => null,
        groupTypeLabels: {},
        isGroupPrintReady: () => ({ ok: true, reason: null }),
        openDatabase: () => { throw new Error('bank db should not be touched by getCurrentDraftPaperRow') },
        openUserDatabase: () => db,
        paperAssetsDir: tempRoot,
        rootDir: tempRoot,
        selectQuestionGroupCards: () => [],
      })
      const currentRow = store.getCurrentDraftPaperRow(db, 'local')
      assert('3. v2 migration: old current-marker row still readable via userId=local', currentRow?.id === 'mig-d1', JSON.stringify(currentRow))

      const fkViolations = db.prepare('PRAGMA foreign_key_check').all()
      assert('3. v2 migration: foreign_key_check reports zero violations', fkViolations.length === 0, JSON.stringify(fkViolations))

      // Re-run: must be idempotent (no throw, version stays 3).
      let secondRunThrew = false
      try {
        ensureUserDatabaseShape(db)
      } catch {
        secondRunThrew = true
      }
      assert('3. v2 migration: re-running ensure is idempotent (no throw)', !secondRunThrew)
      assert('3. v2 migration: user_version stays 4 after re-run', db.prepare('PRAGMA user_version').get().user_version === 4)
    } finally {
      db.close()
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }

  // --- half-migrated (crash-reentry) database — PA MF-2 ---
  const halfTempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-user-scope-migration-half-'))
  const halfDbPath = path.join(halfTempRoot, 'user-data.sqlite')
  try {
    buildHalfMigratedUserDb(halfDbPath)
    const db = new DatabaseSync(halfDbPath)
    try {
      let threw = false
      try {
        ensureUserDatabaseShape(db)
      } catch (error) {
        threw = true
        console.error(`  half-migrated ensure threw: ${error?.message || error}`)
      }
      assert('3. half-migrated (PA MF-2): ensure does not throw', !threw)

      const userVersion = db.prepare('PRAGMA user_version').get().user_version
      assert('3. half-migrated (PA MF-2): converges to user_version=4', userVersion === 4, `got ${userVersion}`)

      const folderCols = db.prepare('PRAGMA table_info(my_space_folders)').all().map((row) => row.name)
      assert('3. half-migrated (PA MF-2): my_space_folders gained user_id via rebuild', folderCols.includes('user_id'))

      const folderRow = db.prepare("SELECT * FROM my_space_folders WHERE id = 'half-f1'").get()
      assert('3. half-migrated (PA MF-2): pre-existing folder data NOT lost by the rebuild', folderRow?.name === 'Half-migrated Folder' && folderRow?.user_id === 'local', JSON.stringify(folderRow))

      const fkViolations = db.prepare('PRAGMA foreign_key_check').all()
      assert('3. half-migrated (PA MF-2): foreign_key_check reports zero violations', fkViolations.length === 0, JSON.stringify(fkViolations))
    } finally {
      db.close()
    }
  } finally {
    rmSync(halfTempRoot, { recursive: true, force: true })
  }
}

async function verifySummaryProjection() {
  const { createDraftPaperStore } = await import('../server/draft-paper/draftPaperStore.mjs')
  const { createGroupWorkingSet } = await import('../server/paper-canonical/groupWorkingSet.mjs')
  const { withBankPublicationSnapshot, withPublicationReader } = await import('../server/paper-canonical/visibility.mjs')
  const { ensureUserDatabaseShape } = await import('../server/api.mjs')
  const temp = makeTempFixture('eqb-summary-projection-')
  try {
    seedBankDatabaseWithPrintableGroup(temp.dbPath, 'summary-seed', temp.paperAssetsDir)
    const bank = new DatabaseSync(temp.dbPath)
    const users = new DatabaseSync(temp.userDataDbPath)
    const sharedBody = 'A'.repeat(32 * 1024)
    try {
      ensureUserDatabaseShape(users)
      bank.prepare("UPDATE passages SET material_text = ? WHERE id = 'passage-user-scope-verify'").run(sharedBody)
      bank.exec(`INSERT INTO canonical_paper_publications
        (paper_id, version_name, source_asset_version, publication_digest, visibility, is_current)
        VALUES ('summary-actual', 'v1', 1, 'actual', 'staff', 1), ('summary-stored', 'v1', 1, 'stored', 'public', 1);
        UPDATE sources SET file_ref = 'paper-assets/summary-actual/versions/v1/paper-asset.json'
        WHERE id = 'src-user-scope-verify';`)
      users.exec("INSERT INTO draft_papers (id, user_id, title, current_marker) VALUES ('summary-draft', 'local', 'Projection', 1)")
      const insertGroup = bank.prepare(`INSERT INTO question_groups (id, passage_id, group_type, title, difficulty)
        VALUES (?, 'passage-user-scope-verify', 'reading', 'Shared passage', 'low')`)
      const insertItem = users.prepare(`INSERT INTO draft_paper_items (id, draft_paper_id, group_id, order_index, source_paper_id)
        VALUES (?, 'summary-draft', ?, ?, 'summary-stored')`)
      for (let i = 0; i < 24; i++) {
        insertGroup.run(`summary-${i}`)
        insertItem.run(`item-${i}`, `summary-${i}`, i)
      }
      insertItem.run('missing-item', 'summary-missing', 24)
    } finally {
      users.close()
      bank.close()
    }

    const readSummary = async role => {
      let sourceQueries = 0
      let bytes = 0
      const projections = new Set()
      const openDatabase = () => {
        const db = new DatabaseSync(temp.dbPath, { readOnly: true })
        const prepare = db.prepare.bind(db)
        db.prepare = sql => {
          const statement = prepare(sql)
          if (!/FROM question_groups qg/u.test(sql)) return statement
          const all = statement.all.bind(statement)
          statement.all = (...params) => {
            const rows = all(...params)
            sourceQueries++
            for (const row of rows) {
              bytes += Buffer.byteLength(row.material_text ?? '')
              projections.add(Object.keys(row).sort().join(','))
            }
            return rows
          }
          return statement
        }
        return db
      }
      const store = createDraftPaperStore({
        openDatabase,
        openUserDatabase: () => new DatabaseSync(temp.userDataDbPath, { readOnly: true }),
        paperAssetsDir: temp.paperAssetsDir,
        withQuestionGroupWorkset: (db, action) => withBankPublicationSnapshot(db, snapshot =>
          action(createGroupWorkingSet({ db, reader: snapshot.reader, root: temp.paperAssetsDir }))),
      })
      const summary = await withPublicationReader({ session: { role, accountKind: 'human' } }, openDatabase,
        { setHeader() {} }, () => store.getCurrentDraftPaperSummary('local'))
      return { summary, sourceQueries, bytes, projections: [...projections] }
    }
    const owner = await readSummary('owner')
    const member = await readSummary('member')
    assert('4. narrow summary retains count for missing and offline groups for owner and member',
      owner.summary?.id === 'summary-draft' && owner.summary?.count === 25
      && member.summary?.id === 'summary-draft' && member.summary?.count === 25)
    for (const [role, sample] of Object.entries({ owner, member })) {
      console.log(`DRAFT_SUMMARY_PROJECTION ${role} ${JSON.stringify(sample)}`)
      assert(`4. ${role} summary batches ID and file_ref without materializing shared text`,
        sample.sourceQueries === 1 && sample.bytes === 0 && sample.projections.join(';') === 'file_ref,id')
    }
  } finally {
    rmSync(temp.tempRoot, { recursive: true, force: true })
  }
}

async function main() {
  await verifyOpenModeRegression()
  await verifyTwoUserIsolation()
  await verifyCanonicalDraftMutationPreflight()
  await verifyMigration()
  verifyShapeOncePerFile()
  verifyJournalModeSwitch()
  await verifySummaryProjection()
}

await main()

if (failed > 0) {
  console.error(`\nUser scope verify FAILED: ${passed} passed, ${failed} failed`)
  process.exit(1)
}

console.log(`\nUser scope verify passed: ${passed} passed, 0 failed`)
