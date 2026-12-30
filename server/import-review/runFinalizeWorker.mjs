import { fork } from 'node:child_process'
import { deserialize } from 'node:v8'
import { killReviewProcessTree, readReviewProcessTree } from './reviewProcessTree.mjs'
import { acquireRevisionUpload } from './reviewUploadLocks.mjs'
import { deployYield } from '../deployYield.mjs'
import { promotionOperationError } from './promotionOperationStore.mjs'
import { holdReviewWrites, whenReviewWritable } from './reviewWriteGate.mjs'

function workerError(code, message) {
  return Object.assign(new Error(message), { code, status: 500 })
}

export function restoreFinalizeError(error) {
  return Object.assign(new Error(error.message), error)
}

function writeError({ busy, ...error }) {
  return busy ? promotionOperationError('BUSY') : restoreFinalizeError(error)
}

// deserialize() returns Buffers that are views of the whole packet. Copy the packet of the cached view
// out first, or one small Buffer in it keeps the rest of the message alive.
function ownDetailView(result) {
  if (!result.detailView) return result
  const packet = Buffer.from(result.detailView)
  return { ...result, detailView: deserialize(packet), detailPacketBytes: packet.byteLength }
}

// BUB-662, 29 real papers: the child and the image tools it starts peaked at 443-789 MB together, mostly
// outside the V8 heap (256 MB of heap was enough for the three largest). Each finalize logs its peak.
export const FINALIZE_WORKER_LIMITS = Object.freeze({ heapMb: 512, treeRssMb: 1152, sampleMs: 250,
  // Waiting for another process's lock and writing; the longest write seen on the server's thread took 1.2 s.
  writeMs: 15_000 })

// The child is a process, not a thread: a thread's native memory stays with this server after it ends.
export async function runFinalizeWorker(directory, revision, {
  timeoutMs = 10 * 60 * 1000,
  onPhase = () => {},
  operation = 'finalize',
  input,
  reviewerKind,
  expectedConfirmation,
  deduplicateSealedFiles,
  targetBuildId,
  write = null,
  limits = FINALIZE_WORKER_LIMITS,
  usage = {},
} = {}) {
  // Reuse the existing FIFO lease mechanism: at most one finalize worker in
  // this server process, including when different revisions finalize together.
  const release = await acquireRevisionUpload('import-review-finalize-worker')
  let worker
  let exited
  let timeout
  let sampler
  let sampling
  let pids = []
  const killOnExit = () => { try { process.kill(-worker.pid, 'SIGKILL') } catch {} }
  usage.peakTreeRssBytes = 0
  let over = false
  let writable = null // opens the gate of this server's own writes again
  try {
    // BUB-677: one that queued behind another gives way to a deploy; nothing has been computed or written yet.
    deployYield.assertNotYielding()
    worker = fork(new URL('./finalizeWorker.mjs', import.meta.url), [], {
      execArgv: [`--max-old-space-size=${limits.heapMb}`], serialization: 'advanced', detached: true,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    if (worker.pid) {
      exited = new Promise(resolve => worker.once('exit', resolve))
      process.once('exit', killOnExit)
    }
    let computed = null
    let written = null
    // BUB-712. `write.order(computed)` says what to write, or null when the server writes after all: then the child
    // sends the rows too. From the order on, the outcome is known only once the child is gone (see the caller).
    const answer = async (bytes, reject) => {
      computed = ownDetailView(deserialize(bytes))
      const order = await write.order(computed)
      if (over) return
      if (!order) return worker.send({}, error => { if (error) reject(error) })
      clearTimeout(timeout)
      await whenReviewWritable(() => {
        if (over) return // stopped meanwhile (memory limit, server shutting down)
        writable = holdReviewWrites()
        written = {}
        timeout = setTimeout(() => reject(workerError(
          'IMPORT_REVIEW_FINALIZE_TIMEOUT', 'Revision finalization write timed out',
        )), limits.writeMs)
        worker.send({ write: { ...order, dbPath: write.dbPath, waitMs: Math.round(limits.writeMs * 2 / 3) } }, error => { if (error) reject(error) })
      })
    }
    const outcome = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(workerError(
        'IMPORT_REVIEW_FINALIZE_TIMEOUT', 'Revision finalization computation timed out',
      )), timeoutMs)
      const sample = async () => {
        const tree = await readReviewProcessTree(worker.pid)
        pids = tree.pids
        usage.peakTreeRssBytes = Math.max(usage.peakTreeRssBytes, tree.rssBytes)
        if (tree.rssBytes > limits.treeRssMb * 1024 ** 2) reject(workerError(
          'IMPORT_REVIEW_FINALIZE_MEMORY_LIMIT', 'Revision finalization computation exceeded its memory limit',
        ))
      }
      sampler = setInterval(() => {
        // A failed listing only skips one sample; the timeout and the server's cgroup limit still hold.
        sampling ||= sample().catch(() => {}).finally(() => { sampling = null })
      }, limits.sampleMs)
      worker.on('message', message => {
        try {
          if (message.phase) onPhase(message.phase)
          else if (message.error) reject(restoreFinalizeError(message.error))
          else if (message.computed) answer(message.computed, reject).catch(reject)
          else if (message.written) written = message.written
          else resolve({ ...ownDetailView(deserialize(message.bytes)), ...(computed?.serverWrites ? { serverWrites: computed.serverWrites } : {}) })
        } catch (error) { reject(error) }
      })
      worker.on('error', reject)
      // 'close', not 'exit': it comes after the last message has been read.
      worker.once('close', (code, signal) => {
        if (written && !written.error && written.lockMs !== undefined) resolve()
        else reject(written?.error ? writeError(written.error) : workerError(
          'IMPORT_REVIEW_FINALIZE_WORKER_EXIT', `Revision finalization worker exited without a result (${signal ?? code})`,
        ))
      })
      worker.send({ directory, operation, input, reviewerKind, revision, expectedConfirmation, deduplicateSealedFiles, targetBuildId, writes: Boolean(write) },
        error => { if (error) reject(error) })
    }).catch(error => {
      if (!written) throw error
      written.error = error
    })
    return written ? { ...computed, write: written } : outcome
  } finally {
    over = true
    clearTimeout(timeout)
    clearInterval(sampler)
    // Do not release the process-wide slot until a stopped worker and its tools are gone.
    try {
      if (worker?.pid) {
        await killReviewProcessTree(worker, pids)
        await exited
      }
    } finally {
      writable?.()
      process.off('exit', killOnExit)
      release()
    }
  }
}
