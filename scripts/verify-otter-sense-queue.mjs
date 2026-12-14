#!/usr/bin/env node
// 獭獭词典判义队列（第 4 期）。防住的错误：
// - 待判清单漏了歧义组、把歧义组拆成几处，或原句取错；
// - 预算算错：模拟卷每词每卷超过 2 处、真题和短语被限额；真题走了单义项捷径；
// - 写回把义项写到不是这一处候选的词条上，或写到不属于该词条的义项上；blockHash 不符仍写入；
// - 歧义组定案后其它候选没删、计数没跟着变；
// - 导题账号以外的成员能调队列接口；
// - 同形词表（shared-forms.json）漏了词条数据里新出现的同形词，或两张表互相打架。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { listQueuePapers, pendingForPaper, readSensePriority, singleSenseOf, writeSenseRows } from '../server/paper-dictionary/senseQueue.mjs'
import { createSenseQueueRoutes } from '../server/paper-dictionary/senseQueueRoutes.mjs'
import { findHomographs, readSharedForms, sharedFormProblems } from '../server/paper-dictionary/sharedForms.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-otter-sense-queue-')))
const word = (headword, forms = [], senses = 1) => [`w:${headword}`, { entryId: `w:${headword}`, kind: 'word', headword,
  variants: [], forms: forms.map(form => ({ form, tags: [] })), lists: ['3000'], pattern: null, version: 1 }]
const matchEntries = new Map([
  word('address', ['addresses', 'addressed']), word('leave', ['leaves', 'left']), word('leaf', ['leaves']),
  word('left'), word('sky'), word('problem'),
])
matchEntries.sharedForms = { left: ['w:left', 'w:leave'] }
const senseEntry = (id, count, kind = 'word') => [id, { entryId: id, kind, headword: id.slice(2),
  senses: Array.from({ length: count }, (_, i) => ({ senseId: `${id}#s${i + 1}`, pos: 'v.', glossZh: `义${i + 1}`, folded: false })) }]
const senseEntries = new Map([senseEntry('w:address', 3), senseEntry('w:leave', 2), senseEntry('w:leaf', 1),
  senseEntry('w:left', 2), senseEntry('w:sky', 1), senseEntry('w:problem', 1)])
const text = 'We must address the leaves. Address it now. They address it again and address it more. The sky left.'
const paperFor = (paperId, tier) => ({
  paperId, title: `${paperId} 英语`, versionName: 'v1', publicationDigest: `sha256:${paperId}`, visibility: 'staff', tier,
  year: 2026, groups: [{ groupId: `group:${paperId}:reading-a`, groupType: 'reading',
    passage: { paragraphs: [{ paragraphId: `block:${paperId}:reading-a:1`, text }] }, questions: [] }],
})

