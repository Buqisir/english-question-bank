import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkOnlineCards, checkReadingCardsAfterPublish, reportOf, whyMissing } from './check-online.mjs'

const leaf = (text, kind = 'paragraph') => ({ streams: [{ streamId: 's', groupId: 'group:p:reading-a', text, leaves: [{ kind, id: 'b', start: 0, end: text.length }] }] })
const card = { id: 'c-1', groupId: 'group:p:reading-a', leafKind: 'paragraph', anchor: 'last laugh', textHash: '0'.repeat(16), nth: 0 }

test('a card that no longer places says why', () => {
  assert.match(whyMissing(leaf('Nothing here.'), card), /不在这一篇/)
  assert.match(whyMissing(leaf('The last laugh.', 'option'), card), /没有这种位置/)
  assert.match(whyMissing(leaf('The last laugh.'), card), /没记下/)
  assert.match(whyMissing(leaf('The last laugh.'), { ...card, sentenceHash: '1'.repeat(16) }), /那句话改了/)
})

test('a paper without cards costs one read; a failed read is an error, not "no cards"', async () => {
  const seen = []
  const none = await checkOnlineCards('paper-x', async target => { seen.push(target); return { status: 200, body: { cards: [] } } })
  assert.deepEqual([none.cards, seen], [0, ['/api/reading-cards?paperId=paper-x']])
  assert.match(reportOf(none), /没有阅读小卡/)
  await assert.rejects(checkOnlineCards('paper-x', async () => ({ status: 503, body: null })), /503/)
})

test('after a publish it only warns, whatever happens', () => {
  const said = []
  const run = (exec, env = {}) => checkReadingCardsAfterPublish('paper-x', { env, exec, warn: message => said.push(message) })
  assert.equal(run(() => ''), 'ok')
  assert.deepEqual(said, [])
  assert.equal(run(() => { throw Object.assign(new Error('x'), { status: 1, stdout: '⚠ paper-x：1/2\n' }) }), 'missing')
  assert.equal(run(() => { throw Object.assign(new Error('x'), { status: 2, stderr: '走查账号登录失败\n' }) }), 'failed')
  assert.match(said[0], /1\/2/)
  assert.match(said[1], /登录失败.*check-online\.mjs paper-x/)
  assert.equal(run(() => assert.fail('no run'), { EQB_SKIP_READING_CARDS_CHECK: '1' }), 'skipped')
})
