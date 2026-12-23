// BUB-382（第二个提交）：返修软发布并记完回执后，或直接用 review.mjs soft-publish 发布后（BUB-631），看这卷有没有搜法待补（返修改了大意或话题，
// 画像哈希就变了）。搜法要 Haiku worker 写，脚本跑不了模型，所以这里只把待补的组取下来、
// 切好 worker 输入，打印接下来的三步；和旧卷回补走同一条路（scripts/search-phrases/backfill.mjs）。
// 任何失败只告警，不挡发布：服务器的待补清单会一直列着这些组，每日体检也会报。
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export function prepareSearchPhrasesAfterPublish(paperId, workDir, { env = process.env, exec = execFileSync, warn = message => console.error(message) } = {}) {
  if (env.EQB_SKIP_SEARCH_PHRASES_FILL === '1') return { status: 'skipped', reason: 'EQB_SKIP_SEARCH_PHRASES_FILL=1' }
  const dir = path.join(workDir, 'search-phrases')
  const profiles = path.join(dir, 'profiles.jsonl')
  try {
    // 同一个返修目录重跑时，上次 worker 写的 run-*/ 和 out/ 不能混进这次的输入。
    rmSync(dir, { recursive: true, force: true })
    const output = exec(process.execPath, [path.join(root, 'scripts/import-pipeline/review.mjs'), 'search-phrases-pending',
      '--paper', paperId, '--out', profiles], { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 2 * 60 * 1000 })
    const summary = JSON.parse(String(output).trim().split('\n').filter(Boolean).pop())
    if (!summary.groups) return { status: 'none' }
    exec(process.execPath, [path.join(root, 'scripts/search-phrases/backfill.mjs'), 'inputs', profiles, dir, '--shards', '1'],
      { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
    const steps = [
      `按 prompts/group-search-phrases-v1.md 派两个互不相干的 Haiku worker 读 ${path.join(dir, 'in-0.jsonl')}，分别写 ${path.join(dir, 'run-1/out-0.jsonl')} 和 ${path.join(dir, 'run-2/out-0.jsonl')}`,
      `node scripts/search-phrases/backfill.mjs assemble ${profiles} ${dir} ${path.join(dir, 'out')} --generator <模型名>`,
      `node scripts/import-pipeline/review.mjs backfill-search-phrases --dir ${path.join(dir, 'out')}`,
    ]
    warn(`⚠ 这卷有 ${summary.groups} 组搜法待补（没写过，或者大意、话题改了）。接着：\n${steps.map((step, i) => `  ${i + 1}. ${step}`).join('\n')}`)
    return { status: 'pending', groups: summary.groups, dir, steps }
  } catch (error) {
    warn(`⚠ 没取到搜法待补清单（不影响软发布）：${String(error?.message || error).split('\n')[0]}。之后运行 node scripts/import-pipeline/review.mjs search-phrases-pending --paper ${paperId} --out <file>`)
    return { status: 'failed' }
  }
}