try {
  const match = createIndexMatcher(matchEntries)
  const index = openOtterIndex({ filePath: path.join(directory, 'otter.sqlite'), now: () => Date.UTC(2026, 11, 10) })
  index.syncEntries(matchEntries)
  indexPaper(index, paperFor('paper-mock-queue', 'mock'), { match, matcherVersion: 'test-1' })
  indexPaper(index, paperFor('paper-gaokao-2026-queue', 'gaokao'), { match, matcherVersion: 'test-1' })
  index.setMeta('index_enabled', '1')

  // ---- pending list ----
  const mock = pendingForPaper(index, senseEntries, 'paper-mock-queue')
  const addresses = mock.items.filter(item => item.candidates.includes('w:address'))
  assert.equal(addresses.length, 4, 'every pending address is listed')
  assert.equal(addresses.filter(item => item.inBudget).length, 2, 'mock: at most 2 per entry per paper go to the Agent')
  const budgetSentences = new Set(addresses.filter(item => item.inBudget).map(item => item.sentence))
  assert.equal(budgetSentences.size, 2, 'mock budget prefers different sentences')
  const leaves = mock.items.find(item => item.surface === 'leaves')
  assert.deepEqual(leaves.candidates.sort(), ['w:leaf', 'w:leave'], 'an ambiguous group is one item with all candidates')
  assert(leaves.ambiguous && leaves.inBudget, 'ambiguous groups are always in budget')
  assert.equal(leaves.sentenceText, 'We must address the leaves.')
  assert.equal(mock.items.find(item => item.surface === 'sky').singleSense, 'w:sky#s1', 'mock single-sense shortcut')
  assert.equal(mock.entries['w:address'].senses.length, 3)
  const gaokao = pendingForPaper(index, senseEntries, 'paper-gaokao-2026-queue')
  assert(gaokao.items.every(item => item.inBudget), 'gaokao: everything goes to the Agent')
  assert(gaokao.items.every(item => item.singleSense === null), 'gaokao never takes the single-sense shortcut')
  assert.equal(singleSenseOf(senseEntries.get('w:sky'), 'gaokao'), null)
  const withFolded = { entryId: 'w:sky', senses: [{ senseId: 'w:sky#s1', folded: false }, { senseId: 'w:sky#s2', folded: true }] }
  assert.equal(singleSenseOf(withFolded, 'mock'), null, 'a folded sense still counts: one open sense plus folded ones is not single-sense')
  assert.equal(singleSenseOf({ entryId: 'w:sky', senses: [{ senseId: 'w:sky#s1', folded: true }] }, 'mock'), 'w:sky#s1')
  const withPriority = pendingForPaper(index, senseEntries, 'paper-mock-queue', { priority: new Set(['w:address']) })
  assert(withPriority.items.filter(item => item.candidates.includes('w:address')).every(item => item.inBudget),
    'priority entries are not capped')
  assert.equal(pendingForPaper(index, senseEntries, 'paper-missing'), null)
  const before = listQueuePapers(index).find(paper => paper.paperId === 'paper-mock-queue').pending
  // A file from before the per-paper counts: the list counts unfilled papers itself, the writer fills them once.
  const kept = JSON.stringify(listQueuePapers(index))
  index.db.exec('UPDATE paper_index SET occurrence_count = NULL, pending_count = NULL')
  const unfilled = listQueuePapers(index)
  assert(unfilled.length >= 2 && unfilled.every(paper => paper.pending === null && paper.total === null),
    'unfilled papers answer null (still counting) and are never counted on the main thread')
  let filled
  for (const steps = index.fillPaperCountsSteps(); !(filled = steps.next()).done;) { /* one paper per step */ }
  assert(filled.value.filled >= 2, 'the writer fills every indexed paper')
  assert.equal(index.db.prepare('SELECT COUNT(*) AS n FROM paper_index WHERE occurrence_count IS NULL AND status = ?').get('indexed').n, 0)
  assert.equal(JSON.stringify(listQueuePapers(index)), kept, 'filled counts give the same list')
  // Code from before the counts (a rollback) bumps only generation: the next fill redoes every paper.
  index.db.prepare("UPDATE meta SET value = '-1' WHERE key = 'paper_counts_generation'").run()
  index.db.exec('UPDATE paper_index SET pending_count = 999')
  for (const steps = index.fillPaperCountsSteps(); !(filled = steps.next()).done;) { /* one paper per step */ }
  assert.equal(JSON.stringify(listQueuePapers(index)), kept, 'a generation mismatch refills stale counts')
  console.log('ok sense queue: pending items, ambiguous groups, budget, single-sense shortcut')

  // ---- write back ----
  const anchor = item => ({ paperId: item.paperId, blockKey: item.blockKey, sentence: item.sentence, start: item.start,
    end: item.end, blockHash: item.blockHash })
  await assert.rejects(() => writeSenseRows(index, senseEntries, { source: 'legacy', ruleVersion: 'x', rows: [{}] }), /source/)
  await assert.rejects(() => writeSenseRows(index, senseEntries, { source: 'agent', ruleVersion: 'Bad Version', rows: [{}] }), /ruleVersion/)
  const result = await writeSenseRows(index, senseEntries, { source: 'agent', ruleVersion: 'agent-v1', rows: [
    { ...anchor(leaves), entryId: 'w:leave', senseId: 'w:leave#s2' },
    { ...anchor(addresses[0]), entryId: 'w:address', senseId: 'w:leave#s1' },
    { ...anchor(addresses[0]), entryId: 'w:sky', senseId: 'w:sky#s1' },
    { ...anchor(addresses[1]), entryId: 'w:address', senseId: 'w:address#s3', blockHash: 'stalehash0' },
    { ...anchor(addresses[1]), entryId: 'w:address', senseId: 'w:address#s3', blockHash: '' },
    { ...anchor(addresses[2]), entryId: 'w:address', senseId: 'w:address#s2' },
  ] })
  assert.equal(result.accepted, 2)
  assert.deepEqual(result.rejected.map(item => item.reason).sort(), ['blockHashMismatch', 'incomplete', 'notACandidate', 'unknownSense'])
  const after = pendingForPaper(index, senseEntries, 'paper-mock-queue')
  assert(!after.items.some(item => item.surface === 'leaves'), 'a settled ambiguous group leaves the queue')
  const settled = index.listPaperOccurrences('paper-mock-queue', { viewer: { staff: true } }).rows.filter(row => row.surface === 'leaves')
  assert.deepEqual(settled.map(row => [row.entryId, row.senseId, row.senseSource, row.ambiguous]),
    [['w:leave', 'w:leave#s2', 'agent', false]], 'the other candidate is dropped')
  assert.equal(listQueuePapers(index).find(paper => paper.paperId === 'paper-mock-queue').pending, before - 3,
    'pending falls by the settled group (2 rows) and one address')
  const single = await writeSenseRows(index, senseEntries, { source: 'single-sense', ruleVersion: 'single-sense-v1',
    rows: [{ ...anchor(after.items.find(item => item.surface === 'sky')), entryId: 'w:sky', senseId: 'w:sky#s1' }] })
  assert.equal(single.accepted, 1)
  console.log('ok sense queue: write back checks sense, candidate and block hash; ambiguous groups settle')

  // ---- routes: only Owner (human) and import accounts ----
  const routes = createSenseQueueRoutes({ rootDir: root })
  const call = async (method, url, session, body) => {
    const route = routes.find(item => item.method === method && item.pattern.test(new URL(url, 'http://x').pathname))
    const sent = {}
    const response = { setHeader() {} }
    const context = { authMode: 'enforced', session, otterIndex: index,
      sendJson: (_response, status, payload) => Object.assign(sent, { status, payload }),
      readJsonBody: async () => body }
    await route.handle({ request: {}, response, context, url: new URL(url, 'http://x'),
      match: new URL(url, 'http://x').pathname.match(route.pattern) })
    return sent
  }
  assert.equal((await call('GET', '/api/paper-dictionary/sense-queue', { role: 'member', accountKind: 'human' })).status, 403)
  assert.equal((await call('GET', '/api/paper-dictionary/sense-queue', { role: 'owner', accountKind: 'agent' })).status, 403,
    'an owner-role agent account (agent-cloud) is not an import account')
  assert.equal((await call('GET', '/api/paper-dictionary/sense-queue', { role: 'member', accountKind: 'import_agent' })).status, 200)
  assert.equal((await call('GET', '/api/paper-dictionary/sense-queue/bad%20id', { role: 'owner', accountKind: 'human' })).status, 400)
  assert.equal((await call('GET', '/api/paper-dictionary/sense-queue/paper-%E0', { role: 'owner', accountKind: 'human' })).status, 400)
  const notReady = await (async () => {
    const sent = {}
    const route = routes[0]
    await route.handle({ request: {}, response: { setHeader() {} }, url: new URL('http://x/api/paper-dictionary/sense-queue'),
      context: { authMode: 'enforced', session: { role: 'owner', accountKind: 'human' }, otterIndex: { ready: false },
        sendJson: (_r, status) => Object.assign(sent, { status }) } })
    return sent.status
  })()
  assert.equal(notReady, 503)
  console.log('ok sense queue routes: Owner and import accounts only, 503 before the index is enabled')

  // BUB-491: the paper route takes its entries from the dictionary the server loaded; while that is loading or
  // failed it answers 503 + retry-after; only with the dictionary switched off does it read the entries itself.
  const paperCall = async paperDictionary => {
    const sent = {}
    const headers = {}
    const url = new URL('http://x/api/paper-dictionary/sense-queue/paper-mock-queue')
    const route = createSenseQueueRoutes({ rootDir: root }).find(item => item.method === 'GET' && item.pattern.test(url.pathname)
      && url.pathname.match(item.pattern)[1])
    await route.handle({ request: {}, url, match: url.pathname.match(route.pattern),
      response: { setHeader: (name, value) => { headers[name] = value } },
      context: { authMode: 'enforced', session: { role: 'owner', accountKind: 'human' }, otterIndex: index, paperDictionary,
        sendJson: (_r, status, payload) => Object.assign(sent, { status, payload }) } })
    return { ...sent, headers }
  }
  const fromDictionary = await paperCall({ otter: { senseEntries }, otterStatus: () => 'ready' })
  assert.equal(fromDictionary.status, 200)
  assert.deepEqual(fromDictionary.payload, pendingForPaper(index, senseEntries, 'paper-mock-queue',
    { priority: readSensePriority(root) }), 'the route uses the loaded dictionary\'s sense entries')
  for (const status of ['loading', 'failed']) {
    const busy = await paperCall({ otter: null, otterStatus: () => status })
    assert.equal(busy.status, 503, `${status}: 503`)
    assert.equal(busy.headers['retry-after'], '1', `${status}: retry-after`)
  }
  const disabled = await paperCall({ otter: null, otterStatus: () => 'disabled' })
  assert.equal(disabled.status, 200, 'dictionary switched off: the route reads the entries itself')
  console.log('ok sense queue routes: entries from the loaded dictionary, 503 + retry-after while it loads or failed')

  // ---- shared homograph forms stay complete against the real entry data ----
  const real = readMatchEntries(root)
  const shared = readSharedForms(root)
  assert.deepEqual(sharedFormProblems(real, shared), [], 'every homograph is in shared-forms.json forms or exclusive')
  const extra = new Map(real)
  extra.set('w:zz-test', { entryId: 'w:zz-test', kind: 'word', headword: 'zz-test', variants: [], lists: ['3000'], forms: [] })
  extra.set('w:zz-base', { entryId: 'w:zz-base', kind: 'word', headword: 'zz-base', variants: [], lists: ['3000'],
    forms: [{ form: 'zz-test', tags: [] }] })
  assert(sharedFormProblems(extra, shared).some(problem => problem.includes('zz-test')),
    'a new homograph in entry data is reported')
  assert(findHomographs(real).has('found'))
  console.log('ok shared homograph forms cover the entry data')
  index.close()
} finally {
  rmSync(directory, { recursive: true, force: true })
}

