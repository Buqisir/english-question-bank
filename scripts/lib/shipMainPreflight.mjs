// 预检 Verify（BUB-676，Owner 2026-12-23 定）：候选提交先推到 preflight/ 分支，在 GitHub 上跑和 main
// 一样的整套 Verify，全绿后 ship-main 再把同一个提交推上 main。
// 起因：本机一次只能跑一个浏览器检查，2026-12-23 一轮预检约 55 分钟，换一次版本就全部重来；同一套
// 检查在 GitHub 上分给 18 台机器，十几分钟跑完。preflight/ 上的跑次不触发部署：deploy.yml 只认 main。同一个提交随后推上 main 时，
// main 的 Verify 直接认这次结果（scripts/ci-reuse-preflight.mjs），不再跑第二遍。
import { stuckNote } from './shipMainQueue.mjs'
import { VERIFY_REQUIRED_JOBS } from './verifyWorkflowJobs.mjs'

export const PREFLIGHT_PREFIX = 'preflight/'
export const PREFLIGHT_LIMIT_MINUTES = 60
// GitHub 几秒内会建出跑次；过了这么久还没有，说明候选里的 verify.yml 不认 preflight/ 分支。
export const RUN_CREATE_GRACE_MS = 3 * 60_000

export const preflightBranch = (sha) => `${PREFLIGHT_PREFIX}${sha.slice(0, 12)}`

const runsOf = (sha, branch) => `actions/workflows/verify.yml/runs?head_sha=${sha}&branch=${encodeURIComponent(branch)}&event=push&per_page=1`

// { state: 'missing' | 'running' | 'green' | 'red' | 'unknown', url, failedJobs }
// 绿 = 这个提交最新一次尝试的 20 个 job 一个不少、全部成功，和部署认 main 的标准一样。
export function readPreflight(sha, { ghJson, branch = preflightBranch(sha), now = Date.now() }) {
  const page = ghJson(runsOf(sha, branch))
  if (!page) return { state: 'unknown', failedJobs: [] }
  const run = page.workflow_runs?.[0]
  if (!run) return { state: 'missing', failedJobs: [] }
  // 不是本提交的跑次就不给出编号：编号会拿去取消和重跑，不能动到别人的。
  if (run.head_sha !== sha || run.head_branch !== branch || run.event !== 'push') return { state: 'unknown', failedJobs: [] }
  const found = { url: run.html_url, runId: run.id, failedJobs: [] }
  if (run.status !== 'completed') return { ...found, state: 'running', stuck: stuckNote(run, { ghJson, now }) }
  const jobs = ghJson(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)?.jobs
  if (!jobs) return { ...found, state: 'unknown' }
  const failedJobs = jobs.filter((job) => job.conclusion !== 'success').map((job) => job.name).sort()
  const complete = jobs.length === VERIFY_REQUIRED_JOBS.length
    && jobs.map((job) => job.name).sort().every((name, index) => name === VERIFY_REQUIRED_JOBS[index])
  const green = run.conclusion === 'success' && complete && failedJobs.length === 0
  // 只重跑失败的 job 时，没重跑的保留原来的完成时间：按最早完成的那个算这次结果有多旧。
  const finishedAt = Math.min(...jobs.map((job) => Date.parse(job.completed_at)))
  return { ...found, state: green ? 'green' : 'red', failedJobs, finishedAt }
}

// main 的 Verify 能不能直接认预检的结果。只认同一个提交（内容和它底下的 main 都一样）整套全绿、
// 24 小时内的；其余一律 hit: false，main 照常全跑。
export const REUSE_HOURS = 24
export function reusablePreflight(sha, { ghJson, now = Date.now() }) {
  const found = readPreflight(sha, { ghJson })
  if (found.state !== 'green') return { hit: false, why: `preflight ${found.state}${found.url ? ` ${found.url}` : ''}` }
  const age = now - found.finishedAt
  if (!(age <= REUSE_HOURS * 3_600_000)) return { hit: false, why: `preflight is older than ${REUSE_HOURS} hours: ${found.url}` }
  return { hit: true, url: found.url }
}

// 一套 Verify 占 20 个并发名额里的 18 个：别的整套还没跑完就先等，不去抢 main 的机器。
export function otherVerifyRunning(sha, { ghJson }) {
  for (const status of ['in_progress', 'queued']) {
    const runs = ghJson(`actions/workflows/verify.yml/runs?status=${status}&per_page=20`)?.workflow_runs
    if (!runs) return 'Verify 列表查不到'
    const other = runs.find((run) => !(run.head_sha === sha && run.head_branch?.startsWith(PREFLIGHT_PREFIX)))
    if (other) return `${other.head_branch} ${other.head_sha.slice(0, 9)} 的 Verify${stuckNote(other, { ghJson })}`
  }
  return false
}

// 等到有结论。查不到时接着等，到时限仍没有结论就是 timeout，绝不当成通过。moved：main 前进了，这个提交推不上去，不用等完。
export async function waitForPreflight(sha, {
  read, sleep, now = () => Date.now(), pollMs = 30_000, limitMs = PREFLIGHT_LIMIT_MINUTES * 60_000,
  aborted = () => false, moved = () => false, log = () => {},
}) {
  const from = now()
  let last = null
  for (;;) {
    if (aborted()) return { state: 'aborted', failedJobs: [] }
    const result = read(sha)
    if (['green', 'red'].includes(result.state)) return result
    if (result.state === 'missing' && now() - from >= RUN_CREATE_GRACE_MS) return result
    if (now() - from >= limitMs) return { ...result, state: 'timeout' }
    const line = `${[result.state, result.url].filter(Boolean).join(' ')}${result.stuck ?? ''}`
    // The minutes in the note grow: say it once, not at every poll.
    const kind = `${result.state}${result.stuck ? ' stuck' : ''}`
    if (kind !== last) log(line)
    last = kind
    if (moved()) return { ...result, state: 'moved' }
    await sleep(pollMs)
  }
}
