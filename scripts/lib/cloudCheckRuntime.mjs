// Cloud session containers lack two things CI runners have: a PID 1 that collects dead orphans at
// once, and a UTF-8 locale. scripts/cloud-run.py supplies both. Called first by an entry script, this
// replaces the process with the same command under it. A no-op in CI, on a Mac and when already inside.
import { spawnSync } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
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

// Programs the registered checks run (traced 2026-12-22) and the Ubuntu package of each.
// .agents/setup installs them in a new container; one created earlier keeps its old snapshot, and a
// missing ssh-keygen then failed verify-amp-orb-deploy on main too, so it looked like a machine
// problem (BUB-582). `magick` is not here: it is a wrapper .agents/setup writes, not a package.
export const CHECK_TOOLS = Object.freeze({
  'ssh-keygen': 'openssh-client', sqlite3: 'sqlite3', unzip: 'unzip', zip: 'zip', jq: 'jq',
  ffmpeg: 'ffmpeg', ffprobe: 'ffmpeg', flock: 'util-linux', runuser: 'util-linux', ps: 'procps',
  pdftotext: 'poppler-utils', pdftoppm: 'poppler-utils', pdfinfo: 'poppler-utils', pdfimages: 'poppler-utils',
  soffice: 'libreoffice-writer', python3: 'python3',
})

export function missingTools(tools = Object.keys(CHECK_TOOLS), searchPath = process.env.PATH ?? '') {
  const runnable = (file) => {
    try { accessSync(file, constants.X_OK); return statSync(file).isFile() } catch { return false }
  }
  return tools.filter((tool) => !searchPath.split(path.delimiter).some((dir) => dir && runnable(path.join(dir, tool))))
}

const aptInstall = (packages) => {
  // Another session may be installing in the same container: wait for its lock instead of failing.
  const apt = (...args) => spawnSync('apt-get', ['-o', 'DPkg::Lock::Timeout=120', ...args], {
    stdio: 'ignore', timeout: 600_000, env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
  })
  const first = apt('install', '-y', '-qq', ...packages)
  if (first.status === 0 || first.signal || first.error) return
  // An old container's package index may point at versions the mirror no longer has.
  const update = apt('update', '-qq')
  if (!update.signal && !update.error) apt('install', '-y', '-qq', ...packages)
}

// Cloud session only. Returns the tools still missing after one attempt to install them.
export function ensureCheckTools({ cloud = process.env.CLAUDE_CODE_REMOTE === 'true' && process.platform === 'linux',
  missing = missingTools, install = aptInstall, log = console.log } = {}) {
  const absent = cloud ? missing() : []
  if (absent.length === 0) return []
  const packages = [...new Set(absent.map((tool) => CHECK_TOOLS[tool]))]
  log(`\n本机缺检查要用的程序：${absent.join('、')}；正在装 ${packages.join('、')}`)
  install(packages)
  const still = missing()
  log(still.length === 0 ? '已装好' : `没装上：${still.join('、')}。用到它们的检查会误红，要看 CI 的结果`)
  return still
}
