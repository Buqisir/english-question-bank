// Picks the checks `scripts/ship-main.mjs` runs before a push to main.
// Owner 2026-12-06: 推前先小检——改哪里先检哪里，常红的地方重点关注，慢检查留给 CI。
// 起因：6d92b8c4 推 main 后 verify-similar-workbench-swap 红了。它本地 0.08 秒、不装系统依赖
// 就能复现，但按档位挑检查时没被选中（它读 DraftPaperWorkbench.tsx，paper 档不含它）。
// 2026-12-03..06 的 7 次 main 红灯里有 4 次能被这样的秒级检查提前拦下。
// Owner 2026-12-15 定：只跑和改动相关的。原来「CI 中位 ≤5 秒的全部检查」每次都跑（约 190 个），
// 加上页面检查和复跑，本地预检要 13–55 分钟；和改动无关的交给 CI，main 偶尔红一次再修。
//
// These reasons put a registered check on the list:
//   related   it is a changed file, or its source names a changed file
//   pinned    it compares output with a fixed hash or snapshot, and its import graph reaches a
//             changed file: the source never names that file, yet its bytes end up in the hash
//   scans     it lists a directory that holds a changed file
//   frequent  it is on the frequently-red list
//   new       it has no measured duration yet and it changed
//   page      a browser page check that the change reaches (shipMainPageChecks.mjs, BUB-486);
//             always run locally, however slow, and may be a seam script outside the registry
// pinned / scans 起因（BUB-372）：07246f7d 改了嵌进打印 HTML 的字体块，main 上红了三个检查
// （讲评快照、V4 固定哈希、.d.mts 声明对照），源码里都没写改动的文件名，或者超了 related 的时限。
// 固定输出几乎一定会被这类改动打红，所以时限放宽到 pinnedSeconds。
// related checks slower than their limit are listed as deferred to CI, never dropped silently;
// slow frequently-red checks (storage, nck1-publish, promotion) simply stay with CI.
// A split check (verify-ci.mjs splitChecks) is selected or deferred as a whole group.

const MIN_BASENAME_LENGTH = 10

export function splitGroupOf(script, splitChecks) {
  for (const [parent, parts] of Object.entries(splitChecks)) {
    if (script === parent || parts.includes(script)) return { parent, parts: [...parts] }
  }
  return null
}

function basename(file) {
  return file.slice(file.lastIndexOf('/') + 1)
}

// A source names a changed file by its repo path, or by a distinctive file name
// (path.join(...) spellings only carry the file name).
export function referencedChanges(source, changedFiles) {
  return changedFiles.filter((file) => {
    if (source.includes(file)) return true
    const name = basename(file)
    return name.length >= MIN_BASENAME_LENGTH && source.includes(name)
  })
}

