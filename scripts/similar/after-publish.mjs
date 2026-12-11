// BUB-384 (Fable 12-11：谁改了画像，谁当场补): after a soft publish has been recorded by its
// caller (fast-import soft-publish step, repair.mjs receipt), embed only the groups the server
// now reports as pending for this paper. Runs after the publish result is persisted, so a slow
// model load or an interrupted run can never turn a finished publish into an UNKNOWN one.
// Missing model dependencies or any failure only warn: the server keeps listing the groups as
// pending and the daily vector check reports them.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const SIMILAR_DEPENDENCY = path.join(root, 'scripts/similar/node_modules/@huggingface/transformers')

// env: the caller's Review environment (fast-import passes reviewEnv: origin and agent account
// from the .amp binding), so fill-pending's review.mjs calls reach the same server.
// Fills passage vectors, then listening topic vectors (BUB-475) for the same paper; the passage
// result keeps its old shape, the listening one is under `listening`.
export function fillSimilarVectorsAfterPublish(paperId, { env = process.env, exec = execFileSync, hasDependency = existsSync, warn = message => console.error(message) } = {}) {
  const later = `node scripts/similar/fill-pending.mjs ${paperId}`
  if (env.EQB_SKIP_SIMILAR_FILL === '1') return { status: 'skipped', reason: 'EQB_SKIP_SIMILAR_FILL=1', later }
  if (!hasDependency(SIMILAR_DEPENDENCY)) {
    warn(`⚠ 相似篇章向量没有补算：本机没装向量依赖（npm ci --prefix scripts/similar）。之后运行 ${later}（听力再加 --kind listening）`)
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
    if (summary.failed?.length) warn(`⚠ ${what}补算有失败（不影响软发布）。之后运行 ${later}`)
    return { status: summary.failed?.length ? 'failed' : 'filled', groups: summary.groups, remaining: summary.remaining,
      ...(summary.failed?.length ? { later } : {}) }
  } catch (error) {
    warn(`⚠ ${what}补算失败（不影响软发布）：${String(error?.message || error).split('\n')[0]}。之后运行 ${later}`)
    return { status: 'failed', later }
  }
}
