import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { serveWorkerOps } from '../workers/supervisedWorker.mjs'
import { createPassageLocateWriter } from './passageLocateWriter.mjs'

// The passage-locate thread (started by createPassageLocateService): the only connection to passage-locate.sqlite
// in the server, reads included. It reads the bank on its own read-only connections.
const { rootDir, bankDbPath, paperAssetsDir, env, options = {}, loadPaperModule = null } = workerData

const openDatabase = () => {
  const db = new DatabaseSync(bankDbPath, { readOnly: true, timeout: 2000 })
  db.exec('PRAGMA busy_timeout = 2000')
  return db
}
// Tests only: a module that exports loadPaper (functions do not cross threads).
const loadPaper = loadPaperModule ? (await import(loadPaperModule)).loadPaper : undefined

serveWorkerOps({
  port: parentPort, name: 'passage-locate',
  target: createPassageLocateWriter({ rootDir, openDatabase, paperAssetsDir, env, ...options, ...(loadPaper ? { loadPaper } : {}) }),
  ops: ['start', 'schedule', 'reconcile', 'candidates', 'results', 'status', 'memory'],
})
