#!/usr/bin/env node
// 推 main 的唯一入口：同步检查 → main CI 状态 → git diff --check → 推前小检 → （--push 时）推送。
// Owner 2026-12-06 定。起因：6d92b8c4 推 main 后一个本地 0.08 秒就能复现的检查红了，
// 部署被拦、修完又等一轮 CI；2026-12-03..06 的 7 次 main 红灯里有 4 次能被秒级检查提前拦下。
//
//   node scripts/ship-main.mjs              只跑检查，不推
//   node scripts/ship-main.mjs --push       检查全过后 git push origin HEAD:refs/heads/main
//   --fix-red        main 最新 Verify 已红时仍放行（只用于修红灯或撤销的提交）；此时任何失败都拦，
//                    不按「origin/main 上同样失败」豁免——main 上红的正是要修的那盏灯
//   --ci-unknown-ok  查不到 main 的 Verify 状态时仍放行（例如本机没有 gh）
//   --jobs N         并发数，默认 CPU 核数
//   --plan           只打印会跑哪些检查
//   --no-wait        超过 45 分钟没部署时也不等在跑的 Verify/Deploy（见下）
//
// 防一直不部署（Owner 2026-12-06 选「推送脚本里让一让」）：main 上新推送会取消在跑的 Verify，
// 推得太勤就一直部署不了。最近一次真正部署超过 45 分钟时，若 main 当前提交的 Verify 或
// Deploy 还在进行，先等它们结束（最多 25 分钟）再推。
//
// 失败的检查会在 origin/main 的临时 worktree 上再跑一次：main 上也失败的算本机环境或原有问题，
// 列出来但不拦；只在本分支失败的才拦。慢检查（CI 中位数超过上限）留给 CI，并逐个列出。
import { execFileSync, spawnSync } from 'node:child_process'
import { setMaxListeners } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { needsAppBuild, selectShipChecks } from './lib/shipMainSelection.mjs'
import { runVerificationCommand } from './lib/verificationCommandRunner.mjs'
import { runVerificationSchedule, verificationSchedulingPolicy } from './lib/verificationScheduler.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const value = (name) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}
const known = new Set(['--push', '--fix-red', '--ci-unknown-ok', '--plan', '--jobs', '--no-wait'])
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
process.once('SIGINT', () => abort.abort('SIGINT'))
process.once('SIGTERM', () => abort.abort('SIGTERM'))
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
    `repos/${repo}/actions/workflows/verify.yml/runs?head_sha=${sha}&event=push&per_page=5`,
    '--jq', '.workflow_runs[0] | [.status, (.conclusion // ""), .html_url] | @tsv'], { encoding: 'utf8' })
  if (result.status !== 0 || !result.stdout.trim()) {
    return { state: 'unknown', detail: `gh 查询失败：${(result.stderr || 'no run').trim().split('\n')[0]}` }
  }
  const [status, conclusion, url] = result.stdout.trim().split('\t')
  const detail = `${sha.slice(0, 9)} Verify ${status}${conclusion ? `/${conclusion}` : ''} ${url}`
  if (status !== 'completed') return { state: 'running', detail }
  if (conclusion === 'success') return { state: 'green', detail }
  if (conclusion === 'cancelled') return { state: 'unknown', detail: `${detail}（被取消，不代表通过）` }
  return { state: 'red', detail }
}
function ghJson(endpoint) {
  const repo = repoSlug()
  if (!repo) return null
  const result = spawnSync('gh', ['api', `repos/${repo}/${endpoint}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.status !== 0) return null
  try { return JSON.parse(result.stdout) } catch { return null }
}
// 最近一次真正上线的完成时间。deploy job 成功还不够：amp-orb-deploy.mjs 的 ci-deploy 发现 plan 之后
// main 已前进时只写 SKIP 就返回，job 照样 success。所以这段时间里 main 又被推过的不算，宁可多等。
function lastDeployedAt() {
  const runs = ghJson('actions/workflows/deploy.yml/runs?status=success&per_page=20')?.workflow_runs ?? []
  const verifyRuns = ghJson('actions/workflows/verify.yml/runs?branch=main&event=push&per_page=50')?.workflow_runs
  if (!verifyRuns) return null // 查不到推送时间就判断不了是否真上线：按很久没部署处理
  const pushes = verifyRuns
    .map((run) => ({ sha: run.head_sha, at: new Date(run.created_at).getTime() }))
  for (const run of runs) {
    const deployJob = ghJson(`actions/runs/${run.id}/jobs`)?.jobs?.find((job) => job.name === 'deploy')
    if (deployJob?.conclusion !== 'success') continue
    const from = new Date(run.created_at).getTime()
    const to = new Date(deployJob.completed_at).getTime()
    if (pushes.some((push) => push.sha !== run.head_sha && push.at > from && push.at <= to)) continue
    return new Date(to)
  }
  return null
}
const sleep = (ms) => new Promise((resolve) => {
  if (abort.signal.aborted) return resolve()
  const onAbort = () => { clearTimeout(timer); resolve() }
  const timer = setTimeout(() => { abort.signal.removeEventListener('abort', onAbort); resolve() }, ms)
  abort.signal.addEventListener('abort', onAbort, { once: true })
})
// main 当前提交的 Verify→Deploy 是否还在路上。
function pipelineInFlight(sha) {
  const verify = ghJson(`actions/workflows/verify.yml/runs?head_sha=${sha}&event=push&per_page=1`)?.workflow_runs?.[0]
  if (!verify) return false
  if (verify.status !== 'completed') return `Verify ${verify.status}`
  if (verify.conclusion !== 'success') return false
  const deploys = ghJson(`actions/workflows/deploy.yml/runs?head_sha=${sha}&per_page=5`)?.workflow_runs ?? []
  const open = deploys.find((run) => run.status !== 'completed')
  if (open) return `Deploy ${open.status}`
  // Verify 刚绿、Deploy 还没被创建出来的几秒到一分钟。
  if (deploys.length === 0 && Date.now() - new Date(verify.updated_at).getTime() < 3 * 60_000) return 'Deploy 待创建'
  return false
}
async function yieldToDeploy(sha) {
  const last = lastDeployedAt()
  const ageMinutes = last ? (Date.now() - last.getTime()) / 60_000 : Infinity
  if (ageMinutes <= 45) return
  const deadline = Date.now() + 25 * 60_000
  let state = pipelineInFlight(sha)
  if (!state) return
  console.log(`最近一次部署在 ${last ? `${Math.round(ageMinutes)} 分钟前` : '查不到'}，main ${sha.slice(0, 9)} 的 ${state}：先等它结束再推（--no-wait 跳过）`)
  while (state && Date.now() < deadline) {
    await sleep(30_000)
    if (abort.signal.aborted) fail('已中断')
    state = pipelineInFlight(sha)
    if (state) console.log(`  还在等：${state}`)
  }
  if (state) console.log('等了 25 分钟仍未结束，不再等，继续推')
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

// 4. 挑检查。
step('挑选推前小检')
const changedFiles = git('diff', '--name-only', `${base}...${head}`).split('\n').filter(Boolean)
const listing = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'],
  { cwd: rootDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
const durations = JSON.parse(readFileSync(path.join(rootDir, 'scripts/lib/verificationDurations.json'), 'utf8'))
const frequentlyRed = JSON.parse(readFileSync(path.join(rootDir, 'scripts/lib/frequentlyRedChecks.json'), 'utf8')).failures
const selection = selectShipChecks({
  changedFiles,
  registered: listing.scripts,
  splitChecks: listing.splitChecks,
  durations,
  frequentlyRed,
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
for (const [script, why] of Object.entries(selection.reasons)) {
  if (!why.every((reason) => reason === 'quick')) console.log(`  + ${script}  (${why.join(', ')})`)
}
for (const item of selection.deferred) {
  console.log(`  → 留给 CI：${item.script}（CI 中位 ${item.seconds}s，${item.reasons.join(', ')}）`)
}
const build = needsAppBuild(changedFiles)
if (flag('--plan')) {
  console.log(`\napp build/typecheck：${build ? '要跑' : '不跑'}`)
  process.exit(0)
}

// 5. 预检：改了 app/ 或 shared/ 就先 build/typecheck。
if (build) {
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

// 6. 跑检查（沿用 verify-ci 的资源锁：浏览器、固定端口、独占）。
step(`跑 ${selection.selected.length} 个检查（并发 ${jobs}）`)
const checksStarted = performance.now()
const failed = await runChecks(selection.selected, rootDir, jobs)
console.log(`检查用时 ${seconds(checksStarted)}s，失败 ${failed.length} 个`)

const skipped = new Set()
async function runChecks(scripts, cwd, concurrency) {
  const items = scripts.map((script) => verificationSchedulingPolicy(script, readFileSync(path.join(cwd, script), 'utf8')))
  const failures = []
  await runVerificationSchedule(items, {
    concurrency,
    signal: abort.signal,
    async run(item) {
      let output = ''
      const collect = (chunk) => { output += chunk }
      const status = await runVerificationCommand(process.execPath, [item.script],
        { cwd, abortSignal: abort.signal, stdout: collect, stderr: collect })
      // 2 = 跳过（离仓库的数据不在），同 verify-ci：不算通过，也不拦。
      if (status === 2) skipped.add(item.script)
      if (status !== 0 && status !== 2) failures.push({ script: item.script, status, tail: output.slice(-1500) })
      return status
    },
  })
  return failures
}

// 7. 失败的在 origin/main 上复跑：main 上也挂的算本机环境或原有问题。
let blocking = failed
if (failed.length > 0 && flag('--fix-red')) {
  console.log('\n--fix-red：失败一律拦，不在 origin/main 上复跑豁免')
} else if (failed.length > 0) {
  step(`在 origin/main 上复跑 ${failed.length} 个失败检查`)
  const baseTree = mkdtempSync(path.join(tmpdir(), 'eqb-ship-base-'))
  try {
    git('worktree', 'add', '--detach', '--quiet', baseTree, base)
    for (const dir of ['app/node_modules', 'server/node_modules', 'ops-mcp/node_modules']) {
      if (existsSync(path.join(rootDir, dir))) symlinkSync(path.join(rootDir, dir), path.join(baseTree, dir), 'dir')
    }
    const onBase = failed.filter(({ script }) => existsSync(path.join(baseTree, script))).map(({ script }) => script)
    const baseFailures = new Set((await runChecks(onBase, baseTree, jobs)).map(({ script }) => script))
    blocking = failed.filter(({ script }) => !onBase.includes(script) || !baseFailures.has(script))
    for (const { script } of failed) {
      if (!blocking.some((item) => item.script === script)) console.log(`  ~ ${script}：origin/main 上同样失败，按本机环境或原有问题处理，不拦`)
    }
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', baseTree], { cwd: rootDir })
    rmSync(baseTree, { recursive: true, force: true })
  }
}
for (const { script, status, tail } of blocking) {
  console.log(`\n--- ${script} (exit ${status}) 末尾输出 ---\n${tail}`)
}
if (blocking.length > 0) fail(`${blocking.length} 个检查只在本分支失败：${blocking.map(({ script }) => script).join(', ')}`)

// 8. 推送。
const passedCount = selection.selected.length - failed.length - [...skipped].filter((script) => selection.selected.includes(script)).length
const summary = `ship-main ${head.slice(0, 9)}：跑 ${selection.selected.length} 个检查，${passedCount} 个通过，${skipped.size ? `${skipped.size} 个跳过，` : ''}`
  + `${failed.length} 个在 origin/main 上同样失败（不拦），留给 CI ${selection.deferred.length} 个，总用时 ${seconds(started)}s`
console.log(`\n${summary}`)
if (!flag('--push')) {
  console.log('没加 --push，不推。')
  process.exit(0)
}
if (!flag('--no-wait')) {
  step('部署让行')
  await yieldToDeploy(base)
}
// 检查要跑一两分钟（加上让行可能更久）：推之前确认 HEAD 没变、main 没前进、main 的 Verify 没变红。
if (git('rev-parse', 'HEAD') !== head) fail('检查期间 HEAD 变了；重跑本脚本')
git('fetch', '--quiet', 'origin', 'main')
if (git('rev-parse', 'origin/main') !== base) fail('检查期间 main 已前进；git rebase origin/main 后重跑本脚本')
const ciAgain = readMainVerify(base)
if (ciAgain.state === 'red' && !flag('--fix-red')) fail(`检查期间 main 的 Verify 变红了：${ciAgain.detail}`)
step(`git push origin ${head.slice(0, 9)}:refs/heads/main`)
for (let attempt = 1; attempt <= 4; attempt += 1) {
  const push = spawnSync('git', ['push', 'origin', `${head}:refs/heads/main`], { cwd: rootDir, encoding: 'utf8' })
  process.stdout.write(push.stdout)
  process.stderr.write(push.stderr)
  if (push.status === 0) {
    console.log(`已推 ${head.slice(0, 9)}。接着跟这个 SHA 的自然 main Verify 和 Deploy。`)
    process.exit(0)
  }
  if (/remote rejected|protected branch/u.test(push.stderr)) fail('远端拒绝（分支保护或权限），看上面的输出，不要绕过保护')
  if (/rejected|non-fast-forward|fetch first/u.test(push.stderr)) {
    fail('main 已前进，推送被拒。git rebase origin/main 后重跑本脚本')
  }
  if (attempt < 4) {
    const wait = 2 ** attempt
    console.log(`推送失败，${wait}s 后重试（第 ${attempt + 1} 次）`)
    await new Promise((resolve) => setTimeout(resolve, wait * 1000))
  }
}
fail('推送四次都失败')
