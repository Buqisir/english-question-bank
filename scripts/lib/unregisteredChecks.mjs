// Which check files nothing runs (BUB-589). A check that is neither in the verify-ci registry nor in a
// workflow goes stale unseen: on 2026-12-22, 27 of the 112 unregistered checks that could run were
// failing. verify-architecture-housekeeping compares this list with scripts/lib/manualChecks.json,
// so a new check has to be registered, or listed there with the reason it stays manual.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const ROOTS = /^(?:scripts|server|shared|app\/src|ops-mcp|deploy)\//u
const CHECK_NAME = /(?:^|\/)(?:verify|smoke)(?:-[^/]*)?\.(?:mjs|py|sh)$|\.test\.(?:mjs|js|ts|tsx|py)$|(?:^|\/)(?:test[-_][^/]*|[^/]*_test)\.py$/u
// These name checks without running them.
const LISTS_ONLY = new Set(['scripts/verify-ci.mjs', 'scripts/verify-ci-pr-plan.mjs',
  'scripts/verify-architecture-housekeeping.mjs', 'scripts/verify-ship-main-selection.mjs',
  'scripts/verify-ship-main-queue.mjs', 'scripts/verify-ship-main-failures.mjs', 'scripts/verify-ship-main-preflight.mjs'])

const withoutComments = (source) => source.split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*|#)/u.test(line)).join('\n')

export function unregisteredChecks({ files, registered, workflowText, read }) {
  const checks = files.filter((file) => ROOTS.test(file) && CHECK_NAME.test(file))
  const byName = new Map()
  for (const file of checks) byName.set(path.posix.basename(file), [...(byName.get(path.posix.basename(file)) ?? []), file])
  // A mention with folders has to match them: verify-import-ops imports ../import-ops/verify.mjs, which
  // says nothing about scripts/paper-dictionary/dict-update/verify.mjs. A bare name counts for its own
  // folder, for the one check that has that name, or for the folder the file also names
  // (verify-ops-mcp joins 'ops-mcp' and 'verify.mjs').
  const mentioned = (from, mention, code) => {
    const sameName = byName.get(path.posix.basename(mention)) ?? []
    const folder = path.posix.dirname(from)
    if (mention.startsWith('.')) return sameName.filter((check) => check === path.posix.join(folder, mention))
    if (mention.includes('/')) return sameName.filter((check) => check === mention || check.endsWith(`/${mention}`))
    const beside = sameName.filter((check) => path.posix.dirname(check) === folder)
    if (beside.length > 0 || sameName.length === 1) return beside.length > 0 ? beside : sameName
    return sameName.filter((check) => code.includes(`'${path.posix.basename(path.posix.dirname(check))}'`))
  }
  const seen = new Set()
  const queue = [...registered, ...checks.filter((file) => workflowText.includes(file))]
  while (queue.length > 0) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    const source = LISTS_ONLY.has(file) ? null : read(file)
    if (source === null) continue
    const code = withoutComments(source)
    for (const [mention] of code.matchAll(/[\w./-]+\.(?:mjs|py|sh|js|tsx?)\b/gu)) {
      queue.push(...mentioned(file, mention, code))
    }
    for (const [, from] of code.matchAll(/from '(\.[^']+)'/gu)) {
      const target = path.posix.join(path.posix.dirname(file), from)
      if (target.startsWith('scripts/lib/')) queue.push(target)
    }
  }
  return checks.filter((file) => !seen.has(file))
}

export function repositoryUnregisteredChecks(rootDir, registered) {
  const git = (...args) => execFileSync('git', args, { cwd: rootDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const files = git('ls-files', '--cached', '--others', '--exclude-standard').split('\n')
    .filter((file) => file && existsSync(path.join(rootDir, file)))
  const read = (file) => (existsSync(path.join(rootDir, file)) ? readFileSync(path.join(rootDir, file), 'utf8') : null)
  return unregisteredChecks({ files, registered, read,
    workflowText: files.filter((file) => file.startsWith('.github/workflows/')).map(read).join('\n') })
}
