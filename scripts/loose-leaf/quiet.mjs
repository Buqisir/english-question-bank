// 拆页和比对跑在网站进程外面，看不到主进程里的发布和 PDF 互斥，所以每份之前自己从外面查一遍（BUB-759）。
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseEnv } from 'node:util'
import { LONG_JOBS_PATH } from '../../server/deployYield.mjs'
import { pruneFilesRoot } from '../../server/import-review/importOpsPrune.mjs'
import { readCgroupMemory } from '../../server/import-review/promotionMemoryGate.mjs'
import { PUBLISH_QUEUE, freeBytesOf, lastBackupManifestAt, publishWindow, readServiceMemory } from '../../server/import-review/publishQueue.mjs'
import { publishQueuePath } from '../../server/import-review/publishQueueStore.mjs'

const MB = 1024 ** 2
export const QUIET = Object.freeze({
  minAvailableBytes: 1200 * MB,  // 整机剩余内存；我们不算在 eqb 那一组里，整机只有 3.7 GB
  maxOwnGroupBytes: 1024 * MB,   // 自己的内存组上限，超过这个数就当没有设
})
const refuseStart = message => { throw Object.assign(new Error(`没有开始：${message}`), { code: 'LOOSE_LEAF_NOT_STARTED' }) }

/** 网站进程真正用的环境变量：systemd 给的在先，.env 补上没有的（和 node --env-file 一样）。 */
export function serviceEnvironment(pid, { read = file => readFileSync(file, 'utf8'), envFile = '/opt/eqb/shared/.env' } = {}) {
  let given
  try { given = Object.fromEntries(read(`/proc/${pid}/environ`).split('\0').filter(Boolean).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])) } catch (error) {
    refuseStart(`读不到网站进程的环境变量（${error.code ?? error.message}）`)
  }
  let file = {}
  try { file = parseEnv(read(envFile)) } catch (error) { if (error.code !== 'ENOENT') throw error }
  return { ...file, ...given }
}

/** 库和文件夹在哪，和 server/api.mjs、prune-import-ops.mjs 同一套。 */
export function serverPaths(rootDir, env) {
  if ((env.QUESTION_BANK_FILE_STORE || 'local') !== 'local') refuseStart('活页只会存进本机的 blob 存储')
  return {
    opsDbPath: env.QUESTION_BANK_IMPORT_OPS_DB || path.join(rootDir, 'data/import-ops.sqlite'),
    mainDbPath: env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite'),
    filesRoot: pruneFilesRoot(rootDir, env),
    blobRoot: env.QUESTION_BANK_BLOB_ROOT || path.join(rootDir, 'data/published-blobs'),
  }
}

/** 启动时就拒绝的几种：换了用户、没有自己的内存组、工作文件夹不对。 */
export function assertOwnPlace({ uid, serviceUid, workRoot, blobRoot, group = ownGroupLimit() }) {
  if (uid === 0 || uid !== serviceUid) refuseStart('要用网站同一个用户跑，用别的用户写出来的文件网站读不了')
  if (!group || group > QUIET.maxOwnGroupBytes) refuseStart('要用 systemd-run 放进自己的内存组，上限 900 MB')
  let work
  try { work = statSync(workRoot) } catch { refuseStart(`工作文件夹 ${workRoot} 不在，先用 root 建好交给网站用户`) }
  if (work.uid !== uid) refuseStart(`工作文件夹 ${workRoot} 不归网站用户`)
  if (work.dev !== statSync(blobRoot).dev) refuseStart(`工作文件夹 ${workRoot} 不在存储盘上`)
}

/** 自己所在内存组的上限，一层层往上找；没有就是 null。 */
export function ownGroupLimit(read = file => readFileSync(file, 'utf8')) {
  try {
    const line = read('/proc/self/cgroup').split('\n').find(entry => entry.startsWith('0::'))
    for (let group = line.slice(3).trim(); group && group !== '/'; group = path.posix.dirname(group)) {
      let limit
      try { limit = read(`/sys/fs/cgroup${group}/memory.max`).trim() } catch { continue }
      if (/^\d+$/u.test(limit)) return Number(limit)
    }
  } catch { /* not on Linux, or no cgroup v2 */ }
  return null
}

/** 发卷队列里还有没有要发的：停着的不算，正在发和没弄清的总要等。 */
export function publishQueueBusy(opsDbPath) {
  const file = publishQueuePath(opsDbPath)
  if (!existsSync(file)) return false
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout=2000')
    const counts = Object.fromEntries(db.prepare('SELECT state, COUNT(*) AS n FROM publish_jobs GROUP BY state').all().map(row => [row.state, row.n]))
    const paused = db.prepare('SELECT paused FROM publish_queue_state WHERE id = 1').get()?.paused
    return Boolean(counts.running || counts.unclear || (counts.waiting && !paused))
  } finally { db.close() }
}

/** 有没有发布或别的长任务在跑：读 import-ops 之前至少要看这一项，发布进程写它不等锁。 */
export async function publishingBlockedBy({ port, opsDbPath }, { fetchImpl = fetch } = {}) {
  if (publishQueueBusy(opsDbPath)) return 'publish-queue'
  let answer
  try {
    const response = await fetchImpl(`http://127.0.0.1:${port}${LONG_JOBS_PATH}`, { signal: AbortSignal.timeout(10_000) })
    if (!response.ok) return 'site-unreachable'
    answer = await response.json()
  } catch { return 'site-unreachable' }
  if (answer.yieldId !== null) return 'deploying'
  if (!Array.isArray(answer.jobs) || answer.jobs.length) return 'long-job'
  return null
}

/** 现在为什么不做下一份；能做就是 null。读不到的一律当成不能做。 */
export async function blockedBy({ servicePid, port, opsDbPath, blobRoot, backupLog }, {
  now = Date.now(), read = file => readFileSync(file, 'utf8'), fetchImpl = fetch, freeBytes = freeBytesOf,
} = {}) {
  const tail = () => { try { return read(backupLog).slice(-256 * 1024) } catch { return '' } }
  const window = publishWindow(now, { backupManifestAt: () => lastBackupManifestAt(tail()) })
  if (window) return window
  const publishing = await publishingBlockedBy({ port, opsDbPath }, { fetchImpl })
  if (publishing) return publishing
  const available = /^MemAvailable:\s+(\d+) kB$/mu.exec(read('/proc/meminfo'))
  if (!available || Number(available[1]) * 1024 < QUIET.minAvailableBytes) return 'host-memory'
  // The gate reads its own process; here that process is the site's.
  const memory = readServiceMemory(() => readCgroupMemory({ read: file => read(file === '/proc/self/cgroup' ? `/proc/${servicePid}/cgroup` : file) }), read)
  if (!memory || memory.pressure === null || memory.pressure >= PUBLISH_QUEUE.maxPressure) return 'memory-pressure'
  const free = freeBytes(blobRoot)
  if (free === null || free < PUBLISH_QUEUE.minFreeBytes) return 'disk'
  return null
}