// The source holds a full sha256 literal, or hashes its output against a stored snapshot file.
export function pinsOutput(source) {
  return /['"`](?:sha256[:-])?[a-f0-9]{64}['"`]/u.test(source)
    || (/createHash|sha256/iu.test(source) && /snapshots?\.json/iu.test(source))
}

// The fixed value may sit in a test the check starts, or in the parent a split part imports.
const CHECK_FILE = /(?:^|\/)verify-[^/]*\.mjs$|\.test\.mjs$/u

// Changed files under a directory that the source lists. Top-level directories ('app', 'shared')
// do not count: naming them says nothing about the change.
export function scannedChanges(source, changedFiles) {
  if (!/\breaddir(?:Sync)?\s*\(/u.test(source)) return []
  return changedFiles.filter((file) => {
    const segments = file.split('/')
    for (let depth = segments.length - 1; depth >= 2; depth -= 1) {
      const directory = segments.slice(0, depth).join('/')
      const escaped = directory.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      if (new RegExp(`['"\`](?:\\.{1,2}/)*${escaped}/?['"\`]`, 'u').test(source)) return true
    }
    return false
  })
}

export function selectShipChecks({
  changedFiles,
  registered,
  splitChecks = {},
  durations = {},
  frequentlyRed = {},
  required = {},
  readSource,
  importClosure,
  relatedSeconds = 120,
  pinnedSeconds = 240,
  frequentSeconds = 30,
}) {
  if (typeof importClosure !== 'function') throw new TypeError('selectShipChecks needs importClosure')
  const registeredSet = new Set(registered)
  const reasons = new Map()
  const deferred = new Map()
  const add = (script, reason) => {
    if (!reasons.has(script)) reasons.set(script, new Set())
    reasons.get(script).add(reason)
  }
  // Group expansion: a split check is chosen or deferred as all of its registered parts.
  const unitOf = (script) => {
    const group = splitGroupOf(script, splitChecks)
    const members = (group ? group.parts : [script]).filter((member) => registeredSet.has(member))
    return { name: group ? group.parent : script, members }
  }
  const unitSeconds = (members) => {
    let slowest = 0
    for (const member of members) {
      if (!Object.hasOwn(durations, member)) return null
      slowest = Math.max(slowest, durations[member])
    }
    return slowest
  }
  const consider = (script, reason, limit, { reportSlow = true } = {}) => {
    const unit = unitOf(script)
    if (unit.members.length === 0) return
    const seconds = unitSeconds(unit.members)
    if (seconds !== null && seconds > limit) {
      if (!reportSlow) return
      if (!deferred.has(unit.name)) deferred.set(unit.name, { seconds, reasons: new Set() })
      deferred.get(unit.name).reasons.add(reason)
      return
    }
    for (const member of unit.members) add(member, seconds === null ? `${reason}+new` : reason)
  }

  for (const script of registered) {
    if (changedFiles.includes(script)) {
      consider(script, 'related', relatedSeconds)
    }
    const source = readSource(script)
    if (source === null) continue
    if (referencedChanges(source, changedFiles).length > 0) consider(script, 'related', relatedSeconds)
    if (scannedChanges(source, changedFiles).length > 0) consider(script, 'scans', relatedSeconds)
    const reached = importClosure(script)
    if (changedFiles.some((file) => reached.has(file))
      && [script, ...[...reached].filter((file) => CHECK_FILE.test(file))].some((file) => pinsOutput(readSource(file) ?? ''))) {
      consider(script, 'pinned', pinnedSeconds)
    }
  }
  for (const script of Object.keys(frequentlyRed)) {
    const unit = unitOf(script)
    // Slow frequently-red checks stay with CI; they are not news on every push.
    if (unit.members.length > 0) consider(unit.members[0], 'frequent', frequentSeconds, { reportSlow: false })
  }

  // Required page checks run however slow they are; a split one runs as its whole group.
  for (const script of Object.keys(required)) {
    const unit = registeredSet.has(script) ? unitOf(script) : { name: script, members: [script] }
    for (const member of unit.members) add(member, 'page')
  }

  const extra = Object.keys(required).filter((script) => !registeredSet.has(script) && reasons.has(script))
  const selected = [...registered.filter((script) => reasons.has(script)), ...extra]
  for (const script of selected) {
    const group = splitGroupOf(script, splitChecks)
    if (group && deferred.has(group.parent)) deferred.delete(group.parent)
    if (deferred.has(script)) deferred.delete(script)
  }
  return {
    selected,
    reasons: Object.fromEntries(selected.map((script) => [script, [...reasons.get(script)].sort()])),
    deferred: [...deferred.entries()]
      .map(([script, { seconds, reasons: why }]) => ({ script, seconds, reasons: [...why].sort() }))
      .sort((a, b) => a.script.localeCompare(b.script)),
  }
}

// Whether a change needs the app build/typecheck preflight before the checks.
export function needsAppBuild(changedFiles) {
  return changedFiles.some((file) => file.startsWith('app/') || file.startsWith('shared/'))
}
