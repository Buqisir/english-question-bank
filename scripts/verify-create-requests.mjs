#!/usr/bin/env node
// BUB-630 新建防重：同一个编号只建一次。真的用户库结构、真的 store 和路由，临时库；前端那一半接在同一套路由上，
// 中间按剧本丢回信。六种新建：字帖（新建、复制）、听力题本、草稿卷（空白、复制）、存 PDF 到个人空间。
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { ensureUserDatabaseShape } from '../server/api.mjs'
import { createDraftPaperRoutes } from '../server/draft-paper/draftPaperRoutes.mjs'
import { createDraftPaperStore } from '../server/draft-paper/draftPaperStore.mjs'
import { createListeningNotebookRoutes } from '../server/listening-notebook/routes.mjs'
import { createMySpaceRoutes } from '../server/my-space/mySpaceRoutes.mjs'
import { ensureCanonicalPublicationDatabaseShape } from '../server/paper-canonical/publication.mjs'
import { prepareRouteCanonicalTargets } from '../server/paper-canonical/routeCanonicalTargets.mjs'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { saveMySpaceArtifact } from '../server/my-space/mySpace.mjs'
import { readJsonRouteBody, runRoutes } from '../server/router/index.mjs'
import { createOnce as createOnceInDb } from '../server/user-data/createRequests.mjs'
import { createWorkshopRoutes } from '../server/workshop/workshopRoutes.mjs'
import { defaultCopybookRecipe } from '../shared/copybook/copybookRecipe.mjs'
import { createOnce } from '../app/src/services/createOnce.ts'
import { createCopybookDocument, saveCopybookDocument } from '../app/src/services/copybook.ts'
import { deleteCopybookDocument, duplicateCopybookDocument, fetchCopybookShelf } from '../app/src/services/copybookShelf.ts'
import { copyDraftPaper, createBlankDraftPaper, fetchDraftPaper, updateDraftPaper } from '../app/src/services/draftPapers.ts'
import { saveDraftPaperToMySpace, updateMySpaceArtifact } from '../app/src/services/mySpace.ts'
import { ApiError } from '../app/src/services/httpClient.ts'

