// 带起备卷的子进程（BUB-767），量它一家的内存峰值，超时、超内存或网站停下时整组杀掉。
import { fork } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { logError } from '../observability.mjs'
import { killReviewProcessTree, readReviewProcessTree } from './reviewProcessTree.mjs'

// 几个 Node、Chromium 共用的部分只算一次。按进程直接加，服务器上真占 1.5 GB 的一份会记成 2.2 GB，再大一点的卷就被误停
// （2026-12-30 实测）。整个网站到 2,611 MB 开始限速，2,700 MB 是硬上限；进门时网站自己最多占 961 MB（changeSheetMemoryGateConfig）。
export const CHANGE_SHEET_WORKER_LIMITS = Object.freeze({ treeMb: 1_600, sampleMs: 500, timeoutMs: 10 * 60_000 })
// 只带这些环境变量进去：备卷不联网、不碰库，密钥和库的位置都不给它。几份 PDF 一份一份出：一起出，本机实测要 4 GB 以上。
// 每个 Node 的堆也收紧：不收，同一份要 1.9 GB，收到 320 MB 是 1.3 GB，时间差不多。MALLOC_ 三个让用完的内存马上还给系统，
// 备卷程序等着 PDF 出完的那段从 405 MB 降到 213 MB。
const LEAN = { EQB_FREEZE_PARALLEL: '1', NODE_OPTIONS: '--max-old-space-size=320 --max-semi-space-size=8',
  MALLOC_ARENA_MAX: '2', MALLOC_TRIM_THRESHOLD_: '131072', MALLOC_MMAP_THRESHOLD_: '131072' }
const PASSED = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'NODE_ENV', 'PLAYWRIGHT_BROWSERS_PATH', 'QUESTION_BANK_BUILD_ID', 'EQB_PDF_FOLLOWS', 'EQB_CONTENT_REUSE']

export function changeSheetWorkerEnv(tmp, env = process.env) {
  return { ...Object.fromEntries(PASSED.filter(name => env[name] !== undefined).map(name => [name, env[name]])), TMPDIR: tmp, ...LEAN }
}

const failure = (code, message) => Object.assign(new Error(message), { code })

/** `job.work` 是空的工作目录，`job.tmp` 是临时文件夹（每次清空，路径要短）；`ocrReceipt(revisionId)` 从库里取识别确认的回执。还回 { result, unspoken, peakMb }。 */
export async function runChangeSheetWorker(job, { ocrReceipt, onStep = () => {}, limits = CHANGE_SHEET_WORKER_LIMITS } = {}) {
  rmSync(job.tmp, { recursive: true, force: true })
  for (const directory of [job.work, job.tmp]) mkdirSync(directory, { recursive: true })
  const worker = fork(new URL('./changeSheetWorker.mjs', import.meta.url), [], { detached: true, env: changeSheetWorkerEnv(job.tmp),
    execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
  const exited = new Promise(resolve => { worker.once('exit', resolve); worker.once('error', resolve) })
  const killOnExit = () => { try { process.kill(-worker.pid, 'SIGKILL') } catch { /* gone already */ } }
  process.once('exit', killOnExit)
  let peak = 0
  let pids = []
  let timeout, sampler, sampling
  try {
    const answer = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(failure('CHANGE_SHEET_TIMEOUT', '备卷超时')), limits.timeoutMs)
      const sample = async () => {
        const tree = await readReviewProcessTree(worker.pid, { sharedOnce: true })
        pids = tree.pids
        peak = Math.max(peak, tree.rssBytes)
        if (tree.rssBytes > limits.treeMb * 1024 ** 2) reject(failure('CHANGE_SHEET_MEMORY_LIMIT', `备卷用的内存超过 ${limits.treeMb} MB`))
      }
      // A failed listing only skips one sample; the timeout and the service's own limit still hold.
      sampler = setInterval(() => { sampling ||= sample().catch(() => {}).finally(() => { sampling = null }) }, limits.sampleMs)
      worker.on('message', message => {
        try {
          if (message.step) onStep(message.step)
          else if (message.ocrReceiptOf !== undefined) worker.send({ ocrReceipt: ocrReceipt(message.ocrReceiptOf) })
          else if (message.error) reject(Object.assign(failure(message.error.code ?? 'CHANGE_SHEET_BUILD_FAILED', message.error.message)))
          else resolve(message)
        } catch (error) { reject(error) }
      })
      worker.once('error', reject)
      worker.once('close', (code, signal) => reject(failure('CHANGE_SHEET_BUILD_DIED', `备卷进程没了（${signal ?? code}）`)))
      worker.send(job, error => { if (error) reject(error) })
    })
    return { ...answer, peakMb: Math.round(peak / 1024 ** 2) }
  } finally {
    clearTimeout(timeout)
    clearInterval(sampler)
    try { if (worker.pid) { await killReviewProcessTree(worker, pids); await exited } } finally {
      process.off('exit', killOnExit)
      // 刚被杀的浏览器可能还在往里写：删不掉只记一笔，不盖住原来的结果，下一次备卷开头还会清。
      await rm(job.tmp, { recursive: true, force: true, maxRetries: 3 }).catch(error => logError('change-sheet-tmp-left', error))
    }
  }
}
