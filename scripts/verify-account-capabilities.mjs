#!/usr/bin/env node
// ADR-0030 verify: account types, capability packs, account grants.
//
//   A. computeAccountAccess (pure): pack contents, limits, owner / import_agent,
//      grant windows, withdraw, deny (incl. implies), locked capabilities,
//      unknown account type, pack overrides and the packs parameter.
//   B. User database migration: a version-3 database with owner, member and
//      import_agent rows reaches version 4 with every human account as teacher,
//      the backfill runs once only, and account_grants is append-only.
//   C. CLIs as real child processes: create-user.mjs (member needs
//      --account-type, owner defaults to teacher, import_agent refuses a type,
//      --set-account-type leaves an audit row) and grant-account.mjs.
//   D. The route gate: `requires` is checked in the same hook as ownerOnly,
//      before the body, open mode passes, unknown keys fail at boot.
//   E. The real server: /api/auth/me carries accountType, capabilities and
//      limits, and a grant changes them on the next request without re-login.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import {
  CAPABILITIES,
  CAPABILITY_KEYS,
  CAPABILITY_PACKS,
  LIMITS,
  LOCKED_CAPABILITY_KEYS,
  computeAccountAccess,
  flattenPacks,
} from '../shared/capabilities/capabilities.mjs'
import { appendAccountGrant, createUser, listAccountGrants } from '../server/auth/auth.mjs'
import { defineRoute } from '../server/router/index.mjs'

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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const sorted = values => [...values].sort()

const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-account-capabilities-'))
const children = []