const temp = mkdtempSync(path.join(tmpdir(), 'eqb-create-requests-'))
const dbPath = path.join(temp, 'user-data.sqlite')
const filesRoot = path.join(temp, 'files')
const open = () => {
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
  return db
}
let passed = 0
const failures = []
async function test(name, run) {
  try { await run(); passed += 1; console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error.stack}`) }
}

// --- 真路由，接一个假网络 ---------------------------------------------------------
const store = createDraftPaperStore({
  exportDir: temp, paperAssetsDir: temp, rootDir: temp, groupTypeLabels: {},
  getPrintReadyByGroupId: () => new Map(), getQuestionGroupDetail: () => null, selectQuestionGroupCards: () => [],
  isGroupPrintReady: () => ({ ok: false, reason: '题组不存在' }),
  openDatabase: () => ({ close() {} }), openUserDatabase: open,
})
const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF')
const sourcePublications = [{ paperId: 'paper-x', versionName: 'v1', publicationDigest: `sha256:${'a'.repeat(64)}` }]
const bank = new DatabaseSync(':memory:')
ensureCanonicalPublicationDatabaseShape(bank)
bank.prepare(`INSERT INTO canonical_paper_publications
  (paper_id, version_name, source_asset_version, publication_digest, is_current) VALUES (?, ?, 1, ?, 1)`)
  .run(sourcePublications[0].paperId, 'v1', sourcePublications[0].publicationDigest)
let renders = 0
let renderError = null
let afterRender = () => {}
let prepared = []
const papersOf = new Map()
const routes = [...createWorkshopRoutes(), ...createListeningNotebookRoutes(), ...createDraftPaperRoutes(), ...createMySpaceRoutes()]
const context = (userId, url) => ({
  // 字帖路由直接按登录会话认用户；存 PDF 在登录模式下还要查会话表，这里走开放模式。
  authMode: url.startsWith('/api/workshop/') ? 'enforced' : 'open', session: { userId, accountKind: 'human', role: 'member' },
  resolveDataUserId: () => userId, openUserDatabase: open, openDatabase: () => ({ close() {} }), userSpaceFilesDir: filesRoot,
  readJsonBody: readJsonRouteBody, prepareCanonicalPapers: async () => {}, prepareCanonicalTargets: async targets => { prepared = targets.map(target => target.paperId) },
  sendJson(response, status, body) { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)) },
  draftPaperStore: { ...store, canonicalSourcePaperIds: (_databases, _user, draftId) => papersOf.get(draftId) ?? [], async exportDraftPaperPdf(_user, id) {
    renders += 1
    if (renderError) throw renderError
    await afterRender()
    return { body: pdf, sourcePublications, draftPaper: { id, title: '卷' }, fileName: '卷.pdf', pageCount: 1 }
  } },
})
async function call(method, url, { body, requestId, owner, userId = 'u1' } = {}) {
  const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), { method, url, headers: {
    host: 'eqb.test', origin: 'http://eqb.test', 'content-type': 'application/json', ...(requestId !== undefined && { 'idempotency-key': requestId }), ...(owner && { 'x-eqb-owner': owner }) } })
  let status, payload = ''
  const response = { setHeader() {}, getHeader() {}, writeHead(code) { status = code; return response }, end(chunk = '') { payload = String(chunk) }, once() {}, on() {} }
  assert.ok(await withPublicationReader(null, () => ({ prepare: sql => bank.prepare(sql), close() {} }), {}, () => runRoutes(routes, { request, response, url: new URL(url, 'http://eqb.test'), context: context(userId, url) }, { beforeHandle: prepareRouteCanonicalTargets })), `没有这条路由 ${method} ${url}`)
  return { status, json: payload ? JSON.parse(payload) : null }
}
/** 剧本：每次新建请求取一项。ok 正常；lost 服务器做完了、回信丢了；down 没送到；数字是代理直接答的状态。 */
let script = []
let sentIds = []
globalThis.fetch = async (url, init = {}) => {
  const requestId = new Headers(init.headers).get('idempotency-key') ?? undefined
  const step = requestId ? (sentIds.push(requestId), script.shift() ?? 'ok') : 'ok'
  if (step === 'down') throw new TypeError('Failed to fetch')
  if (typeof step === 'number') return Response.json({ error: '代理' }, { status: step })
  const { status, json } = await call(init.method ?? 'GET', String(url), { body: init.body, requestId })
  if (step === 'lost') throw new TypeError('Failed to fetch')
  return json === null ? new Response(null, { status }) : Response.json(json, { status })
}
const play = (...steps) => { script = steps; sentIds = [] }
const count = (table, where = '1') => { const db = open(); try { return db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n } finally { db.close() } }
const recipe = title => ({ ...defaultCopybookRecipe(), title })
const id = (() => { let n = 0; return () => `request-${String(++n).padStart(6, '0')}` })()

const boot = open()
boot.exec('PRAGMA journal_mode = WAL')
ensureUserDatabaseShape(boot)
boot.close()
let source

// --- 服务器：六种新建 --------------------------------------------------------------
const seedCopybook = await call('POST', '/api/workshop/documents', { body: JSON.stringify({ tool: 'copybook', title: '底', recipe: recipe('底') }) })
source = (await call('POST', '/api/draft-papers', { body: '{"title":"原卷"}' })).json.draftPaper
const kinds = {
  字帖: { table: 'workshop_documents', url: '/api/workshop/documents', body: JSON.stringify({ tool: 'copybook', title: '甲', recipe: recipe('甲') }),
    pick: json => json.document, remove: target => call('DELETE', `/api/workshop/documents/${target}`) },
  听力题本: { table: 'listening_notebooks', url: '/api/listening-notebooks', body: '{"name":"易错"}',
    pick: json => json.notebook, remove: target => call('DELETE', `/api/listening-notebooks/${target}`) },
  空白草稿卷: { table: 'draft_papers', url: '/api/draft-papers', body: '{}',
    pick: json => json.draftPaper, remove: target => call('DELETE', `/api/draft-papers/${target}`) },
  复制草稿卷: { table: 'draft_papers', url: `/api/draft-papers/${source.id}/copy`,
    pick: json => json.draftPaper, remove: target => call('DELETE', `/api/draft-papers/${target}`) },
  '存 PDF': { table: 'my_space_artifacts', url: '/api/my-space/artifacts', body: JSON.stringify({ draftPaperId: source.id, product: 'student', fileName: '卷' }),
    pick: json => json.artifact, remove: target => call('DELETE', `/api/my-space/artifacts/${target}`) },
}
for (const [kind, { table, url, body, pick, remove }] of Object.entries(kinds)) {
  await test(`${kind}：同一编号两次拿到同一份，新编号、没带编号各建一份`, async () => {
    const before = count(table), requestId = id()
    const first = await call('POST', url, { body, requestId })
    const again = await call('POST', url, { body, requestId })
    assert.equal(first.status, 201, JSON.stringify(first.json))
    assert.equal(again.status, 201)
    assert.equal(pick(again.json).id, pick(first.json).id)
    assert.equal(count(table), before + 1)
    assert.notEqual(pick((await call('POST', url, { body, requestId: id() })).json).id, pick(first.json).id)
    assert.equal((await call('POST', url, { body })).status, 201)
    assert.equal(count(table), before + 3)
  })
  await test(`${kind}：删掉以后同一编号 409，不重建；编号用在别的新建上 409；编号不合格 400`, async () => {
    const requestId = id()
    const made = pick((await call('POST', url, { body, requestId })).json).id
    assert.ok([200, 204].includes((await remove(made)).status))
    const before = count(table)
    const gone = await call('POST', url, { body, requestId })
    assert.deepEqual([gone.status, gone.json.code], [409, 'CREATE_REQUEST_GONE'])
    const other = kind === '听力题本' ? kinds.字帖 : kinds.听力题本, taken = id()
    await call('POST', other.url, { body: other.body, requestId: taken })
    const mixed = await call('POST', url, { body, requestId: taken })
    assert.deepEqual([mixed.status, mixed.json.code], [409, 'CREATE_REQUEST_MISMATCH'])
    for (const bad of ['short', 'x'.repeat(81), '有中文的编号啊啊啊']) assert.equal((await call('POST', url, { body, requestId: bad })).status, 400, bad)
    assert.equal(count(table), before + (table === other.table ? 1 : 0))
  })
}
await test('草稿卷重发拿回已有的那份：那份现在用到的卷先在工作线程备好，不在主线程现读', async () => {
  papersOf.set(source.id, ['paper-source'])
  for (const [kind, first] of [['空白草稿卷', []], ['复制草稿卷', ['paper-source']]]) {
    const { url, body, pick } = kinds[kind], requestId = id()
    prepared = []
    const made = pick((await call('POST', url, { body, requestId })).json).id
    assert.deepEqual(prepared, first, kind)
    papersOf.set(made, ['paper-added'])
    await call('POST', url, { body, requestId })
    assert.deepEqual(prepared, [...first, 'paper-added'], kind)
  }
  papersOf.clear()
})
await test('字帖写明是谁的：登录的人已经换了就退回，不建进他的账号', async () => {
  const { url, body } = kinds.字帖, before = count('workshop_documents')
  const other = await call('POST', url, { body, requestId: id(), owner: 'u1', userId: 'u2' })
  assert.deepEqual([other.status, other.json.code, count('workshop_documents')], [409, 'workshop_owner_changed', before])
  assert.equal((await call('POST', url, { body, requestId: id(), owner: 'u1' })).status, 201)
})
await test('编号按用户分开', async () => {
  const requestId = id()
  const mine = await call('POST', '/api/listening-notebooks', { body: '{"name":"甲"}', requestId })
  const theirs = await call('POST', '/api/listening-notebooks', { body: '{"name":"乙"}', requestId, userId: 'u2' })
  assert.equal(theirs.json.notebook.name, '乙')
  assert.notEqual(mine.json.notebook.id, theirs.json.notebook.id)
})
await test('新建失败时编号不留下，同一编号改好再来能建', () => {
  const db = open(), requestId = id(), request = { userId: 'u1', requestId, kind: 'x' }
  assert.throws(() => createOnceInDb(db, request, { create() { throw new Error('建到一半') }, load: () => null }), /建到一半/)
  assert.equal(createOnceInDb(db, request, { create: () => ({ id: 't' }), load: () => null }).replayed, false)
  db.close()
})
await test('30 天前的编号在写新编号时清掉，没到期的留着', () => {
  const db = open()
  const add = (requestId, days) => db.prepare('INSERT INTO create_requests VALUES (?, ?, ?, ?, ?)')
    .run('u9', requestId, 'x', 't', new Date(Date.now() - days * 86_400_000).toISOString())
  add('old-request', 31); add('new-request', 29)
  createOnceInDb(db, { userId: 'u1', requestId: id(), kind: 'x' }, { create: () => ({ id: 't' }), load: () => null })
  assert.deepEqual(db.prepare("SELECT request_id FROM create_requests WHERE user_id = 'u9'").all().map(row => row.request_id), ['new-request'])
  db.close()
})
await test('四个连接同时带同一编号，只建一份，四边拿到同一个 id', async () => {
  const requestId = id(), go = new Int32Array(new SharedArrayBuffer(4)), before = count('listening_notebooks')
  const code = `const { workerData: w, parentPort } = require('node:worker_threads'); (async () => {
    const { DatabaseSync } = require('node:sqlite'); const { listeningNotebookStore } = await import(w.store)
    const db = new DatabaseSync(w.dbPath); db.exec('PRAGMA busy_timeout = 5000'); parentPort.postMessage('ready')
    Atomics.wait(w.go, 0, 0); const made = listeningNotebookStore(db, 'u1').create('同时', { requestId: w.requestId }); db.close(); parentPort.postMessage(made.id) })()`
  const workers = Array.from({ length: 4 }, () => new Worker(code, { eval: true, workerData: { dbPath, requestId, go, store: new URL('../server/listening-notebook/store.mjs', import.meta.url).href } }))
  let ready = 0
  const ids = await Promise.all(workers.map(worker => new Promise((resolve, reject) => {
    worker.on('error', reject)
    worker.on('message', message => { if (message !== 'ready') resolve(message); else if (++ready === 4) { Atomics.store(go, 0, 1); Atomics.notify(go, 0) } })
  })))
  assert.equal(new Set(ids).size, 1)
  assert.equal(count('listening_notebooks'), before + 1)
})
await test('存 PDF：重发不再排版；两次同时在排版，只留一行和一个文件', async () => {
  const { url, body } = kinds['存 PDF'], requestId = id()
  await call('POST', url, { body, requestId })
  const rendersBefore = renders
  await call('POST', url, { body, requestId })
  assert.equal(renders, rendersBefore, '重发又排了一次')
  const rows = count('my_space_artifacts'), files = readdirSync(filesRoot).length, both = id()
  let waiting = 0, release
  const gate = new Promise(resolve => { release = resolve })
  afterRender = () => { if (++waiting === 2) release(); return gate }
  const [a, b] = await Promise.all([call('POST', url, { body, requestId: both }), call('POST', url, { body, requestId: both })])
  afterRender = () => {}
  assert.equal(a.json.artifact.id, b.json.artifact.id)
  assert.equal(count('my_space_artifacts'), rows + 1)
  assert.equal(readdirSync(filesRoot).length, files + 1)
})
await test('存 PDF：事务没成，写好的文件和编号都不留', () => {
  const db = open(), files = readdirSync(filesRoot).length, requests = count('create_requests')
  db.exec("CREATE TEMP TRIGGER refuse BEFORE INSERT ON create_requests BEGIN SELECT RAISE(ABORT, 'test rollback'); END")
  const rows = count('my_space_artifacts')
  assert.throws(() => saveMySpaceArtifact(db, 'u1', { filesRoot, draftPaper: { id: source.id }, pdfBody: pdf, sourcePublications, requestId: id() }), /test rollback/)
  db.close()
  assert.deepEqual([readdirSync(filesRoot).length, count('my_space_artifacts'), count('create_requests')], [files, rows, requests])
})

// --- 前端：什么时候沿用编号 ----------------------------------------------------------
const outcome = async promise => promise.then(value => ({ value }), error => ({ error }))
const flows = {
  新字帖: { table: 'workshop_documents', make: () => createCopybookDocument(recipe('甲'), 'session') },
  复制字帖: { table: 'workshop_documents', make: () => duplicateCopybookDocument(seedCopybook.json.document.id) },
  空白草稿卷: { table: 'draft_papers', make: () => createBlankDraftPaper() },
  复制草稿卷: { table: 'draft_papers', make: () => copyDraftPaper(source.id) },
  '存 PDF': { table: 'my_space_artifacts', make: () => saveDraftPaperToMySpace({ draftPaperId: source.id, product: 'student', fileName: '前端', folderId: null }) },
}
for (const [name, { table, make }] of Object.entries(flows)) {
  await test(`${name}：正常建一份；丢一次回信自动补上；连丢两次报错，再点还是同一份；建成后再点是新的一份`, async () => {
    let expected = count(table)
    for (const steps of [['ok'], ['lost', 'ok'], ['down', 'ok'], [502, 'ok']]) {
      play(...steps); await make(); expected += 1
      assert.equal(count(table), expected, steps.join('、'))
      assert.equal(new Set(sentIds).size, 1)
      assert.equal(sentIds.length, steps.length)
    }
    play('lost', 'lost')
    assert.ok((await outcome(make())).error)
    play('ok'); await make(); expected += 1
    assert.equal(count(table), expected, '再点多建了一份')
    play('ok'); await make(); expected += 1
    assert.equal(count(table), expected, '建成后再点没有建新的')
  })
}
await test('草稿卷：没收到回信后改过内容再复制，是新的一次', async () => {
  const before = count('draft_papers')
  play('lost', 'lost'); await outcome(copyDraftPaper(source.id))
  await updateDraftPaper(source.id, { title: '原卷改过' })
  play('ok')
  assert.match((await copyDraftPaper(source.id)).title, /^原卷改过 副本/)
  assert.equal(count('draft_papers'), before + 2)
})
await test('草稿卷：另一台设备改过、这里重新读到了，再复制也是新的一次', async () => {
  await fetchDraftPaper(source.id)
  play('lost', 'lost'); await outcome(copyDraftPaper(source.id))
  store.updateDraftPaper('u1', source.id, { title: '别处改的' })
  await fetchDraftPaper(source.id)
  play('ok')
  assert.match((await copyDraftPaper(source.id)).title, /^别处改的 副本/)
})
await test('复制字帖：没收到回信后删了那份副本，再复制是新的一份', async () => {
  play('lost', 'lost'); await outcome(duplicateCopybookDocument(seedCopybook.json.document.id))
  const db = open()
  const copy = db.prepare("SELECT id FROM workshop_documents WHERE title = '底 副本' ORDER BY rowid DESC LIMIT 1").get().id
  db.close()
  await deleteCopybookDocument(copy)
  play('ok')
  assert.notEqual((await duplicateCopybookDocument(seedCopybook.json.document.id)).id, copy)
})
await test('复制字帖：没收到回信后重新读过列表、看见了那份副本，再复制是新的一份', async () => {
  const before = count('workshop_documents')
  play('lost', 'lost'); await outcome(duplicateCopybookDocument(seedCopybook.json.document.id))
  assert.equal((await fetchCopybookShelf()).length, before + 1)
  play('ok'); await duplicateCopybookDocument(seedCopybook.json.document.id)
  assert.equal(count('workshop_documents'), before + 2)
})
await test('存 PDF：没收到回信后把那份改了名，再存是新的一份，用的是现在的文件名', async () => {
  const input = { draftPaperId: source.id, product: 'student', fileName: '原名', folderId: null }
  play('lost', 'lost'); await outcome(saveDraftPaperToMySpace(input))
  const db = open()
  const first = db.prepare("SELECT id FROM my_space_artifacts WHERE file_name = '原名.pdf'").get().id
  db.close()
  await updateMySpaceArtifact(first, { fileName: '改过名' })
  play('ok')
  const { artifact } = await saveDraftPaperToMySpace(input)
  assert.notEqual(artifact.id, first); assert.equal(artifact.fileName, '原名.pdf')
})
await test('新字帖：首存丢了回信又改了内容，拿回同一份并标明是旧内容，接着能存上', async () => {
  const before = count('workshop_documents')
  play('lost', 'lost'); await outcome(createCopybookDocument(recipe('旧'), 'edit-1'))
  play('ok')
  const { document, replayed } = await createCopybookDocument(recipe('新'), 'edit-1')
  assert.deepEqual([replayed, document.title], [true, '旧'])
  assert.equal((await saveCopybookDocument(document.id, recipe('新'), document.revision)).title, '新')
  assert.equal(count('workshop_documents'), before + 1)
})
await test('存 PDF：排版超时不自动重排；再点一次能存上', async () => {
  const input = { draftPaperId: source.id, product: 'student', fileName: '超时', folderId: null }, before = renders
  renderError = Object.assign(new Error('timeout'), { code: 'RENDER_TIMEOUT' })
  play(); assert.equal((await outcome(saveDraftPaperToMySpace(input))).error.code, 'RENDER_TIMEOUT')
  assert.equal(renders, before + 1)
  renderError = null
  assert.equal((await saveDraftPaperToMySpace(input)).artifact.fileName, '超时.pdf')
})
await test('编号的去留：一直明确退回就换新的；有过说不准的，后来被退回也留着；服务器说编号不能用了就换', async () => {
  const run = async (key, ...replies) => {
    const ids = []
    await outcome(createOnce(key, async requestId => { ids.push(requestId); const reply = replies.shift(); if (reply instanceof Error) throw reply; return reply }))
    return ids
  }
  const refused = () => new ApiError(400, '不行'), lost = () => new TypeError('Failed to fetch')
  const [a] = await run('k1', refused()), [b] = await run('k1', 1)
  assert.notEqual(a, b)
  const [c] = await run('k2', lost(), lost()), [d] = await run('k2', new ApiError(401)), [e] = await run('k2', 1), [f] = await run('k2', 1)
  assert.deepEqual([d, e], [c, c]); assert.notEqual(f, c)
  const [g] = await run('k3', lost(), lost()), [h] = await run('k3', new ApiError(409, '', 'CREATE_REQUEST_GONE')), [i] = await run('k3', 1)
  assert.equal(h, g); assert.notEqual(i, g)
})

rmSync(temp, { recursive: true, force: true })
if (failures.length) { console.error(`\nFAIL ${failures.length}，通过 ${passed}`); process.exit(1) }
console.log(`\nPASS 新建防重：${passed} 组`)
process.exit(0)
