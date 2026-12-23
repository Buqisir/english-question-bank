#!/usr/bin/env node
// 管理台「能力表」verify（docs/cuts/capability-table/spec.md，ADR-0030 之上）。
//
//   A. 纯计算：没有调整时展开包和默认包算出的能力、额度完全相同；改格子的规则（底线、内部、
//      包含关系、连带、恢复默认删行）；explain 推出的能力和额度与 computeAccountAccess 完全一致（防漂移）。
//   B. 存储：改格子写调整行和改动记录，记录只追加，全部恢复默认、改回。
//   C. 真服务器：只有真人 Owner 能用接口；改一格后成员下一次请求就变；预览 cookie 只对 Owner 生效，
//      /api/auth/me 和 requires 检查按那一档算，成员带着它没用；查账号给出来源。
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import {
  ACCOUNT_TYPE_KEYS, CAPABILITY_KEYS, CAPABILITY_PACKS, LOCKED_CAPABILITY_KEYS, PACK_KEYS, computeAccountAccess,
} from '../shared/capabilities/capabilities.mjs'
import { appendAccountGrant, createUser, ensureAuthDatabaseShape } from '../server/auth/auth.mjs'
import {
  TIERS, applyCellChange, buildCells, explainAccountAccess, flattenPacks, tierAccess,
} from '../server/capabilities/packTable.mjs'
import { changeCell, readAdjustments, readEffectivePacks, resetAll, listLog } from '../server/capabilities/packAdjustmentStore.mjs'
import { ownerGateBeforeHandle } from '../server/api.mjs'
import { createCapabilityTableRoutes } from '../server/capabilities/capabilityTableRoutes.mjs'
import { previewAccessFor } from '../server/capabilities/preview.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
function assert(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) }
  else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-capability-table-'))
const children = []
const grant = (id, kind, target, extra = {}) => ({ id, kind, target, starts_at: null, ends_at: null, source: 'manual', ...extra })

// 授权组合：每种账号类型 × 无授权 / 每个包 / 两个包 / 单项 / 收回 / 到期的。
function grantCombos() {
  const combos = [[]]
  for (const pack of PACK_KEYS) combos.push([grant(`p-${pack}`, 'pack', pack)])
  combos.push([grant('p1', 'pack', 'student_plus'), grant('p2', 'pack', 'teacher_plus')])
  combos.push([grant('c1', 'capability', 'share.listed')])
  combos.push([grant('d1', 'deny', 'share.link'), grant('p1', 'pack', 'teacher')])
  combos.push([grant('d2', 'deny', 'community.rate')])
  combos.push([grant('e1', 'pack', 'student_plus', { ends_at: '2000-01-01T00:00:00.000Z' })])
  return combos
}