// 近邻复核 review-2：不一致的按盲裁算，两说都通算可接受，挂错词条单列；7 天滚动合计决定停用，单日 < 85% 立即停。
{
  const { reviewVerdict, rollingDecision } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const key = [0, 1, 2, 3, 4, 5].map(idx => ({ idx, senseId: 'w:x#s1', minority: idx === 3 }))
  const answers = new Map([[0, 'w:x#s1'], [1, 'w:x#s2'], [2, 'w:x#s2'], [3, 'w:x#s2'], [4, 'MATCH'], [5, 'UNSURE']])
  const rulings = new Map([[1, { verdict: 'A', neighborSide: 'A' }], [2, { verdict: 'both', neighborSide: 'B' }], [3, { verdict: 'A', neighborSide: 'B' }]])
  const { rows, ...verdict } = reviewVerdict(key, answers, rulings)
  assert.deepEqual(verdict, { rule: 'review-2', n: 4, wrong: 1, acceptable: 1, match: 1, skipped: 1, pending: 0, minorityN: 1, minorityWrong: 1 })
  assert.equal(reviewVerdict(key, answers, new Map()).pending, 3, 'disputes wait for a ruling')
  const day = (n, wrong, minorityN = 0, minorityWrong = 0) => ({ n, wrong, minorityN, minorityWrong })
  // 一天 3 处分歧（94%）不停：7 天合计仍 ≥95%。
  assert.equal(rollingDecision([day(50, 1), day(50, 1), day(50, 3)], day(50, 3)).stop, false)
  assert.equal(rollingDecision([day(50, 3), day(50, 3)], day(50, 3)).stop, true)
  assert.equal(rollingDecision([day(500, 0), day(50, 8)], day(50, 8)).collapse, true, 'a single day under 85% stops at once')
  assert.equal(rollingDecision([day(200, 2, 20, 3)], day(200, 2, 20, 3)).stop, true, 'minority senses under 90% stop')
  console.log('ok neighbor review-2: adjudicated errors, 7-day rolling stop, daily floor')
}

