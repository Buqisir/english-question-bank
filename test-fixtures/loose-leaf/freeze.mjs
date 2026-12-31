// Writes the frozen samples again: node test-fixtures/loose-leaf/freeze.mjs <new folder>
// A sample stands for the pages already stored on the server. When the test on a frozen sample turns red, the
// code can no longer read those pages; do not freeze the sample anew to get it green (BUB-759).
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { capturePaper } from '../paper-import/repair-whole-v1/fixture.mjs'
import { workshop } from '../paper-import/repair-whole-v1/run.mjs'
import { catalogBytes } from '../../scripts/loose-leaf/bind.mjs'
import { splitPaper } from '../../scripts/loose-leaf/split.mjs'
import { ObjectStore } from '../../scripts/loose-leaf/store.mjs'
import { sealPaperBundle } from './sealed.mjs'

const out = path.resolve(process.argv[2])
if (existsSync(out)) throw new Error(`${out} is already there; a frozen sample is never written over`)
const shop = workshop(), root = mkdtempSync(path.join(tmpdir(), 'loose-leaf-freeze-'))
try {
  const { directory, manifest } = await sealPaperBundle({ shop, root }, 'frozen', capturePaper())
  mkdirSync(out, { recursive: true })
  cpSync(directory, path.join(out, 'bundle'), { recursive: true })
  writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  const { catalog, pages } = splitPaper({ dir: directory, manifest, objects: new ObjectStore(path.join(root, 'objects')) })
  // The files a page carries are the bundle's own, except where a page keeps one in another form.
  const inBundle = new Set(manifest.files.map(({ sha256 }) => sha256))
  const own = new ObjectStore(path.join(out, 'pages')), made = new ObjectStore(path.join(root, 'objects'))
  for (const entry of [...catalog.pages, ...[...pages.values()].flatMap(page => page.files)]) if (!inBundle.has(entry.sha256)) own.put(made.get(entry, entry.sha256))
  writeFileSync(path.join(out, 'catalog.json'), catalogBytes(catalog))
} finally { shop.close(); rmSync(root, { recursive: true, force: true }) }
