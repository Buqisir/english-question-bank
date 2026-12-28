// Push queue for scripts/ship-main.mjs (Owner 2026-12-08 定). Before a push to main, wait until
// main's current commit has finished its Verify and Deploy. Simultaneous pushes are ordered by
// GitHub's fast-forward check: the loser is rejected, rebases onto the new main and queues again.
// Why: on 2026-12-08 9:52 PT ecc24cc8 was mid-deploy when af154c75 was pushed; the deploy failed
// closed ("main changed") and ecc24cc8 never went live on its own.
import { spawnSync } from 'node:child_process'

export const QUEUE_LIMIT_MINUTES = 40
export const MAX_ROUNDS = 5
// Verify green but Deploy not created yet: give the workflow_run trigger this long.
export const DEPLOY_CREATE_GRACE_MS = 3 * 60_000

// One hung machine holds the whole queue: on 2026-12-28 a checkout stood still for 35 minutes and
// nobody saw it. Limits are several times the longest normal run (pack 14 min, any other step 2).
export const STUCK_STEP_MINUTES = 10
export const STUCK_PACK_MINUTES = 30

// '' or a Chinese note naming the machines of a running Verify whose current step has run far too long.
export function stuckNote(run, { ghJson, now = Date.now() }) {
  if (!run?.id || run.status === 'completed') return ''
  const jobs = ghJson(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)?.jobs ?? []
  const stuck = jobs.flatMap((job) => {
    const step = job.status === 'in_progress' && job.steps?.find((item) => item.status === 'in_progress')
    const minutes = step ? Math.floor((now - Date.parse(step.started_at)) / 60_000) : 0
    const limit = step?.name?.startsWith('Run selected verification pack') ? STUCK_PACK_MINUTES : STUCK_STEP_MINUTES
    return minutes >= limit ? [`${job.name} 停在「${step.name}」${minutes} 分钟`] : []
  })
  return stuck.length ? `；像是卡住了：${stuck.join('、')}。先告诉协调 ${run.html_url ?? ''}`.trimEnd() : ''
}

// Returns false when main's pipeline for `sha` is finished (or failed: red is reported by the
// caller), otherwise a short Chinese description of what is still running. `ghJson(endpoint)`
// returns parsed JSON or null when the query failed.
export function pipelineInFlight(sha, { ghJson, ciUnknownOk = false, now = Date.now() }) {
  const runs = ghJson(`actions/workflows/verify.yml/runs?head_sha=${sha}&branch=main&event=push&per_page=1`)
  // A failed query cannot tell; --ci-unknown-ok already accepted that, so do not queue.
  if (!runs) return ciUnknownOk ? false : 'Verify 状态查不到'
  const verify = runs.workflow_runs?.[0]
  // For a few seconds after a push GitHub has not created the run yet. Treat that as running,
  // or a thread right behind another one would push straight over its Verify and Deploy.
  if (!verify) return 'Verify 待创建'
  if (verify.status !== 'completed') {
    const stuck = stuckNote(verify, { ghJson, now })
    // A cancelled Verify releases this queue, and rerunning it after a new push cancels the new one.
    return `Verify ${verify.status}${stuck && `${stuck}（取消它，排队的会接着推；main 有了新推送就别再重跑旧的）`}`
  }
  if (verify.conclusion !== 'success') return false
  const deployRuns = ghJson(`actions/workflows/deploy.yml/runs?head_sha=${sha}&per_page=5`)
  if (!deployRuns) return ciUnknownOk ? false : 'Deploy 状态查不到'
  const deploys = deployRuns.workflow_runs ?? []
  const open = deploys.find((run) => run.status !== 'completed')
  if (open) return `Deploy ${open.status}`
  if (deploys.length === 0 && now - new Date(verify.updated_at).getTime() < DEPLOY_CREATE_GRACE_MS) return 'Deploy 待创建'
  return false
}

// Waits until main's pipeline for `sha` is finished. Returns { result: 'idle' | 'moved' | 'timeout', state }.
// 'moved' = main advanced while waiting (another thread pushed first).
export async function waitForQueue(sha, {
  inFlight, mainHead, sleep, now = () => Date.now(), pollMs = 30_000,
  limitMs = QUEUE_LIMIT_MINUTES * 60_000, log = () => {}, aborted = () => false,
}) {
  const deadline = now() + limitMs
  let state = inFlight(sha)
  if (!state) return { result: 'idle' }
  log(`main ${sha.slice(0, 9)} 的 ${state}：排队等它结束再推（--no-wait 跳过）`)
  while (now() < deadline) {
    await sleep(pollMs)
    if (aborted()) return { result: 'aborted', state }
    if (mainHead() !== sha) return { result: 'moved' }
    state = inFlight(sha)
    if (!state) return { result: 'idle' }
    log(`  还在等：${state}`)
  }
  return { result: 'timeout', state }
}

// Rebases the current branch onto origin/main. On conflict (or any other refusal, such as a
// dirty worktree) the rebase is aborted and the worktree is left as it was.
export function rebaseOntoMain(cwd) {
  // --no-autostash: never carry uncommitted changes through the rebase (a dirty tree stops instead).
  const rebase = spawnSync('git', ['rebase', '--quiet', '--no-autostash', 'origin/main'], { cwd, encoding: 'utf8' })
  if (rebase.status === 0) return { ok: true }
  spawnSync('git', ['rebase', '--abort'], { cwd })
  return { ok: false, output: `${rebase.stdout}${rebase.stderr}` }
}

// git push stderr for a push that lost the race to update main. A push that arrives after the
// winner is refused as non-fast-forward; one that arrives while the winner is still writing
// loses the ref lock ("[remote rejected] ... (failed to update ref)" / "cannot lock ref"),
// measured in scripts/verify-ship-main-queue.mjs. A protected-branch or hook refusal is not a race.
export function isNonFastForward(stderr) {
  if (/protected branch|hook declined|permission|denied/iu.test(stderr)) return false
  if (/cannot lock ref|failed to update ref|incorrect old value/u.test(stderr)) return true
  return !/remote rejected/u.test(stderr) && /rejected|non-fast-forward|fetch first/u.test(stderr)
}
