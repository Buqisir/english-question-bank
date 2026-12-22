// Cloud session containers lack two things CI runners have: a PID 1 that collects dead orphans at
// once, and a UTF-8 locale. scripts/cloud-run.py supplies both. Called first by an entry script, this
// replaces the process with the same command under it. A no-op in CI, on a Mac and when already inside.
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const wrapper = path.resolve(import.meta.dirname, '../cloud-run.py')

export const needsCloudRun = ({ env = process.env, platform = process.platform } = {}) =>
  platform === 'linux' && env.CLAUDE_CODE_REMOTE === 'true' && env.EQB_CLOUD_RUN !== '1'

export function enterCloudCheckRuntime() {
  if (!needsCloudRun()) return
  const missing = typeof process.execve !== 'function' ? 'Node 没有 process.execve（要 Node 24）'
    : spawnSync('/usr/bin/env', ['python3', '-c', '']).status !== 0 ? '没有 python3' : null
  if (missing) {
    console.warn(`本机检查环境没补齐：${missing}；smoke-c8-my-space、verify-a3-imposition 可能误红`)
    return
  }
  process.execve('/usr/bin/env', ['env', 'python3', wrapper, process.execPath, ...process.execArgv, ...process.argv.slice(1)], process.env)
}
