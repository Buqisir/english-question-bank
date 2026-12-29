import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { checkOnlineCards, checkReadingCardsAfterPublish, reportOf, whyMissing } from './online-cards.mjs'

const leaf = (text, kind = 'paragraph') => ({ streams: [{ streamId: 's', groupId: 'group:p:reading-a', text, leaves: [{ kind, id: 'b', start: 0, end: text.length }] }] })
const card = { id: 'c-1', groupId: 'group:p:reading-a', leafKind: 'paragraph', anchor: 'last laugh', textHash: '0'.repeat(16), nth: 0 }

test('a card that no longer places says why', () => {
  assert.match(whyMissing(leaf('Nothing here.'), card), /不在这一篇/)
  assert.match(whyMissing(leaf('The last laugh.', 'option'), card), /没有这种位置/)
  assert.match(whyMissing(leaf('The last laugh, last laugh.'), card), /不能只认出一处/)
  assert.match(whyMissing(leaf('The last laugh.'), { ...card, here: '应为 1992 年。' }), /印错/)
})

test('a card put back by its phrase is not a lost card, but somebody is asked to read it', () => {
  const report = reportOf({ paperId: 'paper-x', cards: 2, placed: 2, bySentence: [], byAnchor: [{ id: 'c-1', anchor: 'last laugh', here: '笑到最后。' }], missing: [] })
  assert.doesNotMatch(report, /⚠|✗/)
  assert.match(report, /靠词组接回 1 张，请看一眼说明还对不对：c-1「last laugh」笑到最后。/)
  const said = []
  assert.equal(checkReadingCardsAfterPublish('paper-x', { env: {}, exec: () => report, warn: message => said.push(message) }), 'ok')
  assert.equal(said.length, 1)
})

test('a paper without cards costs one read; a failed read is an error, not "no cards"', async () => {
  const seen = []
  const none = await checkOnlineCards('paper-x', async target => { seen.push(target); return { status: 200, body: { cards: [] } } })
  assert.deepEqual([none.cards, seen], [0, ['/api/reading-cards?paperId=paper-x']])
  assert.match(reportOf(none), /没有阅读小卡/)
  await assert.rejects(checkOnlineCards('paper-x', async () => ({ status: 503, body: null })), /503/)
})

test('after a publish it only warns, whatever happens', () => {
  const said = [], unchecked = []
  const run = (exec, env = {}) => checkReadingCardsAfterPublish('paper-x', { env, exec, warn: message => said.push(message), failed: (...args) => unchecked.push(args) })
  assert.equal(run(() => ''), 'ok')
  assert.deepEqual(said, [])
  assert.equal(run(() => { throw Object.assign(new Error('x'), { status: 1, stdout: '⚠ paper-x：1/2\n' }) }), 'missing')
  assert.equal(run(() => { throw Object.assign(new Error('x'), { status: 2, stderr: '走查账号登录失败\n' }) }), 'failed')
  assert.match(said[0], /1\/2/)
  assert.deepEqual(unchecked, [['paper-x', '走查账号登录失败']])
  assert.equal(run(() => assert.fail('no run'), { EQB_SKIP_READING_CARDS_CHECK: '1' }), 'skipped')
})

// 真的开子进程：从外面引用函数，碰不到命令行自己起不来（BUB-694 上线后每次都没查成）。
const run = promisify(execFile)
const here = import.meta.dirname
const site = async (t, cards) => {
  const server = createServer((request, response) => {
    const login = request.url === '/api/auth/login'
    response.writeHead(login || cards ? 200 : 503, { 'content-type': 'application/json', ...(login ? { 'set-cookie': 'eqb=1' } : {}) })
    response.end(JSON.stringify(login ? {} : { cards }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { EQB_SKIP_READING_CARDS_CHECK: _, NODE_TEST_CONTEXT: __, ...env } = process.env
  return { ...env, EQB_ORIGIN: `http://127.0.0.1:${server.address().port}`, EQBANK_AGENT_CLOUD_PASSWORD: 'local-test', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }
}

test('the command itself starts, signs in and answers', async t => {
  const env = await site(t, [])
  const { stdout } = await run(process.execPath, [path.join(here, 'check-online.mjs'), 'paper-x'], { env })
  assert.equal(stdout, 'paper-x：线上没有阅读小卡\n')
})

test('the papers that could not be checked are named together, last, when the publish command ends', async t => {
  const env = await site(t, null)
  const script = `const { checkReadingCardsAfterPublish: check } = await import(${JSON.stringify(path.join(here, 'online-cards.mjs'))})
    if (check('paper-a') !== 'failed' || check('paper-b') !== 'failed') process.exit(9)
    console.error('后面的步骤')`
  const { stderr } = await run(process.execPath, ['--input-type=module', '-e', script], { env })
  assert.match(stderr, /^后面的步骤\n[^]*2 份卷已软发布，但阅读小卡没查成[^]*✗ paper-a：.*503[^]*✗ paper-b：.*503[^]*check-online\.mjs paper-a paper-b\n/)
})
