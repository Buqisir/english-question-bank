// 把发布队列接到这台服务上（BUB-755 第 2 步）：库放哪、看哪些门、怎么推手机。
// 改动单（BUB-767）平时关着：在同一处放 change-sheets-on 文件才收、才备，拿掉就停，都不用重启。
// EQB_PUBLISH_QUEUE=off 整个不启用；平时停发不用重启：接口 pause，或在主机上放 publish-queue-off 文件。
import { existsSync } from 'node:fs'
import path from 'node:path'
import { deployYield } from '../deployYield.mjs'
import { logError, onLoopStall, onRequestFinished } from '../observability.mjs'
import { alertTargetsFromEnv, createAlertDelivery } from '../monitoring/alertWatcher.mjs'
import { getCurrentCanonicalPublication } from '../paper-import/publisher.mjs'
import { readCgroupMemory } from './promotionMemoryGate.mjs'
import { createPublishQueue, freeBytesOf, readServiceMemory } from './publishQueue.mjs'
import { createPublishQueueStore, publishQueuePath } from './publishQueueStore.mjs'
import { CHANGE_SHEET_PROGRAMS, changeSheetsRoot, createChangeSheetBuilder, createChangeSheetFiles } from './changeSheetBuilder.mjs'

const BACKUP_LOG = '/opt/eqb/shared/server-logs/backup-to-r2.log'
// 主线程卡过一秒就算线上变慢，和告警的线一致（alertWatcher 的 stallLongMs）。
const SLOW_STALL_MS = 1_000
const SENSE_WRITE_ROUTE = '/api/paper-dictionary/sense-annotations'

export function createServerPublishQueue({ importOpsPath, paperAssetsDir, filesRoot = null, getBlobStore, getStore, openDatabase, service, busy, indexing, env = process.env, sheetPrograms = CHANGE_SHEET_PROGRAMS }) {
  if (env.EQB_PUBLISH_QUEUE === 'off') return null
  // Beside the review database, so a trial start on copied databases gets its own empty (paused) queue.
  const dbPath = publishQueuePath(importOpsPath)
  let store
  try { store = createPublishQueueStore({ dbPath }) } catch (error) {
    // The site works without its queue; papers can still be published one by one.
    logError('publish-queue-unavailable', error)
    return null
  }
  const targets = alertTargetsFromEnv(env)
  let lastSenseWriteAt = 0
  const unsubscribe = onRequestFinished(({ method, route }) => {
    if (method === 'POST' && route === SENSE_WRITE_ROUTE) lastSenseWriteAt = Date.now()
  })
  let lastSlowAt = 0
  const unsubscribeStalls = onLoopStall(({ ms }) => { if (ms >= SLOW_STALL_MS) lastSlowAt = Date.now() })
  const files = createChangeSheetFiles(changeSheetsRoot(importOpsPath))
  const sheetsOn = () => filesRoot !== null && existsSync(sheetPrograms.prepare) && existsSync(path.join(path.dirname(dbPath), 'change-sheets-on'))
  const currentPublication = paperId => {
    const db = openDatabase({ readOnly: true })
    try { return getCurrentCanonicalPublication(db, paperId) } finally { db.close() }
  }
  const builder = createChangeSheetBuilder({ getStore, getBlobStore, currentPublication, filesRoot, files, programs: sheetPrograms })
  try { builder.sweep(store.sheets.open()) } catch (error) { logError('change-sheet-sweep-failed', error) }
  const queue = createPublishQueue({
    store, service, sheets: { on: sheetsOn, builder }, busy, indexing,
    revision: id => getStore().getRevision(id),
    beginLongJob: kind => deployYield.begin(kind),
    yielding: () => Boolean(deployYield.current()),
    lastSenseWriteAt: () => deployYield.list().some(({ kind }) => kind === 'sense-write') ? Date.now() : lastSenseWriteAt,
    lastSlowAt: () => lastSlowAt,
    memory: () => readServiceMemory(readCgroupMemory),
    freeBytes: () => freeBytesOf(paperAssetsDir),
    backupLog: env.EQB_BACKUP_LOG || BACKUP_LOG,
    offFile: () => existsSync(path.join(path.dirname(dbPath), 'publish-queue-off')),
    notify: targets?.ntfyTopic ? message => createAlertDelivery(targets).notify(message) : () => {},
  })
  queue.start()
  return { queue, store, sheets: { on: sheetsOn, files }, stop() { queue.stop(); unsubscribe(); unsubscribeStalls(); store.close() } }
}
