// 备一份卷的子进程（BUB-767）：按封存包摆好底稿，叫备卷程序套改动单，再查一遍「录音没念的句子还印着」。
// 由 runChangeSheetWorker.mjs 带起。不碰数据库：识别确认的回执向网站进程要。备卷程序的格式见 scripts/change-sheet/。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { unspokenIn } from '../../scripts/import-pipeline/repair.mjs'
import { withSealedReviewSnapshot } from './sealedReviewFiles.mjs'

const OCR_REPORT = 'agent-ocr-correction-report-v2.json'
const post = message => new Promise((resolve, reject) => process.send(message, error => error ? reject(error) : resolve()))
// 网站进程没了：没人收结果了。整组一起停，不留下还在写的备卷程序。
process.once('disconnect', () => { try { process.kill(-process.pid, 'SIGKILL') } catch { process.exit(1) } })

const next = () => new Promise(resolve => process.once('message', resolve))

async function layOut(layOutRevision, { revision, directory }, out) {
  const report = revision.manifest.files.find(file => file.path === OCR_REPORT)
  let ocrReceipt = null
  if (report) {
    const { ocrRevisionId } = withSealedReviewSnapshot(directory, [report], snapshot => JSON.parse(readFileSync(path.join(snapshot.directory, OCR_REPORT), 'utf8')))
    const answer = next()
    await post({ ocrReceiptOf: ocrRevisionId })
    ocrReceipt = (await answer).ocrReceipt
  }
  withSealedReviewSnapshot(directory, revision.manifest.files, snapshot => layOutRevision({ revision, sourceDirectory: snapshot.directory, ocrReceipt, out }))
}

function prepare(program, jobFile, log) {
  return new Promise((resolve, reject) => {
    const output = openSync(log, 'w')
    spawn(process.execPath, [program, jobFile], { stdio: ['ignore', output, output] })
      .once('error', reject).once('close', (code, signal) => resolve(signal ?? code))
  })
}

const job = await next()
try {
  const { work, base, asked, sheetFile, attachmentsDirectory, programs } = job
  const { layOutRevision } = await import(pathToFileURL(programs.baseFolder))
  await layOut(layOutRevision, base, path.join(work, 'base'))
  if (asked) await layOut(layOutRevision, asked, path.join(work, 'asked'))
  const jobFile = path.join(work, 'job/job.json'), out = path.join(work, 'out'), log = path.join(work, 'prepare.log')
  mkdirSync(path.dirname(jobFile))
  writeFileSync(jobFile, JSON.stringify({ sheetFile, baseDirectory: path.join(work, 'base'), ...(asked ? { askedDirectory: path.join(work, 'asked') } : {}),
    ...(attachmentsDirectory ? { attachmentsDirectory } : {}), workDirectory: out, pdf: job.pdf ?? (process.env.EQB_PDF_FOLLOWS === '1' ? 'later' : 'now') }))
  await post({ step: 'prepare' })
  const ended = await prepare(programs.prepare, jobFile, log)
  const resultFile = path.join(work, 'job/result.json')
  if (ended !== 0 || !existsSync(resultFile)) throw new Error(`备卷程序没有给出结果（${ended}）：${readFileSync(log, 'utf8').slice(-2_000)}`)
  const result = JSON.parse(readFileSync(resultFile, 'utf8'))
  const unspoken = result.outcome === 'ready' ? unspokenIn(out) : []
  await post({ result, unspoken })
} catch (error) {
  await post({ error: { message: error.message, code: error.code ?? error.reasonCode ?? null } })
}
process.exit(0)
