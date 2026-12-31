// `ship-main --fix-red`：main 的 CI 上真正红了哪些检查。这些检查在 origin/main 上当然也会失败，
// 不能因此当成本机环境问题放过。名单不完整就返回 null，调用方把本地失败一律拦下。
import { VERIFY_WORKER_JOBS } from './verifyWorkflowJobs.mjs'

const SETTLED = /"event":"settled","index":\d+,"script":"([^"]+)","status":(-?\d+)/gu

// verify.yml 里直接跑脚本的步骤（e2e-seams）：步骤名 → 脚本。它们不经 verify-ci，日志里没有 settled 行。
export function workflowStepScripts(workflowSource) {
  const scripts = new Map()
  let name = null
  for (const line of workflowSource.split('\n')) {
    const step = /^\s*- (?:name:\s*(.+?)\s*$)?/u.exec(line)
    if (step) name = step[1] ?? null
    const run = /^\s*run:\s*node\s+(scripts\/(?:verify|smoke)-[\w.-]+\.mjs)\s*$/u.exec(line)
    if (run && name) scripts.set(name, run[1])
  }
  return scripts
}

// 各次尝试（含重跑转绿之前那次）都算：宁可多算，重跑转绿的也要求本分支通过。
// ghJson(endpoint) 和 jobLog(jobId) 读不到时返回 null。branch 给预检分支时，读的是那次预检 Verify。
export function readMainRedScripts(sha, { ghJson, jobLog, splitChecks = {}, workflowSource, branch = 'main' }) {
  const run = ghJson(`actions/workflows/verify.yml/runs?head_sha=${sha}&branch=${encodeURIComponent(branch)}&event=push&per_page=1`)?.workflow_runs?.[0]
  // 还在跑或被取消：没跑到的检查可能也是红的。
  if (!run || run.status !== 'completed' || !['success', 'failure'].includes(run.conclusion)) return null
  const page = ghJson(`actions/runs/${run.id}/jobs?filter=all&per_page=100`)
  if (!page?.jobs || page.total_count > page.jobs.length) return null
  const stepScripts = workflowStepScripts(workflowSource)
  const red = new Set()
  for (const job of page.jobs) {
    // verify 和 e2e 只汇总其他 job 的结果。
    if (!VERIFY_WORKER_JOBS.includes(job.name)) continue
    if (job.conclusion === 'success') continue
    if (job.conclusion !== 'failure') return null
    const found = new Set()
    // 前一个 seam 红了，后面的就不跑：没跑到的也按可能红算。
    const seams = (job.steps ?? []).filter((step) => stepScripts.has(step.name))
    if (seams.some((step) => step.conclusion === 'failure')) {
      for (const step of seams) if (step.conclusion !== 'success') found.add(stepScripts.get(step.name))
    }
    if (found.size === 0) {
      const log = jobLog(job.id)
      // 没有汇总行说明分片中途断了，没跑完的检查不知道红不红。
      if (log === null || !log.includes('===== verify summary =====')) return null
      // 2 = 跳过，同 verify-ci。
      for (const [, script, status] of log.matchAll(SETTLED)) if (status !== '0' && status !== '2') found.add(script)
    }
    // 红在安装、checkout 不干净之类的步骤，对应不到检查。
    if (found.size === 0) return null
    for (const script of found) red.add(script)
  }
  for (const [parent, parts] of Object.entries(splitChecks)) {
    if (parts.some((part) => red.has(part))) red.add(parent)
    if (red.has(parent)) for (const part of parts) red.add(part)
  }
  return red
}
