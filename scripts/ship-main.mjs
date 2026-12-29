#!/usr/bin/env node
// 推 main 的唯一入口：同步检查 → main CI 状态 → git diff --check → 推前小检 → （--push 时）推送。
// Owner 2026-12-06 定。起因：6d92b8c4 推 main 后一个本地 0.08 秒就能复现的检查红了，
// 部署被拦、修完又等一轮 CI；2026-12-03..06 的 7 次 main 红灯里有 4 次能被秒级检查提前拦下。
//
//   node scripts/ship-main.mjs              只跑检查，不推
//   node scripts/ship-main.mjs --push       检查全过后 git push origin HEAD:refs/heads/main
//   --fix-red        main 最新 Verify 已红时仍放行（只用于修红灯或撤销的提交）。main 的 CI 上红的检查
//                    （要修的那盏灯）在本分支必须通过；其余失败和普通模式一样，origin/main 上同样
//                    失败就按本机环境不拦（2026-12-21 协调要求：修红灯时本机环境问题拦住了推送）。读不出 CI 上红了哪些就全拦
//   --ci-unknown-ok  查不到 main 的 Verify 状态时仍放行（例如本机没有 gh）
//   --jobs N         并发数，默认 CPU 核数
//   --plan           只打印会跑哪些检查
//   --resume         上次没跑完或有失败时，只跑还没通过的。只认同一提交、同一 main、同样的依赖和本地数据，
//                    6 小时内；有一样变了就全部重跑，并说是哪样（BUB-581）。检查自己写的不算变：data/、output/、
//                    reports/ 里的，和别处运行中新出现的文件（app/、.env 除外）（BUB-590）
//   --preflight      预检改在 GitHub 上跑（BUB-676，Owner 2026-12-23 定）：把这个提交推到 preflight/ 分支，跑和
//                    main 一样的整套 Verify，全绿才往下走；本机只做 app build，不跑推前小检。已经绿过的同一
//                    提交直接沿用，main 的 Verify 也认这次结果，不跑第二遍。一次只跑一套，先后由协调排。
//                    推上去之前先在本机跑「漏登记」类检查（scripts/lib/registrationChecks.mjs，约一两分钟），
//                    不过就不占 GitHub，直接说缺哪一处、补在哪（BUB-757）
//   --no-wait        不排队，不等上一次推送的 Verify/Deploy（只在 Owner 要求急推时用）
//
// 推送排队（Owner 2026-12-08 定。起因：12-08 9:52 PT ecc24cc8 部署中途 af154c75 被推上来，
// 部署按规则失败，ecc24cc8 一直没单独上线）：推之前一律等 main 当前提交的 Verify 和 Deploy
// 都结束。几个线程同时推时由 GitHub 的 fast-forward 决定先后：没抢到的推送被拒，本脚本自动
// git rebase origin/main（有冲突就停），重跑推前小检，再排队，最多 5 轮。一次等超过
// 40 分钟就停下报告，不硬推。
//
// 推前小检只选和改动相关的检查，外加 ≤30 秒的常红检查（Owner 2026-12-15 定，不再每次跑全部秒级检查）。
// 失败的检查会在 origin/main 的临时 worktree 上再跑一次：main 上同一条断言也失败的算本机环境或
// 原有问题，列出来但不拦；其余都拦，没真的跑起来的（缺包、缺程序、被杀）两边一样也拦（BUB-614）。慢检查（CI 中位数超过上限）留给 CI，并逐个列出。
// 量时间、动画帧、CPU 的检查（scripts/lib/timingChecks.json）在并发里失败时，等别的检查跑完、CPU 空下来，
// 单独重跑一次再决定拦不拦，过了会写明「重跑后通过」；其他检查不重跑（BUB-581）。
// 例外（Owner 2026-12-11 定，BUB-486）：改动碰到的页面浏览器检查（scripts/lib/shipMainPageChecks.mjs
// 按导入图和路由前缀判断，判断不了就全跑）不论多慢都本地跑，不留给 CI。
import { execFileSync, spawnSync } from 'node:child_process'
import { setMaxListeners } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { enterCloudCheckRuntime, ensureCheckTools } from './lib/cloudCheckRuntime.mjs'
import {
  isNonFastForward, MAX_ROUNDS, pipelineInFlight, QUEUE_LIMIT_MINUTES, rebaseOntoMain, waitForQueue,
} from './lib/shipMainQueue.mjs'
import {
  candidateInputs, dependencyKey, failureLines, passRecord, planResume, rerunTimingFailures, runtimeProblems,
  notRun, unpassedLines, whyNothingReused, whyNotExcused,
} from './lib/shipMainFailures.mjs'
import { readMainRedScripts } from './lib/mainRedScripts.mjs'
import {
  otherVerifyRunning, PREFLIGHT_LIMIT_MINUTES, preflightBranch, readPreflight, waitForPreflight,
} from './lib/shipMainPreflight.mjs'
import { REGISTRATION_CHECKS } from './lib/registrationChecks.mjs'
import { createImportGraph, selectPageChecks, workflowSeamScripts } from './lib/shipMainPageChecks.mjs'
import { needsAppBuild, selectShipChecks } from './lib/shipMainSelection.mjs'
import { runVerificationCommand } from './lib/verificationCommandRunner.mjs'
import { runVerificationSchedule, verificationSchedulingPolicy } from './lib/verificationScheduler.mjs'

