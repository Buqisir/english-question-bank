#!/usr/bin/env node
// 在后台把线上的卷拆成活页，或把拆好的装回来比一遍（BUB-759）。读卷和发布都不看活页，这里也不动它们。
//
//   node scripts/loose-leaf/background.mjs status                  只看；发布在跑时不查当前版
//   node scripts/loose-leaf/background.mjs split --limit 3         拆 3 份还没拆的线上当前版
//   node scripts/loose-leaf/background.mjs split --papers a,b      只拆这几份
//   node scripts/loose-leaf/background.mjs check --limit 5         把最久没比过的 5 份装回来比
//
// 只在服务器上跑，而且要放进自己的内存组（发布目录写真实路径，别写 /opt/eqb/current）：
//   install -d -o eqb -g eqb -m 700 /srv/eqb-paper-storage/loose-leaf-work
//   systemd-run --unit=eqb-loose-leaf --collect --wait --pipe --uid=eqb --nice=19 -p MemoryMax=900M -p MemorySwapMax=0 \
//     -p OOMPolicy=continue -p CPUWeight=1 -p IOWeight=1 -p WorkingDirectory=<发布目录> \
//     /usr/bin/node scripts/loose-leaf/background.mjs split --limit 3
//
// 每份之前查一遍网站闲不闲，不闲就等，等过 --wait-minutes（默认 20）就收工，下次接着做。
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { acquirePruneLock } from '../../server/import-review/importOpsPrune.mjs'
import { alertTargetsFromEnv, createAlertDelivery } from '../../server/monitoring/alertWatcher.mjs'
import { LOOSE_LEAF_PROGRAM } from './bind.mjs'
import { looseLeafBlobRoots, openLedger } from './ledger.mjs'
import { assertOwnPlace, blockedBy, publishingBlockedBy, serverPaths, serviceEnvironment } from './quiet.mjs'

const ONE_PAPER = fileURLToPath(new URL('./one-paper.mjs', import.meta.url))
const POLL_MS = 30_000
const FAILURES_TO_STOP = 2
const PAPER_TIMEOUT_MS = 45 * 60_000 // 里面最多等清理 30 分钟

const reading = (file, use) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try { db.exec('PRAGMA busy_timeout=2000'); return use(db) } finally { db.close() }
}

/**
 * 每份卷线上的当前版，和它的送审版。回退会让旧版重新变成当前版，所以每次现查，不按发布日期挑。
 * import-ops 查完马上关：发布进程写它不等锁。
 */
export function currentRevisions({ mainDbPath, opsDbPath }) {
  const current = reading(mainDbPath, db => db.prepare(`SELECT paper_id AS paperId, publication_digest AS digest
    FROM canonical_paper_publications WHERE is_current = 1 AND visibility <> 'withdrawn' ORDER BY paper_id`).all())
  const published = new Map(reading(opsDbPath, db => db.prepare(`SELECT paper_id AS paperId, canonical_publication_digest AS digest, revision_id AS revisionId
    FROM import_review_promotions WHERE state = 'published' ORDER BY published_at`).all()).map(row => [`${row.paperId} ${row.digest}`, row.revisionId]))
  return current.map(({ paperId, digest }) => ({ paperId, revisionId: published.get(`${paperId} ${digest}`) ?? null }))
}

/** 没拆过的、换了程序的拆不成的、比对说要重拆的，排在前面；上次意外出错的排最后。 */
export function toSplit(current, book) {
  const due = ({ revisionId }) => {
    const row = revisionId && book(revisionId)
    if (!revisionId) return null
    if (!row || (row.state === 'refused' && row.program !== LOOSE_LEAF_PROGRAM) || row.checkResult === 'resplit') return 0
    return row.state === 'failed' ? 1 : null
  }
  return current.map(entry => ({ ...entry, due: due(entry) })).filter(entry => entry.due !== null).sort((a, b) => a.due - b.due)
}

const manifestOf = (opsDbPath, revisionId) => {
  const row = reading(opsDbPath, db => db.prepare('SELECT manifest_json FROM import_review_revisions WHERE id = ?').get(revisionId))
  if (!row) throw new Error(`import-ops 里没有 ${revisionId}`)
  return JSON.parse(row.manifest_json)
}

