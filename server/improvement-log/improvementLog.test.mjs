// 改进日志（BUB-639）：存什么、不存什么、谁能写、写不了时怎样、怎么导出。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { analyzeImprovementLog, readImprovementLog } from '../../scripts/improvement-log/export.mjs'
import { createPaperDictionaryRoutes } from '../paper-dictionary/routes.mjs'
import { defineRoute, runRoutes } from '../router/index.mjs'
import { CLIENT_LOG_VIEWS, createClientLogRoutes, knownErrorMessage, parseClientLogBatch } from './clientLog.mjs'
import { createImprovementLog, improvementAccountType, lookupEntry } from './improvementLog.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const VISIT = '00000000-0000-4000-8000-000000000001'
const teacher = { userId: 'user-42', username: 'li-na', role: 'member', accountKind: 'human', accountType: 'teacher' }
const PASSAGE = 'The old man sat by the river and watched the boats go past.'
const now = () => new Date('2026-12-24T10:25:36.789Z')
const withDir = async run => {
  const dir = mkdtempSync(path.join(tmpdir(), 'improvement-log-'))
  try { return await run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}
const readAll = dir => readdirSync(dir).map(name => readFileSync(path.join(dir, name), 'utf8')).join('')
const lines = (dir, prefix) => readFileSync(path.join(dir, `${prefix}-2026-12-24.jsonl`), 'utf8').trim().split('\n').map(JSON.parse)

test('only the browser and React wordings are kept; any other wording leaves no text', () => {
  const kept = [
    ["Cannot read properties of undefined (reading 'groupId')", "Cannot read properties of undefined 'groupId'"],
    ["Uncaught TypeError: Cannot set properties of null (setting 'x')", "Cannot set properties of null 'x'"],
    ["Cannot read properties of undefined (reading 'K7M2QX')", "Cannot read properties of undefined '…'"],
    ["Cannot read properties of undefined (reading 'ABCDEF')", "Cannot read properties of undefined '…'"],
    ["Cannot read properties of undefined (reading '张小明')", 'Cannot read properties of undefined'],
    ["undefined is not an object (evaluating 'a.items.length')", "undefined is not an object 'a.items.length'"],
    ['can\'t access property "url", data.audio is undefined', "can't access property 'url'"],
    ['share.KMTQXY is undefined', '… is undefined'],
    ["Can't find variable: Zed", 'Zed is not defined'],
    ["a.map is not a function. (In 'a.map(b)', 'a.map' is undefined)", 'a.map is not a function'],
    [`Failed to execute 'querySelector' on 'Document': '${PASSAGE}' is not a valid selector`, "Failed to execute 'querySelector' on 'Document'"],
    ['Minified React error #185; visit https://react.dev/errors/185 for the full message', 'Minified React error #185'],
    ['HTTP 404 DRAFT_NOT_FOUND: 草稿卷「高三张小明的周测」不存在', 'HTTP 404 DRAFT_NOT_FOUND'],
    ['HTTP 400: 学生李娜没有', 'HTTP 400'],
    [`Unexpected token 'T', "${PASSAGE.slice(0, 14)}"... is not valid JSON`, 'JSON parse error'],
    ['Failed to fetch', 'Failed to fetch'],
  ]
  for (const [input, expected] of kept) assert.equal(knownErrorMessage(input), expected)
  for (const text of ['草稿卷「高三张小明的周测」不存在', '学生‘张小明’没有', "Can't find student 'Zhang San' in class", "Unknown name 'LiMing'",
    'code=ABCDEFGH', 'ip 203.0.113.9', PASSAGE, 'The boy is not a function of his past', 'sheet K7M2QX missing', '13812345678', '']) assert.equal(knownErrorMessage(text), '', text)
  const started = performance.now()
  for (const bad of ['/a', 'a-', "'", 'a1', '1 ', 'a.', 'Cannot read '].map(part => part.repeat(4_000))) knownErrorMessage(bad)
  assert.ok(performance.now() - started < 500, 'hostile input stays cheap')
})

test('a client batch keeps only the listed fields; bad events are skipped, a bad batch is refused', () => {
  const batch = events => parseClientLogBatch({ visit: VISIT, device: 'phone', username: 'li-na', events }, { pathTemplate: () => '/api/x/:p' })
  assert.deepEqual(batch([
    { event: 'error', name: 'TypeError', message: 'boom is not defined', at: 'assets/App-x.js:1:20', view: 'paper-browse', paperId: 'paper-2026-i', url: 'https://x/?code=1', stack: 's' },
    { event: 'error', name: '<b>', message: 7, at: 'https://evil.example/x.js:1:1', view: 'share K7M2QX', paperId: 'K7M2QX' },
    { event: 'chunk', file: 'DeckPage-Ab1.js', view: 'deck' }, { event: 'chunk', file: '../../etc/passwd', view: 'deck' },
    { event: 'network', path: '/api/public/listening-dictations/K7M2QX', view: 'listening-dictation' },
    { event: 'slow', kind: 'api', ms: 9000, path: '/api/x/1', view: 'home' }, { event: 'slow', kind: 'lcp', ms: 4500, path: '/api/x/1', view: 'home' },
    { event: 'slow', kind: 'api', ms: -1 }, { event: 'slow', kind: 'fps', ms: 5 }, { event: 'typed', text: PASSAGE }, null, 'x',
    { event: 'audio', kind: 'failed', view: 'listening-dictation', src: '/rec/K7M2QX.mp3' }, { event: 'audio', kind: 'buffering', ms: 7000, view: 'listening-today' },
    { event: 'audio', kind: 'buffering' }, { event: 'audio', kind: 'K7M2QX', ms: 9 },
  ]), [
    { event: 'error', view: 'paper-browse', paperId: 'paper-2026-i', name: 'TypeError', message: 'boom is not defined', at: 'assets/App-x.js:1:20' },
    { event: 'error', view: 'other', name: 'Error' },
    { event: 'chunk', view: 'deck', file: 'DeckPage-Ab1.js' }, { event: 'chunk', view: 'deck', file: 'unknown' },
    { event: 'network', view: 'listening-dictation', path: '/api/x/:p' },
    { event: 'slow', view: 'home', kind: 'api', ms: 9000, path: '/api/x/:p' }, { event: 'slow', view: 'home', kind: 'lcp', ms: 4500 },
    { event: 'audio', view: 'listening-dictation', kind: 'failed' }, { event: 'audio', view: 'listening-today', kind: 'buffering', ms: 7000 },
  ].map(entry => ({ visit: VISIT, device: 'phone', ...entry })))
  for (const body of [null, [], {}, { visit: 'li-na', events: [{}] }, { visit: VISIT, events: [] }, { visit: VISIT, events: Array(21).fill({}) }]) {
    assert.throws(() => parseClientLogBatch(body), error => error.status === 400)
  }
})

test('every page the app can show has a name in the log', () => {
  const app = readFileSync(path.join(root, 'app/src/App.tsx'), 'utf8')
  const shown = app.slice(app.indexOf('function displayedAppView'), app.indexOf('function isMissingPage'))
  const main = readFileSync(path.join(root, 'app/src/main.tsx'), 'utf8')
  const views = [...shown.matchAll(/case '([\w-]+)'/g), ...main.matchAll(/params\.get\('view'\) === '([\w-]+)'/g)].map(match => match[1])
  assert.ok(views.length > 20)
  assert.deepEqual(views.filter(view => !CLIENT_LOG_VIEWS.has(view)), [])
})

test('the word is masked and cut; a selected passage leaves no text; the paper is kept only when the lookup failed', () => {
  const base = { from: 'paper', paperId: 'paper-2026-i' }
  assert.deepEqual(lookupEntry({ ...base, word: ' reckon ', result: 'found' }), { from: 'paper', word: 'reckon', result: 'found' })
  assert.deepEqual(lookupEntry({ ...base, word: 'Zorbified', result: 'not-found' }), { from: 'paper', word: 'Zorbified', result: 'not-found', paperId: 'paper-2026-i' })
  assert.deepEqual(lookupEntry({ from: 'x', word: PASSAGE, result: 'error', code: 'SELECTION_SOURCE_MISMATCH', paperId: 'li-na' }), { from: 'other', long: true, result: 'error', code: 'SELECTION_SOURCE_MISMATCH' })
  assert.equal(lookupEntry({ ...base, word: '13812345678', result: 'not-found' }).word, '[数字]')
  assert.equal(lookupEntry({ ...base, word: 'a'.repeat(300), result: 'not-found' }).word.length, 64)
  assert.equal(lookupEntry({ ...base, word: ' ', result: 'found' }), null)
})

const jsonRequest = (method, body, headers = {}) => ({ method, body, headers: { 'content-type': 'application/json', ...headers }, socket: { remoteAddress: '127.0.0.1' } })
async function call(routes, request, pathname, context) {
  let status
  const response = { writeHead: code => { status = code }, end() {}, setHeader() {} }
  await runRoutes(routes, { request, response, url: new URL(`http://x${pathname}`),
    context: { readJsonBody: async req => req.body, sendJson: (_response, code, body) => { status = code; context.sent = body }, ...context } })
  return status
}

test('anyone can report, limited per address and per site; the log holds no account, address or share code', () => withDir(async dir => {
  const log = createImprovementLog({ dir, now })
  const listRoutes = () => [defineRoute('GET', /^\/api\/public\/listening-dictations\/([^/]+)$/, () => {})]
  const routes = createClientLogRoutes({ listRoutes, perSource: 2, perSite: 3, now: () => 0 })
  const events = [
    { event: 'network', path: '/api/public/listening-dictations/K7M2QX', view: 'listening-dictation' },
    { event: 'network', path: '/api/secret/K7M2QX', view: 'listening-dictation' },
    { event: 'error', name: 'Error', message: `open /vocabulary/listen/K7M2QX for "${PASSAGE}"`, view: 'home' },
  ]
  const post = (ip, session = null, body = { visit: VISIT, device: 'phone', events }, headers) => call(routes,
    jsonRequest('POST', body, { 'x-forwarded-for': ip, ...headers }), '/api/client-log', { session, authMode: 'enforced', improvementLog: log })
  assert.equal(await post('203.0.113.7'), 202)
  assert.equal(await post('203.0.113.7', teacher), 202)
  assert.equal(await post('203.0.113.7'), 429, 'per address')
  assert.equal(await post('203.0.113.8', null, undefined, { 'content-type': 'text/plain' }), 415, 'no cross-site simple request')
  assert.equal(await post('203.0.113.9', null, { events }), 400)
  assert.equal(await post('203.0.113.10'), 429, 'whole site')
  // 写日志按先后排队：等这一条写完，前面的也写完了。
  await log.clientEvents({ session: null, authMode: 'enforced' }, [{ event: 'last' }])
  const text = readAll(dir)
  for (const secret of ['203.0.113', 'user-42', 'li-na', 'K7M2QX', 'river']) assert.ok(!text.includes(secret), secret)
  const written = lines(dir, 'client-events').slice(0, -1)
  assert.deepEqual(written.map(entry => entry.accountType), ['guest', 'guest', 'guest', 'teacher', 'teacher', 'teacher'])
  assert.deepEqual(written.slice(0, 2).map(entry => entry.path), ['/api/public/listening-dictations/:p', 'other'])
  assert.equal(statSync(path.join(dir, 'client-events-2026-12-24.jsonl')).mode & 0o777, 0o600)
}))

test('one address cannot use up the day; a wrong content type costs nobody', () => withDir(async dir => {
  const log = createImprovementLog({ dir, now })
  const routes = createClientLogRoutes({ listRoutes: () => [], perSource: 3, sourceDailyBytes: 300, now: () => 0 })
  const post = (ip, type = 'application/json') => call(routes, jsonRequest('POST', { visit: VISIT, events: [{ event: 'chunk', view: 'home' }] },
    { 'x-forwarded-for': ip, 'content-type': type }), '/api/client-log', { session: null, authMode: 'enforced', improvementLog: log })
  for (let index = 0; index < 5; index += 1) assert.equal(await post('203.0.113.7', 'text/plain'), 415)
  assert.equal(await post('203.0.113.7'), 202)
  assert.equal(await post('203.0.113.7'), 429, 'over its daily bytes')
  assert.equal(await post('203.0.113.8'), 202)
  await log.clientEvents({ session: null }, [{ event: 'last' }])
}))

test('lookups: found, several, missing and failed are kept; the first 503 is not, because the page asks again', () => withDir(async dir => {
  const log = createImprovementLog({ dir, now })
  const busy = Object.assign(new Error('busy'), { status: 503, code: 'DICTIONARY_UNAVAILABLE' })
  let answer
  const reply = () => { if (answer instanceof Error) throw answer; return answer }
  const context = { session: teacher, authMode: 'enforced', improvementLog: log, resolveDataUserId: () => 'user-42',
    paperDictionary: { config: {}, search: reply, entry: async () => reply() } }
  const routes = createPaperDictionaryRoutes()
  const ask = (value, pathname, headers) => { answer = value; return call(routes, jsonRequest('GET', null, headers), pathname, context) }
  await ask({ entryId: 'w:reckon' }, '/api/paper-dictionary/search?w=reckon')
  await ask({ entryId: 'w:lie', alternatives: [{}] }, '/api/paper-dictionary/search?w=lie')
  assert.equal(await ask(null, '/api/paper-dictionary/search?w=zorbified'), 404)
  assert.equal(await ask(busy, '/api/paper-dictionary/search?w=busy'), 503)
  await ask(busy, '/api/paper-dictionary/search?w=busy', { 'x-eqb-retry': '1' })
  await ask(null, '/api/paper-dictionary/entry?w=followup')
  await log.lookup(context, { word: 'last', result: 'found' })
  assert.deepEqual(lines(dir, 'lookups').slice(0, -1).map(({ word, result, code }) => [word, result, code]),
    [['reckon', 'found', undefined], ['lie', 'ambiguous', undefined], ['zorbified', 'not-found', undefined], ['busy', 'error', 'DICTIONARY_UNAVAILABLE']])
  assert.ok(!/user-42|li-na/.test(readAll(dir)))
  assert.ok(lines(dir, 'lookups').every(entry => entry.time === '2026-12-24T10:00:00.000Z'), 'the hour only')
}))

test('draft removals keep the hour only', () => withDir(async dir => {
  const log = createImprovementLog({ dir, now })
  await log.draftItem({ session: teacher, authMode: 'enforced' }, 'removed', 'group:a:reading-a')
  assert.deepEqual(lines(dir, 'draft-items'), [{ time: '2026-12-24T10:00:00.000Z', accountType: 'teacher', event: 'removed', groupId: 'group:a:reading-a' }])
  assert.equal(await log.draftItem({ session: teacher }, 'removed', undefined), false)
}))

test('an exported draft keeps which passages went out, once per change, never its id, title or label', () => withDir(async dir => {
  const log = createImprovementLog({ dir, now })
  const context = { session: teacher, authMode: 'enforced' }
  const draft = groups => ({ id: 'draft-9', title: '高二周测', studentLabel: '李娜', blocks: [{ id: 'b1', text: PASSAGE }], items: groups.map(groupId => ({ groupId })) })
  assert.equal(await log.draftPrinted(context, draft(['group:c', 'group:a', 'group:b'])), true)
  assert.equal(await log.draftPrinted(context, draft(['group:c', 'group:a', 'group:b'])), false, 'unchanged')
  assert.equal(await log.draftPrinted(context, draft(['group:c', 'group:a'])), true)
  assert.equal(await log.draftPrinted(context, { id: 'draft-empty', items: [], blocks: [] }), false)
  const line = groupIds => ({ time: '2026-12-24T10:00:00.000Z', accountType: 'teacher', event: 'printed', groupIds, blocks: 1 })
  assert.deepEqual(lines(dir, 'draft-items'), [line(['group:c', 'group:a', 'group:b']), line(['group:c', 'group:a'])])
  const { printed, removed } = analyzeImprovementLog(readImprovementLog(dir))
  assert.deepEqual([printed.map(row => row.times), removed], [[2, 2, 1], []])
}))

test('switched off, unwritable or full: nothing throws and nothing more is written', () => withDir(async dir => {
  const off = createImprovementLog({ dir: path.join(dir, 'off'), enabled: false })
  assert.equal(await off.draftItem({ session: teacher }, 'removed', 'group:a'), false)
  const context = { session: null, authMode: 'enforced', improvementLog: off }
  const body = { visit: VISIT, events: [{ event: 'chunk' }] }
  assert.equal(await call(createClientLogRoutes({ listRoutes: () => [] }), jsonRequest('POST', body), '/api/client-log', context), 202)
  assert.equal(context.sent.enabled, false)

  const blocker = path.join(dir, 'file')
  writeFileSync(blocker, '')
  const warnings = []
  const warn = message => warnings.push(message)
  const broken = createImprovementLog({ dir: path.join(blocker, 'logs'), warn, now })
  for (let index = 0; index < 5; index += 1) assert.equal(await broken.draftItem({ session: teacher }, 'removed', 'group:a'), false)
  assert.equal(warnings.length, 1)

  let time = '2026-12-24T10:00:00Z'
  const small = createImprovementLog({ dir: path.join(dir, 'small'), maxDailyBytes: 250, now: () => new Date(time), warn })
  const results = []
  for (let index = 0; index < 5; index += 1) results.push(await small.draftItem({ session: teacher }, 'removed', 'group:a'))
  assert.deepEqual(results, [true, true, false, false, false])
  assert.equal(warnings.length, 2, 'one warning a day')
  time = '2026-12-25T10:00:00Z'
  assert.equal(await small.draftItem({ session: teacher }, 'removed', 'group:a'), true)
  assert.deepEqual(readdirSync(dir).sort(), ['file', 'small'])
}))

test('a visitor without a login is a guest', () => {
  assert.equal(improvementAccountType({ session: null, authMode: 'enforced' }), 'guest')
  assert.equal(improvementAccountType({ session: null, authMode: 'open' }), 'agent')
  assert.equal(improvementAccountType({ session: teacher, authMode: 'enforced' }), 'teacher')
})

test('the export sums up without agents; an undone removal cancels out; piped and direct runs agree', () => withDir(async dir => {
  const write = (prefix, entries) => writeFileSync(path.join(dir, `${prefix}-2026-12-24.jsonl`),
    entries.map(entry => `${JSON.stringify({ time: '2026-12-24T10:00:00Z', accountType: 'teacher', ...entry })}\n`).join(''))
  write('lookups', [{ from: 'paper', word: 'Zorb', result: 'not-found', paperId: 'paper-a' }, { from: 'other', word: 'zorb', result: 'not-found' },
    { word: 'found', result: 'found' }, { word: 'robot', result: 'not-found', accountType: 'agent' }, { word: 'x', result: 'error', code: 'DICTIONARY_FAILED' }])
  write('draft-items', [{ event: 'removed', groupId: 'g1' }, { event: 'restored', groupId: 'g1' }, { event: 'removed', groupId: 'g2' }])
  const problem = { event: 'slow', kind: 'api', path: '/api/x/:p', view: 'home', device: 'phone' }
  write('client-events', [{ ...problem, visit: 'a', ms: 9000 }, { ...problem, visit: 'b', ms: 12000 }, { event: 'chunk', file: 'x.js', view: 'deck', device: 'desktop', visit: 'a' }])
  const result = analyzeImprovementLog(readImprovementLog(dir))
  assert.deepEqual(result.notFound, [{ word: 'Zorb', times: 2, papers: ['paper-a'] }])
  assert.deepEqual(result.lookupErrors, [{ code: 'DICTIONARY_FAILED', times: 1, words: ['x'] }])
  assert.deepEqual(result.removed, [{ groupId: 'g2', removed: 1, restored: 0, net: 1 }])
  assert.deepEqual([result.problems[0].what, result.problems[0].visits, result.problems[0].maxMs], ['slow api /api/x/:p', 2, 12000])
  assert.equal(analyzeImprovementLog(readImprovementLog(dir), { since: '2026-12-25' }).summary.lookups.total, 0)
  const script = path.join(root, 'scripts/improvement-log/export.mjs')
  const file = spawnSync(process.execPath, [script, '--dir', dir, '--json'], { encoding: 'utf8' })
  const piped = spawnSync(process.execPath, ['--input-type=module', '-', '--dir', dir, '--json'], { encoding: 'utf8', input: readFileSync(script) })
  assert.equal(file.status, 0, file.stderr)
  assert.equal(piped.stdout, file.stdout, piped.stderr)
}))