// Node 版本或依赖不对：结果不能信，通过的也记不下来，所以一开始就停（BUB-590）。
const problems = process.argv.includes('--plan') ? [] : runtimeProblems(path.resolve(import.meta.dirname, '..'))
if (problems.length) fail(`本机环境不对，没有开始检查：\n  ${problems.join('\n  ')}`)
// npm run build 用 PATH 里的 node：和上面核对过的保持同一个。
const nodeBin = path.dirname(process.execPath)
if (process.env.PATH?.split(path.delimiter)[0] !== nodeBin) process.env.PATH = `${nodeBin}${path.delimiter}${process.env.PATH ?? ''}`

// 云端容器先补齐回收孤儿进程和 UTF-8（和 CI 一致），否则有两项检查必误红（2026-12-22）。
enterCloudCheckRuntime()

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const value = (name) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}
const known = new Set(['--push', '--fix-red', '--ci-unknown-ok', '--plan', '--jobs', '--no-wait', '--resume', '--preflight'])
const POLL_MS = Number(process.env.EQB_SHIP_POLL_MS ?? 30_000)
const PREFLIGHT_LIMIT_MS = Number(process.env.EQB_SHIP_PREFLIGHT_LIMIT_MS ?? PREFLIGHT_LIMIT_MINUTES * 60_000)
const round = Number(process.env.EQB_SHIP_ROUND ?? 1)
for (const [index, arg] of args.entries()) {
  if (arg.startsWith('--') && !known.has(arg)) fail(`未知参数 ${arg}`)
  if (!arg.startsWith('--') && args[index - 1] !== '--jobs') fail(`未知参数 ${arg}`)
}
const jobs = Number(value('--jobs') ?? availableParallelism())
if (!Number.isInteger(jobs) || jobs < 1 || jobs > 32) fail('--jobs 要是 1 到 32 的整数')

function fail(message) {
  console.error(`\nSHIP BLOCKED: ${message}`)
  process.exit(1)
}
function git(...gitArgs) {
  return execFileSync('git', gitArgs, { cwd: rootDir, encoding: 'utf8' }).trim()
}
function step(title) {
  console.log(`\n== ${title}`)
}
const started = performance.now()
const abort = new AbortController()
setMaxListeners(jobs + 4, abort.signal)
// 整组信号会到两次（终端一次，cloud-run 转发一次）：紧跟着的第二次不算，否则来不及清理就退出。
// 隔 2 秒以上再按一次才是要强制退出。
let interruptedAt = 0
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (interruptedAt && performance.now() - interruptedAt > 2000) process.exit(signal === 'SIGINT' ? 130 : 143)
  interruptedAt ||= performance.now()
  abort.abort(signal)
})
const seconds = (from) => ((performance.now() - from) / 1000).toFixed(1)

// 1. 候选必须是干净、已提交、在最新 origin/main 之上的直线历史。
step('同步与候选')
if (git('status', '--porcelain', '--untracked-files=no') !== '') fail('工作区有未提交改动；先提交或移走再推')
const untracked = git('status', '--porcelain')
if (untracked) console.log(`注意：有未跟踪文件，不会被推，但本地检查可能读到它们：\n${untracked}`)
git('fetch', '--quiet', 'origin', 'main')
const base = git('rev-parse', 'origin/main')
const head = git('rev-parse', 'HEAD')
if (head === base) fail('HEAD 就是 origin/main，没有要推的提交')
if (spawnSync('git', ['merge-base', '--is-ancestor', base, head], { cwd: rootDir }).status !== 0) {
  fail(`HEAD 不在最新 origin/main（${base.slice(0, 9)}）之上；先 git rebase origin/main 再跑`)
}
const merges = git('rev-list', '--merges', `${base}..${head}`)
if (merges) fail(`待推提交里有合并提交（${merges.split('\n')[0].slice(0, 9)}），main 只收直线历史`)
const commits = git('rev-list', '--count', `${base}..${head}`)
console.log(`base ${base.slice(0, 9)}  head ${head.slice(0, 9)}  提交 ${commits} 个`)