try {
  // ── A. 纯计算 ────────────────────────────────────────────────────────────
  // 对照：直接按文件里的 includes 现算（不经 flattenPacks），和展开后的平包逐组合比。
  const includesPacks = Object.fromEntries(Object.entries(CAPABILITY_PACKS).map(([key, pack]) => [key, {
    includes: pack.includes, capabilities: new Set(pack.capabilities), limits: { ...pack.limits },
  }]))
  const flat = flattenPacks({})
  let mismatches = 0
  for (const accountType of ACCOUNT_TYPE_KEYS) for (const grants of grantCombos()) {
    const a = computeAccountAccess({ accountType, grants, packs: includesPacks })
    const b = computeAccountAccess({ accountType, grants, packs: flat })
    const c = computeAccountAccess({ accountType, grants })
    if (!same(a, b) || !same(a, c)) mismatches += 1
  }
  assert('A. no adjustments: flattened packs give exactly the default access', mismatches === 0, `${mismatches} mismatches`)

  const cells = buildCells({})
  assert('A. matrix has every tier and capability', TIERS.every(tier => CAPABILITY_KEYS.every(key => cells[tier.key][key])))
  assert('A. free student defaults: analysis 3/day, PDF 1/day, no insights',
    same(cells.free_student['bank.analysis'], { ...cells.free_student['bank.analysis'], has: true, limit: 3 })
    && cells.free_student['export.pdf'].limit === 1 && cells.free_student['dictionary.insights'].has === false)
  assert('A. paid teacher column = teacher + teacher_plus', cells.teacher_plus['share.link'].has && cells.teacher_plus['export.pdf'].limit === 100)
  assert('A. locked capabilities show as locked everywhere', TIERS.every(tier => LOCKED_CAPABILITY_KEYS.every(key => cells[tier.key][key].source === 'locked' && cells[tier.key][key].has)))
  assert('A. nothing adjusted by default', TIERS.every(tier => CAPABILITY_KEYS.every(key => !cells[tier.key][key].adjusted)))

  let adj = {}
  let r = applyCellChange(adj, 'teacher', 'dictionary.insights', { has: false })
  assert('A. teacher column can turn off an inherited capability', !r.error && r.after.has === false)
  adj = r.adjustments
  const teacherAccess = computeAccountAccess({ accountType: 'teacher', packs: flattenPacks(adj) })
  assert('A. …and a real teacher account loses it; paid students keep it',
    !teacherAccess.capabilities.includes('dictionary.insights')
    && tierAccess(TIERS[1], flattenPacks(adj)).capabilities.includes('dictionary.insights'))
  {
    // ADR-0030 边界：最终能力是各来源的并集。老师列关掉之后，另外持有收费学生授权的老师仍然有，查账号能看出来源。
    const grants = [grant('sp', 'pack', 'student_plus', { source: 'school' })]
    const { access, items } = explainAccountAccess({ accountType: 'teacher', grants, packs: flattenPacks(adj) })
    assert('A. union boundary: a teacher holding a paid-student grant keeps it, lookup names the grant',
      access.capabilities.includes('dictionary.insights') && items['dictionary.insights'].sources.some(source => /学生订阅包/.test(source))
      && !items['dictionary.insights'].sources.some(source => /老师包/.test(source)), JSON.stringify(items['dictionary.insights']))
  }
  r = applyCellChange(adj, 'teacher_plus', 'dictionary.insights', { has: true })
  assert('A. moving a feature to the paid teacher tier', !r.error && r.after.has)
  adj = r.adjustments
  r = applyCellChange(adj, 'teacher_plus', 'export.pdf', { has: false })
  assert('A. paid teacher cannot drop what the teacher tier gives', r.error === 'not_effective' && /老师/.test(r.message))
  r = applyCellChange(adj, 'teacher', 'share.link', { has: false })
  assert('A. cannot drop a capability another one implies', r.error === 'not_effective' && /连带/.test(r.message))
  r = applyCellChange(adj, 'teacher', 'bank.answers', { has: false })
  assert('A. locked capability refused', r.error === 'capability_locked')
  r = applyCellChange(adj, 'internal', 'share.link', { has: false })
  assert('A. internal tier refused', r.error === 'tier_locked')
  r = applyCellChange(adj, 'free_student', 'bank.analysis', { has: true, limit: -1 })
  assert('A. negative limit refused', r.error === 'invalid_limit')
  r = applyCellChange(adj, 'free_student', 'bank.analysis', { has: true, limit: 5 })
  adj = r.adjustments
  assert('A. free student limit raised; paid student still unlimited',
    r.after.limit === 5 && tierAccess(TIERS[1], flattenPacks(adj)).limits['bank.analysis.daily'] === null)
  r = applyCellChange(adj, 'free_student', 'bank.analysis', { has: true, limit: 3 })
  assert('A. setting back to the default drops the row', !r.error && !r.adjustments.free_student)

  // explain 和 computeAccountAccess 一致（默认包 + 一组调整，各种账号和授权）。
  let drift = 0
  for (const packs of [flattenPacks({}), flattenPacks(adj)]) {
    for (const accountType of ACCOUNT_TYPE_KEYS) for (const grants of grantCombos()) for (const role of ['member', 'owner']) {
      const { access, items } = explainAccountAccess({ role, accountType, grants, packs })
      const truth = computeAccountAccess({ role, accountType, grants, packs })
      const explained = CAPABILITY_KEYS.filter(key => items[key].has).sort()
      if (!same(access, truth) || !same(explained, truth.capabilities)) drift += 1
      if (CAPABILITY_KEYS.some(key => items[key].has && items[key].sources.length === 0)) drift += 1
    }
  }
  assert('A. explain matches computeAccountAccess and every capability has a source', drift === 0, `${drift} drifts`)
  {
    const { items } = explainAccountAccess({ accountType: 'student', grants: [grant('g', 'pack', 'student_plus', { source: 'public_good', ends_at: '2099-06-30T07:00:00.000Z' }), grant('d', 'deny', 'community.rate', { note: '刷票' })], packs: flattenPacks({}) })
    assert('A. explain: the widest limit names the grant that gives it', /学生订阅包（公益，到 2099\/6\/30）/.test(items['bank.analysis'].sources[0]))
    assert('A. explain: denied capability names the deny row', items['community.rate'].has === false && /刷票/.test(items['community.rate'].deniedBy || ''))
  }

  // ── B. 存储 ──────────────────────────────────────────────────────────────
  const dbFile = path.join(tempRoot, 'store.sqlite')
  {
    const db = new DatabaseSync(dbFile)
    ensureAuthDatabaseShape(db)
    const actor = { userId: 'user-owner', username: 'owner' }
    changeCell(db, { tier: 'free_student', capability: 'bank.analysis', value: { has: true, limit: 5 }, actor })
    changeCell(db, { tier: 'teacher', capability: 'dictation.assign', value: { has: false, limit: null }, actor })
    assert('B. two adjustments stored', same(readAdjustments(db), {
      free_student: { 'bank.analysis': { has: true, limit: 5 } }, teacher: { 'dictation.assign': { has: false, limit: null } },
    }), JSON.stringify(readAdjustments(db)))
    assert('B. effective packs follow the table', readEffectivePacks(db).free_student.limits['bank.analysis.daily'] === 5)
    // 别的进程（命令行）直接改库：下一次读就按新值，没有定时过期。
    db.prepare("UPDATE capability_pack_adjustments SET limit_value = 7 WHERE pack = 'free_student'").run()
    assert('B. a direct DB write is seen on the next read', readEffectivePacks(db).free_student.limits['bank.analysis.daily'] === 7)
    db.prepare("UPDATE capability_pack_adjustments SET limit_value = 5 WHERE pack = 'free_student'").run()
    let refused = false
    try { changeCell(db, { tier: 'teacher', capability: 'bank.read', value: { has: false }, actor }) } catch (error) { refused = error.code === 'capability_locked' }
    assert('B. locked change refused and nothing written', refused && listLog(db).length === 2)
    const log = listLog(db)
    assert('B. log rows carry before/after', log[0].before_has === 1 && log[0].after_has === 0 && log[1].after_limit === 5)
    let appendOnly = 0
    try { db.prepare('UPDATE capability_pack_adjustment_log SET actor_username = ?').run('x') } catch { appendOnly += 1 }
    try { db.prepare('DELETE FROM capability_pack_adjustment_log').run() } catch { appendOnly += 1 }
    assert('B. log is append-only', appendOnly === 2)
    changeCell(db, { tier: 'free_student', capability: 'bank.analysis', action: 'reset', actor })
    assert('B. reset one cell removes its row', !readAdjustments(db).free_student)
    {
      const before = listLog(db).length
      const codes = []
      for (const [tier, capability] of [['internal', 'share.link'], ['teacher', 'bank.read'], ['teacher', 'no.such.key'], ['nope', 'share.link'], ['free_student', 'bank.analysis']]) {
        try { changeCell(db, { tier, capability, action: 'reset', actor }); codes.push('accepted') } catch (error) { codes.push(error.code) }
      }
      assert('B. refused resets (internal, locked, unknown, not adjusted) write no log rows',
        same(codes, ['tier_locked', 'capability_locked', 'unknown_cell', 'unknown_cell', 'not_adjusted']) && listLog(db).length === before, JSON.stringify(codes))
    }
    resetAll(db, { actor })
    assert('B. reset all empties the table and logs once', same(readAdjustments(db), {}) && listLog(db)[0].action === 'reset-all'
      && readEffectivePacks(db) === readEffectivePacks(db))
    db.close()
  }

  // requires 检查用的是请求里的能力（预览时是那一档的）。
  {
    const sent = []
    const response = { statusCode: 0, setHeader() {}, end(body) { sent.push(body) }, writeHead(code) { this.statusCode = code } }
    const context = { authMode: 'enforced', session: { role: 'owner', capabilities: tierAccess(TIERS[0], flattenPacks({})).capabilities } }
    const blocked = ownerGateBeforeHandle({ ownerOnly: false, requires: 'share.link' }, { response, context })
    const ownerOnlyStill = ownerGateBeforeHandle({ ownerOnly: true, requires: null }, { response, context })
    assert('B. requires uses the previewed capabilities; ownerOnly still passes for Owner', blocked === true && ownerOnlyStill === false)
  }

  // 开放模式（session 为 null）、导题 Agent、成员：表格接口一律 403，预览 cookie 不认。
  {
    const request = { headers: { cookie: 'eqb_preview_tier=free_student' }, method: 'GET', url: '/api/admin/capability-table' }
    const sessions = [null, { role: 'owner', accountKind: 'import_agent' }, { role: 'member', accountKind: 'human' }]
    const previewIgnored = sessions.every(session => previewAccessFor(session, request, flattenPacks({})) === null)
    const ownerPreviewSeen = previewAccessFor({ role: 'owner', accountKind: 'human' }, request, flattenPacks({}))?.tier.pack === 'free_student'
    const route = createCapabilityTableRoutes().find(entry => entry.method === 'GET')
    const statuses = []
    for (const session of sessions) {
      const response = { setHeader() {}, end() {} }
      const context = { session, authMode: session ? 'enforced' : 'open', sendJson: (_res, status) => statuses.push(status), openUserDatabase() { throw new Error('should not open') } }
      await route.handle({ context, request, response, params: {}, url: new URL('http://x/api/admin/capability-table') })
    }
    assert('B. open mode, import agent and member: table 403 and preview cookie ignored', previewIgnored && ownerPreviewSeen
      && same(statuses, [403, 403, 403]), JSON.stringify(statuses))
  }

  // ── C. 真服务器 ──────────────────────────────────────────────────────────
  const dbPath = path.join(tempRoot, 'question-bank.sqlite')
  const userDataDbPath = path.join(tempRoot, 'user-data.sqlite')
  const paperAssetsDir = path.join(tempRoot, 'paper-assets')
  mkdirSync(paperAssetsDir, { recursive: true })
  { const db = new DatabaseSync(dbPath); db.exec('CREATE TABLE IF NOT EXISTS question_groups (id TEXT PRIMARY KEY)'); db.close() }
  const apiPort = await freePort()
  const env = { ...process.env, ...checkDataRoots(tempRoot), QUESTION_BANK_DB: dbPath, USER_DATA_DB: userDataDbPath, QUESTION_BANK_PAPER_ASSET_ROOT: paperAssetsDir, QUESTION_BANK_API_PORT: String(apiPort) }
  const cli = args => run('node', ['scripts/create-user.mjs', ...args], env)
  await cli(['--username', 'v-owner', '--password', 'Verify-Pass-123', '--role', 'owner'])
  await cli(['--username', 'v-student', '--password', 'Verify-Pass-123', '--account-type', 'student'])
  await cli(['--username', 'v-teacher', '--password', 'Verify-Pass-123', '--account-type', 'teacher'])
  {
    const db = new DatabaseSync(userDataDbPath)
    const student = db.prepare("SELECT id FROM users WHERE username = 'v-student'").get()
    appendAccountGrant(db, { userId: student.id, kind: 'pack', target: 'student_plus', source: 'public_good', grantedBy: 'verify', note: '伙伴' })
    db.close()
  }
  const server = startServer(env)
  const baseUrl = `http://127.0.0.1:${apiPort}`
  await waitForHttp(`${baseUrl}/api/health`)
  const login = async username => (await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'Verify-Pass-123' }),
  })).headers.get('set-cookie')?.split(';')[0]
  const ownerCookie = await login('v-owner')
  const teacherCookie = await login('v-teacher')
  const studentCookie = await login('v-student')
  const api = (cookie, pathName, body) => fetch(`${baseUrl}/api/admin/capability-table${pathName}`, body === undefined
    ? { headers: { cookie } }
    : { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const me = async cookie => (await (await fetch(`${baseUrl}/api/auth/me`, { headers: { cookie } })).json()).user

  assert('C. member gets 403 on the table', (await api(teacherCookie, '')).status === 403)
  assert('C. member cannot change a cell', (await api(teacherCookie, '/cell', { pack: 'teacher', capability: 'share.link', has: false })).status === 403)
  const table = await (await api(ownerCookie, '')).json()
  assert('C. owner reads the table', table.packs?.length === 5 && table.capabilities?.length === 32 && table.packs.find(p => p.key === 'teacher').accountCount === 1
    && table.packs.find(p => p.key === 'free_student').accountCount === 1, JSON.stringify(table.packs))
  const changed = await api(ownerCookie, '/cell', { pack: 'teacher', capability: 'dictation.assign', has: false })
  const changedBody = await changed.json()
  assert('C. owner turns a teacher cell off', changed.status === 200 && changedBody.cells.teacher['dictation.assign'].has === false && changedBody.cells.teacher['dictation.assign'].adjusted)
  assert('C. a teacher loses it on the next request without re-login', !(await me(teacherCookie)).capabilities.includes('dictation.assign'))
  const bad = await api(ownerCookie, '/cell', { pack: 'teacher', capability: 'bank.answers', has: false })
  assert('C. locked cell refused with a message', bad.status === 409 && (await bad.json()).error === 'capability_locked')
  const logId = changedBody.log[0].id
  const reverted = await api(ownerCookie, `/log/${logId}/revert`, {})
  assert('C. revert from the log restores it', reverted.status === 200 && (await me(teacherCookie)).capabilities.includes('dictation.assign'))

  const preview = await api(ownerCookie, '/preview', { pack: 'free_student' })
  const previewCookie = preview.headers.get('set-cookie')?.split(';')[0]
  assert('C. preview sets a session cookie', preview.status === 200 && /^eqb_preview_tier=free_student$/.test(previewCookie || '') && !/Max-Age/i.test(preview.headers.get('set-cookie')))
  const ownerPreview = await me(`${ownerCookie}; ${previewCookie}`)
  assert('C. owner in preview sees the free student tier', ownerPreview.role === 'owner' && ownerPreview.preview?.pack === 'free_student'
    && same(ownerPreview.capabilities, tierAccess(TIERS[0], flattenPacks({})).capabilities) && ownerPreview.limits['export.pdf.daily'] === 1)
  assert('C. owner in preview can still open the owner-only table', (await api(`${ownerCookie}; ${previewCookie}`, '')).status === 200)
  const teacherWithCookie = await me(`${teacherCookie}; ${previewCookie}`)
  assert('C. a member carrying the preview cookie is unaffected', !teacherWithCookie.preview && teacherWithCookie.capabilities.includes('share.link'))
  const forged = await me(`${ownerCookie}; eqb_preview_tier=internal`)
  assert('C. non-previewable tier cookie ignored', !forged.preview && forged.capabilities.length === 32)
  const exit = await api(`${ownerCookie}; ${previewCookie}`, '/preview', { pack: null })
  assert('C. exit clears the cookie', exit.status === 200 && /Max-Age=0/.test(exit.headers.get('set-cookie') || ''))

  const lookup = await (await api(ownerCookie, '/accounts?username=v-student')).json()
  const analysis = lookup.capabilities?.find(item => item.key === 'bank.analysis')
  assert('C. lookup: type, grant and widest source', lookup.user?.username === 'v-student' && lookup.grants?.length === 1 && lookup.grants[0].active
    && analysis?.limitLabel === '不限' && /学生订阅包/.test(analysis.sources[0]), JSON.stringify(lookup).slice(0, 600))
  assert('C. lookup of a missing user is 404', (await api(ownerCookie, '/accounts?username=nobody')).status === 404)
  const studentMe = await me(studentCookie)
  assert('C. student with the gift grant has paid-student access', studentMe.capabilities.includes('listening.precision'))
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
  return new Promise(resolve => {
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
    try { if ((await fetch(url)).status) return } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) })
  })
}