/** 子进程做一份。它死了、超时、没写结果，都是意外出错。 */
function runOne(job, { env, timeoutMs = PAPER_TIMEOUT_MS }) {
  const file = path.join(job.workDir, 'job.json'), out = path.join(job.workDir, 'result.json')
  writeFileSync(file, JSON.stringify(job))
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--max-old-space-size=640', ONE_PAPER, file], { env: { ...env, TMPDIR: job.workDir }, stdio: ['ignore', 'ignore', 'inherit'] })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.once('error', error => { clearTimeout(timer); resolve({ outcome: 'failed', reason: error.message }) })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      if (code === 0 && existsSync(out)) return resolve(JSON.parse(readFileSync(out, 'utf8')))
      resolve({ outcome: 'failed', reason: `子进程没做完（${signal ?? `退出码 ${code}`}）` })
    })
  })
}

/**
 * `paths` 见 serverPaths；`blocked()` 说出现在为什么不能做；`alert({ title, text })` 推手机。
 * 回来的是这一趟的总账；`stopped` 有值就是没按计划做完。
 */
export async function runBackground({ command, limit = Infinity, papers = null, paths, workRoot, env, blocked, alert, log = () => {}, waitMs = 20 * 60_000, pollMs = POLL_MS }) {
  let release
  try { release = acquirePruneLock(workRoot, { owner: 'loose-leaf' }) } catch (error) {
    if (error.code !== 'IMPORT_OPS_PRUNE_LOCKED') throw error
    throw Object.assign(new Error('已经有一趟在跑，同一时间只许一趟'), { code: 'LOOSE_LEAF_NOT_STARTED' })
  }
  let ledger
  const counts = {}
  let stopped = null
  /** 等到网站闲下来；等不到就是 false。 */
  const quiet = async () => {
    const until = Date.now() + waitMs
    for (let last = null; ;) {
      const reason = await blocked()
      if (!reason) return true
      if (reason !== last) log({ event: 'waiting', reason })
      last = reason
      if (Date.now() + pollMs > until) { stopped = `一直在等 ${reason}`; return false }
      await pause(pollMs)
    }
  }
  try {
    // 上一趟被杀掉时留下的。
    for (const name of readdirSync(workRoot)) if (name.startsWith('paper-')) rmSync(path.join(workRoot, name), { recursive: true, force: true })
    if (!await quiet()) return { counts, stopped }
    ledger = openLedger(paths)
    let list
    if (command === 'split') {
      const current = currentRevisions(paths)
      list = toSplit(current, ledger.get)
      for (const { paperId } of current.filter(({ revisionId }) => !revisionId)) log({ event: 'no-revision', paperId })
    } else list = ledger.toCheck(-1)
    if (papers) {
      for (const paperId of papers) if (!list.some(entry => entry.paperId === paperId)) log({ event: 'nothing-to-do', paperId })
      list = list.filter(({ paperId }) => papers.includes(paperId))
    }
    let failures = 0
    for (const { paperId, revisionId } of list.slice(0, limit)) {
      if (!await quiet()) break
      const workDir = mkdtempSync(path.join(workRoot, 'paper-'))
      const started = Date.now()
      let result
      try {
        const manifest = manifestOf(paths.opsDbPath, revisionId)
        result = await runOne({ mode: command, paperId, revisionId, manifest, ...paths, workDir, ...(command === 'check' ? { book: ledger.get(revisionId) } : {}) }, { env })
      } catch (error) { result = { outcome: 'failed', reason: error.message } } finally { rmSync(workDir, { recursive: true, force: true }) }
      const { outcome, reason } = result
      counts[outcome] = (counts[outcome] ?? 0) + 1
      log({ event: command, paperId, revisionId, ...result, seconds: Math.round((Date.now() - started) / 100) / 10 })
      if (command === 'split' && (outcome === 'refused' || outcome === 'failed')) ledger[outcome]({ revisionId, paperId, program: LOOSE_LEAF_PROGRAM, reason })
      if (command === 'check' && outcome !== 'failed') ledger.checked(revisionId, { result: outcome, reason })
      if (outcome === 'mismatch') {
        stopped = `${paperId} 装回来对不上`
        await alert({ title: 'EQB 有一份卷的活页装回来对不上', text: `${paperId}（${revisionId}）：${reason}。什么都没改，读卷也不受影响。` })
        break
      }
      failures = outcome === 'failed' ? failures + 1 : 0
      if (failures >= FAILURES_TO_STOP) {
        stopped = `连着 ${failures} 份意外出错`
        await alert({ title: 'EQB 活页后台停了', text: `${stopped}，最后一份是 ${paperId}：${reason}` })
        break
      }
    }
    return { counts, stopped }
  } finally { ledger?.close(); release() }
}

