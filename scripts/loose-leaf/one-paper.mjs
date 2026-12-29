// 一份卷一个子进程：拆开存好，或装回来比一遍（BUB-759）。由 background.mjs 带起，自己不挑卷、不看时段。
// 用法：node one-paper.mjs <任务文件>，结果写在任务文件旁边的 result.json。
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { acquirePruneLock } from '../../server/import-review/importOpsPrune.mjs'
import { COMPRESS_MIN_BYTES } from '../../server/import-review/reviewFileCompression.mjs'
import { reviewFileMayRestCompressed } from '../../server/import-review/reviewFileAtRest.mjs'
import { withSealedReviewSnapshot } from '../../server/import-review/sealedReviewFiles.mjs'
import { createBlobStore } from '../../server/paper-import/blobStore.mjs'
import { LOOSE_LEAF_PROGRAM, catalogBytes } from './bind.mjs'
import { openLedger } from './ledger.mjs'
import { refuse } from './pages.mjs'
import { splitPaper, verifyBound } from './split.mjs'
import { ObjectStore, PublishedPages } from './store.mjs'

const LOCK_WAIT_MS = 30 * 60_000
const isRefusal = error => error.code === 'LOOSE_LEAF_REFUSED'
const sealedDirectory = job => path.join(job.filesRoot, job.revisionId)

/** 清理正在跑就等它跑完；它要翻完全库才放手，可能要几分钟。 */
async function pruneLock(filesRoot, waitMs = LOCK_WAIT_MS) {
  const until = Date.now() + waitMs
  for (;;) {
    try { return acquirePruneLock(filesRoot, { owner: 'loose-leaf' }) } catch (error) {
      if (error.code !== 'IMPORT_OPS_PRUNE_LOCKED' || Date.now() >= until) throw error
    }
    await pause(500)
  }
}

/** 装回要用的全部内容，每样一次：目录、每一页、每页带的原件。 */
function neededBy(catalog, catalogAt, pages) {
  const needs = new Map()
  for (const { sha256, byteLength } of [catalogAt, ...catalog.pages, ...[...pages.values()].flatMap(page => page.files)]) needs.set(sha256, { sha256, byteLength })
  return [...needs.values()]
}

export async function splitOne(job) {
  const { manifest, revisionId, paperId } = job
  // 一份 34 到 40 MB，拆时要再存一份，先不拆（LriyP 12-29 定）。以后在存储那一层压，页号不变。
  if (manifest.files.some(file => reviewFileMayRestCompressed(file.path) && file.byteLength >= COMPRESS_MIN_BYTES)) refuse('带旧格式的听力规则证据，先不拆')
  const objects = new ObjectStore(path.join(job.workDir, 'objects'))
  const { catalog, pages } = withSealedReviewSnapshot(sealedDirectory(job), manifest.files, ({ directory }) => splitPaper({ dir: directory, manifest, objects }))
  const catalogAt = objects.put(catalogBytes(catalog))
  const needs = neededBy(catalog, catalogAt, pages)
  const blobs = createBlobStore({ rootDir: job.blobRoot })
  const ledger = openLedger(job)
  try {
    // 锁只包住「存页加写那一行」：清理要么看到两样都在，要么还没开始存。
    const release = await pruneLock(job.filesRoot, job.lockWaitMs)
    try {
      for (const need of needs) await blobs.put(objects.get(need, need.sha256))
      ledger.split({ revisionId, paperId, program: LOOSE_LEAF_PROGRAM, catalog: catalogAt, needs })
    } finally { release() }
  } finally { ledger.close() }
  return { outcome: 'split', pages: catalog.pages.length, needs: needs.length }
}

/** 只用存着的页装回，和封存包逐字节比。什么都不改。 */
export function checkOne(job) {
  const { manifest, book } = job
  const objects = new PublishedPages(job.blobRoot)
  let stage = '存着的页'
  try {
    // 先认内容再装：页丢了、坏了，不能算成「归属表换了版本」。
    for (const need of book.needs) objects.get(need, `清单上的 ${need.sha256}`)
    const catalog = JSON.parse(objects.get(book.catalog, '目录'))
    stage = '封存包'
    withSealedReviewSnapshot(sealedDirectory(job), manifest.files, ({ directory }) => {
      stage = '装回'
      const supplied = new Set(book.needs.map(({ sha256 }) => sha256).filter(digest => digest !== book.catalog.sha256))
      verifyBound({ dir: directory, manifest, catalog, objects, workDir: job.workDir, supplied, anyTable: true })
    })
    return { outcome: 'ok' }
  } catch (error) {
    if (!isRefusal(error) && !(stage === '封存包' && error.reasonCode)) throw error
    const outcome = stage === '装回' && book.program !== LOOSE_LEAF_PROGRAM ? 'resplit' : 'mismatch'
    return { outcome, reason: `${stage}：${error.message}` }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = path.resolve(process.argv[2])
  const job = JSON.parse(readFileSync(file, 'utf8'))
  let result
  try { result = job.mode === 'split' ? await splitOne(job) : checkOne(job) } catch (error) {
    result = isRefusal(error) ? { outcome: 'refused', reason: error.message } : { outcome: 'failed', reason: `${error.code ?? error.reasonCode ?? error.name}: ${error.message}` }
  }
  const out = path.join(path.dirname(file), 'result.json')
  writeFileSync(`${out}.tmp`, JSON.stringify({ ...result, peakMiB: Math.round(process.resourceUsage().maxRSS / 1024) }))
  renameSync(`${out}.tmp`, out)
}
