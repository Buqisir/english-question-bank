// Fails if a missing or disabled pack counts as checked, a pack of another version is read, or a check
// does not say which pack it read (BUB-627).
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { PACK_CHECK_FILE, checkOnlinePack } from './block-pdf.mjs'

const pack = (extra) => ({ source: { publicationDigest: 'd1' }, plans: { noListening8: { tier: 'strict' } },
  pack: { status: 'active', manifestFile: { sha256: 'pack-1' }, pageCounts: { noListening8: 8 }, ...extra } })

test('only an active pack of this version is checked, and the record names it', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-pack-'))
  const fetched = []
  const run = (answer, listening = false) => checkOnlinePack({ paperId: 'p', publicationDigest: 'd1', listening, dir,
    getJson: async () => answer, getFile: async (url) => { fetched.push(url) },
    check: (_, built) => ({ problems: [], warnings: [`阶梯级 ${built.tiers.noListening8}`], pages: { noListening8: 8 } }) })
  try {
    assert.equal((await run({ source: { publicationDigest: 'd1' }, pack: null })).status, 'absent')
    assert.equal((await run(pack({ status: 'disabled' }))).status, 'absent')
    await assert.rejects(run({ ...pack(), source: { publicationDigest: 'd0' } }), /不是同一版/u)
    assert.deepEqual(fetched, [])
    assert.deepEqual(await run(pack()), { status: 'ran', reason: 'noListening8 8 页', problems: [], warnings: ['阶梯级 strict'] })
    assert.equal(fetched.length, 1)
    assert.equal(JSON.parse(readFileSync(path.join(dir, PACK_CHECK_FILE), 'utf8')).packSha256, 'pack-1')
    const published = (revisionId) => checkOnlinePack({ paperId: 'p', revisionId, listening: false, dir, getFile: async () => {},
      getJson: async () => ({ ...pack(), source: { publicationDigest: 'd1', revisionId: 'rev-1' } }), check: (_, built) => ({ problems: built.plans ? [] : ['no plans'], warnings: [], pages: {} }) })
    assert.deepEqual([(await published('rev-1')).status, (await published('rev-1')).problems], ['ran', []])
    assert.equal((await published('rev-0')).reason, '线上已经换成别的版本')
    assert.deepEqual((await run(pack(), true)).problems, ['本卷有听力，却没有带听力的两款'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
