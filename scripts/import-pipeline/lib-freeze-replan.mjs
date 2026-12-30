// Freezes a repaired bundle's PDFs, dropping an explicit page plan that no longer fits (BUB-551, BUB-682).
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { giveBackCopies } from '../../server/paper-canonical/contentReuse.mjs'
import { PAPER_PAGINATION_PLAN_FILE_NAME, productPlanAuthorization, productPlanVersion } from '../../server/paper-import/paginationPlan.mjs'
import { collectGarbage } from '../../server/paper-import/pdfUpgradePack.mjs'

const jsonText = value => `${JSON.stringify(value, null, 2)}\n`
const fail = message => { throw Object.assign(new Error(`返修停下：${message}`), { code: 'REPAIR_STOPPED' }) }
/** 出 PDF 停下的原因，一行：Chromium 起不来时，它自己写的 FATAL 那行比第一行有用。日志行（整段 JSON）和 Node 的提醒不算。 */
export function freezeReason(stderr) {
  const lines = (stderr ?? '').split('\n').map(line => line.trim())
    .filter(line => line && !/^(?:[A-Za-z0-9]+: )?(?:\{"t":|\(node:\d+\)|\(Use `node )/u.test(line))
  return (lines.find(line => /\bFATAL\b/u.test(line)) ?? lines[0] ?? '没有写原因').slice(0, 300)
}
const lastLine = text => (text ?? '').trim().split('\n').pop()
export const lastJson = stdout => JSON.parse(stdout.trim().split('\n').pop())

// The edition named by a failed parallel freeze («largeNoListening: …») when the fixed-page
// planner found no fitting layout inside its bounded search.
export function unplannableEdition(stderr) {
  const match = /(?:^|\n)([A-Za-z0-9]+): [\s\S]*?未在有界搜索内找到合格的/u.exec(stderr)
  return match?.[1] ?? null
}

export function freezeProducts(args) {
  // This process only waits while the PDFs print, and the printing needs the memory (BUB-767).
  giveBackCopies()
  collectGarbage()
  const run = spawnSync(process.execPath, [path.join(import.meta.dirname, 'freeze-products.mjs'), ...args],
    { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (run.stdout) process.stdout.write(run.stdout)
  if (run.stderr) process.stderr.write(run.stderr)
  return run
}

// The plan's version and page allowance follow the editions still in it; an empty plan is no plan.
export function planWithoutEdition(plan, edition) {
  const { [edition]: _, ...editions } = plan.editions
  if (!Object.keys(editions).length) return null
  const { pageLimitAuthorization: _limit, ...rest } = plan
  if (!['paper-pagination-plan-v5', 'paper-pagination-plan-v6'].includes(plan.schemaVersion)) return { ...rest, editions }
  const schemaVersion = productPlanVersion(editions)
  return { ...rest, schemaVersion, ...productPlanAuthorization(schemaVersion, editions), editions }
}

// BUB-551: an edition's explicit plan in pagination-plan.json is rendered once, with no search.
// A join or a text edit can leave it stale (a box no longer fits). Such an edition loses its
// explicit plan and goes back to automatic planning; the receipt names it. Every other failure
// stays a failure, and nothing is dropped for papers that freeze as they are.
// A large edition that automatic planning cannot fit either may take the one extra page its caller
// declared for this paper (BUB-138); the receipt keeps the failure that allowed it.
export function freezeWithReplan(bundle, pageLimits = {}, freeze = freezeProducts) {
  const replanned = [], extraPages = []
  for (;;) {
    const run = freeze(['--paper-dir', bundle, '--parallel'])
    if (run.status === 0) {
      const { strandedHeadingEditions = [], headingFigureEditions = [], pagesBeforeHeadings = {} } = lastJson(run.stdout)
      return { replanned, extraPages, strandedHeadings: strandedHeadingEditions, headingFigures: headingFigureEditions, pagesBeforeHeadings }
    }
    const edition = unplannableEdition(run.stderr ?? '')
    const planFile = path.join(bundle, PAPER_PAGINATION_PLAN_FILE_NAME)
    const plan = edition && existsSync(planFile) ? JSON.parse(readFileSync(planFile, 'utf8')) : null
    const stale = plan?.editions?.[edition] && !replanned.includes(edition)
    const limit = pageLimits[`${edition}PageLimit`]
    if (!stale && (!limit || extraPages.some(entry => entry.edition === edition))) fail(`重冻 PDF 失败（freeze-products 退出 ${run.status}）：${freezeReason(run.stderr)}`)
    if (stale) {
      const kept = planWithoutEdition(plan, edition)
      if (kept) writeFileSync(planFile, jsonText(kept))
      else rmSync(planFile)
      replanned.push(edition)
    } else {
      const wider = freeze(['--plan-large', '--paper-dir', bundle, '--edition', edition, '--page-limit', String(limit)])
      if (wider.status !== 0) fail(`${edition} 加到 ${limit} 页没有成功：${lastLine(wider.stderr)}`)
      extraPages.push({ ...lastJson(wider.stdout), reason: `默认页数排不下：${/未在有界搜索内找到合格的.*/u.exec(run.stderr.slice(run.stderr.indexOf(`${edition}: `)))[0]}` })
    }
    // A failed freeze keeps the PDFs it had in .products-<id>: printed again, they would be files nobody listed.
    for (const name of readdirSync(bundle)) {
      if (name === 'products' || name.startsWith('.products-')) rmSync(path.join(bundle, name), { recursive: true, force: true })
    }
  }
}
