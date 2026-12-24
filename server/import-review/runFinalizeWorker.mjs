import { fork } from 'node:child_process'
import { deserialize } from 'node:v8'
import { killReviewProcessTree, readReviewProcessTree } from './reviewProcessTree.mjs'
import { acquireRevisionUpload } from './reviewUploadLocks.mjs'
import { deployYield } from '../deployYield.mjs'

function workerError(code, message) {
  return Object.assign(new Error(message), { code, status: 500 })
}

export function restoreFinalizeError(error) {
  return Object.assign(new Error(error.message), error)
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
export const FINALIZE_WORKER_LIMITS = Object.freeze({ heapMb: 512, treeRssMb: 1152, sampleMs: 250 })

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
    return await new Promise((resolve, reject) => {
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
          else resolve(ownDetailView(deserialize(message.bytes)))
        } catch (error) { reject(error) }
      })
      worker.on('error', reject)
      // 'close', not 'exit': it comes after the last message has been read.
      worker.once('close', (code, signal) => reject(workerError(
        'IMPORT_REVIEW_FINALIZE_WORKER_EXIT', `Revision finalization worker exited without a result (${signal ?? code})`,
      )))
      worker.send({ directory, operation, input, reviewerKind, revision, expectedConfirmation, deduplicateSealedFiles, targetBuildId },
        error => { if (error) reject(error) })
    })
  } finally {
    clearTimeout(timeout)
    clearInterval(sampler)
    // Do not release the process-wide slot until a stopped worker and its tools are gone.
    try {
      if (worker?.pid) {
        await killReviewProcessTree(worker, pids)
        await exited
      }
    } finally {
      process.off('exit', killOnExit)
      release()
    }
  }
}
