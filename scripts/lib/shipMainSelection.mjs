// Picks the checks `scripts/ship-main.mjs` runs before a push to main.
// Owner 2026-12-06: 推前先小检——改哪里先检哪里，常红的地方重点关注，慢检查留给 CI。
// 起因：6d92b8c4 推 main 后 verify-similar-workbench-swap 红了。它本地 0.08 秒、不装系统依赖
// 就能复现，但按档位挑检查时没被选中（它读 DraftPaperWorkbench.tsx，paper 档不含它）。
// 2026-12-03..06 的 7 次 main 红灯里有 4 次能被这样的秒级检查提前拦下。
//
// Four reasons put a registered check on the list:
//   quick     its CI median is at most quickSeconds (always run; seconds each)
//   related   it is a changed file, or its source names a changed file
//   frequent  it is on the frequently-red list
//   new       it has no measured duration yet and it changed
//   page      a browser page check that the change reaches (shipMainPageChecks.mjs, BUB-486);
//             always run locally, however slow, and may be a seam script outside the registry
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

export function selectShipChecks({
  changedFiles,
  registered,
  splitChecks = {},
  durations = {},
  frequentlyRed = {},
  required = {},
  readSource,
  quickSeconds = 5,
  relatedSeconds = 120,
  frequentSeconds = 30,
}) {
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
    if (Object.hasOwn(durations, script) && durations[script] <= quickSeconds) add(script, 'quick')
  }
  for (const script of registered) {
    if (changedFiles.includes(script)) {
      consider(script, 'related', relatedSeconds)
      continue
    }
    const source = readSource(script)
    if (source !== null && referencedChanges(source, changedFiles).length > 0) {
      consider(script, 'related', relatedSeconds)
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
