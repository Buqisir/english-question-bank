import { deepStrictEqual, equal, match, throws } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildDoneSheet } from './lib-done-sheet.mjs'
import { readLocal } from './lib-done-sheet-read.mjs'
import { assertTakesApart, readTakesApart } from './lib-takes-apart.mjs'

// That a paper which can be taken apart goes on, and a missing registration stops it, is in fast-import-whole.test.mjs.
test('a paper that cannot be taken apart is not uploaded, unless it repairs a version already online', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'takes-apart-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const paperDir = path.join(root, 'paper'), fast = path.join(root, 'work/fast')
  mkdirSync(path.join(paperDir, 'signals'), { recursive: true })
  const manifest = { schemaVersion: 'web-import-review-bundle-v2', bundleDigest: 'sha256:one', files: [] }
  const warned = []
  const upload = () => assertTakesApart({ directory: paperDir, manifest, paperDir, fast }, text => warned.push(text))
  const inSheet = () => buildDoneSheet({ paperId: 'paper-x', online: { unread: '没有连线上' }, local: readLocal({ paperDir, work: path.dirname(fast), fast }) })
    .items.find(({ key }) => key === 'takesApart').status

  throws(upload, /不能按题组拆开存[^]*不要改登记绕过去/u)
  deepStrictEqual([warned, inSheet()], [[], '缺'])

  writeFileSync(path.join(paperDir, 'signals/review-restore.json'), '{}')
  upload()
  equal(warned.length, 1)
  match(warned[0], /不能按题组拆开存[^]*已上线的版本，不拦/u)
  deepStrictEqual([readTakesApart(fast).online, inSheet()], [true, '等批量补'])
})
