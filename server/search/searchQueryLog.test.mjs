// 找题搜索记录（BUB-631）：页面怎么报（searchTrail）、服务器存什么（searchQueryLog）、怎么导出（export.mjs）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSearchTrail } from '../../app/src/concierge/searchTrail.ts'
import { analyzeSearchLog, pacificDay, readSearchLog } from '../../scripts/search-log/export.mjs'
import { createGroupSearchRateLimiter } from './groupSearchIndex.mjs'
import { createSearchQueryLog, createSearchQueryLogRoutes, maskPersonalText, parseSearchLogEntry, searchLogAccountType } from './searchQueryLog.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const PASTED = 'The old man sat by the river and watched the boats go past.'
const searchBody = (extra = {}) => ({ event: 'search', searchId: id(1), visit: id(9), query: '塑料污染', queryLength: 4, hits: 3, source: 'server',
  relaxed: [], topGroupIds: ['group:a:reading-a'], ...extra })
const withDir = async run => {
  const dir = mkdtempSync(path.join(tmpdir(), 'search-log-'))
  try { return await run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('emails, phone numbers and runs of 7 or more digits are masked; years and paper numbers are kept', () => {
  assert.equal(maskPersonalText('请发到li.na@example.com谢谢'), '请发到[邮箱]谢谢')
  assert.equal(maskPersonalText('李老师 13812345678 环保'), '李老师 [数字] 环保')
  assert.equal(maskPersonalText('138 1234 5678 和 138-1234-5678'), '[数字] 和 [数字]')
  assert.equal(maskPersonalText('１３８１２３４５６７８'), '[数字]')
  for (const phone of ['138.1234.5678', '138－1234－5678', '138–1234–5678', '138  1234  5678', '138 123 45678', '86138 1234 5678', '+86 138-1234-5678', '138～1234～5678', '138|1234|5678', '1 3 8 1 2 3 4 5 6 7 8', '138\u200b1234\u200b5678']) {
    assert.ok(!/\p{Nd}/u.test(maskPersonalText(`家长 ${phone} 环保`)), phone)
  }
  assert.equal(maskPersonalText('13-14题 2024-2025 学年 第1、2、3题'), '13-14题 2024-2025 学年 第1、2、3题')
  assert.equal(maskPersonalText('2024 2025 新高考 202403 阅读C'), '2024 2025 新高考 202403 阅读C')
})

test('a search keeps only the listed fields; the text is masked before it is cut to 200 characters', () => {
  const entry = parseSearchLogEntry(searchBody({ username: 'someone', relaxed: ['year', 'bogus', 'year'], topGroupIds: ['group:a:x', '坏 id', 7] }))
  assert.deepEqual(entry, { event: 'search', searchId: id(1), visit: id(9), query: '塑料污染', queryLength: 4, hits: 3, source: 'server',
    relaxed: ['year'], topGroupIds: ['group:a:x'] })
  const long = parseSearchLogEntry(searchBody({ query: `${'环'.repeat(195)}13812345678` }))
  assert.equal(long.query, `${'环'.repeat(195)}[数字]`.slice(0, 200))
  assert.ok(!/\d/.test(long.query))
  assert.equal(parseSearchLogEntry(searchBody({ topGroupIds: Array.from({ length: 30 }, (_, i) => `g${i}`) })).topGroupIds.length, 10)
})

test('pasted English is stored as a length only, even when the page sends the text', () => {
  for (const extra of [{ source: 'locate' }, { source: 'local' }]) {
    const entry = parseSearchLogEntry(searchBody({ query: PASTED, ...extra }))
    assert.equal(entry.pasted, true)
    assert.equal(entry.queryLength, PASTED.length)
    assert.ok(!('query' in entry))
  }
  assert.equal(parseSearchLogEntry(searchBody({ query: 'The (old man sat by the river) quietly and watched' })).pasted, true)
  assert.equal(parseSearchLogEntry(searchBody({ query: undefined, pasted: true, queryLength: 88 })).queryLength, 88)
})

test('bad entries are refused', () => {
  for (const body of [null, [], {}, searchBody({ searchId: 'user-1' }), searchBody({ visit: undefined }), searchBody({ source: 'ai' }),
    searchBody({ query: '  ' }), searchBody({ hits: -1 }), searchBody({ hits: 1.5 }), searchBody({ query: 'x'.repeat(4001) }),
    { event: 'opened', searchId: id(1), visit: id(9), rank: 1 }, { event: 'opened', searchId: id(1), visit: id(9), groupId: 'group:a', rank: 0 },
    { event: 'added', searchId: id(1), visit: id(9), paperId: 'paper-a', rank: 1 }, { event: 'typed', searchId: id(1), visit: id(9) }]) {
    assert.throws(() => parseSearchLogEntry(body), error => error.status === 400, JSON.stringify(body)?.slice(0, 80))
  }
  assert.deepEqual(parseSearchLogEntry({ event: 'opened', searchId: id(1), visit: id(9), paperId: 'paper-a', rank: 2 }),
    { event: 'opened', searchId: id(1), visit: id(9), paperId: 'paper-a', rank: 2 })
})

test('Owner and agent accounts are marked apart from members', () => {
  assert.equal(searchLogAccountType({ role: 'member', accountKind: 'human', accountType: 'teacher' }), 'teacher')
  assert.equal(searchLogAccountType({ role: 'member', accountKind: 'human', accountType: 'student' }), 'student')
  assert.equal(searchLogAccountType({ role: 'owner', accountKind: 'human', accountType: 'teacher', username: 'boss' }), 'owner')
  assert.equal(searchLogAccountType({ role: 'owner', accountKind: 'human', accountType: 'teacher', username: 'agent-cloud' }), 'agent')
  assert.equal(searchLogAccountType({ role: 'member', accountKind: 'import_agent', accountType: null }), 'agent')
  assert.equal(searchLogAccountType(null), 'agent')
})

test('the route needs a login, limits the rate, and writes no account; files older than 180 days go', () => withDir(async dir => {
  writeFileSync(path.join(dir, 'search-queries-2026-06-01.jsonl'), '{}\n')
  writeFileSync(path.join(dir, 'search-queries-2026-07-01.jsonl'), '{}\n')
  const log = createSearchQueryLog({ dir, now: () => new Date('2026-12-24T10:00:00Z') })
  let written
  const [route] = createSearchQueryLogRoutes()
  const limiter = createGroupSearchRateLimiter({ perMinute: 2 })
  const post = async (body, session) => {
    let status
    await route.handle({ request: body, response: {}, context: { session, authMode: 'enforced', searchQueryLogRateLimiter: limiter,
      searchQueryLog: { append: (...args) => { written = log.append(...args) } },
      readJsonBody: async value => value, sendJson: (_response, code) => { status = code } } })
    await written
    return status
  }
  const teacher = { userId: 'user-42', username: 'li-na', role: 'member', accountKind: 'human', accountType: 'teacher' }
  assert.equal(await post(searchBody(), null), 401)
  assert.equal(await post(searchBody(), teacher), 202)
  assert.equal(await post({ event: 'bogus' }, teacher), 400)
  assert.equal(await post(searchBody(), teacher), 429)
  assert.deepEqual(readdirSync(dir).sort(), ['search-queries-2026-07-01.jsonl', 'search-queries-2026-12-24.jsonl'])
  const file = path.join(dir, 'search-queries-2026-12-24.jsonl')
  const text = readFileSync(file, 'utf8')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.ok(!/user-42|li-na/.test(text))
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(),
    ['accountType', 'event', 'hits', 'query', 'queryLength', 'relaxed', 'searchId', 'source', 'time', 'topGroupIds', 'visit'])
}))

test('old files go without a new search', () => withDir(async dir => {
  writeFileSync(path.join(dir, 'search-queries-2026-06-01.jsonl'), '{}\n')
  await createSearchQueryLog({ dir, now: () => new Date('2026-12-24T10:00:00Z') }).startRetention()
  assert.deepEqual(readdirSync(dir), [])
}))

test('a write failure is a warning, not an error', () => withDir(async dir => {
  const blocker = path.join(dir, 'file')
  writeFileSync(blocker, '')
  const warnings = []
  const log = createSearchQueryLog({ dir: path.join(blocker, 'logs'), warn: message => warnings.push(message) })
  assert.equal(await log.append(parseSearchLogEntry(searchBody()), { accountType: 'teacher' }), false)
  assert.equal(warnings.length, 1)
}))

const hit = (groupId, canonicalPaperId) => ({ reason: '', weak: false, group: { id: groupId, canonicalPaperId, groupType: 'reading', paperName: canonicalPaperId, year: 2025, region: '浙江' } })

test('the page reports a search once, then what was opened and added from it', () => {
  const sent = []
  const trail = createSearchTrail({ send: entry => sent.push(entry) })
  trail.opened('g1')
  assert.equal(sent.length, 0, 'nothing before a search')
  trail.begin({ query: '环保', source: 'server', relaxed: ['year'], hits: [hit('g1', 'paper-a'), hit('g2', 'paper-b'), hit('g3', 'paper-a')] })
  trail.opened('g3'); trail.opened('g3'); trail.startAdd()('g3'); trail.opened('elsewhere', 'paper-z')
  trail.paperOpened('paper-b'); trail.paperOpened('paper-z')
  assert.deepEqual(sent.map(({ event, groupId, paperId, rank }) => [event, groupId ?? paperId, rank]),
    [['search', undefined, undefined], ['opened', 'g3', 3], ['added', 'g3', 3], ['opened', 'paper-b', 2]])
  assert.equal(new Set(sent.map(entry => entry.searchId)).size, 1)
  for (const entry of sent) parseSearchLogEntry(entry)
  trail.opened('g9', 'paper-b')
  assert.deepEqual([sent.at(-1).groupId, sent.at(-1).rank, sent.at(-1).sibling], ['g9', 2, true], 'another passage of a result paper')
  assert.equal(parseSearchLogEntry(sent.pop()).sibling, true)
  const lateAdd = trail.startAdd()
  trail.begin({ query: '快递', source: 'server', hits: [hit('g1', 'paper-a')] })
  lateAdd('g1')
  assert.equal(sent.pop().searchId, sent[0].searchId, 'an add confirmed after the next search stays with its own search')
  sent.pop()
  trail.clear(); trail.startAdd()('g1')
  assert.equal(sent.length, 4, 'nothing after the search box is cleared')
  trail.begin({ query: '环保 说明文', source: 'local', weak: true, hits: [] })
  assert.notEqual(sent.at(-1).searchId, sent[0].searchId)
  assert.equal(sent.at(-1).visit, sent[0].visit)
  trail.begin({ query: PASTED, source: 'locate', hits: [] })
  assert.ok(!JSON.stringify(sent.at(-1)).includes('river'), 'pasted English never leaves the page')
})

test('a failing sender never reaches the search page', t => {
  t.mock.method(console, 'warn', () => {})
  const trail = createSearchTrail({ send: () => { throw new Error('offline') } })
  trail.begin({ query: '环保', source: 'server', hits: [hit('g1', 'paper-a')] })
  trail.opened('g1')
})

test('the export sorts searches into three piles and leaves Owner and agents out', () => withDir(async dir => {
  const at = minute => new Date(Date.UTC(2026, 11, 24, 10, minute)).toISOString()
  const search = (n, minute, query, extra = {}) => ({ time: at(minute), accountType: 'teacher', event: 'search', searchId: id(n), visit: id(90),
    query, queryLength: query.length, hits: 5, source: 'server', relaxed: [], topGroupIds: [], ...extra })
  const lines = [
    search(1, 0, '外卖小哥'), search(2, 2, '快递员 职业'),
    { time: at(3), accountType: 'teacher', event: 'opened', searchId: id(2), visit: id(90), groupId: 'g7', rank: 2 },
    search(3, 4, '量子菠萝', { hits: 0, visit: id(91) }), search(4, 5, ' 量子菠萝 ', { hits: 0, visit: id(92) }),
    search(5, 6, '自动搜索', { accountType: 'agent', hits: 0 }), search(9, 6, '真人试搜', { accountType: 'owner', hits: 0 }),
    { ...search(6, 7, ''), query: undefined, pasted: true, queryLength: 300 },
    search(7, 30, '太久以前', { visit: id(93) }), search(8, 45, '别的话题', { visit: id(93) }),
    { time: at(46), accountType: 'teacher', event: 'added', searchId: id(8), visit: id(93), groupId: 'g8', rank: 1 },
  ]
  writeFileSync(path.join(dir, 'search-queries-2026-12-24.jsonl'), `${lines.map(line => JSON.stringify(line)).join('\n')}\n{"half`)
  const { entries, badLines } = readSearchLog(dir)
  assert.equal(badLines, 1)
  const result = analyzeSearchLog(entries)
  assert.deepEqual(result.noResult.map(row => [row.query.trim(), row.times]), [['量子菠萝', 2]])
  assert.deepEqual(result.notOpened.map(row => row.query).sort(), ['外卖小哥', '太久以前'].sort())
  assert.deepEqual(result.reworded, [{ from: '外卖小哥', fromHits: 5, to: '快递员 职业', chosen: [{ event: 'opened', groupId: 'g7', rank: 2 }] }])
  assert.deepEqual([result.summary.searches, result.summary.pasted, result.summary.distinctQueries, result.summary.allByAccountType],
    [7, 1, 5, { teacher: 7, agent: 1, owner: 1 }])
  assert.deepEqual(analyzeSearchLog(entries, { types: ['owner'] }).noResult.map(row => row.query), ['真人试搜'])
  assert.equal(analyzeSearchLog(entries, { since: '2026-12-25' }).summary.searches, 0)
  assert.equal(pacificDay('2026-12-24T07:59:00Z'), '2026-12-23')

  const before = readFileSync(path.join(dir, 'search-queries-2026-12-24.jsonl'), 'utf8')
  const script = path.join(root, 'scripts/search-log/export.mjs')
  const file = spawnSync(process.execPath, [script, '--dir', dir, '--json'], { encoding: 'utf8' })
  const piped = spawnSync(process.execPath, ['--input-type=module', '-', '--dir', dir, '--json'], { encoding: 'utf8', input: readFileSync(script) })
  assert.equal(file.status, 0, file.stderr)
  assert.equal(piped.stdout, file.stdout, piped.stderr)
  assert.equal(JSON.parse(file.stdout).summary.rows.reworded, 1)
  assert.equal(readFileSync(path.join(dir, 'search-queries-2026-12-24.jsonl'), 'utf8'), before)
}))