// Agent 题包：句号留整数锚点，加了【】的句子在 marked；锚点不完整的旧题包写回前就报错，不再整批被服务器静默拒收。
{
  const { packetItem, agentRow } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const item = { paperId: 'p', blockKey: 'b', sentence: 3, start: 4, end: 7, blockHash: 'h', surface: 'cat',
    sentenceText: 'The cat sat.', candidates: ['w:cat'] }
  const queue = { paper: { tier: 'mock' }, entries: { 'w:cat': { headword: 'cat',
    senses: [{ senseId: 'w:cat#s1', glossZh: '猫' }, { senseId: 'w:cat#s2', glossZh: '旧义', folded: true }] } } }
  const line = JSON.parse(JSON.stringify(packetItem(item, queue, 0)))
  assert.equal(line.sentence, 3, 'packet keeps the numeric sentence anchor')
  assert.equal(line.marked, 'The 【cat】 sat.')
  assert.deepEqual(line.entries[0].senses.map(sense => sense.senseId), ['w:cat#s1', 'w:cat#s2'], 'folded senses are shown after the open ones (BUB-509)')
  assert.deepEqual(agentRow(line, 'w:cat', 'w:cat#s1'), { paperId: 'p', blockKey: 'b', sentence: 3, start: 4, end: 7,
    blockHash: 'h', surface: 'cat', entryId: 'w:cat', senseId: 'w:cat#s1', sentenceText: 'The cat sat.' })
  assert.throws(() => agentRow({ ...line, sentence: 'The 【cat】 sat.' }, 'w:cat', 'w:cat#s1'), /sentence 不是整数/,
    'an old packet with a string sentence fails before write-back')
  console.log('ok agent packet keeps integer anchors; marked text in its own field')
}

