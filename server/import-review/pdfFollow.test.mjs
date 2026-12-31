// BUB-766: 哪些卷正文先上了、PDF 还没补。只用假的「哪几款落后」，读真发布版的那一段由 verify-pdf-behind 走。
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { ensureCanonicalPublicationDatabaseShape } from '../paper-canonical/publicationSchema.mjs'
import { createPdfFollow, currentPdfFollow, startPdfFollow, stopPdfFollow } from './pdfFollow.mjs'

const HOUR = 60 * 60_000
const digest = letter => `sha256:${letter.repeat(64)}`
function setup({ notify } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-pdf-follow-'))
  const bank = path.join(dir, 'bank.sqlite')
  let opened = 0
  const openDatabase = () => { opened += 1; return new DatabaseSync(bank) }
  { const db = openDatabase(); ensureCanonicalPublicationDatabaseShape(db); db.close() }
  const clock = { at: Date.parse('2026-12-29T12:00:00Z') }
  const behind = {}, told = [], looked = []
  const open = () => createPdfFollow({ dbPath: path.join(dir, 'publish-queue.sqlite'), openDatabase, now: () => clock.at, log: () => {},
    notify: notify ?? (message => { told.push(message) }),
    behindEditions: async paperId => { looked.push(paperId); if (behind[paperId] instanceof Error) throw behind[paperId]; return behind[paperId] ?? [] } })
  let version = 0
  const publish = (paperId, value, editions) => {
    behind[paperId] = editions
    const db = openDatabase()
    db.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(paperId)
    db.prepare(`INSERT INTO canonical_paper_publications VALUES (?, ?, 1, ?, 'staff', 1, ?)`)
      .run(paperId, `v${++version}`, value, new Date(clock.at).toISOString().slice(0, 19).replace('T', ' '))
    db.close()
  }
  return { dir, openDatabase, opened: () => opened, open, clock, behind, told, looked, publish }
}

test('等的时间从第一次缺的正文算起，满一天推一次手机，补上就清掉', async () => {
  const { open, clock, behind, told, looked, publish } = setup()
  const follow = open()
  publish('paper-a', digest('a'), ['economy8'])
  publish('paper-b', digest('b'), [])
  await follow.tick()
  assert.deepEqual(follow.behind().map(row => [row.paperId, row.editions, row.state]), [['paper-a', ['economy8'], 'waiting']])
  looked.length = 0
  await follow.tick()
  assert.deepEqual(looked, [])

  clock.at += 20 * HOUR
  publish('paper-a', digest('c'), ['economy8'])
  assert.equal(follow.pageState('paper-a', digest('c')), 'making')
  await follow.tick()
  assert.equal(follow.pageState('paper-a', digest('c')), 'making')
  assert.equal(told.length, 0)
  clock.at += 4 * HOUR
  await follow.tick()
  await follow.tick()
  assert.equal(told.length, 1)
  assert.match(told[0].text, /paper-a/)
  assert.equal(follow.pageState('paper-a', digest('c')), 'stopped')

  behind['paper-a'] = []
  await follow.refresh('paper-a')
  assert.deepEqual(follow.behind(), [])
  publish('paper-a', digest('d'), ['economy8'])
  await follow.tick()
  assert.equal(follow.pageState('paper-a', digest('d')), 'making')
  assert.equal(follow.get('paper-a').alertedAt, null)
  follow.stop()
})

test('做失败、等点头都不说正在做；等点头马上推一次；没落后的卷不记', async () => {
  const { open, told, publish } = setup()
  const follow = open()
  publish('paper-a', digest('a'), ['economy8'])
  publish('paper-b', digest('b'), [])
  assert.equal((await follow.mark('paper-a', 'making')).state, 'making')
  await follow.mark('paper-a', 'failed', '排不下')
  assert.deepEqual([follow.pageState('paper-a', digest('a')), follow.get('paper-a').reason], ['stopped', '排不下'])
  await follow.mark('paper-a', 'held', '8 → 9')
  await follow.mark('paper-a', 'held', '8 → 9')
  assert.equal(told.length, 1)
  assert.equal(follow.pageState('paper-a', digest('a')), 'stopped')
  assert.equal(await follow.mark('paper-b', 'failed'), null)
  await assert.rejects(follow.mark('paper-a', 'done'), { status: 400 })
  // 等点头的时候又改了正文：旧的结论作废，重新等补。
  publish('paper-a', digest('c'), ['economy8'])
  await follow.tick()
  assert.deepEqual([follow.get('paper-a').state, follow.get('paper-a').reason], ['waiting', null])
  follow.stop()
})

test('读不出的过一小时再看，不挡别的卷；手机推不出去的下回再推；做到一半重启算没做', async () => {
  let reachable = false
  const sent = []
  const { open, clock, behind, looked, publish } = setup({ notify: async message => { if (!reachable) throw new Error('offline'); sent.push(message) } })
  let follow = open()
  publish('paper-a', digest('a'), new Error('unreadable'))
  publish('paper-b', digest('b'), ['economy8'])
  await follow.tick()
  assert.deepEqual(follow.behind().map(row => row.paperId), ['paper-b'])
  assert.equal(follow.pageState('paper-a', digest('a')), 'stopped')
  behind['paper-a'] = ['economy8']
  await follow.tick()
  assert.equal(looked.filter(paperId => paperId === 'paper-a').length, 1)
  clock.at += HOUR
  await follow.tick()
  assert.equal(follow.behind().length, 2)

  await follow.mark('paper-b', 'making')
  follow.stop()
  follow = open()
  assert.equal(follow.get('paper-b').state, 'waiting')
  clock.at += 23 * HOUR
  await follow.tick()
  assert.equal(follow.get('paper-b').alertedAt, null)
  reachable = true
  clock.at += HOUR
  await follow.tick()
  assert.equal(sent.length, 2)
  follow.stop()
})

test('其实已经补上、只是表没跟上的，满一天也不推', async () => {
  const { open, clock, behind, told, publish } = setup()
  const follow = open()
  publish('paper-a', digest('a'), ['economy8'])
  await follow.tick()
  behind['paper-a'] = []
  clock.at += 25 * HOUR
  await follow.tick()
  assert.deepEqual([told.length, follow.behind().length], [0, 0])
  follow.stop()
})

test('开关关着、也没有还落后的卷，就不开起来，不去碰题库；还有没补上的，照样看着', async () => {
  const { dir, openDatabase, opened, open, publish } = setup()
  const start = env => startPdfFollow({ importOpsPath: path.join(dir, 'import-ops.sqlite'), openDatabase, env })
  const before = opened()
  assert.equal(start({}), null)
  assert.deepEqual([currentPdfFollow(), opened()], [null, before])
  assert.ok(start({ EQB_PDF_FOLLOWS: '1' }))
  stopPdfFollow()
  const follow = open()
  publish('paper-a', digest('a'), ['economy8'])
  await follow.tick()
  follow.stop()
  assert.equal(start({}).behind().length, 1)
  stopPdfFollow()
})
