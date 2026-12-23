// BUB-384 (Fable 12-11：谁改了画像，谁当场补): after a soft publish has been recorded by its
// caller (fast-import soft-publish step, repair.mjs receipt), embed only the groups the server
// now reports as pending for this paper. Runs after the publish result is persisted, so a slow
// model load or an interrupted run can never turn a finished publish into an UNKNOWN one.
// A failure never fails the publish, but it is never silent either: 68 groups went stale because
// a skipped fill was one stderr line that no batch kept (2026-12). So callers check
// requireSimilarDependency() before they publish anything, and put unfinishedVectorFill() of the
// result into their receipt or output.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const SIMILAR_DEPENDENCY = path.join(root, 'scripts/similar/node_modules/@huggingface/transformers')

const INSTALL = 'npm ci --prefix scripts/similar'
const skipped = env => env.EQB_SKIP_SIMILAR_FILL === '1'

/** Stops before a publish whose vectors could not be filled afterwards. */
export function requireSimilarDependency({ env = process.env, hasDependency = existsSync } = {}) {
  if (skipped(env) || hasDependency(SIMILAR_DEPENDENCY)) return
  throw new Error(`还没有发布：这个目录没装向量依赖，发布后相似篇章会漏补。先运行 ${INSTALL}（在 ${root}），再重跑同一条命令，已上传的版本不用重传；`
    + '确定这次不补，就设 EQB_SKIP_SIMILAR_FILL=1 再跑')
}

/** The commands that still have to run after this fill: [] when nothing is left. */
export function unfinishedVectorFill(fill) {
  if (!fill) return []
  return [fill, fill.listening].flatMap(part => part?.later ?? [])
}

/** A public paper waits for the Owner's own publication, which fills nothing. */
export function vectorFillAfterOwnerPublish(paperId) {
  return { status: 'waiting-owner-publish', later: fillCommands(paperId) }
}

/** Recorded before the fill starts: a run killed during it (up to 30 minutes) must not look complete. */
export function vectorFillStarted(paperId) {
  return { status: 'started', later: fillCommands(paperId) }
}

const fillCommands = paperId => [`node scripts/similar/fill-pending.mjs ${paperId}`,
  `node scripts/similar/fill-pending.mjs ${paperId} --kind listening`]

// env: the caller's Review environment (fast-import passes reviewEnv: origin and agent account
// from the .amp binding), so fill-pending's review.mjs calls reach the same server.
// Fills passage vectors, then listening topic vectors (BUB-475) for the same paper; the passage
// result keeps its old shape, the listening one is under `listening`.
export function fillSimilarVectorsAfterPublish(paperId, { env = process.env, exec = execFileSync, hasDependency = existsSync, warn = message => console.error(message) } = {}) {
  const later = fillCommands(paperId)
  if (skipped(env)) return { status: 'skipped', reason: 'EQB_SKIP_SIMILAR_FILL=1', later }
  if (!hasDependency(SIMILAR_DEPENDENCY)) {
    warn(`⚠ 相似篇章向量没有补算：本机没装向量依赖（${INSTALL}）。之后运行 ${later.join(' 和 ')}`)
    return { status: 'skipped', reason: 'missing-dependency', later }
  }
  const passage = fillKind(paperId, 'passage', { env, exec, warn })
  return { ...passage, listening: fillKind(paperId, 'listening', { env, exec, warn }) }
}

function fillKind(paperId, kind, { env, exec, warn }) {
  const extra = kind === 'passage' ? [] : ['--kind', kind]
  const later = `node scripts/similar/fill-pending.mjs ${paperId}${extra.length ? ` ${extra.join(' ')}` : ''}`
  const what = kind === 'passage' ? '相似篇章向量' : '听力话题向量'
  try {
    const output = exec(process.execPath, [path.join(root, 'scripts/similar/fill-pending.mjs'), paperId, ...extra],
      { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 15 * 60 * 1000 })
    const summary = JSON.parse(String(output).trim().split('\n').filter(Boolean).pop())
    const left = summary.failed?.length > 0 || summary.remaining > 0
    if (left) warn(`⚠ ${what}没有补完（不影响软发布）。之后运行 ${later}`)
    return { status: summary.failed?.length ? 'failed' : 'filled', groups: summary.groups, remaining: summary.remaining,
      ...(left ? { later } : {}) }
  } catch (error) {
    warn(`⚠ ${what}补算失败（不影响软发布）：${String(error?.message || error).split('\n')[0]}。之后运行 ${later}`)
    return { status: 'failed', later }
  }
}
