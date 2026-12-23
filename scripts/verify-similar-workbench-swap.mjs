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
 *   2. 替换 and undo use the same atomic service call with a full
 *      draft precondition and a fresh replacement item ID.
 *   3. Undo-snapshot mutual exclusion: every "other mutation" handler
 *      (moveItem/moveItemToIndex/deleteItem/undoDelete) clears
 *      clearReplaceUndo() (page break, title, student and paper form are
 *      pressed for real in verify-draft-save-reconcile.mjs, BUB-628), and both swap actions (replace/add) clear it
 *      before mutating. The reorder-suggestion undo snapshot was retired
 *      with 排序建议 (DP2-SPEC-2), so it must not come back.
 *   4. The swap drawer reuses `similarPassagesRecipeSummary` (shared with
 *      similar-passages-entry/E6) rather than inventing its own recipe copy.
 *   5. 加入 inserts immediately after the seed item (insertIndex: seedIndex
 *      + 1) — never appends to the volume's end.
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

  const replaceFn = workbench.match(/async function replaceItem[\s\S]*?\n  \}/)?.[0] || ''
  assert('replace goes through one atomic service call', (replaceFn.match(/await replaceDraftPaperItem\(/g) || []).length === 1)
  assert('replace has no separate add/delete/restore calls', !/await (addGroupToDraftPaper|deleteDraftPaperItem|restoreDraftPaperItem)\(/.test(replaceFn))
  assert('replace compares the full expected after-state before offering undo', /observed === expected[\s\S]*setReplaceUndoSnapshot/.test(replaceFn))
  assert('undo uses the same atomic operation and retains its exact precondition', /replaceItem\(snapshot.addedItemId, snapshot.originalGroupId, snapshot.fingerprint\)/.test(workbench))
  assert('replace service uses the per-item replace route', /export async function replaceDraftPaperItem[\s\S]*?\/items\/\$\{encodeURIComponent\(itemId\)\}\/replace/.test(draftPapersService))

  assert(
    'services/draftPapers.ts exposes addGroupToDraftPaper hitting the existing per-draft items route (no server change)',
    /export async function addGroupToDraftPaper[\s\S]*?\/api\/draft-papers\/\$\{encodeURIComponent\(draftPaperId\)\}\/items/.test(draftPapersService),
  )
}

console.log('== 3. Undo-snapshot mutual exclusion (撤销快照互斥) ==')
{
  function fnBody(name) {
    const match = workbench.match(new RegExp(`function ${name}\\([^)]*\\)[^{]*\\{[\\s\\S]*?\\n  \\}`))
    return match ? match[0] : ''
  }
  // 走查卡点 2：删、撤销删 改成 `function x() { return withLayoutSave(() => xNow()) }`，
  // 真正干活（清快照、发请求）的是 xNow；外层只多一层「正在重排」遮罩。两层一起查。
  function bodyWithLayoutSaveDelegate(name) {
    const body = fnBody(name)
    // BUB-376：撤销删除外层换成 `withLayoutSave(async () => { await undoDeleteNow(...); ... })`（连删一起撤销），也认。
    const delegates = body.includes(`withLayoutSave(() => ${name}Now(`)
      || (body.includes('withLayoutSave(async () => {') && body.includes(`await ${name}Now(`))
    return delegates ? `${body}\n${fnBody(`${name}Now`)}` : body
  }
  // BUB-376 第 4 步：左栏原生拖放（handleDrop）退役，目录里的拖动 / Alt+↑↓ 走 moveItemToIndex。
  for (const name of ['moveItem', 'moveItemToIndex']) {
    // BUB-467：移动都经 commitOrder（记一步撤销 + 乐观顺序），由它交给串行排序队列。
    const body = fnBody(name)
    assert(`${name} sends its intent to the serial order queue`, /queueOrder\(/.test(body) || (/commitOrder\(/.test(body) && /queueOrder\(/.test(fnBody('commitOrder'))))
  }
  assert('the order queue clears the replacement undo snapshot', /clearReplaceUndo\(\)/.test(fnBody('queueOrder')))
  assert('the edit entry clears the replacement undo snapshot', /clearReplaceUndo\(\)/.test(fnBody('beginDraftEdit')))
  for (const name of ['deleteItem', 'undoDelete', 'applySwapAdd']) {
    const body = bodyWithLayoutSaveDelegate(name)
    assert(`${name} found`, body.length > 0)
    assert(`${name} clears the replacement undo snapshot via the edit entry`, /beginDraftEdit\(\)/.test(body))
  }
  assert('replacement clears any previous replacement undo snapshot before mutating', /beginDraftEdit\(\)/.test(fnBody('replaceItem')))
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

console.log('== 5. 加入 inserts immediately after the seed (邻插, never at volume end) ==')
{
  const applyAddBody = workbench.match(/async function applySwapAdd[\s\S]*?\n  \}/)?.[0] || ''
  assert('applySwapAdd found', applyAddBody.length > 0)
  assert(
    'applySwapAdd\'s insertIndex is seedIndex + 1 (immediately after the seed item)',
    /insertIndex: seedIndex \+ 1/.test(applyAddBody),
  )
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
