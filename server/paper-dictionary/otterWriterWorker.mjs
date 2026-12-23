import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { createOtterWriter } from './otterWriter.mjs'

// The otter writer's thread: the only connection that writes otter.sqlite in the server (createOtterIndexService
// starts it). It reads the bank on its own read-only connections with the same modules the main thread uses.
// Messages in: { id?, op, args } (no id: no reply). Out: { id, ok, value | error }, { event: 'generation' | 'condition' | 'activity' }.
const { rootDir, bankDbPath, paperAssetsDir, env, options = {}, loadPaperModule = null, quiet = false } = workerData
if (options.entries && workerData.entriesSharedForms) options.entries.sharedForms = workerData.entriesSharedForms

const openDatabase = () => {
  const db = new DatabaseSync(bankDbPath, { readOnly: true, timeout: 2000 })
  db.exec('PRAGMA busy_timeout = 2000')
  return db
}
// Tests only: a module that exports loadPaper (functions do not cross threads).
const loadPaper = loadPaperModule ? (await import(loadPaperModule))[workerData.loadPaperExport ?? 'loadPaper'] : undefined
const logger = quiet ? { info() {}, warn: message => console.warn(message) } : console

const writer = createOtterWriter({
  rootDir, openDatabase, paperAssetsDir, env, logger, ...options, ...(loadPaper ? { loadPaper } : {}),
  onGeneration: generation => parentPort.postMessage({ event: 'generation', generation }),
  onCondition: (key, condition) => parentPort.postMessage({ event: 'condition', key, condition }),
  onActivity: activity => parentPort.postMessage({ event: 'activity', activity }),
})
const OPS = new Set(['reconcile', 'schedule', 'start', 'writeSenseAnnotations', 'writeSenseMisfits', 'senseMoves', 'generation', 'memory', 'stop'])

parentPort.on('message', async ({ id = null, op, args = [] }) => {
  try {
    if (!OPS.has(op)) throw new Error(`unknown otter writer op ${op}`)
    const value = await writer[op](...args)
    if (id !== null) parentPort.postMessage({ id, ok: true, value: value ?? null })
  } catch (error) {
    if (id !== null) parentPort.postMessage({ id, ok: false, error: { message: error.message, code: error.code ?? null, status: error.status ?? null } })
    else console.warn(`[otter-writer] ${op}: ${error.message}`)
  }
  // After stop the connection is closed: let the thread end.
  if (op === 'stop') parentPort.close()
})
parentPort.postMessage({ event: 'ready' })