// 写回硬检查：提交了却 0 接受、或拒收 > 5% 就失败，带上服务端 reason 计数。
{
  const { writeBackProblem } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const rejected = n => Array.from({ length: n }, () => ({ reason: 'incomplete' }))
  assert.equal(writeBackProblem('agent', 0, 0, []), null, 'nothing sent is fine')
  assert.equal(writeBackProblem('agent', 100, 100, []), null)
  assert.equal(writeBackProblem('agent', 100, 95, rejected(5)), null, '5% exactly still passes')
  assert.match(writeBackProblem('agent', 434, 0, rejected(434)), /agent 提交 434 处、接受 0 处（incomplete 434）/)
  assert.match(writeBackProblem('neighbor', 100, 94, [...rejected(5), { reason: 'unknownSense' }]), /超过 5%（incomplete 5，unknownSense 1）/)
  assert.match(writeBackProblem('agent', 10, 0, []), /接受 0 处（无拒收原因）/, 'zero accepted fails even without reasons')
  assert.match(writeBackProblem('agent', 10, Number.NaN, []), /服务端没回接受数/, 'a reply without accepted fails')
  console.log('ok write-back health: zero accepted or >5% rejected fails with reasons')
}

// 判义先后：真题先，模拟卷已公开的、最近建索引的在前；自动额度 = 上限 − Agent 用量，7 天滚动不达标封顶 3000。
{
  const { queueOrder, autoBudget } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const paper = (paperId, tier, visibility, indexedAt, pending) => ({ paperId, tier, visibility, indexedAt, pending })
  const order = queueOrder([
    paper('mock-old-public', 'mock', 'public', '2026-12-01', 9000), paper('mock-staff', 'mock', 'staff', '2026-12-12', 9000),
    paper('gk-small', 'gaokao', 'public', '2026-12-01', 10), paper('mock-new-public', 'mock', 'public', '2026-12-10', 10),
    paper('gk-done', 'gaokao', 'public', '2026-12-12', 0), paper('gk-null', 'gaokao', 'public', '2026-12-12', null),
  ]).map(row => row.paperId)
  assert.deepEqual(order, ['gk-small', 'mock-new-public', 'mock-old-public', 'mock-staff'],
    'gaokao first, then public mocks by recency; finished or uncounted papers drop out')
  const healthy = { decision: { stop: false, agreement: 0.975 } }
  assert.deepEqual(autoBudget(5000, 876, healthy), { maxAuto: 4124, healthy: true, room: 4124 })
  assert.equal(autoBudget(5000, 876, { decision: { stop: false, agreement: 0.94 } }).maxAuto, 3000, 'below 95% keeps the 3000 cap')
  assert.equal(autoBudget(5000, 876, { decision: { stop: true, agreement: 0.96 } }).maxAuto, 3000, 'a stopped neighbor keeps the cap')
  assert.equal(autoBudget(5000, 876, null).maxAuto, 3000, 'no review record keeps the cap')
  assert.equal(autoBudget(5000, 4500, healthy).maxAuto, 500, 'never past the total cap')
  const { sentToday, ptDay } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const lines = [{ day: '2026-12-13', source: 'agent', rows: 876 }, { day: '2026-12-13', source: 'neighbor', rows: 2121 },
    { day: '2026-12-12', source: 'neighbor', rows: 5000 }]
  assert.deepEqual(sentToday(lines, '2026-12-13'), { total: 2997, agent: 876, neighbor: 2121 }, 'only the PT day counts')
  assert.equal(ptDay(new Date('2026-12-13T07:59:00Z')), '2026-12-12', 'PT day, not UTC')
  const { queueReadsLeft } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const reads = n => Array.from({ length: n }, (_, i) => ({ day: '2026-12-13', paperId: `p${i}` }))
  assert.equal(queueReadsLeft([...reads(5), { day: '2026-12-12', paperId: 'x' }], '2026-12-13'), 7)
  assert.equal(queueReadsLeft(reads(14), '2026-12-13'), 0, 'daily and phrases share 12 queue reads a day')
  const { recentlySwept } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const now = Date.parse('2026-12-20T11:00:00Z')
  assert.deepEqual([...recentlySwept([{ at: '2026-12-13T12:00:00Z', paperId: 'a' }, { at: '2026-12-13T10:00:00Z', paperId: 'b' }], now)], ['a'],
    'a swept paper is skipped for 7 days')
  await verifyPhraseSweep()
  const { dropFoldedSingleSense, packetItem } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const foldedQueue = { paper: { tier: 'mock' }, entries: {
    'w:i': { headword: 'I', senses: [{ senseId: 'w:i#s2', folded: true }, { senseId: 'w:i#s1', folded: false }] },
    'w:sky': { headword: 'sky', senses: [{ senseId: 'w:sky#s1', folded: false }] },
    'w:p.m.': { headword: 'p.m.', senses: [{ senseId: 'w:p.m.#s1', folded: true }] } },
  items: [{ candidates: ['w:i'], singleSense: 'w:i#s1' }, { candidates: ['w:sky'], singleSense: 'w:sky#s1' },
    { candidates: ['w:p.m.'], singleSense: 'w:p.m.#s1' }] }
  assert.deepEqual(dropFoldedSingleSense(foldedQueue).items.map(item => item.singleSense), [null, 'w:sky#s1', 'w:p.m.#s1'],
    'entries with more than one sense, one of them folded, never take the single-sense shortcut, whatever the server says')
  const shown = packetItem({ paperId: 'p', blockKey: 'b', sentence: 0, start: 0, end: 1, blockHash: 'hhhhhhhh', sentenceText: 'I', candidates: ['w:i'] }, foldedQueue, 0)
  assert.deepEqual(shown.entries[0].senses.map(sense => sense.senseId), ['w:i#s1', 'w:i#s2'], 'packets show folded senses too, open senses first')
  console.log('ok folded senses: shown in packets after the open ones; no single-sense shortcut on entries that have them')
  const { thinContext } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const at = (sentenceText, surface) => ({ sentenceText, start: [...sentenceText].indexOf(surface[0]) >= 0 ? sentenceText.indexOf(surface) : 0,
    end: sentenceText.indexOf(surface) + surface.length })
  assert.equal(thinContext(at('Excited.', 'Excited')), true)
  assert.equal(thinContext(at('In a hotel.', 'hotel')), true)
  assert.equal(thinContext(at('We stayed in a hotel.', 'hotel')), false)
  assert.equal(thinContext({}), false, 'no sentence text: leave the decision to the usual rules')
  console.log('ok thin context: bare option words skip the automatic paths')
  const { dropSkippedPhrases, skipKey } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const anchor = { paperId: 'p', blockKey: 'b', sentence: 1, blockHash: 'h' }
  const skipQueue = { entries: { 'w:you-know': { kind: 'phrase' }, 'w:know': { kind: 'word' } }, items: [
    { ...anchor, start: 3, end: 11, entryId: 'w:you-know', candidates: ['w:you-know'] },
    { ...anchor, start: 7, end: 11, entryId: 'w:know', candidates: ['w:know'] },
    { ...anchor, start: 20, end: 28, entryId: 'w:you-know', candidates: ['w:you-know'] }] }
  const kept = dropSkippedPhrases(skipQueue, new Set([skipKey({ ...anchor, start: 3, end: 11 }), skipKey({ ...anchor, start: 7, end: 11 })]))
  assert.deepEqual(kept.items.map(item => item.start), [7, 20], 'skipped phrase rows leave; word rows at a skip key and other phrase rows stay')
  console.log('ok phrase-skip: misfit phrase rows stay out of run/daily, their words go back to the usual paths')
  console.log('ok queue order gaokao first; auto budget fills the cap only while review-2 holds')
}