/** 只看。忙的时候只看小库，不读 import-ops。 */
export async function status(paths, busy) {
  if (!looseLeafBlobRoots(paths).length) return { books: {} } // 不顺手建库
  const reason = await busy()
  const ledger = openLedger(paths)
  try {
    const books = ledger.all()
    const count = (list, key) => list.reduce((sum, book) => ({ ...sum, [book[key]]: (sum[book[key]] ?? 0) + 1 }), {})
    const summary = { books: count(books, 'state'), checks: count(books.filter(book => book.state === 'split'), 'checkResult'),
      notSplit: books.filter(book => book.state !== 'split').map(({ paperId, state, reason: why }) => ({ paperId, state, reason: why })) }
    if (reason) return { ...summary, current: `没查当前版：${reason}` }
    const revisions = new Set(currentRevisions(paths).map(({ revisionId }) => revisionId))
    return { ...summary, current: revisions.size, currentBooks: count(books.filter(book => revisions.has(book.revisionId)), 'state') }
  } finally { ledger.close() }
}

async function main() {
  const { positionals: [command, ...rest], values } = parseArgs({ allowPositionals: true, options: {
    limit: { type: 'string' }, papers: { type: 'string' }, 'wait-minutes': { type: 'string', default: '20' }, work: { type: 'string' } } })
  const limit = values.limit === undefined ? undefined : Number(values.limit)
  const papers = values.papers?.split(',').filter(Boolean) ?? null
  const waitMinutes = Number(values['wait-minutes'])
  if (rest.length || !['status', 'split', 'check'].includes(command) || (command !== 'status' && limit === undefined && !papers)
    || (limit !== undefined && !(Number.isSafeInteger(limit) && limit > 0)) || !(waitMinutes >= 0)) {
    console.error('用法：background.mjs status | split --limit N 或 --papers a,b | check --limit N 或 --papers a,b [--wait-minutes 20] [--work <工作文件夹>]')
    return 2
  }
  const rootDir = realpathSync(path.resolve(import.meta.dirname, '../..'))
  const servicePid = Number(execFileSync('systemctl', ['show', '--property=MainPID', '--value', process.env.EQB_SERVICE || 'eqb'], { encoding: 'utf8' }).trim())
  if (!servicePid) throw new Error('没有开始：网站没有在跑')
  const env = serviceEnvironment(servicePid)
  const given = serverPaths(rootDir, env)
  const paths = { ...given, filesRoot: realpathSync(given.filesRoot), blobRoot: realpathSync(given.blobRoot) }
  const port = Number(env.QUESTION_BANK_API_PORT || 8787)
  if (command === 'status') { console.log(JSON.stringify(await status(paths, () => publishingBlockedBy({ port, opsDbPath: paths.opsDbPath })), null, 2)); return 0 }
  const workRoot = values.work ?? path.join(path.dirname(paths.filesRoot), 'loose-leaf-work')
  const serviceUid = Number(/^Uid:\s+(\d+)/mu.exec(readFileSync(`/proc/${servicePid}/status`, 'utf8'))[1])
  assertOwnPlace({ uid: process.getuid(), serviceUid, workRoot, blobRoot: paths.blobRoot })
  const targets = alertTargetsFromEnv(env)
  const report = await runBackground({
    command, limit, papers, paths, workRoot: realpathSync(workRoot), waitMs: waitMinutes * 60_000,
    // 子进程要的路径都写在任务里，只多带存储盘的守卫，密钥一个不带。
    env: Object.fromEntries(Object.entries({ PATH: process.env.PATH, MALLOC_ARENA_MAX: '2', NODE_ENV: 'production',
      QUESTION_BANK_PAPER_STORAGE_UUID: env.QUESTION_BANK_PAPER_STORAGE_UUID, QUESTION_BANK_PAPER_STORAGE_MOUNT: env.QUESTION_BANK_PAPER_STORAGE_MOUNT })
      .filter(([, value]) => value)),
    blocked: () => blockedBy({ servicePid, port, opsDbPath: paths.opsDbPath, blobRoot: paths.blobRoot,
      backupLog: env.EQB_BACKUP_LOG || '/opt/eqb/shared/server-logs/backup-to-r2.log' }),
    alert: async message => { if (targets?.ntfyTopic) await createAlertDelivery(targets).notify(message) },
    log: entry => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry })),
  })
  console.log(JSON.stringify({ at: new Date().toISOString(), event: 'done', ...report }))
  return report.stopped ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then(code => { process.exitCode = code }, error => { console.error(error.message); process.exitCode = 3 })
}