// 2. main 红着时只推修复或撤销（AGENTS.md Ship to main）。在跑的 Verify 不拦：新推送会接着验。
step('main 的 Verify 状态')
const ciState = readMainVerify(base)
console.log(ciState.detail)
if (ciState.state === 'red' && !flag('--fix-red')) {
  fail('main 最新 Verify 是红的。只有修这盏红灯或撤销的提交可以推，确认后加 --fix-red')
}
if (ciState.state === 'unknown' && !flag('--ci-unknown-ok')) {
  fail('查不到 main 的 Verify 状态。去 GitHub Actions 看过不是红的，再加 --ci-unknown-ok')
}

function readMainVerify(sha) {
  const repo = repoSlug()
  if (!repo) return { state: 'unknown', detail: '无法从 origin 地址认出仓库' }
  const result = spawnSync('gh', ['api',
    `repos/${repo}/actions/workflows/verify.yml/runs?head_sha=${sha}&branch=main&event=push&per_page=5`,
    '--jq', '.workflow_runs[0] | [.status, (.conclusion // ""), .html_url] | @tsv'], { encoding: 'utf8' })
  if (result.status !== 0) {
    return { state: 'unknown', detail: `gh 查询失败：${(result.stderr || 'no output').trim().split('\n')[0]}` }
  }
  // 刚推送几秒，GitHub 还没建出 run：按在跑处理，后面排队会等它（自动变基重来时最常见）。
  if (!result.stdout.trim()) return { state: 'running', detail: `${sha.slice(0, 9)} Verify 待创建` }
  const [status, conclusion, url] = result.stdout.trim().split('\t')
  const detail = `${sha.slice(0, 9)} Verify ${status}${conclusion ? `/${conclusion}` : ''} ${url}`
  if (status !== 'completed') return { state: 'running', detail }
  if (conclusion === 'success') return { state: 'green', detail }
  if (conclusion === 'cancelled') return { state: 'unknown', detail: `${detail}（被取消，不代表通过）` }
  return { state: 'red', detail }
}
function mainRedScripts(sha, branch = 'main') {
  return readMainRedScripts(sha, {
    branch,
    ghJson,
    jobLog(jobId) {
      const logs = spawnSync('gh', ['api', `repos/${repoSlug()}/actions/jobs/${jobId}/logs`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
      return logs.status === 0 ? logs.stdout : null
    },
    splitChecks: listing.splitChecks,
    workflowSource: git('show', `${sha}:.github/workflows/verify.yml`),
  })
}
function ghJson(endpoint) {
  const repo = repoSlug()
  if (!repo) return null
  const result = spawnSync('gh', ['api', `repos/${repo}/${endpoint}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.status !== 0) return null
  try { return JSON.parse(result.stdout) } catch { return null }
}
const sleep = (ms) => new Promise((resolve) => {
  if (abort.signal.aborted) return resolve()
  const onAbort = () => { clearTimeout(timer); resolve() }
  const timer = setTimeout(() => { abort.signal.removeEventListener('abort', onAbort); resolve() }, ms)
  abort.signal.addEventListener('abort', onAbort, { once: true })
})
// 排队（scripts/lib/shipMainQueue.mjs）：等 main 当前提交的 Verify 和 Deploy 都结束。
async function queueBehindMain(sha) {
  const { result, state } = await waitForQueue(sha, {
    inFlight: (target) => pipelineInFlight(target, { ghJson, ciUnknownOk: flag('--ci-unknown-ok') }),
    mainHead: () => { git('fetch', '--quiet', 'origin', 'main'); return git('rev-parse', 'origin/main') },
    sleep,
    pollMs: POLL_MS,
    log: (line) => console.log(line),
    aborted: () => abort.signal.aborted,
  })
  if (result === 'aborted') fail('已中断')
  if (result === 'timeout') {
    fail(`等了 ${QUEUE_LIMIT_MINUTES} 分钟 main ${sha.slice(0, 9)} 的 ${state} 仍未结束；去 GitHub Actions 看是否卡住，不要硬推`)
  }
  return result
}
// main 前进了：变基到最新 main，再从头跑一遍本脚本（推前小检要按新候选重跑）。
function restartOnNewMain(reason) {
  // 排队可能等很久：期间本工作区若又加了提交，变基会把没审过的提交一起推出去。
  if (git('rev-parse', 'HEAD') !== head) fail('排队期间 HEAD 变了（有新提交或切了分支）；确认后重跑本脚本')
  if (round >= MAX_ROUNDS) fail(`${reason}；已经重来 ${MAX_ROUNDS} 轮，停下。git rebase origin/main 后手动重跑`)
  step(`${reason}：git rebase origin/main 后重来（第 ${round + 1} 轮）`)
  git('fetch', '--quiet', 'origin', 'main')
  const rebase = rebaseOntoMain(rootDir)
  if (!rebase.ok) {
    process.stderr.write(rebase.output)
    fail('变基到最新 main 没成功（有冲突，或工作区有未提交改动），已撤回变基；处理后重跑本脚本')
  }
  const again = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...args],
    { cwd: rootDir, stdio: 'inherit', env: { ...process.env, EQB_SHIP_ROUND: String(round + 1) } })
  process.exit(again.status ?? 1)
}
function repoSlug() {
  const url = git('remote', 'get-url', 'origin')
  const match = /[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u.exec(url)
  return match ? match[1] : null
}

// 3. 空白错误。
step('git diff --check')
if (spawnSync('git', ['diff', '--check', `${base}...${head}`], { cwd: rootDir, stdio: 'inherit' }).status !== 0) {
  fail('git diff --check 有问题')
}

// 4. 挑检查。--preflight 不在本机跑它们，只用清单认出 GitHub 上红了哪些。
step('挑选推前小检')
const changedFiles = git('diff', '--name-only', `${base}...${head}`).split('\n').filter(Boolean)
const listing = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'],
  { cwd: rootDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
const skipped = new Set()
const logDir = path.join(tmpdir(), `eqb-ship-main-${process.getuid?.() ?? 'user'}`)
let record = null
if (flag('--preflight') && !flag('--plan')) {
  console.log('--preflight：本机只先查漏登记，整套交给 GitHub 上的预检 Verify')
  if (needsAppBuild(changedFiles)) await buildApp()
  await runPreflight()
  console.log(`\nship-main ${head.slice(0, 9)}：预检 Verify 全绿，总用时 ${seconds(started)}s`)
  await pushToMain()
}
const durations = JSON.parse(readFileSync(path.join(rootDir, 'scripts/lib/verificationDurations.json'), 'utf8'))
const frequentlyRed = JSON.parse(readFileSync(path.join(rootDir, 'scripts/lib/frequentlyRedChecks.json'), 'utf8')).failures
const readRepoFile = (file) => {
  const full = path.join(rootDir, file)
  try { return statSync(full).isFile() ? readFileSync(full, 'utf8') : null } catch { return null }
}
// 碰到改动页面的浏览器检查本地必须跑（BUB-486）：登记的检查加上 verify.yml 里直接跑的 e2e-seams 脚本。
const seams = workflowSeamScripts(readFileSync(path.join(rootDir, '.github/workflows/verify.yml'), 'utf8'))
const pages = selectPageChecks({
  changedFiles,
  candidates: [...new Set([...listing.scripts, ...seams])],
  exists: (file) => readRepoFile(file) !== null,
  readSource: readRepoFile,
  listFiles: (dir) => git('ls-files', dir).split('\n').filter(Boolean),
})
const importGraph = createImportGraph({ exists: (file) => readRepoFile(file) !== null, readSource: readRepoFile })
const selection = selectShipChecks({
  changedFiles,
  registered: listing.scripts,
  splitChecks: listing.splitChecks,
  durations,
  frequentlyRed,
  required: pages.required,
  importClosure: (script) => importGraph.closure([script]),
  readSource: (script) => {
    const file = path.join(rootDir, script)
    return existsSync(file) ? readFileSync(file, 'utf8') : null
  },
})
const counts = {}
for (const why of Object.values(selection.reasons)) {
  for (const reason of why) counts[reason] = (counts[reason] ?? 0) + 1
}
console.log(`改动文件 ${changedFiles.length} 个；选中 ${selection.selected.length} 个检查 ${JSON.stringify(counts)}`)
for (const [script, why] of Object.entries(selection.reasons)) console.log(`  + ${script}  (${why.join(', ')})`)
// 改的文件没有任何检查点名时，本地只剩常红检查：说出来，免得以为跑过了相关检查（Owner 2026-12-15 接受交给 CI）。
if (!Object.values(selection.reasons).some((why) => why.some((reason) => reason !== 'frequent'))
  && selection.deferred.length === 0) {
  console.log('  ! 本次没有和改动相关的检查（没有检查引用改动的文件），相关验证全靠 CI')
}
const pageSeconds = Object.keys(pages.required).reduce((sum, script) => sum + (durations[script] ?? 60), 0)
console.log(`页面浏览器检查：共 ${pages.pageChecks.length} 个，本次必须本地跑 ${Object.keys(pages.required).length} 个（CI 计时合计约 ${Math.round(pageSeconds / 60)} 分钟，没计时的按 1 分钟估）`)
for (const note of pages.notes.slice(0, 12)) console.log(`  · ${note}`)
if (pages.notes.length > 12) console.log(`  · …另有 ${pages.notes.length - 12} 条`)
for (const item of selection.deferred) {
  console.log(`  → 留给 CI：${item.script}（CI 中位 ${item.seconds}s，${item.reasons.join(', ')}）`)
}
const build = needsAppBuild(changedFiles)
if (flag('--plan')) {
  console.log(`\napp build/typecheck：${build ? '要跑' : '不跑'}`)
  process.exit(0)
}

// 5. 改了 app/ 或 shared/ 就先 build/typecheck。
if (build) await buildApp()

// 云端旧容器可能缺检查要用的外部程序：先补装，装不上就说清楚（BUB-582）。
const stillMissing = ensureCheckTools()
// 缺程序的检查常常只报「null !== 0」，事后认不出来，所以在这里就停（BUB-614）。
if (stillMissing.length > 0) fail(`本机缺检查要用的程序，装不上：${stillMissing.join('、')}`)

// 6. 跑检查（沿用 verify-ci 的资源锁：浏览器、固定端口、独占）。
// 通过的逐个记下来，--resume 时沿用。有未跟踪文件时不记也不沿用：检查可能读到它们，提交号管不到。
const dependencies = dependencyKey(rootDir)
const inputsNow = () => candidateInputs({
  rootDir, head, base, dependencies,
  ignored: git('ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory').split('\0').filter(Boolean),
})
record = untracked || !dependencies ? null : passRecord({ dir: logDir, name: rootDir, inputs: inputsNow() })
const unchanged = () => git('rev-parse', 'HEAD') === head && git('status', '--porcelain') === ''
const { reused, toRun, recoveredEarlier } = planResume({
  selected: selection.selected,
  earlier: flag('--resume') && record ? record.read() : new Map(),
  red: flag('--resume') && flag('--fix-red') ? mainRedScripts(base) : new Set(),
})
if (flag('--resume')) {
  step('--resume')
  console.log(untracked ? '有未跟踪文件，不沿用上次的结果，全部重跑'
    : !record ? 'node_modules 在开始后变了，不沿用上次的结果，全部重跑'
    : reused.length === 0 ? `没有能沿用的结果，全部重跑：${whyNothingReused(record.changed)}`
      : `同一提交、同一 main：沿用上次通过的 ${reused.length} 个，只跑剩下的 ${toRun.length} 个`)
}

// 记不下来只影响下次能不能沿用，不影响这次的结论。
function settleRecord() {
  try {
    const own = record?.settle(inputsNow()) ?? []
    if (own.length) console.log(`检查在仓库里新写了 ${own.length} 个文件，不算输入变了：${own.slice(0, 10).join('、')}${own.length > 10 ? ' 等' : ''}`)
  } catch (error) { console.log(`没记下这次运行后的本地文件（${error.message}），下次 --resume 可能全部重跑`) }
}

step(`跑 ${toRun.length} 个检查（并发 ${jobs}）`)
const checksStarted = performance.now()
let failed
try { failed = await runChecks(toRun, rootDir, jobs, { remember: true }) } finally { settleRecord() }
console.log(`检查用时 ${seconds(checksStarted)}s，失败 ${failed.length} 个`)
for (const failure of failed) reportFailure(failure)

function reportFailure({ script, status, output }) {
  mkdirSync(logDir, { recursive: true, mode: 0o700 })
  const file = path.join(logDir, `${head.slice(0, 9)}-${path.basename(script, '.mjs')}-${Date.now()}.log`)
  writeFileSync(file, output)
  const { lines, named } = failureLines(output)
  console.log(`\n--- ${script} (exit ${status}) ---`)
  if (lines.length) console.log(lines.join('\n'))
  if (!named) console.log(`末尾输出：\n${output.slice(-1500)}`)
  console.log(`完整输出：${file}`)
}
async function runChecks(scripts, cwd, concurrency, { remember = false, rerun = false } = {}) {
  const items = scripts.map((script) => verificationSchedulingPolicy(script, readFileSync(path.join(cwd, script), 'utf8')))
  const failures = []
  await runVerificationSchedule(items, {
    concurrency,
    signal: abort.signal,
    async run(item) {
      let output = ''
      let signal = null
      const collect = (chunk) => { output += chunk }
      const status = await runVerificationCommand(process.execPath, [item.script],
        { cwd, abortSignal: abort.signal, stdout: collect, stderr: collect, onSignal: (name) => { signal = name } })
      // 2 = 跳过（离仓库的数据不在），同 verify-ci：不算通过，也不拦。
      if (status === 2) skipped.add(item.script)
      if (status !== 0 && status !== 2) failures.push({ script: item.script, status, output, signal })
      if (remember && record) record.add(item.script, status === 0 && unchanged(), { rerun })
      return status
    },
  })
  return failures
}

// 失败的在 origin/main 上复跑，返回要拦的（带原因）。
async function failingOnlyHere(failed, redOnMain = new Set()) {
  const ran = failed.filter((failure) => !notRun(failure))
  step(`在 origin/main 上复跑 ${ran.length} 个失败检查${ran.length < failed.length ? `（另有 ${failed.length - ran.length} 个没真的跑起来，直接拦）` : ''}`)
  const baseTree = mkdtempSync(path.join(tmpdir(), 'eqb-ship-base-'))
  try {
    git('worktree', 'add', '--detach', '--quiet', baseTree, base)
    for (const dir of ['app/node_modules', 'server/node_modules', 'ops-mcp/node_modules']) {
      if (existsSync(path.join(rootDir, dir))) symlinkSync(path.join(rootDir, dir), path.join(baseTree, dir), 'dir')
    }
    const onBase = ran.filter(({ script }) => existsSync(path.join(baseTree, script))).map(({ script }) => script)
    const baseFailures = new Map((onBase.length ? await runChecks(onBase, baseTree, jobs) : []).map((failure) => [failure.script, failure]))
    const blocking = []
    for (const failure of failed) {
      const why = whyNotExcused(failure, baseFailures.get(failure.script))
      if (why || redOnMain.has(failure.script)) blocking.push({ ...failure, why })
      else console.log(`  ~ ${failure.script}：origin/main 上同样失败，按本机环境或原有问题处理，不拦`)
    }
    return blocking
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', baseTree], { cwd: rootDir })
    rmSync(baseTree, { recursive: true, force: true })
  }
}

// 7. 失败的在 origin/main 上复跑：main 上同一条断言也挂的，算本机环境或原有问题。没真的跑起来的
//    （缺包、缺程序、被杀……）两边都没测到，一律拦（BUB-614，2026-12-23）。
let blocking = failed
// --fix-red（2026-12-21 协调要求）：和普通模式一样，origin/main 上同样失败的本机环境检查不拦；
// 只有 main 的 CI 上真正红的那些检查（要修的灯）不豁免，必须在本分支通过。读不出 CI 上红了哪些
// 检查（gh 失败、日志过期、Verify 没跑完或被取消、红在安装等步骤）时退回全拦。
const redOnMain = failed.length > 0 && flag('--fix-red') ? mainRedScripts(base) : new Set()
// 量时间、动画帧、CPU 的检查：机器空下来后单独重跑一次。--fix-red 要修的那盏灯不给第二次机会。
const { stillFailed, recovered } = await rerunTimingFailures(failed, {
  except: redOnMain ?? new Set(failed.map(({ script }) => script)),
  aborted: () => abort.signal.aborted,
  log: (line) => console.log(line),
  runAlone: async (script) => {
    const [failure] = await runChecks([script], rootDir, 1, { remember: true, rerun: true })
    // 跳过不算通过：第二次没真的跑，就按第一次的失败算。
    if (!failure && skipped.delete(script)) return failed.find((item) => item.script === script)
    if (failure) reportFailure(failure)
    else console.log(`  ✓ ${script}：重跑后通过`)
    return failure ?? null
  },
})
settleRecord()
if (abort.signal.aborted) fail('已中断')
failed = stillFailed
blocking = failed
if (failed.length > 0 && redOnMain === null) {
  console.log('\n--fix-red：读不出 main 的 CI 上红了哪些检查，失败一律拦')
} else if (failed.length > 0) {
  if (flag('--fix-red')) console.log(`\n--fix-red：main 的 CI 上红的检查不豁免：${[...redOnMain].join(', ') || '（没有）'}`)
  blocking = await failingOnlyHere(failed, redOnMain)
}
if (blocking.length > 0) {
  if (record) console.log('\n只是偶发、不用改代码时，加 --resume 重跑：同一提交、main 没动就只跑还没通过的')
  const why = ({ script, why: reason }) => redOnMain === null ? '，没和 origin/main 对比' : redOnMain.has(script) ? '，main 的 CI 上也红，要在本分支修好' : `，${reason}`
  fail(`${blocking.length} 个检查没通过：\n  ${blocking.map((item) => `${item.script}${item.rerun ? '（单独重跑仍失败）' : ''}${why(item)}`).join('\n  ')}`)
}

// 8. 推送。
const recoveredAll = [...recovered.map(({ script }) => script), ...recoveredEarlier]
for (const script of recoveredAll) console.log(`\n注意：${script} 并发时失败，重跑后通过；${recoveredEarlier.includes(script) ? '是上一次预检里的事，这次沿用' : '失败的是哪条见上面'}`)
const passedCount = selection.selected.length - failed.length - [...skipped].filter((script) => selection.selected.includes(script)).length
const summary = `ship-main ${head.slice(0, 9)}：跑 ${selection.selected.length} 个检查，${passedCount} 个通过${recoveredAll.length ? `（其中 ${recoveredAll.length} 个重跑后通过）` : ''}${reused.length ? `（其中 ${reused.length} 个沿用同一提交上次的结果）` : ''}，${skipped.size ? `${skipped.size} 个跳过没测到（${[...skipped].map((script) => path.basename(script)).join('、')}），` : ''}`
  + `${failed.length} 个在 origin/main 上同样失败（不拦），留给 CI ${selection.deferred.length} 个，总用时 ${seconds(started)}s`
console.log(`\n${summary}`)
await pushToMain()

async function pushToMain() {
  if (!flag('--push')) {
    console.log('没加 --push，不推。')
    process.exit(0)
  }
  // 检查要跑一两分钟（加上排队可能更久）：推之前确认 HEAD 没变、main 没前进、main 的 Verify 没变红。
  if (git('rev-parse', 'HEAD') !== head) fail('检查期间 HEAD 变了；重跑本脚本')
  git('fetch', '--quiet', 'origin', 'main')
  if (git('rev-parse', 'origin/main') !== base) restartOnNewMain('检查期间 main 已前进')
  if (!flag('--no-wait')) {
    step('排队：等 main 上一次推送的 Verify 和 Deploy')
    if (await queueBehindMain(base) === 'moved') restartOnNewMain('排队期间 main 已前进')
  }
  const ciAgain = readMainVerify(base)
  if (ciAgain.state === 'red' && !flag('--fix-red')) fail(`main 的 Verify 是红的：${ciAgain.detail}`)
  step(`git push origin ${head.slice(0, 9)}:refs/heads/main`)
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    // 让排着的信号先到：已经要求中断就绝不推。
    await new Promise((resolve) => setTimeout(resolve, 50))
    if (abort.signal.aborted) fail('已中断，没有推送')
    const push = spawnSync('git', ['push', 'origin', `${head}:refs/heads/main`], { cwd: rootDir, encoding: 'utf8' })
    process.stdout.write(push.stdout)
    process.stderr.write(push.stderr)
    if (push.status === 0) {
      console.log(`已推 ${head.slice(0, 9)}。接着跟这个 SHA 的自然 main Verify 和 Deploy。`)
      process.exit(0)
    }
    // 几乎同时推的另一个线程先到了：GitHub 只接受 fast-forward，本次被拒（或没抢到 ref 锁）。
    if (isNonFastForward(push.stderr)) restartOnNewMain('推送被拒（main 已前进）')
    if (/remote rejected|protected branch/u.test(push.stderr)) fail('远端拒绝（分支保护或权限），看上面的输出，不要绕过保护')
    if (attempt < 4) {
      const wait = 2 ** attempt
      console.log(`推送失败，${wait}s 后重试（第 ${attempt + 1} 次）`)
      await new Promise((resolve) => setTimeout(resolve, wait * 1000))
    }
  }
  fail('推送四次都失败')
}

// 预检 Verify：同一个提交先在 preflight/ 分支上跑完整套。只有全绿才返回。
async function runPreflight() {
  const branch = preflightBranch(head)
  step(`预检 Verify（GitHub，${branch}）`)
  let result = readPreflight(head, { ghJson })
  if (result.state === 'unknown') fail('查不到预检 Verify 的状态；gh 能用了再重跑')
  if (result.state === 'missing') {
    await checkRegistrations()
    await waitForFreeMachines()
    const push = spawnSync('git', ['push', 'origin', `${head}:refs/heads/${branch}`], { cwd: rootDir, encoding: 'utf8' })
    if (push.status !== 0) fail(`推不上预检分支 ${branch}：\n${push.stderr.trim()}`)
    console.log(`已推到 ${branch}，不触发部署`)
  } else console.log(`这个提交已有预检：${result.state} ${result.url}`)
  if (result.state !== 'green' && result.state !== 'red') {
    result = await waitForPreflight(head, {
      read: (sha) => readPreflight(sha, { ghJson }), sleep, pollMs: POLL_MS, limitMs: PREFLIGHT_LIMIT_MS,
      aborted: () => abort.signal.aborted, moved: mainMovedAway, log: (line) => console.log(line),
    })
  }
  if (result.state === 'moved') {
    // 这个提交已经推不上去了：停掉自己这一跑，把机器让给新提交。停不掉就让它跑完。
    const cancelled = result.runId
      && spawnSync('gh', ['api', '-X', 'POST', `repos/${repoSlug()}/actions/runs/${result.runId}/cancel`], { stdio: 'ignore' }).status === 0
    console.log(cancelled ? `已停掉旧提交的预检 ${result.url}` : '旧提交的预检没停掉，会照跑完；新一轮要先等它')
    retryOnNewMain('预检期间 main 已前进')
  }
  if (result.state === 'green') return console.log(`预检全绿 ${result.url}`)
  if (result.state === 'aborted') fail('已中断；GitHub 上的预检还在跑，重跑本脚本会接着等')
  if (result.state === 'missing') fail('推上预检分支后 GitHub 没有建出 Verify：候选里的 verify.yml 不认 preflight/ 分支，先变基到最新 main')
  if (result.state !== 'red') fail(`等预检 Verify 超时（${result.url ?? '查不到'}）；去 GitHub Actions 看是否卡住`)
  const red = mainRedScripts(head, branch)
  fail(`预检 Verify 没过 ${result.url}\n  ${red?.size ? `红的检查：\n  ${[...red].sort().join('\n  ')}` : `红的 job：${result.failedJobs.join('、') || '缺 job'}（读不全是哪些检查，看日志）`}`
    + `\n要改代码就修好再跑。确认只是偶发，才重跑失败的 job，然后重跑本脚本接着等：\n  gh api -X POST repos/${repoSlug()}/actions/runs/${result.runId}/rerun-failed-jobs`)
}
// 漏登记的先在本机拦下，不占 GitHub 的整套 Verify（BUB-757）。origin/main 上同一条也失败的按本机环境处理，不拦。
async function checkRegistrations() {
  const scripts = Object.keys(REGISTRATION_CHECKS).filter((script) => listing.scripts.includes(script))
  if (scripts.length === 0) return
  step(`开预检之前，先在本机查 ${scripts.length} 项漏登记（并发 ${jobs}）`)
  const from = performance.now()
  const failures = await runChecks(scripts, rootDir, jobs)
  if (abort.signal.aborted) fail('已中断')
  for (const failure of failures) {
    reportFailure(failure)
    // 有的检查先列出处再报 FAIL，上面摘不到：把没通过的行也打出来。
    if (failureLines(failure.output).lines.length <= 1) console.log(unpassedLines(failure.output).slice(0, 30).join('\n'))
  }
  const blocking = failures.length > 0 ? await failingOnlyHere(failures) : []
  if (abort.signal.aborted) fail('已中断')
  console.log(`用时 ${seconds(from)}s，${blocking.length} 项要补`)
  if (blocking.length > 0) {
    fail(`${blocking.length} 项漏登记或写法规则没过，没有开 GitHub 预检。缺的是哪一处见上面，补法：`
      + blocking.map(({ script, why }) => `\n  ${script}（${why}）\n    ${REGISTRATION_CHECKS[script]}`).join(''))
  }
}
// 一次只跑一套整套 Verify：main 的或别人的预检没跑完就等。等的时候 main 前进了就按新 main 重来。
async function waitForFreeMachines() {
  const limit = performance.now() + QUEUE_LIMIT_MINUTES * 60_000
  for (;;) {
    const other = otherVerifyRunning(head, { ghJson })
    if (!other) break
    if (performance.now() > limit) fail(`等了 ${QUEUE_LIMIT_MINUTES} 分钟，${other} 还没结束；问协调先后`)
    console.log(`  排队：${other}`)
    await sleep(POLL_MS)
    if (abort.signal.aborted) fail('已中断')
  }
  if (mainMovedAway()) retryOnNewMain('等机器期间 main 已前进')
}
// main 有了本提交没带上的内容。叠着的前一笔刚进 main 不算：提交没变，预检照样有效。取不到就当没动，推之前还会再核。
function mainMovedAway() {
  if (spawnSync('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: rootDir }).status !== 0) return false
  return spawnSync('git', ['merge-base', '--is-ancestor', 'origin/main', head], { cwd: rootDir }).status === 1
}
function retryOnNewMain(reason) {
  if (flag('--push')) restartOnNewMain(reason)
  fail(`${reason}；git rebase origin/main 后重跑`)
}
async function buildApp() {
  step('app build/typecheck')
  const buildStarted = performance.now()
  let output = ''
  const collect = (chunk) => { output += chunk }
  const status = await runVerificationCommand('npm', ['run', 'build', '--prefix', 'app'],
    { cwd: rootDir, abortSignal: abort.signal, stdout: collect, stderr: collect })
  if (status !== 0) {
    console.log(output.slice(-3000))
    fail('app build/typecheck 失败')
  }
  console.log(`通过，${seconds(buildStarted)}s`)
}
