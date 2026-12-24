// Freezes a repaired bundle's PDFs, dropping an explicit page plan that no longer fits (BUB-551, BUB-682).
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PAPER_PAGINATION_PLAN_FILE_NAME } from '../../server/paper-import/paginationPlan.mjs'

// The edition named by a failed parallel freeze («largeNoListening: …») when the fixed-page
// planner found no fitting layout inside its bounded search.
export function unplannableEdition(stderr) {
  const match = /(?:^|\n)([A-Za-z0-9]+): [\s\S]*?未在有界搜索内找到合格的/u.exec(stderr)
  return match?.[1] ?? null
}

// BUB-551: an edition's explicit plan in pagination-plan.json is rendered once, with no search.
// A join or a text edit can leave it stale (a box no longer fits). Such an edition loses its
// explicit plan and goes back to automatic planning; the receipt names it. Every other failure
// stays a failure, and nothing is dropped for papers that freeze as they are.
export function freezeWithReplan(bundle) {
  const replanned = []
  for (;;) {
    const run = spawnSync(process.execPath, [path.join(import.meta.dirname, 'freeze-products.mjs'), '--paper-dir', bundle, '--parallel'],
      { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (run.stdout) process.stdout.write(run.stdout)
    if (run.stderr) process.stderr.write(run.stderr)
    if (run.status === 0) {
      const { strandedHeadingEditions = [], pagesBeforeHeadings = {} } = lastJson(run.stdout)
      return { replanned, strandedHeadings: strandedHeadingEditions, pagesBeforeHeadings }
    }
    const edition = unplannableEdition(run.stderr ?? '')
    const planFile = path.join(bundle, PAPER_PAGINATION_PLAN_FILE_NAME)
    const plan = edition && existsSync(planFile) ? JSON.parse(readFileSync(planFile, 'utf8')) : null
    if (!plan?.editions?.[edition] || replanned.includes(edition)) throw Object.assign(new Error(`返修停下：重冻 PDF 失败（freeze-products 退出 ${run.status}）`), { code: 'REPAIR_STOPPED' })
    delete plan.editions[edition]
    writeFileSync(planFile, `${JSON.stringify(plan, null, 2)}\n`)
    replanned.push(edition)
    rmSync(path.join(bundle, 'products'), { recursive: true, force: true })
  }
}

export const lastJson = stdout => JSON.parse(stdout.trim().split('\n').pop())
