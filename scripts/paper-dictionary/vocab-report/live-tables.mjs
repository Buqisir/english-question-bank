// 查线上一份卷缺不缺判，要按线上的判断表，不按这台机器检出的（BUB-634）：检出旧了，会把判好上线的篇又报成缺；
// 在补判的分支上，会说都判过，页面其实还是待核。main 一变绿就部署，所以取最新的 main；取不到才用本机的，由调用的人写明。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseVocabTables } from '../../../server/paper-dictionary/vocabReport.mjs'

/** → { tables, local }：local 为 true 是没取到 main，用的本机检出的表。 */
export function liveVocabTables(rootDir) {
  const git = (...args) => execFileSync('git', args, { cwd: rootDir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  try {
    git('fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main')
    const commit = git('rev-parse', '--verify', 'refs/remotes/origin/main').trim()
    return { tables: parseVocabTables(name => git('show', `${commit}:${name}`)), local: false }
  } catch {
    return { tables: parseVocabTables(name => readFileSync(path.join(rootDir, name), 'utf8')), local: true }
  }
}
export const LOCAL_TABLES = '按本机检出的判断表'