try {
  // ── A. Pure computation ─────────────────────────────────────────────────────
  assert('A. 32 capabilities', CAPABILITY_KEYS.length === 32, `got ${CAPABILITY_KEYS.length}`)
  assert('A. capability keys are scope.action', CAPABILITY_KEYS.every(key => /^[a-z]+\.[a-z]+$/.test(key)))
  assert('A. five packs', same(Object.keys(CAPABILITY_PACKS), ['free_student', 'student_plus', 'teacher', 'teacher_plus', 'internal']))
  assert('A. every pack only names known capabilities and limits', Object.values(CAPABILITY_PACKS).every(pack =>
    pack.capabilities.every(key => Object.hasOwn(CAPABILITIES, key))
    && Object.keys(pack.limits).every(key => Object.hasOwn(LIMITS, key))
    && pack.includes.every(key => Object.hasOwn(CAPABILITY_PACKS, key))))
  assert('A. locked = answers, data, reporting baseline',
    same(sorted(LOCKED_CAPABILITY_KEYS), ['bank.answers', 'bank.read', 'community.report', 'space.use']))

  const student = computeAccountAccess({ accountType: 'student' })
  const teacher = computeAccountAccess({ accountType: 'teacher' })
  const studentPlus = computeAccountAccess({ accountType: 'student', grants: [{ id: 'g', kind: 'pack', target: 'student_plus' }] })
  assert('A. free student has 17 capabilities', student.capabilities.length === 17, student.capabilities.join(','))
  assert('A. free student lacks insights, precision and every teacher capability',
    ['dictionary.insights', 'listening.precision', 'progress.detail', 'copybook.create', 'share.link', 'share.listed', 'roster.manage']
      .every(key => !student.capabilities.includes(key)))
  assert('A. free student limits are the 2026-12-10 provisional numbers', same(student.limits, {
    'bank.analysis.daily': 3, 'notebook.items': 100, 'vocab.words': 200, 'draft.saved': 3, 'export.pdf.daily': 1,
  }), JSON.stringify(student.limits))
  assert('A. paid student: unlimited collections, 30 PDFs a day, still no share.link', same(studentPlus.limits, {
    'bank.analysis.daily': null, 'notebook.items': null, 'vocab.words': null, 'draft.saved': null, 'export.pdf.daily': 30,
  }) && studentPlus.capabilities.includes('listening.precision') && !studentPlus.capabilities.includes('share.link'),
  JSON.stringify(studentPlus))
  assert('A. teacher has every capability today (teacher_plus is empty)', same(teacher.capabilities, sorted(CAPABILITY_KEYS)))
  assert('A. teacher: 100 PDFs a day, the rest unlimited', teacher.limits['export.pdf.daily'] === 100
    && teacher.limits['notebook.items'] === null, JSON.stringify(teacher.limits))
  assert('A. teacher_plus pack is empty for the public beta', CAPABILITY_PACKS.teacher_plus.capabilities.length === 0)

  const owner = computeAccountAccess({ role: 'owner', accountType: 'student' })
  assert('A. owner role: everything, unlimited, whatever the type', owner.capabilities.length === 32
    && Object.values(owner.limits).every(value => value === null) && Object.keys(owner.limits).length === Object.keys(LIMITS).length)
  const agent = computeAccountAccess({ role: 'owner', accountKind: 'import_agent', accountType: 'teacher',
    grants: [{ id: 'g', kind: 'pack', target: 'internal' }] })
  assert('A. import_agent: nothing, even with owner role or grants', agent.capabilities.length === 0 && same(agent.limits, {}))
  assert('A. unknown account type counts as student', same(computeAccountAccess({ accountType: 'parent' }), student)
    && computeAccountAccess({ accountType: null }).accountType === 'student')

  const now = Date.parse('2026-12-10T12:00:00Z')
  const windowed = (startsAt, endsAt) => computeAccountAccess({
    accountType: 'student', now, grants: [{ id: 'w', kind: 'capability', target: 'share.link', starts_at: startsAt, ends_at: endsAt }],
  }).capabilities.includes('share.link')
  assert('A. grant active inside its window', windowed('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z'))
  assert('A. grant with no end is long-term', windowed('2026-12-01T00:00:00Z', null))
  assert('A. grant not yet started is ignored', !windowed('2026-12-11T00:00:00Z', null))
  assert('A. expired grant is ignored (end is exclusive)', !windowed('2026-12-01T00:00:00Z', '2026-12-10T12:00:00Z'))
  assert('A. malformed time makes a grant inert', !windowed('not-a-date', null))
  assert('A. withdrawn grant is ignored', !computeAccountAccess({ accountType: 'student', now, grants: [
    { id: 'w1', kind: 'capability', target: 'share.link', starts_at: '2026-12-01T00:00:00Z' },
    { id: 'x1', kind: 'withdraw', target: 'w1', starts_at: '2026-12-05T00:00:00Z' },
  ] }).capabilities.includes('share.link'))
  assert('A. a future withdraw does not cancel yet', computeAccountAccess({ accountType: 'student', now, grants: [
    { id: 'w1', kind: 'capability', target: 'share.link', starts_at: '2026-12-01T00:00:00Z' },
    { id: 'x1', kind: 'withdraw', target: 'w1', starts_at: '2026-12-20T00:00:00Z' },
  ] }).capabilities.includes('share.link'))
  assert('A. a deny with a broken time still takes away (fails closed)', !computeAccountAccess({ accountType: 'teacher', now, grants: [
    { id: 'd', kind: 'deny', target: 'share.link', starts_at: 'broken' },
  ] }).capabilities.includes('share.link'))
  assert('A. a withdraw with a broken time still cancels (fails closed)', !computeAccountAccess({ accountType: 'student', now, grants: [
    { id: 'w1', kind: 'capability', target: 'share.link', starts_at: '2026-12-01T00:00:00Z' },
    { id: 'x1', kind: 'withdraw', target: 'w1', starts_at: 'broken' },
  ] }).capabilities.includes('share.link'))
  assert('A. a withdraw with a broken time does not cancel a deny (fails closed)', !computeAccountAccess({ accountType: 'teacher', now, grants: [
    { id: 'd1', kind: 'deny', target: 'share.link', starts_at: '2026-12-01T00:00:00Z' },
    { id: 'x1', kind: 'withdraw', target: 'd1', starts_at: 'broken' },
  ] }).capabilities.includes('share.link'))
  const teacherNoPdf = computeAccountAccess({ accountType: 'teacher', packs: flattenPacks({ teacher: { 'export.pdf': { has: false } } }) })
  const paidStudentPdf = computeAccountAccess({ accountType: 'student', grants: [{ id: 'g', kind: 'pack', target: 'student_plus' }],
    packs: flattenPacks({ teacher: { 'export.pdf': { has: false } } }) })
  assert('A. a "has: false" adjustment turns off an inherited capability for that pack only (ADR-0030)',
    !teacherNoPdf.capabilities.includes('export.pdf') && !('export.pdf.daily' in teacherNoPdf.limits)
    && paidStudentPdf.capabilities.includes('export.pdf') && paidStudentPdf.limits['export.pdf.daily'] === 30)
  const listed = computeAccountAccess({ accountType: 'student', grants: [{ id: 'l', kind: 'capability', target: 'share.listed' }] })
  assert('A. share.listed implies share.link', listed.capabilities.includes('share.link'))
  const deniedLink = computeAccountAccess({ accountType: 'teacher', grants: [{ id: 'd', kind: 'deny', target: 'share.link' }] })
  assert('A. denying share.link also removes share.listed (which implies it)',
    !deniedLink.capabilities.includes('share.link') && !deniedLink.capabilities.includes('share.listed'))
  const deniedPdf = computeAccountAccess({ accountType: 'teacher', grants: [{ id: 'd', kind: 'deny', target: 'export.pdf' }] })
  assert('A. a denied capability drops its limit too', !deniedPdf.capabilities.includes('export.pdf')
    && !Object.hasOwn(deniedPdf.limits, 'export.pdf.daily'))
  const deniedLocked = computeAccountAccess({ accountType: 'student', grants: [{ id: 'd', kind: 'deny', target: 'bank.answers' }] })
  assert('A. a locked capability cannot be denied', deniedLocked.capabilities.includes('bank.answers'))
  const singlePdf = computeAccountAccess({ accountType: 'student', grants: [{ id: 'c', kind: 'capability', target: 'export.pdf' }] })
  assert('A. a single-capability grant lifts that capability\'s limit', singlePdf.limits['export.pdf.daily'] === null)

  const override = computeAccountAccess({ accountType: 'student', packs: flattenPacks({
    free_student: {
      'recommend.use': { has: true }, 'not.a.key': { has: true },
      'bank.answers': { has: false }, 'community.rate': { has: false },
      'export.pdf': { has: true, limit: 2 },
    },
  }) })
  assert('A. pack overrides add, remove and change limits', override.capabilities.includes('recommend.use')
    && !override.capabilities.includes('community.rate') && override.limits['export.pdf.daily'] === 2
    && !override.capabilities.includes('not.a.key'), JSON.stringify(override))
  assert('A. pack overrides cannot remove a locked capability', override.capabilities.includes('bank.answers'))
  assert('A. packs parameter (pre-resolved) wins over the defaults', same(
    computeAccountAccess({ accountType: 'student', packs: flattenPacks({ free_student: { 'draft.compose': { has: true, limit: 9 } } }) }).limits['draft.saved'], 9))
  assert('A. defaults are not mutated by overrides', same(computeAccountAccess({ accountType: 'student' }), student))

  // ── B. Migration and table rules ────────────────────────────────────────────
  const migrateDbPath = path.join(tempRoot, 'v3-user-data.sqlite')
  {
    const db = new DatabaseSync(migrateDbPath)
    db.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
        account_kind TEXT NOT NULL DEFAULT 'human' CHECK (account_kind IN ('human', 'import_agent')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO users VALUES ('user-o', 'old-owner', 'x', 'owner', 'human', 'active', 't', 't');
      INSERT INTO users VALUES ('user-m', 'old-member', 'x', 'member', 'human', 'active', 't', 't');
      INSERT INTO users VALUES ('user-d', 'old-disabled', 'x', 'member', 'human', 'disabled', 't', 't');
      INSERT INTO users VALUES ('user-a', 'old-agent', 'x', 'member', 'import_agent', 'active', 't', 't');
      PRAGMA user_version = 3;
    `)
    db.close()
  }
  const { ensureUserDatabaseShape } = await import('../server/api.mjs')
  {
    const db = new DatabaseSync(migrateDbPath)
    db.exec('PRAGMA foreign_keys = ON')
    ensureUserDatabaseShape(db)
    const types = Object.fromEntries(db.prepare('SELECT username, account_type FROM users').all().map(row => [row.username, row.account_type]))
    assert('B. migration backfills every human account (owner, member, disabled) to teacher',
      types['old-owner'] === 'teacher' && types['old-member'] === 'teacher' && types['old-disabled'] === 'teacher', JSON.stringify(types))
    assert('B. import_agent keeps the default type', types['old-agent'] === 'student')
    assert('B. user_version is 4', db.prepare('PRAGMA user_version').get().user_version === 4)
    assert('B. account_type has no CHECK constraint (no users table rebuild later)',
      !/account_type[^,]*CHECK/i.test(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql))

    const fresh = createUser(db, { username: 'new-student', passwordHash: 'x', accountType: 'student' })
    db.exec('PRAGMA user_version = 4')
    ensureUserDatabaseShape(db)
    assert('B. the backfill runs once only (a later student stays student)',
      db.prepare('SELECT account_type FROM users WHERE id = ?').get(fresh.id).account_type === 'student')
    let createError = ''
    try { createUser(db, { username: 'bad-type', passwordHash: 'x', accountType: 'parent' }) } catch (error) { createError = error.message }
    assert('B. createUser rejects an unknown account type', createError === '账号类型无效', createError)

    const grantId = appendAccountGrant(db, { userId: fresh.id, kind: 'pack', target: 'student_plus', source: 'gift', grantedBy: 'verify', endsAt: '2099-01-01T00:00:00Z' })
    assert('B. appendAccountGrant writes a row', listAccountGrants(db, fresh.id).some(row => row.id === grantId && row.ends_at === '2099-01-01T00:00:00.000Z'))
    const refused = []
    for (const input of [
      { kind: 'pack', target: 'gold' },
      { kind: 'capability', target: 'share.everything' },
      { kind: 'deny', target: 'space.use' },
      { kind: 'account_type', target: 'teacher' },
      { kind: 'pack', target: 'teacher', source: 'paypal' },
      { kind: 'pack', target: 'teacher', grantedBy: '' },
      { kind: 'pack', target: 'teacher', startsAt: '2026-12-10T00:00:00Z', endsAt: '2026-12-01T00:00:00Z' },
      { kind: 'withdraw', target: 'grant-missing' },
      { kind: 'pack', target: 'teacher', userId: 'user-nobody' },
    ]) {
      try {
        appendAccountGrant(db, { userId: fresh.id, source: 'manual', grantedBy: 'verify', ...input })
        refused.push(`accepted ${JSON.stringify(input)}`)
      } catch { /* expected */ }
    }
    assert('B. appendAccountGrant refuses bad kinds, targets, sources, windows, locked denies and foreign withdraws', refused.length === 0, refused.join('; '))
    let withdrawOther = false
    const otherGrant = appendAccountGrant(db, { userId: 'user-m', kind: 'capability', target: 'share.link', source: 'manual', grantedBy: 'verify' })
    try { appendAccountGrant(db, { userId: fresh.id, kind: 'withdraw', target: otherGrant, source: 'manual', grantedBy: 'verify' }); withdrawOther = true } catch { /* expected */ }
    assert('B. withdraw cannot target another account\'s row', !withdrawOther)

    let replaceBlocked = false
    try {
      db.prepare(`INSERT OR REPLACE INTO account_grants
        (id, user_id, kind, target, starts_at, source, granted_by, created_at)
        VALUES (?, ?, 'pack', 'internal', 't', 'manual', 'x', 't')`).run(grantId, fresh.id)
    } catch (error) { replaceBlocked = /append-only/.test(error.message) }
    assert('B. account_grants refuses INSERT OR REPLACE over an existing row', replaceBlocked
      && listAccountGrants(db, fresh.id).find(row => row.id === grantId)?.target === 'student_plus')
    let updateBlocked = false
    let deleteBlocked = false
    try { db.prepare("UPDATE account_grants SET note = 'x' WHERE id = ?").run(grantId) } catch (error) { updateBlocked = /append-only/.test(error.message) }
    try { db.prepare('DELETE FROM account_grants WHERE id = ?').run(grantId) } catch (error) { deleteBlocked = /append-only/.test(error.message) }
    assert('B. account_grants refuses UPDATE', updateBlocked)
    assert('B. account_grants refuses DELETE', deleteBlocked)
    db.close()
  }

  // ── D. Route gate ───────────────────────────────────────────────────────────
  const { ownerGateBeforeHandle, assertRouteCapabilitiesKnown } = await import('../server/api.mjs')
  function gate(route, context) {
    const response = { status: null, body: null, writeHead(status) { this.status = status }, end(body) { this.body = JSON.parse(body) } }
    const handled = ownerGateBeforeHandle(route, { response, context })
    return { handled, status: response.status, body: response.body }
  }
  const shareRoute = defineRoute('POST', /^\/x$/, () => {}, { requires: 'share.link' })
  const ownerShareRoute = defineRoute('POST', /^\/x$/, () => {}, { ownerOnly: true, requires: 'share.link' })
  const plainRoute = defineRoute('POST', /^\/x$/, () => {})
  const studentSession = { role: 'member', capabilities: student.capabilities }
  const teacherSession = { role: 'member', capabilities: teacher.capabilities }
  assert('D. defineRoute carries requires (null when absent)', shareRoute.requires === 'share.link' && plainRoute.requires === null)
  let badRequires = false
  try { defineRoute('GET', /^\/x$/, () => {}, { requires: '' }) } catch { badRequires = true }
  assert('D. defineRoute rejects an empty requires', badRequires)
  const blocked = gate(shareRoute, { authMode: 'enforced', session: studentSession })
  assert('D. missing capability -> 403 capability_required with the key', blocked.handled && blocked.status === 403
    && same(blocked.body, { error: 'capability_required', capability: 'share.link' }), JSON.stringify(blocked))
  assert('D. capability present -> passes', gate(shareRoute, { authMode: 'enforced', session: teacherSession }).handled === false)
  assert('D. enforced mode without a session -> 403', gate(shareRoute, { authMode: 'enforced' }).status === 403)
  assert('D. open mode passes (= Owner view)', gate(shareRoute, { authMode: 'open' }).handled === false)
  assert('D. unknown authMode fails open, as for ownerOnly', gate(shareRoute, {}).handled === false)
  const ownerFirst = gate(ownerShareRoute, { authMode: 'enforced', session: teacherSession })
  assert('D. ownerOnly is checked first and keeps its exact body', ownerFirst.status === 403 && same(ownerFirst.body, { error: 'forbidden' }))
  assert('D. route without requires is untouched', gate(plainRoute, { authMode: 'enforced', session: { role: 'member', capabilities: [] } }).handled === false)
  let unknownKey = ''
  try { assertRouteCapabilitiesKnown([defineRoute('GET', /^\/x$/, () => {}, { requires: 'share.lnk' })]) } catch (error) { unknownKey = error.message }
  assert('D. an unknown requires key fails at boot', /unknown capability: share\.lnk/.test(unknownKey), unknownKey)

  // ── C + E. CLIs and the real server ─────────────────────────────────────────
  const dbPath = path.join(tempRoot, 'question-bank.sqlite')
  const userDataDbPath = path.join(tempRoot, 'user-data.sqlite')
  const paperAssetsDir = path.join(tempRoot, 'paper-assets')
  mkdirSync(paperAssetsDir, { recursive: true })
  {
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE IF NOT EXISTS question_groups (id TEXT PRIMARY KEY)')
    db.close()
  }
  const apiPort = await freePort()
  const env = {
    ...process.env, ...checkDataRoots(tempRoot),
    QUESTION_BANK_DB: dbPath,
    USER_DATA_DB: userDataDbPath,
    QUESTION_BANK_PAPER_ASSET_ROOT: paperAssetsDir,
    QUESTION_BANK_API_PORT: String(apiPort),
  }
  const cli = (script, args) => run('node', [`scripts/${script}`, ...args], env)

  const noType = await cli('create-user.mjs', ['--username', 'cli-member', '--password', 'Verify-Pass-123', '--role', 'member'])
  assert('C. create-user: a member without --account-type is refused', noType.code !== 0 && /--account-type is required/.test(noType.output), noType.output)
  const noTypeDefault = await cli('create-user.mjs', ['--username', 'cli-member', '--password', 'Verify-Pass-123'])
  assert('C. create-user: the default role (member) also needs --account-type', noTypeDefault.code !== 0)
  const badType = await cli('create-user.mjs', ['--username', 'cli-member', '--password', 'Verify-Pass-123', '--account-type', 'parent'])
  assert('C. create-user: an unknown --account-type is refused', badType.code !== 0 && /invalid --account-type/.test(badType.output))
  const studentCli = await cli('create-user.mjs', ['--username', 'cli-student', '--password', 'Verify-Pass-123', '--account-type', 'student'])
  assert('C. create-user: student member created', studentCli.code === 0 && /type: student/.test(studentCli.output), studentCli.output)
  const ownerCli = await cli('create-user.mjs', ['--username', 'cli-owner', '--password', 'Verify-Pass-123', '--role', 'owner'])
  assert('C. create-user: owner defaults to teacher', ownerCli.code === 0 && /type: teacher/.test(ownerCli.output), ownerCli.output)
  const agentTyped = await cli('create-user.mjs', ['--username', 'cli-agent', '--password', 'Verify-Pass-123', '--account-kind', 'import_agent', '--account-type', 'teacher'])
  assert('C. create-user: import_agent refuses --account-type', agentTyped.code !== 0)
  const agentCli = await cli('create-user.mjs', ['--username', 'cli-agent', '--password', 'Verify-Pass-123', '--account-kind', 'import_agent'])
  assert('C. create-user: import_agent created with no type', agentCli.code === 0 && /type: none/.test(agentCli.output), agentCli.output)

  const server = startServer(env)
  await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`)
  const login = async (username) => {
    const response = await fetch(`http://127.0.0.1:${apiPort}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'Verify-Pass-123' }),
    })
    return response.headers.get('set-cookie')?.split(';')[0]
  }
  const me = async cookie => (await fetch(`http://127.0.0.1:${apiPort}/api/auth/me`, { headers: { cookie } })).json()
  const studentCookie = await login('cli-student')
  const ownerCookie = await login('cli-owner')
  const agentCookie = await login('cli-agent')
  const studentMe = await me(studentCookie)
  assert('E. /api/auth/me: student type, capabilities and limits', studentMe.user?.accountType === 'student'
    && same(studentMe.user.capabilities, student.capabilities) && same(studentMe.user.limits, student.limits), JSON.stringify(studentMe))
  const ownerMe = await me(ownerCookie)
  assert('E. /api/auth/me: owner has all 32 and keeps role owner', ownerMe.user?.role === 'owner'
    && ownerMe.user.capabilities.length === 32 && ownerMe.user.accountType === 'teacher')
  const agentMe = await me(agentCookie)
  assert('E. /api/auth/me: import_agent has no capabilities and no type', agentMe.user?.accountKind === 'import_agent'
    && agentMe.user.accountType === null
    && same(agentMe.user.capabilities, []) && same(agentMe.user.limits, {}))

  const granted = await cli('grant-account.mjs', ['--username', 'cli-student', '--pack', 'student_plus', '--days', '30', '--source', 'gift', '--note', 'beta'])
  const grantId = /recorded pack student_plus for cli-student as (grant-[0-9a-f-]+)/.exec(granted.output)?.[1]
  assert('C. grant-account: pack granted', granted.code === 0 && Boolean(grantId), granted.output)
  const afterGrant = await me(studentCookie)
  assert('E. a grant takes effect on the next request, same session', afterGrant.user.capabilities.includes('listening.precision')
    && afterGrant.user.limits['export.pdf.daily'] === 30 && afterGrant.user.accountType === 'student', JSON.stringify(afterGrant.user))
  const zoneless = await cli('grant-account.mjs', ['--username', 'cli-student', '--pack', 'student_plus', '--until', '2027-01-01'])
  assert('C. grant-account: a time without a zone is refused', zoneless.code !== 0 && /with its zone/.test(zoneless.output), zoneless.output)
  const lockedDeny = await cli('grant-account.mjs', ['--username', 'cli-student', '--deny', 'bank.answers'])
  assert('C. grant-account: denying a locked capability is refused', lockedDeny.code !== 0 && /locked/.test(lockedDeny.output))
  const agentGrant = await cli('grant-account.mjs', ['--username', 'cli-agent', '--pack', 'internal'])
  assert('C. grant-account: import_agent accounts are refused', agentGrant.code !== 0)
  const twoActions = await cli('grant-account.mjs', ['--username', 'cli-student', '--pack', 'teacher', '--capability', 'share.link'])
  assert('C. grant-account: exactly one action per call', twoActions.code !== 0)
  const withdrawn = await cli('grant-account.mjs', ['--username', 'cli-student', '--withdraw', grantId, '--note', 'test'])
  assert('C. grant-account: withdraw recorded', withdrawn.code === 0, withdrawn.output)
  const afterWithdraw = await me(studentCookie)
  assert('E. a withdraw takes effect on the next request', same(afterWithdraw.user.capabilities, student.capabilities))
  const listing = await cli('grant-account.mjs', ['--username', 'cli-student', '--list'])
  assert('C. grant-account --list shows both rows and the current capabilities', listing.code === 0
    && listing.output.includes(grantId) && /withdraw/.test(listing.output) && /Capabilities now \(17\)/.test(listing.output), listing.output)

  const typeChange = await cli('create-user.mjs', ['--set-account-type', '--username', 'cli-student', '--account-type', 'teacher', '--by', 'verify', '--note', 'is a teacher'])
  assert('C. create-user --set-account-type', typeChange.code === 0 && /now teacher \(was student\)/.test(typeChange.output), typeChange.output)
  const afterType = await me(studentCookie)
  assert('E. a type change takes effect on the next request', afterType.user.accountType === 'teacher' && afterType.user.capabilities.length === 32)
  {
    const db = new DatabaseSync(userDataDbPath, { readOnly: true })
    const row = db.prepare("SELECT kind, target, granted_by, note FROM account_grants WHERE kind = 'account_type'").get()
    db.close()
    assert('C. the type change left an audit row', row?.target === 'teacher' && row.granted_by === 'verify' && row.note === 'is a teacher')
  }
  const agentType = await cli('create-user.mjs', ['--set-account-type', '--username', 'cli-agent', '--account-type', 'teacher'])
  assert('C. --set-account-type refuses import_agent accounts', agentType.code !== 0)
  server.kill('SIGTERM')
} catch (error) {
  failed += 1
  console.error(`FAIL unexpected error: ${error?.stack || error}`)
  for (const child of children) console.error(child.getLog?.() || '')
} finally {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1

function run(command, args, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: rootDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', chunk => (output += chunk))
    child.stderr.on('data', chunk => (output += chunk))
    child.on('close', code => resolve({ code, output }))
  })
}

function startServer(env) {
  const child = spawn('node', ['server/api.mjs'], { cwd: rootDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  child.stdout.on('data', chunk => (log += chunk))
  child.stderr.on('data', chunk => (log += chunk))
  child.getLog = () => log
  children.push(child)
  return child
}

async function waitForHttp(url, timeoutMs = 20_000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    try {
      if ((await fetch(url)).status) return
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}
