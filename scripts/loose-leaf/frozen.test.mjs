// The frozen sample stands for the pages already stored on the server (BUB-759). Every other test makes its pages
// with today's code and reads them back with today's code, so a changed spelling changes both sides and stays unseen.
import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { frozenSample } from '../../test-fixtures/loose-leaf/sealed.mjs'
import { bindPaper, catalogBytes, tableDigest } from './bind.mjs'
import { splitPaper } from './split.mjs'
import { ObjectStore } from './store.mjs'

const HELP = '已经存在服务器上的活页，现在的代码读不了或写法变了。别重新冻结样卷；要么改回写法，要么先问活页的验收线程（BUB-759）'
const root = mkdtempSync(path.join(tmpdir(), 'loose-leaf-frozen-'))
after(() => rmSync(root, { recursive: true, force: true }))
const sample = frozenSample()

test('today\'s code binds the frozen pages into the frozen bundle, byte for byte', () => {
  const objects = new ObjectStore(path.join(root, 'stored'))
  for (const name of readdirSync(sample.pages, { recursive: true })) if (/[0-9a-f]{64}$/u.test(name)) objects.put(readFileSync(path.join(sample.pages, name)))
  for (const file of sample.manifest.files) objects.put(readFileSync(path.join(sample.directory, file.path)))
  const out = path.join(root, 'bound')
  const { manifest } = bindPaper({ catalogBytes: sample.catalogBytes, objects, out, anyTable: true })
  deepStrictEqual(manifest, sample.manifest, HELP)
  for (const file of sample.manifest.files) ok(readFileSync(path.join(out, file.path)).equals(readFileSync(path.join(sample.directory, file.path))), `${file.path}：${HELP}`)
})

test('today\'s code splits the frozen bundle into the very same pages', () => {
  const { catalog } = splitPaper({ dir: sample.directory, manifest: sample.manifest, objects: new ObjectStore(path.join(root, 'again')) })
  const frozen = JSON.parse(sample.catalogBytes)
  deepStrictEqual(catalog.pages, frozen.pages, HELP)
  // A new ownership table is named in the catalog; with the same table nothing at all may differ.
  if (frozen.ownershipTable.sha256 === tableDigest) equal(catalogBytes(catalog).toString(), sample.catalogBytes.toString(), HELP)
})
