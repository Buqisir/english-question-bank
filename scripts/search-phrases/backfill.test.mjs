// 搜法回补（BUB-382）：只读导出 → 生成输入 → 两次写法取并集、组装每卷文档和干跑报告，不碰生产。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { phraseProfileHash, validateSearchPhrasesDocument } from '../../shared/search-phrases/searchPhrases.mjs'
import { assemble, compareReadBack, upload, writeInputs } from './backfill.mjs'

const row = (paperId, slot, profileText) => ({ paperId, groupId: `group:${paperId}:${slot}`, family: 'reading', visibility: 'staff', profileText, profileHash: phraseProfileHash(profileText) })
const good = ['手机上瘾', '刷短视频', '屏幕时间', '智能手机', '青少年', '自律教育', '讲手机成瘾的说明文', '数字生活']
const other = ['手机上瘾', '沉迷网络', '亲子沟通', '睡眠不足', '家长', '时间管理', '讲手机成瘾的说明文', '戒手机']
const lines = (...rows) => rows.map((item) => JSON.stringify(item)).join('\n') + '\n'

test('inputs skip groups that already have phrases; assemble unions the two runs and reports what to rewrite', (t) => {
  const work = mkdtempSync(path.join(tmpdir(), 'phrases-backfill-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const w = path.join(work, 'w')
  const rows = [row('paper-a', 'reading-a', '青少年使用手机。话题：健康生活。体裁：说明'), row('paper-a', 'reading-b', '海洋污染'), row('paper-b', 'reading-a', '植树造林')]
  assert.deepEqual(writeInputs(rows, w, 2, new Set([`${rows[2].groupId} ${rows[2].profileHash}`])), { groups: 3, todo: 2, shards: 2 })
  assert.equal(JSON.parse(readFileSync(path.join(w, 'in-0.jsonl'), 'utf8')).text, rows[0].profileText)
  mkdirSync(path.join(w, 'run-1')); mkdirSync(path.join(w, 'run-2'))
  const bad = ['高考阅读', '2024年', '海洋污染', '海洋污染', '真题', '七选五', '读后续写', '海洋']
  writeFileSync(path.join(w, 'run-1', 'out-0.jsonl'), lines({ i: 0, q: good, en: ['phone addiction'] }, { i: 1, q: bad, en: ['ocean pollution'] }))
  writeFileSync(path.join(w, 'run-2', 'out-0.jsonl'), lines({ i: 0, q: other, en: ['screen time', 'phone addiction'] }, { i: 1, q: bad, en: [] }))
  const report = assemble(rows, w, path.join(work, 'out'), 'test-model')
  assert.equal(report.papers, 1)
  assert.equal(report.stored, 1)
  assert.equal(report.notWritten, 1)
  assert.equal(report.problems['too-few'], 1)
  assert.deepEqual(report.rewrite, [1, 1], 'too few after both runs: both rewrite it')
  assert.equal(report.dropped['other-run'], 2)
  const document = validateSearchPhrasesDocument(JSON.parse(readFileSync(path.join(work, 'out', 'paper-a.json'), 'utf8')), 'paper-a')
  const group = document.groups[rows[0].groupId]
  assert.equal(document.generator, 'test-model')
  assert.equal(group.profileHash, rows[0].profileHash)
  assert.equal(group.runs, 2)
  assert.equal(group.written, 16)
  assert.deepEqual(group.phrases, [...good, ...other.filter((phrase) => !good.includes(phrase))])
  assert.deepEqual(group.phrasesEn, ['phone addiction', 'screen time'])
  // A rewrite overrides the first draft of that run; one good run is enough to store the group.
  writeFileSync(path.join(w, 'run-1', 'rewrite-out.jsonl'), lines({ i: 1, q: ['海洋垃圾', '塑料污染', '保护海洋', '海龟', '海滩', '环保意识', '讲海洋污染的说明文', '生态危机'], en: ['plastic'] }))
  const second = assemble(rows, w, path.join(work, 'out'), 'test-model')
  assert.equal(second.stored, 2)
  assert.equal(second.oneRun, 0, 'the bad second run still counts: its kept phrase merges in')
})

test('upload goes one paper at a time, checks the read-back, waits between papers and stops on a mismatch', async (t) => {
  const out = mkdtempSync(path.join(tmpdir(), 'phrases-upload-'))
  t.after(() => rmSync(out, { recursive: true, force: true }))
  const doc = (paperId) => ({ paperId, groups: { [`group:${paperId}:reading-a`]: { profileHash: 'sha256:1', phrases: good, phrasesEn: ['x'] } } })
  for (const paperId of ['paper-a', 'paper-b', 'paper-c']) writeFileSync(path.join(out, `${paperId}.json`), JSON.stringify(doc(paperId)))
  writeFileSync(path.join(out, 'report.json'), '{}')
  const calls = []
  const waits = []
  let broken = null
  const call = async (args) => {
    calls.push(args.slice(0, 2).join(' '))
    if (args[0] === 'push-search-phrases') return { json: { ok: true }, seconds: 0.2 }
    const groups = { [`group:${args[1]}:reading-a`]: { profileHash: 'sha256:1', phrases: 8, phrasesEn: 1, status: args[1] === broken ? 'stale' : 'fresh' } }
    return { json: { groups }, seconds: 0.1 }
  }
  const options = { call, wait: async (ms) => { waits.push(ms) }, log: () => {} }
  assert.deepEqual(await upload(out, { ...options, firstOnly: true }), { uploaded: 1, skipped: 0, total: 3 })
  assert.deepEqual(calls, ['push-search-phrases paper-a', 'read-search-phrases paper-a'])
  broken = 'paper-c'
  await assert.rejects(upload(out, options), /paper-c 读回核对不符/)
  assert.deepEqual(waits, [3000, 3000], 'paper-a is skipped; every later paper waits first')
  assert.deepEqual(compareReadBack(doc('paper-a'), { groups: {} }), ['group:paper-a:reading-a 没读回来'])
  // merge=1: the read-back is the whole paper; groups not uploaded must still be fresh.
  const uploaded = doc('paper-a')
  const [[gid, g]] = Object.entries(uploaded.groups)
  const mine = { profileHash: g.profileHash, phrases: g.phrases.length, phrasesEn: g.phrasesEn.length, status: 'fresh' }
  assert.deepEqual(compareReadBack(uploaded, { groups: { [gid]: mine, 'group:paper-a:kept': { status: 'fresh' } } }), [])
  assert.deepEqual(compareReadBack(uploaded, { groups: { [gid]: mine, 'group:paper-a:old': { status: 'stale' } } }), ['group:paper-a:old（没上传的原有组）状态 stale'])
  assert.deepEqual(compareReadBack(uploaded, { groups: { [gid]: mine, 'group:paper-a:removed': { status: 'no-profile' } } }), [], 'a group the repair removed is ignored')
  assert.deepEqual(compareReadBack(uploaded, { groups: { [gid]: mine, 'group:paper-a:x': { status: 'unpublished' } } }), ['group:paper-a:x（没上传的原有组）状态 unpublished'])
  // A read-back far slower than the earlier papers (median restored from the log) stops the run too.
  const slow = mkdtempSync(path.join(tmpdir(), 'phrases-slow-'))
  t.after(() => rmSync(slow, { recursive: true, force: true }))
  for (const paperId of ['paper-a', 'paper-b']) writeFileSync(path.join(slow, `${paperId}.json`), JSON.stringify(doc(paperId)))
  writeFileSync(path.join(slow, 'upload-log.jsonl'), ['paper-0', 'paper-1', 'paper-a'].map((paperId) => JSON.stringify({ paperId, ok: true, putSeconds: 0.5, readSeconds: 0.4 }) + '\n').join(''))
  const slowCall = async (args) => (args[0] === 'push-search-phrases' ? { json: { ok: true }, seconds: 0.3 } : { json: { groups: { [`group:${args[1]}:reading-a`]: { profileHash: 'sha256:1', phrases: 8, phrasesEn: 1, status: 'fresh' } } }, seconds: 9 })
  await assert.rejects(upload(slow, { ...options, call: slowCall }), /明显变慢/)
  await assert.rejects(upload(slow, { wait: options.wait, log: () => {} }), /review\.mjs/)
})

test('pending fetch pages by cursor, at least 3 s apart, and writes the backfill input; repair prints the worker steps', async (t) => {
  const { fetchSearchPhrasesPending } = await import('../import-pipeline/review.mjs')
  const { prepareSearchPhrasesAfterPublish } = await import('./after-publish.mjs')
  const work = mkdtempSync(path.join(tmpdir(), 'phrases-pending-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const items = [row('paper-a', 'reading-a', '海洋污染'), row('paper-b', 'reading-a', '植树造林'), row('paper-b', 'reading-b', '城市养蜂')]
  const asked = []
  const waits = []
  const request = async (route) => {
    asked.push(route)
    const cursor = new URL(`http://x${route}`).searchParams.get('cursor')
    const start = cursor ? Number(cursor) : 0
    const page = items.slice(start, start + 2)
    return { kind: 'search-phrases', total: items.length, items: page, nextCursor: start + 2 < items.length ? String(start + 2) : null }
  }
  const out = path.join(work, 'profiles.jsonl')
  const result = await fetchSearchPhrasesPending({ out, request, wait: async ms => { waits.push(ms) } })
  assert.deepEqual({ pages: result.pages, total: result.total, groups: result.groups, papers: result.papers }, { pages: 2, total: 3, groups: 3, papers: 2 })
  assert.deepEqual(waits, [3000], 'one gap between two pages, none before the first')
  assert.ok(asked.every(route => route.startsWith('/api/similar-vectors/pending?kind=search-phrases')))
  assert.deepEqual(readFileSync(out, 'utf8').trim().split('\n').map(line => JSON.parse(line).groupId), items.map(item => item.groupId))
  await assert.rejects(fetchSearchPhrasesPending({ request: async () => { throw new Error('HTTP 502') }, wait: async () => {} }), /502/)

  // Repair: nothing pending → nothing to do; pending → inputs cut and three steps printed; failure only warns.
  const warned = []
  const warn = message => warned.push(message)
  const none = prepareSearchPhrasesAfterPublish('paper-a', work, { warn, env: {}, exec: () => JSON.stringify({ groups: 0 }) })
  assert.deepEqual(none, { status: 'none' })
  const calls = []
  const pending = prepareSearchPhrasesAfterPublish('paper-a', work, { warn, env: {}, exec: (_node, args) => { calls.push(args.slice(1, 2)[0]); return JSON.stringify({ groups: 2 }) } })
  assert.equal(pending.status, 'pending')
  assert.equal(pending.groups, 2)
  assert.deepEqual(calls, ['search-phrases-pending', 'inputs'])
  assert.equal(pending.steps.length, 3)
  assert.match(warned.at(-1), /2 组搜法待补/u)
  const failed = prepareSearchPhrasesAfterPublish('paper-a', work, { warn, env: {}, exec: () => { throw new Error('HTTP 503') } })
  assert.equal(failed.status, 'failed')
  assert.match(warned.at(-1), /不影响软发布/u)
  assert.equal(prepareSearchPhrasesAfterPublish('paper-a', work, { warn, env: { EQB_SKIP_SEARCH_PHRASES_FILL: '1' }, exec: () => assert.fail('no run') }).status, 'skipped')
})
