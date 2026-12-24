#!/usr/bin/env node
/**
 * Verification: similar-workbench-swap (E7, docs/cuts/similar-workbench-swap/plan.md).
 *
 * Static, source-level assertions only (plan.md 施工要点 6) — the behavioral
 * counterpart (real clicks against a live dev server) is
 * `docs/cuts/similar-workbench-swap/qa/dp2-similar-workbench-swap.mjs`
 * (plan.md 施工要点 7), run separately. This script checks:
 *
 *   1. ⇄ gate: exactly the four v2-supported groupTypes render the ⇄
 *      button; writing (and every other groupType) is gated out entirely.
 *   2. The component has no raw fetch; the service calls hit the per-item
 *      replace route and the per-draft items route.
 *   3. The reorder-suggestion undo snapshot was retired with 排序建议
 *      (DP2-SPEC-2), so it must not come back.
 *   4. The swap drawer reuses `similarPassagesRecipeSummary` (shared with
 *      similar-passages-entry/E6) rather than inventing its own recipe copy.
 *
 * What 替换 / 撤销替换 / 加入 actually do is pressed for real in a browser by
 * verify-draft-save-reconcile.mjs (BUB-628): one replace request per press, undo
 * only over the exact draft it was offered for, 撤销替换 withdrawn by every other
 * edit, 加入 lands right after the seed, never at the end.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

let passed = 0
let failed = 0

function read(relPath) {
  return readFileSync(path.join(rootDir, relPath), 'utf8')
}

function assert(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

const workbench = read('app/src/features/draft-paper/DraftPaperWorkbench.tsx')
const rail = read('app/src/features/draft-paper/DraftPaperRail.tsx')
const draftPapersService = read('app/src/services/draftPapers.ts')

console.log('== 1. ⇄ entry gate: exactly the four v2 groupTypes, writing hidden ==')
{
  const setMatch = workbench.match(/SWAP_SUPPORTED_GROUP_TYPES = new Set<GroupType>\(\[([^\]]+)\]\)/)
  assert('SWAP_SUPPORTED_GROUP_TYPES literal found', Boolean(setMatch), workbench.slice(0, 0))
  const groupTypes = setMatch ? setMatch[1].split(',').map((entry) => entry.trim().replace(/'/g, '')) : []
  assert(
    'gate set is exactly reading/cloze/seven_choices/grammar_cloze (no more, no less)',
    groupTypes.length === 4 &&
      ['reading', 'cloze', 'seven_choices', 'grammar_cloze'].every((groupType) => groupTypes.includes(groupType)),
    `found: ${groupTypes.join(', ')}`,
  )
  assert('writing is not in the gate set', !groupTypes.includes('writing'))
  assert(
    'the ⇄ button JSX is actually gated by SWAP_SUPPORTED_GROUP_TYPES.has(...)',
    /SWAP_SUPPORTED_GROUP_TYPES\.has\(item\.questionGroup\.groupType\)/.test(workbench),
  )
}

console.log('== 2. 替换/加入 go through the service layer, never a bypass fetch ==')
{
  // Every fetch() call in this component must live inside services/draftPapers.ts
  // or services/similarQuestions.ts (imported functions) — the component
  // itself defines zero raw `fetch(` calls, before or after this cut.
  assert('DraftPaperWorkbench.tsx defines no raw fetch( calls of its own', !/(?<!\.)\bfetch\(/.test(workbench))

  assert('replace service uses the per-item replace route', /export async function replaceDraftPaperItem[\s\S]*?\/items\/\$\{encodeURIComponent\(itemId\)\}\/replace/.test(draftPapersService))

  assert(
    'services/draftPapers.ts exposes addGroupToDraftPaper hitting the existing per-draft items route (no server change)',
    /export async function addGroupToDraftPaper[\s\S]*?\/api\/draft-papers\/\$\{encodeURIComponent\(draftPaperId\)\}\/items/.test(draftPapersService),
  )
}

console.log('== 3. Retired undo snapshots stay retired ==')
{
  assert('the retired reorder-suggestion undo snapshot is gone (排序建议 removed, DP2-SPEC-2)', !/clearReorderUndo|reorderUndo/.test(workbench))
}

console.log('== 4. Drawer reuses the shared recipe summary (no invented copy) ==')
{
  assert(
    'DraftPaperWorkbench.tsx imports similarPassagesRecipeSummary from the shared similar-passages module',
    /import \{[^}]*\bsimilarPassagesRecipeSummary\b[^}]*\} from '\.\.\/similar-passages\/SimilarPassagesPanel'/.test(workbench),
  )
  assert(
    'the swap drawer\'s recipeSummary is built from similarPassagesRecipeSummary(...)',
    /recipeSummary(?:: |=\{)similarPassagesRecipeSummary\(/.test(workbench),
  )
  assert(
    'DraftPaperRail.tsx\'s swap drawer takes recipeSummary as a plain prop (no second recipe-copy source)',
    /recipeSummary: string/.test(rail),
  )
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
