// The command that prints the frozen PDFs again after a corrected word went online first (BUB-766), typed as a person
// types it, on an invented sealed paper from a review site on this machine.
import { deepStrictEqual, equal, match, ok } from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import test, { after as afterAll, before } from 'node:test'
import { commandDesk } from '../../test-fixtures/paper-import/repair-whole-v1/commands.mjs'
import { capturePaper, PAPER_ID, REVISION_ID } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'

const shop = workshop(), PRODUCTS = 'products/manifest-v1.json'
let desk, printed, behind
before(async () => {
  [desk, printed] = await Promise.all([commandDesk(), shop.seal('printed', capturePaper(), { analysisPdf: true })])
  const { bundle } = await shop.repair(printed, [{ ruleId: 'T8.unknown-word', excerpt: 'shared the vegtables at the end', detail: { word: 'vegtables', suggestions: ['vegetables'] } }])
  behind = await shop.seal('behind', bundle, { analysisPdf: true, printedFrom: printed.directory })
})
afterAll(async () => { shop.close(); await desk.close() })

const states = seat => seat.told().map(({ state }) => state)

test('every PDF is made again, the words stay as they are online, and nothing is behind any more', async () => {
  ok(behind.read(PRODUCTS).behind)
  const seat = desk.on(behind, 'pdf-follow')
  await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work)
  const { manifest, changed, after, frozen, refused, receipt } = seat.left()
  deepStrictEqual([changed, refused], [[], []])
  deepStrictEqual(frozen, [['--parallel']])
  equal(manifest.expectedBaseRevisionId, REVISION_ID)
  equal(after.read(PRODUCTS).behind, undefined)
  deepStrictEqual(after.texts(1), behind.texts(1))
  match(after.texts(1).join(), /vegetables/u)
  deepStrictEqual(seat.asked(), { finishRepair: { printed: false, without: [], change: { files: [], sourceKept: true, pdfs: 'all', reflow: 'all' }, push: {} },
    sameContent: ['materialization', 'questions', 'answers', 'analysis', 'listeningReview'] })
  const { bundleDigest, held } = receipt('merge-receipt.json')
  deepStrictEqual([bundleDigest, held], [manifest.bundleDigest, []])
  deepStrictEqual(states(seat), ['making'])
})

test('one page more waits for the Owner: it is kept, and not uploaded without their yes', async () => {
  const seat = desk.on(behind, 'pdf-follow', { pages: { 'answerOnly.pdf': 3, 'largeNoListening.pdf': 9 } })
  match((await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work)).stdout, /"status":"held"/u)
  deepStrictEqual(seat.left().receipt('merge-receipt.json').held, [{ name: 'answerOnly.pdf', from: 2, to: 3 }])
  deepStrictEqual(seat.told(), [{ state: 'making' }, { state: 'held', reason: 'answerOnly.pdf 2→3 页' }])
  const attempt = path.join(seat.work, 'upload-attempt.json')
  await rejectsWith(seat.run('push', '--work', seat.work), /等 Owner 点头：answerOnly\.pdf 2→3 页/u)
  equal(existsSync(attempt), false)
  await rejectsWith(seat.run('push', '--work', seat.work, '--accept-more-pages'), /审卷站不收/u)
  equal(existsSync(attempt), true, '点了头就上传（检查里的审卷站不收）')
})

test('a paper whose PDFs are not behind, or whose newest version is not online, is left alone', async () => {
  const good = desk.on(printed, 'pdf-follow')
  match(await good.refused('prepare', '--paper', PAPER_ID, '--work', good.work), /没有落后/u)
  const waiting = desk.on(behind, 'pdf-follow', { online: false })
  match(await waiting.refused('prepare', '--paper', PAPER_ID, '--work', waiting.work), /没有上线/u)
  deepStrictEqual(states(waiting), [])
})

test('a file changed on the way stops it, and the site is told, on a new connection when the old one was closed', async () => {
  const seat = desk.on(behind, 'pdf-follow', { spoils: 'analysis-cloze.json', cut: 'failed' })
  match(await seat.refused('prepare', '--paper', PAPER_ID, '--work', seat.work), /返修改到了不该改的文件：analysis-cloze\.json/u)
  deepStrictEqual(states(seat), ['making', 'failed'])
})

async function rejectsWith(run, pattern) {
  const error = await run.then(() => null, caught => caught)
  match(error?.message ?? '没有停', pattern)
}