// markPhraseSwept：只认 phrases 题包（summary.papers），写回出问题或有 deferred 时不记已扫过；跑在子进程里，样本库指向临时目录。
async function verifyPhraseSweep() {
  const { execFileSync } = await import('node:child_process')
  const { mkdirSync, readFileSync, writeFileSync, existsSync } = await import('node:fs')
  const root = mkdtempSync(path.join(tmpdir(), 'otter-sweep-'))
  try {
    const library = path.join(root, 'library')
    mkdirSync(library)
    const item = (idx, paperId) => ({ idx, paperId, blockKey: 'b', sentence: idx, start: 0, end: 3, blockHash: 'h', entries: [{ entryId: 'w:kind-of', senses: [] }] })
    const packet = [item(0, 'p1'), item(1, 'p1'), item(2, 'p2')]
    const answers = [{ idx: 0, pick: 'NONE' }, { idx: 1, pick: 's1' }]
    const work = name => {
      const dir = path.join(root, name)
      mkdirSync(dir)
      return dir
    }
    const phraseDir = work('phrases')
    writeFileSync(path.join(phraseDir, 'summary.json'), JSON.stringify({ papers: [{ paperId: 'p1', complete: true }, { paperId: 'p2', complete: true }] }))
    const runDir = work('run')
    writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify({ paperId: 'p1' }))
    const call = (dir, opts) => execFileSync(process.execPath, ['--input-type=module', '-e',
      `const m = await import(${JSON.stringify(fileURLToPath(new URL('./paper-dictionary/sense-judge/sense-judge.mjs', import.meta.url)))});` +
      `m.markPhraseSwept(${JSON.stringify(dir)}, ${JSON.stringify(packet)}, ${JSON.stringify(answers)}, ${JSON.stringify(opts)})`],
      { env: { ...process.env, OTTER_SENSE_LIBRARY: library }, stdio: ['ignore', 'ignore', 'inherit'] })
    const lines = name => existsSync(path.join(library, name))
      ? readFileSync(path.join(library, name), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
    call(runDir, {})
    assert.equal(lines('phrase-skip.ndjson').length, 0, 'run/daily work dirs never feed the phrase skip list')
    call(phraseDir, { incomplete: true })
    assert.equal(lines('phrase-skip.ndjson').length, 1, 'NONE anchors are skipped even when the write-back had a problem')
    assert.equal(lines('phrase-swept.ndjson').length, 0, 'a problem or deferred rows keep papers unswept')
    call(phraseDir, {})
    assert.deepEqual(lines('phrase-swept.ndjson').map(line => line.paperId), ['p1'], 'only papers whose phrase rows all have answers are swept')
    console.log('ok phrase sweep marks only fully answered phrase packets')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
