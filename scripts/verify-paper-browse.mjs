#!/usr/bin/env node
// verify-resource: browser-render
/**
 * Verification: paper-browse (刀B 整卷预览页 v1).
 *
 * Static/source checks (see docs/cuts/paper-browse/plan.md for the
 * contract) plus one real-fixture structural check against the actual
 * paper-2026-i paper-asset.
 *
 *  1. App.tsx: shared route seeded from `view=paper-browse` URL
 *     param (boot-read-once pattern, same shape as draftPaperRoute /
 *     mySpaceRouteActive).
 *  2. App.tsx: openPaperBrowse pushes `view=paper-browse&paperId=...` via
 *     history.pushState (never a full reload / location.href).
 *  3. App.tsx: paperBrowseOnBackToWorkbench strips the route params via
 *     history.replaceState — no reload, no location.href assignment.
 *  4. App.tsx: early-return branch renders <PaperBrowsePage ... /> guarded
 *     by paperBrowseRoute.active, alongside the draftPaperRoute /
 *     mySpaceRouteActive / currentPiRoute early-return branches (before
 *     the default workbench return).
 *  5. App.tsx: navigating to draft-paper-workbench / my-space clears
 *     paperBrowseRoute (mutual exclusion between the four routes).
 *  6. App.tsx: the detail page's onOpenPaperBrowse resolves paperId from
 *     paperSurfaceHref, not a new server field.
 *  7. QuestionGroupDetailView.tsx: exactly one new prop
 *     (onOpenPaperBrowse) and one new button ("看整卷"), gated on
 *     `selectedDetail.paperSurfaceHref`; existing detail-page markers
 *     (编辑/删除/加入草稿卷) are untouched. (答案对比统计 dropped from this
 *     list by detail-slim, owner 2026-07-08 — see verify-classic-retire-2.mjs.)
 *  8. PaperBrowsePage.tsx: imports PaperSurface from shared-ui/papersurface
 *     and the five paper-intelligence adapters; renders content.blocks in
 *     document order (no sort/reverse); handles every block type
 *     (partHeading/sectionHeading/instruction/group/pageBreakHint) plus a
 *     default placeholder for anything else; PaperSurface is mounted
 *     read-only (`lectureFocus={null}`, `onFocusIntent={() => {}}`); no
 *     "移出" affordance; exactly one addGroupsToBasket call site (per-card
 *     `[card]`, i.e. no whole-paper aggregate add). [updated by similar-rail
 *     (E2), see item 53+: a second, plan-authorized call site was added for
 *     the 配相似 result list's multi-select "加入草稿卷" — still not a
 *     whole-paper aggregate add, see that item's assertion comment.]
 *  9. Real paper-2026-i paper-asset fixture: every groupType present in
 *     the fixture (reading, sevenChoices, cloze, grammarFill, writing) is
 *     handled by PaperBrowsePage.tsx, and the fixture's block-type
 *     sequence is non-empty and starts with a heading (sanity check that
 *     the "stream blocks in order" contract has real data to prove
 *     itself against).
 * 10. Housekeeping: this script is registered in verify-ci.mjs and marked
 *     `yes` in scripts/README.md (paired, per verify-architecture-
 *     housekeeping.mjs's CI-table / registry-parity guard).
 * 11-14. paper-browse-polish (owner 实测 4 病根修复), anchored on the REAL
 *     paper-960d0f8d fixture (the actual asset the owner play-tested):
 *     11. numeric-stem suppression — a cloze/grammar-fill question whose
 *         stored stem is just its bare questionNo (e.g. stem "56" for
 *         questionNo 56) renders as "" instead of duplicating the "56."
 *         label ("56. 56").
 *     12. old-form grammar-fill blank normalization — 960d0f8d's stored
 *         grammar-fill passage uses the I15 in-passage-editor form
 *         (`56._____`, `57._____(absorb)`); buildGrammarFillPaperView's
 *         rail-mode textMap normalizes it to the `__NN__ (hint)` form
 *         `paperBlankPattern` (shared/papersurface/blankPattern.mjs)
 *         matches, without touching the harness's separate I15 in-passage
 *         adapter (grammarFillAnalysisSurfaceAdapter.ts).
 *     13. writing-block dedup — PaperBrowsePage computes a writingSkipIndices
 *         set (via writingPageModel.mjs's findWritingBlockRange) and does
 *         not render a writing group's own chrome blocks (part/section
 *         heading, instruction, answerBox) a second time at the top level.
 *     14. starter no-double-prefix — buildWritingPageModel does not
 *         re-prefix a continuation starter that already carries its own
 *         "Paragraph N:" prefix (960d0f8d's stored continuationStarters).
 * 15-17. surface-question-policy (owner 验收三反馈修复):
 *     15. PaperSurface.tsx source carries the empty-stem policy (options
 *         collapse onto one line; empty-stem-no-options renders nothing),
 *         plus the real 960d0f8d/2026-i cloze fixtures still produce the
 *         {stem: '', options: [...]} shape that triggers the one-line
 *         branch (the adapter-level half of "source-level ok + adapter-
 *         fed behavioral" per the cut's verify contract).
 *     16. grammar rows suppressed — a real grammarFill question with an
 *         empty stem AND no options (no stored blank.prompt) exists in
 *         the 960d0f8d/2026-i fixtures, the exact data shape that hits
 *         PaperSurface's "return null" branch.
 *     17. Application-letter scaffold — 960d0f8d's real Dear Chris/Yours
 *         paragraphs extract into the answer box's given top/bottom and
 *         are stripped from the passage textMap; 2026-i's application
 *         task has no Dear paragraph at all (an opinion-column submission,
 *         not a letter) — corrects the "2026-i also has a Dear Kate
 *         scaffold" premise floated at cut kickoff, and proves current
 *         (empty-box) behavior is preserved for that shape.
 * 22-25. flow-panel 刀 1（整卷页一页两姿态 — 布局重排 + 讲评栏骨架）:
 *     22. PaperBrowsePage declares a `lectureOpen` boolean state defaulting
 *         to `false` (讲评栏默认收起) and a 讲评 handle button that toggles
 *         it — the handle renders unconditionally (always visible), the
 *         panel + backdrop render only when `lectureOpen`.
 *     23. `buildAnswerRowText` (moved from the撤刀 flow-hover Chunk B,
 *         7c13124) is present with its three key branches: writing groups
 *         return `null` (no answer row at all), no-answerKey-hit groups
 *         fall back to "答案未入库", and matched entries are sorted by
 *         questionNo before joining.
 *     24. [RETIRED by flow-panel 刀 2 — see 26-33 below] The 讲评栏
 *         deep-link ("深读解析" → old解析页) that used to gate on
 *         `card.hasPaperSurfaceAnalysis && card.paperSurfaceHref` is gone;
 *         the 讲评栏 body now renders the full解析面板 in place instead of
 *         linking out. The assertion for this item was removed, not left
 *         red — the behavior it proved no longer exists by design.
 *     25. paperBrowsePage.css: `.paper-browse-shell` no longer centers
 *         itself with `max-width` + `margin: 0 auto` (rail glued to the
 *         viewport edge instead of a centered shell), and a `min-width:
 *         1200px` breakpoint switches the 讲评栏 from a docked third grid
 *         column to a `position: fixed` drawer with a backdrop.
 * 18-21. seven-options-on-paper (owner 2026-07-08 拍板): 七选五卷面在正文
 *        之后渲染 A-G 选项池，纯展示、不参与交互（see
 *        docs/cuts/seven-options-on-paper/plan.md）:
 *     18. `PaperSurfaceProps.optionBank` exists in shared/papersurface/
 *         types.d.ts, and PaperSurface.tsx reads it + renders it ONLY
 *         when non-empty (C1/C2) — source-level checks, plus the new
 *         `PaperSurfaceOptionBank` renderer carries no anchor attribute
 *         and no click handler (C3).
 *     19. Both real PaperSurface mount points (PaperBrowsePage.tsx /
 *         PaperIntelligencePaperSurfaceHarness.tsx) wire `optionBank=`
 *         from the sevenChoices model's existing `.options` field — no
 *         adapter change — and every other groupType/source passes
 *         `undefined` (C4/C5).
 *     20. Real paper-2026-i fixture: `buildSevenChoicesSurfaceModel`'s
 *         `.options` has all 7 A-G entries with non-empty label/text —
 *         proves the non-empty render branch has real data to trigger on.
 *     21. QuestionGroupDetailView.tsx does not import PaperSurface (C6 —
 *         confirms the detail page is genuinely out of this cut's scope,
 *         not just "happens to look unaffected").
 * 26-33. flow-panel 刀 2（点题联动 + 五解析面板搬家统一宽度）:
 *     26. PaperBrowsePage imports the four objective解析面板 and the
 *         continuation four-section panel
 *         (SevenChoicesAnalysisPanel / PaperAssetAnalysisPanel /
 *         ClozeAnalysisPanel / GrammarFillAnalysisPanel /
 *         ContinuationAnalysisPanel), the two analysis adapters
 *         (buildClozeAnalysisSurfaceModel / buildGrammarFillAnalysisSurfaceModel),
 *         and `paperIntelligence.css` (随面板 import 生效, unmodified).
 *     27. `onFocusIntent`/`lectureFocus` on each group's PaperSurface mount
 *         are conditioned on `lectureOpen`: 挑题态 keeps the 刀 1 shape
 *         exactly (`onFocusIntent={... : () => {}}`, `lectureFocus={... :
 *         null}` — the no-op/null branch of the ternary), so PaperSurface
 *         stays read-only/silent whenever the handle is collapsed.
 *     28. Cloze / grammar-fill lecture-analysis fetch stays gated on
 *         `lectureOpen` (`if (!lectureOpen) return`). Writing analysis is
 *         prefetched so a complete application payload can open lecture
 *         from the answer box.
 *     29. `selectLectureQuestion` seeds `evidenceId`/`optionLabel` from the
 *         active group's analysis model (cloze → first non-option-side
 *         evidence row, grammarFill → first evidence row, reading →
 *         supportEvidenceId + answer) — mirrors
 *         `PaperIntelligencePaperSurfaceHarness`'s `request-lecture-focus`
 *         branch.
 *     30. A missing/failed cloze/grammarFill/writing analysis renders
 *         "解析未发布" in the 讲评栏 instead of crashing (graceful
 *         degradation string present in source).
 *     31. The retired 深读解析 deep-link is gone: no `paperSurfaceHref` or
 *         「深读解析」 string remains in PaperBrowsePage.tsx.
 *     32. `paperBrowsePage.css` scopes the五面板 width-normalization to a
 *         `.paper-browse-lecture-analysis` container selector — `pi-*`
 *         rules in `paperIntelligence.css` are not edited by this cut.
 *     33. Real paper-2026-i fixture: `buildClozeAnalysisSurfaceModel` /
 *         `buildGrammarFillAnalysisSurfaceModel` each resolve against the
 *         fixture's cloze/grammar-fill analysis files without throwing —
 *         proves the 按需补拉 adapter calls have real data to run against.
 * 34-38. flow-panel 刀 2 修复轮 (dao2-fix, owner 2026-07-09 实测拍板的两个
 *        卷面显影 parity 缺口):
 *     34. 七选五原文高亮: PaperBrowsePage imports (only-import contract)
 *         `useSevenChoicesPaperHighlights`, wires it with `enabled:
 *         lectureOpen && panelGroupModel?.kind === 'sevenChoices'` and
 *         `leftScrollerRef: scrollerRef` (the whole-paper 卷面容器, per
 *         plan — not a per-group local container).
 *     35. The overlay's render condition mirrors the hook's `enabled` gate
 *         exactly (`panelGroupModel?.kind === 'sevenChoices'`, not just
 *         `marks.length > 0`) — the hook does not clear `marks` on
 *         disable, so a looser render guard would flash a previous 题组's
 *         stale marks when 讲评栏 switches away from 七选五.
 *     36. paperBrowsePage.css never imports the Forbidden
 *         `paperIntelligencePaperSurfaceHarness.css` (where the source
 *         `.pi-seven-blank-overlay`/`.pi-seven-clue-mark*` rules live);
 *         the highlight colors are a hand-copied local rule set under
 *         `.paper-browse-seven-*` class names instead, anchored by
 *         `position: relative` on `.paper-browse-content`.
 *     37. 阅读动线: an effect scrolls the active `[data-paper-evidence-id]`
 *         anchor into view (mirrors
 *         `PaperIntelligencePaperSurfaceHarness.tsx`'s "Auto-scroll active
 *         evidence" effect), gated to `groupModels[...]?.kind ===
 *         'reading'` only — 完形/语法填空 stay "原位型" (证据高亮, no
 *         scroll) and 七选五 stays "混血" (衔接句高亮 via item 34, no
 *         阅读式动线), per the plan's 卷面显影原则.
 *     38. Real paper-2026-i fixture: the sevenChoices model has at least
 *         one chain with non-empty `leftHighlights` — proves the
 *         highlight hook has real geometry data to render against, not
 *         just an always-empty no-op.
 * 39-43. flow-panel 刀 2 修复轮 ③ (阅读跨栏证据动线 — the third dao2-fix
 *        layer, owner 2026-07-09 实测拍板):
 *     39. PaperBrowsePage imports `PaperIntelligenceEvidenceLine` from
 *         `paper-intelligence/preview/paperIntelligenceEvidenceLine`; the
 *         shared connector renders a static relationship, not a draw-in.
 *     40. The component mounts only when 讲评开 AND the current讲评栏
 *         target题组 is a reading group (`lectureOpen && panelGroupModel
 *         ?.kind === 'reading'`) — 卷面显影原则: 完形/语法填空(原位型)只给
 *         证据高亮, 七选五(混血)只给衔接句高亮 (item 34), 写作无证据概念;
 *         none of them mount the cross-column line.
 *     41. Wiring: `containerRef={shellRef}` / `leftScrollerRef={scrollerRef}`
 *         / `rightPanelRef={rightPanelRef}` / `leftSelectorPreset="paper-
 *         surface"` — the shellRef is attached to `.paper-browse-shell`
 *         (already `position: relative`) and rightPanelRef to the 讲评栏
 *         `<aside>`, mirroring the harness's shellRef/leftScrollerRef/
 *         rightPanelRef triple exactly.
 *     42. paperBrowsePage.css hand-copies ONLY the support/trap stroke
 *         palette (grep-confirmed to exist solely in the Forbidden
 *         `paperIntelligencePaperSurfaceHarness.css:684-691`, renamed from
 *         `.pi-ps-harness-shell` to `.paper-browse-shell`) — the base
 *         `.pi-line-overlay`/`.pi-line-path` rules are NOT duplicated
 *         because they already exist unscoped in the already-imported
 *         `paperIntelligence.css`. Neither `PaperBrowsePage.tsx` nor
 *         `paperBrowsePage.css` references the Forbidden harness
 *         stylesheet. A `max-width: 1199.98px` rule hides the line
 *         (owner-authorized narrowing: the 讲评栏 drawer at that breakpoint
 *         detaches from the grid and floats over the卷面, so cross-column
 *         geometry stops making visual sense).
 *     43. Real paper-2026-i fixture: the reading group's
 *         `evidenceKindById` has both 'support' and 'trap' entries —
 *         proves the activeEvidenceKind derivation (which drives the
 *         palette split in item 42) has real data on both branches to
 *         exercise, not just an always-'support' no-op.
 * 44-52. one-sheet-paper (毛边⑤ — 整卷页「一张连续卷」，
 *        docs/cuts/one-sheet-paper/plan.md):
 *     44. PaperBrowsePage computes a `scissorPlan` (useMemo) purely from
 *         per-section group counts (multi-group section → each group gets
 *         its own line; single-group section → its leading 指导语 merges
 *         into the group card) — no hardcoded groupType list.
 *     45. Writing groups are excluded from the DOM scissor-line/merge
 *         machinery (they get a CSS-only sibling-selector line instead,
 *         since their section heading/instruction are already claimed by
 *         the Forbidden `findWritingBlockRange`/WritingPaperPage chrome).
 *     46. `renderGroupCard` renders the `.paper-browse-scissor-line` div
 *         sibling + folds a merged 指导语 in as the card's own first child.
 *     47-48. `.paper-browse-content` is the single sheet (one background/
 *         box-shadow/page-margin padding via the shared --ps-* tokens);
 *         nested PaperSurface/WritingPaperPage chrome (`.ps-surface`/
 *         `.ps-page`/`.pi-writing-page`) is retired (scoped overrides,
 *         source files untouched).
 *     49-50. The dashed scissor-line rule exists; the writing-section line
 *         is CSS-only (sibling selector + `::before` on the Forbidden
 *         `.pi-writing-section` element, no edit to that file).
 *     51-52. Real paper-2026-i fixture: re-running the scissorPlan
 *         algorithm against the real blocks array confirms all four
 *         reading groups get a standalone line each (①-④, before each
 *         article's letter) and the three single-group non-writing
 *         sections (七选五/完形/语法填空) merge their 指导语 into the group
 *         card instead (⑤-⑦; ⑧-⑨ are the two writing sections, covered by
 *         the CSS-only path in items 49-50).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileCanonicalPaper } from '../shared/paper-canonical/compiler.mjs'
import { projectCanonicalPaper } from '../shared/paper-canonical/projector.mjs'
import { resolveCanonicalAuthority } from '../shared/paper-canonical/authority.mjs'
import {
  makeSevenChoicesCanonicalReferenceFixture,
} from '../test-fixtures/paper-canonical/sevenChoicesReferenceFixture.mjs'
import { findWritingBlockRange } from '../app/src/features/paper-intelligence/writingPageModel.mjs'
import { buildPaperAssetSurfaceModel } from '../app/src/features/paper-intelligence/paperAssetSurfaceAdapter.ts'
import { readPaperBrowsePageSource } from './lib/paperBrowsePageSource.mjs'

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

console.log('paper-browse verify: whole-paper preview page (刀B v1)')

const appSrc = read('app/src/App.tsx')
const detailViewSrc = read('app/src/features/question-detail/QuestionGroupDetailView.tsx')
const pageSrc = readPaperBrowsePageSource()
const readingAnchorSrc = read('app/src/features/paper-browse/readingEvidenceAnchor.ts')
const markTextRangeSrc = read('app/src/shared-ui/papersurface/markTextRange.ts')
const evidenceLineSrc = read(
  'app/src/features/paper-intelligence/preview/paperIntelligenceEvidenceLine.tsx',
)
const conciergeGroupCardSrc = read('app/src/concierge/ConciergeGroupCard.tsx')
const verifyCiSrc = read('scripts/verify-ci.mjs')
const readmeSrc = read('scripts/README.md')
const railViewSrc = read('app/src/features/paper-browse/SimilarQuestionsRailView.tsx')
const similarServiceSrc = read('app/src/services/similarQuestions.ts')
const designSrc = read('DESIGN.md')
const asset = JSON.parse(
  read('test-fixtures/retired-paper-assets/paper-2026-i/latest/paper-asset.json'),
)
const lecturePrototypeAsset = JSON.parse(
  read('app/public/paper-assets/paper-mock-gd-2026-m1/latest/paper-asset.json'),
)
const lecturePrototypeAnalysis = JSON.parse(
  read('app/public/paper-assets/paper-mock-gd-2026-m1/latest/analyses/reading-choice-analysis-v1.json'),
)

// ─── 1-5. Whole-paper navigation shares the App route ───

assert(
  'App seeds the single route from the URL and only renders Paper Browse for its view',
  /useState\(parseAppRoute\)/.test(appSrc) &&
    /view:\s*params\.get\('view'\)/.test(appSrc) &&
    /case 'paper-browse': return route\.paperId \? route\.view : null/.test(appSrc) &&
    // 800: room for the draft sheet's route read (BUB-325) before the element.
    /if \(view === 'paper-browse' && route\.paperId\) \{[\s\S]{0,800}<PaperBrowsePage/.test(appSrc),
)
const handlerBody = (name) =>
  appSrc.match(new RegExp(`const ${name} = useCallback\\([\\s\\S]*?\\n  \\}, \\[[^\\]]*\\]\\)`))?.[0] || ''
const openPaperBrowseBody = handlerBody('openPaperBrowse')
const backBody = handlerBody('paperBrowseOnBackToWorkbench')
assert(
  'Paper Browse pushes its view and paperId while return replaces the entry',
  /navigate\('paper-browse', \{\s*paperId,/.test(openPaperBrowseBody) &&
    /navigate\(null, \{[^}]*\}, \{ replace: true \}\)/.test(backBody) &&
    /options\.replace \? 'replaceState' : 'pushState'/.test(appSrc) &&
    // 全站过渡一期（BUB-499）：navigate 交给 commitRoute（换块走过渡，同块同步）。
    /commitRoute\(parseAppRoute\(url\.search\), \{ urgent: Boolean\(options\.returnOrigin\) \}\)/.test(appSrc),
)
assert(
  'Paper Browse route changes do not trigger a reload',
  Boolean(openPaperBrowseBody && backBody) && !/window\.location\.(?:href\s*=|reload\s*\()/.test(openPaperBrowseBody + backBody),
)
assert(
  'Draft and My Space each replace the active view through the same navigation entry',
  handlerBody('openDraftPaperWorkbench').includes("navigate('draft-paper',") &&
    handlerBody('openMySpace').includes("navigate('my-space',"),
)
// BUB-332：整卷页按需加载，App 经 paperBrowsePageLoader 的 lazy 拿 PaperBrowsePage，不再静态引入。
assert(
  'App loads PaperBrowsePage lazily from features/paper-browse',
  /import\s*\{[^}]*\bpaperBrowsePageForLazy\b[^}]*\}\s*from\s*['"]\.\/features\/paper-browse\/paperBrowsePageLoader(?:\.ts)?['"]/.test(appSrc)
    && /const\s+PaperBrowsePage\s*=\s*lazy\(\s*paperBrowsePageForLazy\s*\)/.test(appSrc)
    && !/import\s*\{[^}]*\bPaperBrowsePage\b[^}]*\}\s*from\s*['"]\.\/features\/paper-browse\/PaperBrowsePage['"]/.test(appSrc)
    && /import\(['"]\.\/PaperBrowsePage['"]\)/.test(read('app/src/features/paper-browse/paperBrowsePageLoader.ts')),
)
assert(
  'Paper Browse route branch appears before the default workbench',
  appSrc.includes("if (view === 'paper-browse'") &&
    appSrc.indexOf("if (view === 'paper-browse'") < appSrc.indexOf('<div className="app-shell home-mode-ai">'),
)

// ─── 6. Detail-page entry follows whole-paper Screen admission ───

const openFromDetailBody =
  appSrc.match(
    /const openPaperBrowseFromDetail\s*=\s*useCallback\s*\(\s*\(detail[^{]*\{([\s\S]*?)\n\s*\},\s*\[openPaperBrowse\]\s*,?\s*\)/,
  )?.[1] || ''
assert('openPaperBrowseFromDetail body extracted', openFromDetailBody.length > 0)
assert(
  'openPaperBrowseFromDetail reads canonicalPaperId independently of analysis',
  /detail\.canonicalPaperId/.test(openFromDetailBody) && !/paperSurfaceHref/.test(openFromDetailBody),
  'must use Screen admission, not an analysis URL',
)
assert(
  'openPaperBrowseFromDetail preserves the selected group focus',
  /openPaperBrowse\(paperId, detail\.id\)/.test(openFromDetailBody),
  'must focus the selected canonical group',
)
const hrefHelperSrc = read('app/src/concierge/paperSurfaceHref.ts')
assert(
  'shared href helper parses paperId out of the query string',
  /params\.get\(\s*['"]paperId['"]\s*\)/.test(hrefHelperSrc),
  'paperSurfaceHref.ts does not parse paperId',
)
assert(
  'App.tsx wires onOpenPaperBrowse={openPaperBrowseFromDetail} into QuestionGroupDetailView',
  /onOpenPaperBrowse=\{openPaperBrowseFromDetail\}/.test(appSrc),
  'missing onOpenPaperBrowse prop wiring',
)

// ─── 7. QuestionGroupDetailView.tsx: one prop, one button ───

assert(
  'QuestionGroupDetailView props type declares onOpenPaperBrowse',
  /onOpenPaperBrowse:\s*\(detail:\s*QuestionGroupDetail\)\s*=>\s*void/.test(detailViewSrc),
  'missing onOpenPaperBrowse in props type',
)
// detail-page-redesign (2026-07-15): the plain-substring count grew stale —
// the new「一张纸」degradation placeholder copy (spec 错误与边角: "带去整卷
// 预览指引") legitimately says "看整卷" a few more times as user-facing
// guidance text in error messages, not as additional buttons. Narrowed to
// counting the actual button JSX.
// 构件厂第 4 步（2026-11-13）：换成共用的 Button，图标走 icon 属性，写法是
// <Button tone="strong" icon={<Eye size={16} />} …>看整卷；两种写法都认。
assert(
  'QuestionGroupDetailView renders exactly one 看整卷 button',
  (detailViewSrc.match(/<button[\s\S]{0,120}?>\s*<Eye[^/]*\/>\s*看整卷|<Button\b[^>]*icon=\{<Eye[^/]*\/>\}[\s\S]{0,120}?\}>\s*看整卷/g) || []).length === 1,
  'expected exactly one 看整卷 button element',
)
assert(
  '看整卷 button is gated on selectedDetail.canonicalPaperId',
  /\{selectedDetail\.canonicalPaperId\s*&&\s*\(\s*<[bB]utton[\s\S]*?看整卷/.test(detailViewSrc),
  '看整卷 button is not gated on Screen admission',
)
assert(
  '看整卷 button calls onOpenPaperBrowse(selectedDetail)',
  /onClick=\{\(\)\s*=>\s*onOpenPaperBrowse\(selectedDetail\)\}/.test(detailViewSrc),
  'missing onOpenPaperBrowse(selectedDetail) click handler',
)
// Existing detail-page surfaces this cut must not disturb (classic-retire-2
// contract; this is a light re-check, not a duplicate of that verify).
// 'answerCompareStats' dropped from this list — detail-slim (owner
// 2026-07-08) deletes that surface entirely; verify-classic-retire-2.mjs
// now owns the absence guard for it.
for (const marker of ['编辑', '删除', '加入草稿卷']) {
  assert(
    `QuestionGroupDetailView still contains "${marker}" (untouched by this cut)`,
    detailViewSrc.includes(marker),
    `${marker} missing — detail view scope may have been touched beyond the entry button`,
  )
}

// ─── 8. PaperBrowsePage.tsx source contract ───

assert(
  "PaperBrowsePage imports PaperSurface from '../../shared-ui/papersurface/PaperSurface'",
  /import\s*\{\s*PaperSurface\s*\}\s*from\s*['"]\.\.\/\.\.\/shared-ui\/papersurface\/PaperSurface['"]/.test(
    pageSrc,
  ),
  'missing PaperSurface import',
)
for (const builder of [
  'buildPaperAssetSurfaceModel',
  'buildSevenChoicesSurfaceModel',
  'buildClozePaperView',
  'buildGrammarFillPaperView',
]) {
  assert(
    `PaperBrowsePage imports ${builder} from features/paper-intelligence`,
    new RegExp(`${builder}[\\s\\S]{0,80}from '\\.\\./paper-intelligence/`).test(pageSrc),
    `missing ${builder} import from paper-intelligence`,
  )
}
assert(
  'PaperBrowsePage renders content.blocks in document order (no sort/reverse)',
  /asset\.content\.blocks\.map\(/.test(pageSrc) &&
    !/content\.blocks[\s\S]{0,40}\.(sort|reverse)\(/.test(pageSrc),
  'blocks are not rendered via a plain in-order .map, or are reordered',
)
for (const blockType of ['partHeading', 'sectionHeading', 'instruction', 'group', 'pageBreakHint']) {
  assert(
    `PaperBrowsePage's block switch handles "${blockType}"`,
    new RegExp(`case\\s*['"]${blockType}['"]\\s*:`).test(pageSrc),
    `missing case '${blockType}':`,
  )
}
assert(
  'PaperBrowsePage has a default placeholder branch for unknown block types',
  /default:[\s\S]{0,200}placeholder/.test(pageSrc),
  'missing default placeholder branch',
)
// flow-panel 刀 2: PaperSurface is now interactive in 讲评态 (lectureOpen),
// but 挑题态 must keep the exact 刀 1 read-only shape — the false branch of
// each ternary is still a static no-op/null, not a real handler/focus.
assert(
  'PaperSurface lectureFocus falls back to a static null when the group is not the 讲评栏 target',
  /lectureFocus=\{isPanelGroup\s*\?\s*(?:lectureFocusForSelection|surfaceLectureFocus)\s*:\s*null\}/.test(pageSrc),
  'lectureFocus does not have a static-null fallback branch — 挑题态/non-target groups may leak focus',
)
assert(
  'PaperSurface onFocusIntent falls back to a static no-op when lectureOpen is false',
  /onFocusIntent=\{lectureOpen\s*\?\s*\(intent\)\s*=>\s*handleGroupFocusIntent\(groupId,\s*intent\)\s*:\s*\(\)\s*=>\s*\{\}\}/.test(
    pageSrc,
  ),
  'onFocusIntent does not have a static no-op fallback branch — 挑题态 may be wiring interaction',
)
assert(
  'PaperBrowsePage has no "移出" (remove-from-basket) affordance',
  !pageSrc.includes('移出'),
  '移出 affordance found — out of scope per plan',
)
assert(
  // similar-rail (E2) adds a second, plan-authorized call site (plan point
  // 5: reuse App.addGroupsToBasket for the multi-select "加入草稿卷" in the
  // 配相似 result list). Still no whole-paper aggregate add: the per-card
  // site stays [card] (single group) and the new site is a user-picked
  // subset (`cards`, built from a Set of checkbox selections), never "every
  // group on the page".
  'PaperBrowsePage adds one dock group via DraftAddButton and calls onAddGroupsToBasket only for the similar-rail user-picked subset, no whole-paper aggregate add',
  // 走查第四节第 6 条（Owner 2026-11-14）：每篇的加入换成共用加入键 <DraftAddButton target={card}>（单组、走
  // DraftAddContext），所以 onAddGroupsToBasket 只剩相似栏勾选的那一处；仍然没有整卷一键全加。
  (pageSrc.match(/onAddGroupsToBasket\(/g) || []).length === 1 &&
    /<DraftAddButton target=\{card\}/.test(pageSrc) &&
    /onAddGroupsToBasket\(cards\)/.test(pageSrc),
  'expected per-group <DraftAddButton target={card}> plus exactly one onAddGroupsToBasket(cards) call site (similar-rail multi-select)',
)

// ─── 9. Real paper-2026-i fixture structural check ───

const blockTypes = asset.content.blocks.map((b) => b.type)
assert('paper-2026-i fixture has a non-empty blocks array', blockTypes.length > 0)
assert(
  'paper-2026-i fixture starts with partHeading then sectionHeading (order sanity check)',
  blockTypes[0] === 'partHeading' && blockTypes[1] === 'sectionHeading',
  `got: ${blockTypes.slice(0, 2).join(', ')}`,
)

const groupTypesInFixture = new Set(
  asset.content.blocks
    .filter((b) => b.type === 'group')
    .map((b) => asset.content.groups[b.groupId]?.groupType),
)
assert(
  'paper-2026-i fixture exercises all five known group types',
  ['reading', 'sevenChoices', 'cloze', 'grammarFill', 'writing'].every((t) =>
    groupTypesInFixture.has(t),
  ),
  `fixture group types: ${[...groupTypesInFixture].join(', ')}`,
)
for (const groupType of groupTypesInFixture) {
  assert(
    `PaperBrowsePage source handles fixture groupType "${groupType}"`,
    pageSrc.includes(`group.groupType === '${groupType}'`),
    `missing group.groupType === '${groupType}' branch`,
  )
}

// Fixture also carries an unsupported block type (answerBox) — proves the
// placeholder path has something real to render against, not just cloze/
// grammarFill/writing instruction rows.
assert(
  'paper-2026-i fixture contains a block type PaperBrowsePage does NOT special-case (answerBox)',
  blockTypes.includes('answerBox') && !/case\s*['"]answerBox['"]\s*:/.test(pageSrc),
  'expected answerBox to fall through to the default placeholder',
)

// ─── 10. Housekeeping pairing ───

assert(
  'verify-ci includes verify-paper-browse.mjs',
  verifyCiSrc.includes('scripts/verify-paper-browse.mjs'),
  'missing from scripts/verify-ci.mjs registry',
)
assert(
  'scripts/README.md documents verify-paper-browse.mjs as yes',
  /`verify-paper-browse\.mjs`[^\n]*\|\s*yes\s*\|/.test(readmeSrc),
  'missing or not marked yes in scripts/README.md',
)

// ─── 11-12. Real paper-960d0f8d fixture: numeric-stem suppression +
//            old-form grammar-fill blank normalization ───

const { buildClozePaperView } = await import(
  '../app/src/features/paper-intelligence/clozePaperViewAdapter.ts'
)
const { buildGrammarFillPaperView } = await import(
  '../app/src/features/paper-intelligence/grammarFillPaperViewAdapter.ts'
)
const { buildWritingPageModel, extractApplicationScaffold } = await import(
  '../app/src/features/paper-intelligence/writingPageModel.mjs'
)
const { buildWritingPaperView } = await import(
  '../app/src/features/paper-intelligence/writingPaperViewAdapter.ts'
)

const asset960d0f8d = JSON.parse(
  read('app/public/paper-assets/paper-960d0f8d/latest/paper-asset.json'),
)

// 960d0f8d's real stored data has bare-numeric stems ("56" for questionNo
// 56) — the exact shape that produced the owner-observed "56. 56" bug.
const rawGrammarFillQ56Stem = asset960d0f8d.content.questions['q-960d0f8d-056']?.stem
assert(
  '960d0f8d fixture sanity: stored grammarFill stem is bare numeric "56" (proves the bug had real data to trigger on)',
  rawGrammarFillQ56Stem === '56',
  `got: ${JSON.stringify(rawGrammarFillQ56Stem)}`,
)

const clozeModel960 = buildClozePaperView({
  asset: asset960d0f8d,
  groupId: 'group-960d0f8d-cloze',
})
assert(
  '960d0f8d cloze: numeric-only stems are suppressed to "" (no "41. 41" duplicate)',
  clozeModel960.surfaceData.questions.length > 0 &&
    clozeModel960.surfaceData.questions.every((q) => q.stem === ''),
  JSON.stringify(clozeModel960.surfaceData.questions.map((q) => q.stem)),
)

const grammarFillModel960 = buildGrammarFillPaperView({
  asset: asset960d0f8d,
  groupId: 'group-960d0f8d-grammar-fill',
})
assert(
  '960d0f8d grammarFill: numeric-only stems are suppressed to "" (no "56. 56" duplicate)',
  grammarFillModel960.surfaceData.questions.length > 0 &&
    grammarFillModel960.surfaceData.questions.every((q) => q.stem === ''),
  JSON.stringify(grammarFillModel960.surfaceData.questions.map((q) => q.stem)),
)

const grammarFillParagraphText960 = grammarFillModel960.surfaceData.textMap.paragraphs
  .flatMap((p) => p.sentences.map((s) => s.text))
  .join(' ')
assert(
  '960d0f8d grammarFill: stored old-form blank "56._____" is gone from the canonical textMap',
  !/\d{1,3}\._{2,}/.test(grammarFillParagraphText960),
  grammarFillParagraphText960.slice(0, 120),
)
const grammarFillSemanticBlanks960 = grammarFillModel960.surfaceData.semanticParagraphs
  ?.flatMap((paragraph) => paragraph.sentences)
  .flatMap((sentence) => sentence.nodes)
  .filter((node) => node.type === 'blank')
assert(
  '960d0f8d grammarFill: PaperBrowse model exposes ten canonical semantic blanks',
  grammarFillModel960.normalization?.status === 'ready' &&
    grammarFillSemanticBlanks960?.length === 10,
  JSON.stringify(grammarFillModel960.normalization),
)
assert(
  '960d0f8d grammarFill: canonical blank 57 keeps its single absorb hint',
  grammarFillSemanticBlanks960?.find((blank) => blank.questionNo === '57')?.hint === 'absorb',
  JSON.stringify(grammarFillSemanticBlanks960?.find((blank) => blank.questionNo === '57')),
)

// ─── 13. Real paper-960d0f8d fixture: writing-block dedup ───

const writingGroupBlocks960 = asset960d0f8d.content.blocks
  .map((b, i) => ({ b, i }))
  .filter(({ b }) => b.type === 'group' && asset960d0f8d.content.groups[b.groupId]?.groupType === 'writing')
assert(
  '960d0f8d fixture has two writing groups (application + continuation) to prove dedup against',
  writingGroupBlocks960.length === 2,
  `found ${writingGroupBlocks960.length}`,
)
const writingSkip960 = new Set()
for (const { b } of writingGroupBlocks960) {
  const group = asset960d0f8d.content.groups[b.groupId]
  const range = findWritingBlockRange(asset960d0f8d, group)
  assert(`960d0f8d writing group ${b.groupId}: findWritingBlockRange resolves a range`, Boolean(range))
  for (let i = range.startIdx; i <= range.endIdx; i += 1) {
    if (i !== range.groupIdx) writingSkip960.add(i)
  }
}
assert(
  "PaperBrowsePage.tsx computes a writingSkipIndices set from findWritingBlockRange and skips those indices in the top-level render",
  /findWritingBlockRange/.test(pageSrc) &&
    /writingSkipIndices/.test(pageSrc) &&
    /writingSkipIndices\.has\(index\)/.test(pageSrc),
  'missing writingSkipIndices wiring in PaperBrowsePage.tsx',
)
assert(
  "960d0f8d fixture: writingSkipIndices covers each writing group's answerBox block (no top-level double-render of the answer box)",
  writingGroupBlocks960.every(({ b }) => {
    const idx = asset960d0f8d.content.blocks.findIndex(
      (bl) => bl.type === 'answerBox' && bl.writingTaskId === asset960d0f8d.content.groups[b.groupId].writingTaskId,
    )
    return idx >= 0 && writingSkip960.has(idx)
  }),
)
assert(
  "960d0f8d fixture: writingSkipIndices never includes a writing group's own block index (still rendered once, via the group card)",
  writingGroupBlocks960.every(({ i }) => !writingSkip960.has(i)),
)

// ─── 14. Real paper-960d0f8d fixture: starter no-double-prefix ───

const continuationGroup960 = Object.values(asset960d0f8d.content.groups).find(
  (g) => g.groupType === 'writing' && asset960d0f8d.content.writingTasks?.[g.writingTaskId]?.taskType === 'continuation',
)
const continuationTask960 = asset960d0f8d.content.writingTasks[continuationGroup960.writingTaskId]
assert(
  '960d0f8d fixture sanity: stored continuationStarters already carry their own "Paragraph N:" prefix (the exact shape that used to double-prefix)',
  continuationTask960.continuationStarters.every((s) => /^Paragraph \d+:/.test(s)),
  JSON.stringify(continuationTask960.continuationStarters),
)
const continuationPageModel960 = buildWritingPageModel(asset960d0f8d, continuationGroup960, continuationTask960)
const continuationBox960 = continuationPageModel960.blocks.find((b) => b.kind === 'answerBox')
assert(
  '960d0f8d continuation: answerBox givenTop is NOT double-prefixed ("Paragraph 1: Paragraph 1:")',
  Boolean(continuationBox960) && continuationBox960.givenTop.every((line) => !/^Paragraph \d+:\s*Paragraph \d+:/.test(line)),
  JSON.stringify(continuationBox960?.givenTop),
)
assert(
  '960d0f8d continuation: the stale doubled-prefix instruction block (960d0f8d storage bug) is folded into the answer box, not rendered a second time as a standalone instruction',
  !continuationPageModel960.blocks.some(
    (b) => b.kind === 'instruction' && /Paragraph \d+:\s*Paragraph \d+:/.test(b.text),
  ),
  JSON.stringify(continuationPageModel960.blocks.filter((b) => b.kind === 'instruction').map((b) => b.text)),
)

// ─── 15. surface-question-policy: cloze one-line policy ───

const paperSurfaceSrc = read('app/src/shared-ui/papersurface/PaperSurface.tsx')
const paperSurfaceCssSrc = read('app/src/shared-ui/papersurface/PaperSurface.css')
const legacyPaperBlankRendererSrc = read(
  'app/src/shared-ui/papersurface/legacyPaperBlankRenderer.tsx',
)

assert(
  'PaperSurface.tsx: empty stem + options collapses onto one line (ps-question-options-inline)',
  /!trimmedStem\s*&&\s*hasOptions/.test(paperSurfaceSrc) &&
    paperSurfaceSrc.includes('ps-question-options-inline'),
  'missing the empty-stem + options one-line branch',
)
assert(
  'PaperSurface.css declares .ps-question-options-inline',
  paperSurfaceCssSrc.includes('.ps-question-options-inline'),
  'missing .ps-question-options-inline rule',
)

for (const [label, model] of [
  ['960d0f8d', clozeModel960],
  ['2026-i', buildClozePaperView({ asset, groupId: 'group-2026-i-cloze' })],
]) {
  assert(
    `${label} cloze: every question has empty stem + non-empty options (triggers the one-line branch)`,
    model.surfaceData.questions.length > 0 &&
      model.surfaceData.questions.every((q) => q.stem === '' && q.options.length > 0),
    JSON.stringify(model.surfaceData.questions.map((q) => ({ stem: q.stem, n: q.options.length }))),
  )
}

const canonicalClozeModel2026i = buildClozePaperView({
  asset,
  groupId: 'group-2026-i-cloze',
})
const canonicalClozeBlanks2026i = canonicalClozeModel2026i.surfaceData.semanticParagraphs
  ?.flatMap((paragraph) => paragraph.sentences)
  .flatMap((sentence) => sentence.nodes)
  .filter((node) => node.type === 'blank')
assert(
  'paper-2026-i PaperBrowse cloze model exposes the 15 canonical semantic blanks consumed by PaperSurface',
  canonicalClozeModel2026i.normalization?.status === 'ready' &&
    canonicalClozeBlanks2026i?.length === 15 &&
    canonicalClozeBlanks2026i.every(
      (blank, index) => blank.questionNo === String(41 + index),
    ),
  JSON.stringify({
    normalization: canonicalClozeModel2026i.normalization,
    blankCount: canonicalClozeBlanks2026i?.length,
  }),
)

// ─── 16. surface-question-policy: grammar rows suppressed ───

assert(
  'PaperSurface.tsx: empty stem + no options renders nothing (return null)',
  /!trimmedStem\s*&&\s*!hasOptions[\s\S]{0,40}return null/.test(paperSurfaceSrc),
  'missing the empty-stem + no-options suppression branch',
)

const grammarFillModel2026i = buildGrammarFillPaperView({
  asset,
  groupId: 'group-2026-i-grammar-fill',
})
const suppressedQuestions2026i = grammarFillModel2026i.surfaceData.questions.filter(
  (q) => q.stem === '' && q.options.length === 0,
)
assert(
  '2026-i grammarFill fixture: EVERY question has empty stem + no options (synthetic prompt option retired — hints render in-passage; all rail rows suppressed)',
  suppressedQuestions2026i.length === grammarFillModel2026i.surfaceData.questions.length && grammarFillModel2026i.surfaceData.questions.length > 0,
  JSON.stringify(grammarFillModel2026i.surfaceData.questions.map((q) => ({ no: q.questionNo, stem: q.stem, n: q.options.length }))),
)
const suppressedQuestions960 = grammarFillModel960.surfaceData.questions.filter(
  (q) => q.stem === '' && q.options.length === 0,
)
assert(
  '960d0f8d grammarFill fixture: every question has empty stem + no options (no stored blank.prompt anywhere in this paper)',
  suppressedQuestions960.length === grammarFillModel960.surfaceData.questions.length,
  JSON.stringify(grammarFillModel960.surfaceData.questions.map((q) => ({ no: q.questionNo, stem: q.stem, n: q.options.length }))),
)

// ─── 17. surface-question-policy: application-letter scaffold ───

// 960d0f8d: real Dear Chris / Yours, Li Hua paragraphs.
const appGroup960 = asset960d0f8d.content.groups['group-960d0f8d-writing-application']
const appTask960 = asset960d0f8d.content.writingTasks[appGroup960.writingTaskId]
assert(
  '960d0f8d fixture sanity: application task has a "Dear Chris," paragraph (proves the scaffold has real data to trigger on)',
  (appGroup960.passage?.paragraphs ?? []).some((p) => /^Dear\b.*,?\s*$/.test(p.text.trim())),
)

const scaffold960 = extractApplicationScaffold(appGroup960.passage?.paragraphs ?? [])
assert(
  '960d0f8d application scaffold extracts givenTop = ["Dear Chris,", opening sentence]',
  Boolean(scaffold960) &&
    scaffold960.top.length === 2 &&
    scaffold960.top[0] === 'Dear Chris,' &&
    /^I.m Li Hua/.test(scaffold960.top[1]),
  JSON.stringify(scaffold960?.top),
)
assert(
  '960d0f8d application scaffold extracts givenBottom = ["Yours,", "Li Hua"]',
  Boolean(scaffold960) &&
    scaffold960.bottom.length === 2 &&
    scaffold960.bottom[0] === 'Yours,' &&
    scaffold960.bottom[1] === 'Li Hua',
  JSON.stringify(scaffold960?.bottom),
)

const appPageModel960 = buildWritingPageModel(asset960d0f8d, appGroup960, appTask960)
const appBox960 = appPageModel960.blocks.find((b) => b.kind === 'answerBox')
assert(
  '960d0f8d application answerBox: givenTop/givenBottom carry the extracted scaffold (routed through the existing applicationGiven top/bottom mechanism)',
  Boolean(appBox960) &&
    JSON.stringify(appBox960.givenTop) === JSON.stringify(scaffold960.top) &&
    JSON.stringify(appBox960.givenBottom) === JSON.stringify(scaffold960.bottom),
  JSON.stringify(appBox960),
)

const appPaperView960 = buildWritingPaperView({ asset: asset960d0f8d, groupId: 'group-960d0f8d-writing-application' })
const appPassageText960 = appPaperView960.surfaceData.textMap.paragraphs
  .flatMap((p) => p.sentences.map((s) => s.text))
  .join(' ')
assert(
  '960d0f8d application: "Dear Chris" / "Yours," no longer appear in the passage textMap (scaffold routed into the answer box instead of duplicating in the passage)',
  !/Dear Chris/.test(appPassageText960) && !/\bYours,/.test(appPassageText960),
  appPassageText960,
)

// 2026-i: no Dear paragraph at all — this is an opinion-column submission,
// NOT a letter (corrects the "2026-i also has a Dear Kate scaffold" premise
// floated at cut kickoff). Current (empty-box) behavior must be preserved.
const appGroup2026i = asset.content.groups['group-2026-i-writing-application']
const appTask2026i = asset.content.writingTasks[appGroup2026i.writingTaskId]
assert(
  '2026-i fixture sanity: application task has NO "Dear" paragraph (it is an opinion-column submission, not a letter)',
  !(appGroup2026i.passage?.paragraphs ?? []).some((p) => /^Dear\b/.test(p.text.trim())),
  JSON.stringify((appGroup2026i.passage?.paragraphs ?? []).map((p) => p.text)),
)
assert(
  '2026-i application scaffold extraction returns null (no Dear paragraph to extract)',
  extractApplicationScaffold(appGroup2026i.passage?.paragraphs ?? []) === null,
)
const appPageModel2026i = buildWritingPageModel(asset, appGroup2026i, appTask2026i)
const appBox2026i = appPageModel2026i.blocks.find((b) => b.kind === 'answerBox')
assert(
  '2026-i application answerBox: givenBottom stays empty (current behavior preserved — no scaffold to route)',
  Boolean(appBox2026i) && appBox2026i.givenBottom.length === 0,
  JSON.stringify(appBox2026i),
)

// ─── 18-21. seven-options-on-paper: 七选五 A-G option pool on screen ───

const paperSurfaceTypesSrc = read('shared/papersurface/types.d.ts')
const detailViewSrcForOptionBank = detailViewSrc

assert(
  'shared/papersurface/types.d.ts: PaperSurfaceProps declares optionBank',
  /readonly optionBank\?:\s*ReadonlyArray<PaperQuestionOption>/.test(paperSurfaceTypesSrc),
  'missing optionBank field on PaperSurfaceProps',
)
assert(
  'PaperSurface.tsx destructures optionBank from props',
  /export function PaperSurface\([^)]*\)[\s\S]*?const\s*\{[\s\S]*?\boptionBank\b[\s\S]*?\}\s*=\s*props/.test(
    paperSurfaceSrc,
  ),
  'optionBank is not destructured from props',
)
assert(
  'PaperSurface.tsx renders the option bank only when non-empty (C1/C2)',
  /\{optionBank\s*&&\s*optionBank\.length\s*>\s*0\s*&&\s*\(/.test(paperSurfaceSrc) &&
    /<PaperSurfaceOptionBank\s+options=\{optionBank\}/.test(paperSurfaceSrc),
  'missing the optionBank && optionBank.length > 0 render guard',
)

const optionBankFnBody =
  paperSurfaceSrc.match(/function PaperSurfaceOptionBank\([\s\S]*?\n\}/)?.[0] || ''
assert('PaperSurfaceOptionBank function body extracted', optionBankFnBody.length > 0)
assert(
  'PaperSurfaceOptionBank carries no data-paper-*/data-pi-* anchor attribute (C3)',
  !optionBankFnBody.includes('paperSurfaceAnchorAttrs') && !/data-p[ai]-/.test(optionBankFnBody),
  optionBankFnBody,
)
assert(
  'PaperSurfaceOptionBank has no onClick / focus wiring (C3)',
  !/onClick|onFocusIntent/.test(optionBankFnBody),
  optionBankFnBody,
)
assert(
  'PaperSurface.css declares .ps-option-bank / .ps-option-bank-item',
  paperSurfaceCssSrc.includes('.ps-option-bank') && paperSurfaceCssSrc.includes('.ps-option-bank-item'),
  'missing .ps-option-bank rules',
)

assert(
  "PaperBrowsePage.tsx wires optionBank from entry.model.options for sevenChoices, undefined otherwise (C4/C5)",
  /optionBank=\{entry\.kind === 'sevenChoices' \? entry\.model\.options : undefined\}/.test(pageSrc),
  'missing optionBank wiring in PaperBrowsePage.tsx',
)
// reading-analysis-retire (2026-07-16, A-class re-anchor, rationale): the
// mirrored "PaperIntelligencePaperSurfaceHarness.tsx wires optionBank from
// sevenChoicesModel?.options" assertion that used to live here is retired
// along with the harness (plan.md Scope 步 3) — the assertion above already
// covers the one surviving consumer, PaperBrowsePage.tsx.
assert(
  'PaperIntelligencePaperSurfaceHarness.tsx no longer exists (optionBank wiring retired with it)',
  !existsSync(path.join(rootDir, 'app/src/features/paper-intelligence/PaperIntelligencePaperSurfaceHarness.tsx')),
)

// C6 originally kept the detail page out of PaperSurface scope entirely.
// detail-page-redesign (2026-07-15, spec docs/specs/2026-07-15-detail-page-
// redesign-design.md 数据契约「一张纸」) deliberately brings PaperSurface
// INTO the detail page — a read-only mount, same adapters/data-shape as
// paper-browse (「所见即所印」) — so this assertion flips from "absent" to
// "present, and pinned read-only" (the read-only pinning itself is asserted
// in scripts/verify-detail-redesign.mjs, this repo's dedicated verify for
// this cut; kept as a light presence re-check here since it directly
// contradicts what C6 used to guarantee).
assert(
  'QuestionGroupDetailView.tsx imports PaperSurface (C6 superseded by detail-page-redesign — 一张纸 read-only mount, pinning asserted in verify-detail-redesign.mjs)',
  /from\s*['"][^'"]*shared-ui\/papersurface\/PaperSurface['"]/.test(detailViewSrcForOptionBank),
  'QuestionGroupDetailView.tsx no longer imports PaperSurface',
)

const { buildSevenChoicesSurfaceModel } = await import(
  '../app/src/features/paper-intelligence/sevenChoicesSurfaceAdapter.ts'
)
const sevenChoicesAnalysis2026i = JSON.parse(
  read('test-fixtures/retired-paper-assets/paper-2026-i/latest/analyses/seven-choices-analysis-v1.json'),
)
const sevenChoicesModel2026i = buildSevenChoicesSurfaceModel({
  asset,
  analysis: sevenChoicesAnalysis2026i,
  groupId: 'group-2026-i-seven-choices',
})
assert(
  'paper-2026-i sevenChoices model: .options has all 7 A-G entries with non-empty label/text',
  sevenChoicesModel2026i.options.length === 7 &&
    ['A', 'B', 'C', 'D', 'E', 'F', 'G'].every((label, i) =>
      sevenChoicesModel2026i.options[i]?.label === label && Boolean(sevenChoicesModel2026i.options[i]?.text),
    ),
  JSON.stringify(sevenChoicesModel2026i.options.map((o) => o.label)),
)

const canonicalSevenChoicesFixture =
  makeSevenChoicesCanonicalReferenceFixture('paper-2026-i')
const canonicalSevenChoicesCompilation =
  compileCanonicalPaper(canonicalSevenChoicesFixture.request)
assert(
  'paper-2026-i canonical Seven Choices fixture compiles ready',
  canonicalSevenChoicesCompilation.disposition === 'ready',
  canonicalSevenChoicesCompilation.disposition,
)
const canonicalSevenChoicesProjection = projectCanonicalPaper({
  plan: canonicalSevenChoicesCompilation.artifacts.canonicalPaper.paperPlan,
  groups:
    canonicalSevenChoicesCompilation.artifacts.canonicalPaper.questionGroups,
  sourceCapture: canonicalSevenChoicesCompilation.artifacts.sourceCapture,
  authorityClosure: resolveCanonicalAuthority(
    canonicalSevenChoicesCompilation.artifacts.canonicalPaper.paperPlan
      .authorityRef,
  ).closure,
})
const canonicalSevenChoicesOccurrence =
  canonicalSevenChoicesProjection.nodes.find(
    (node) =>
      node.kind === 'group' && node.familyContractId === 'seven-choices',
  )
assert(
  'paper-2026-i canonical Seven Choices projection exposes one occurrence',
  Boolean(canonicalSevenChoicesOccurrence),
)
const canonicalSevenChoicesConsumption = {
  disposition: 'ready',
  paperId: canonicalSevenChoicesFixture.paperId,
  selections: [{
    mode: 'canonical',
    familyContractId: 'seven-choices',
    groupIds: [canonicalSevenChoicesOccurrence.groupId],
    projectedOccurrences: [canonicalSevenChoicesOccurrence],
  }],
}
const canonicalSevenChoicesModel2026i = buildSevenChoicesSurfaceModel({
  asset: JSON.parse(new TextDecoder().decode(
    canonicalSevenChoicesFixture.sourceAsset,
  )),
  analysis: sevenChoicesAnalysis2026i,
  groupId: canonicalSevenChoicesOccurrence.groupId,
  canonicalConsumption: canonicalSevenChoicesConsumption,
})
for (const canonicalMode of [false, true]) {
  const input = {
    asset: canonicalMode
      ? JSON.parse(new TextDecoder().decode(canonicalSevenChoicesFixture.sourceAsset)) : asset,
    analysis: structuredClone(sevenChoicesAnalysis2026i),
    groupId: canonicalMode ? canonicalSevenChoicesOccurrence.groupId : 'group-2026-i-seven-choices',
    ...(canonicalMode ? { canonicalConsumption: canonicalSevenChoicesConsumption } : {}),
  }
  input.analysis.groups ??= {}
  input.analysis.groups[input.groupId] = {
    selectedLongSentences: [{
      displayText: 'A sentence.', relatedQuestionIds: [], translationZh: '', analysisZh: '',
      underlineRanges: [{ start: 0, end: 1, quote: 'wrong quote' }],
    }],
  }
  const originalError = console.error
  const warnings = []
  let degraded
  try {
    console.error = (...args) => warnings.push(args)
    degraded = buildSevenChoicesSurfaceModel(input)
  } finally {
    console.error = originalError
  }
  const healthy = canonicalMode ? canonicalSevenChoicesModel2026i : sevenChoicesModel2026i
  assert(`sevenChoices bad teaching preserves exam, options and answers (${canonicalMode ? 'canonical' : 'legacy'})`,
    degraded.teachingContent?.unavailable === true && warnings.length === 1
      && JSON.stringify(degraded.surfaceData.textMap) === JSON.stringify(healthy.surfaceData.textMap)
      && JSON.stringify(degraded.surfaceData.questions) === JSON.stringify(healthy.surfaceData.questions)
      && JSON.stringify(degraded.options) === JSON.stringify(healthy.options)
      && JSON.stringify(degraded.chains) === JSON.stringify(healthy.chains)
      && degraded.surfaceData.annotations.length === 0)
}
assert(
  'paper-2026-i canonical Seven Choices model exposes the projected shared-bank identity',
  canonicalSevenChoicesModel2026i.bankIdentity?.bankId
    === canonicalSevenChoicesOccurrence.choices.bankId
    && canonicalSevenChoicesModel2026i.bankIdentity.semanticSignature.length > 0
    && canonicalSevenChoicesModel2026i.bankIdentity.occurrenceSignature.length > 0,
  JSON.stringify(canonicalSevenChoicesModel2026i.bankIdentity),
)
const canonicalBlankQuestionIds =
  canonicalSevenChoicesModel2026i.surfaceData.semanticParagraphs
    .flatMap((paragraph) => paragraph.sentences)
    .flatMap((sentence) => sentence.nodes)
    .filter((node) => node.type === 'blank')
    .map((node) => node.questionId)
const canonicalSurfaceQuestionIds =
  canonicalSevenChoicesModel2026i.surfaceData.questions.map(
    (question) => question.id,
  )
assert(
  'paper-2026-i canonical Seven Choices blank-focus joins expose five ordered semantic blanks backed by the five surface Questions',
  canonicalBlankQuestionIds.length === 5
    && JSON.stringify(canonicalBlankQuestionIds)
      === JSON.stringify(canonicalSurfaceQuestionIds)
    && new Set(
      canonicalSevenChoicesModel2026i.surfaceData.questions.map(
        (question) => String(question.questionNo),
      ),
    ).size === 5,
  JSON.stringify({ canonicalBlankQuestionIds, canonicalSurfaceQuestionIds }),
)

// ─── 22-25. flow-panel 刀 1: 一页两姿态布局 + 讲评栏骨架 ───

const pageCssSrc = read('app/src/features/paper-browse/paperBrowsePage.css')

// BUB-522 跟进（Owner 2026-12-17「讲评栏 UI 很糙」）：讲评栏整栏 zoom 15/14、投屏 zoom 1.6，
// 共享悬停滑块要先把 getBoundingClientRect 的屏幕像素除回容器自己的像素，否则滑块偏右偏大、撑出横向滚动条。
assert('useFluidHover divides measured rects and pointer coords by the container CSS zoom',
  (() => {
    const hookSrc = read('app/src/components/useFluidHover.ts')
    return /currentCSSZoom/.test(hookSrc)
      && /left: \(box\.left - origin\.left\) \/ zoom/.test(hookSrc)
      && /width: box\.width \/ zoom/.test(hookSrc)
      && /\(clientX - origin\.left\) \/ zoom/.test(hookSrc)
  })(),
  'FluidHoverList highlight is measured in zoomed screen pixels')
assert('lecture analysis swaps through the shared ContentSwap and scrolls back in its onSwap frame',
  /<ContentSwap\s+className="paper-browse-lecture-analysis"/.test(pageSrc)
    && /onSwap=\{\(\) => \{[\s\S]{0,400}scrollLectureBackToSwitch\(\)/.test(pageSrc)
    && /\.paper-browse-shell:has\(\.eqb-content-swap__ghost\) \.pi-line-overlay/.test(pageCssSrc)
    && /\.paper-browse-shell:has\(\.eqb-content-swap__ghost\) \.pi-line-offscreen-hint/.test(pageCssSrc)
    && /const wait = doubleClickWaitMs - \(performance\.now\(\) - pointerFocusAtRef\.current\)/.test(pageSrc),
  'question switch in the lecture panel is a one-frame cut (Owner 2026-12-17)')
assert('desktop question clicks focus the lecture at once (no double-click wait)',
  /arbitrateLectureFocus\(\{[\s\S]{0,300}immediate: !lectureSheetViewport/.test(pageSrc),
  'paper question clicks wait 500ms before the lecture changes')
const sevenChoicesAnalysisSrc = read('app/src/features/paper-intelligence/SevenChoicesAnalysisPanel.tsx')
const lectureAnalysisCssSrc = read('app/src/features/paper-intelligence/lectureAnalysisPanels.css')
const paperIntelligenceCssSrc = read('app/src/features/paper-intelligence/paperIntelligence.css')

assert(
  'PaperBrowsePage renders a 讲评 toggle in the topbar actionsSlot unconditionally, including Review Screen',
  /paper-browse-lecture-toggle/.test(pageSrc) &&
    /actionsSlot=\{topbarActionsSlot\}/.test(pageSrc) &&
    /Presentation size=\{16\}/.test(pageSrc) &&
    !/paper-browse-lecture-handle/.test(pageSrc),
  'topbar lecture toggle missing, or the retired right-edge handle remains',
)
assert(
  'Review Screen hides draft and similarity consumer actions while retaining the real renderer',
  /\{!reviewRevision && activeDockGroup && \(\s*<div[^>]+className="paper-browse-group-dock"/.test(pageSrc) &&
    // BUB-522：「配相似」抽成 renderSimilarButton（≥1440 停靠放进栏底固定条，其余宽度照旧包在 .similar-cta 里），
    // 草稿丸在停靠讲评时换成栏底条里的「草稿卷」；三处都先看 reviewRevision。
    /if \(!asset \|\| reviewRevision \|\| !hasActiveQuestion[\s\S]{0,160}return null/.test(pageSrc) &&
    /<div className="similar-cta">\{button\}<\/div>/.test(pageSrc) &&
    /const lectureActionBar = viewportDocked && !projectorActive && !reviewRevision/.test(pageSrc) &&
    /\{!reviewRevision && !showGroupDock && !\(lectureActionBar && lectureOpen\) && \(\s*<Button[\s\S]{0,120}className="basket-chip"/.test(pageSrc),
  'one or more consumer-only actions are still visible in Review Screen',
)
assert(
  'Canonical PaperBrowse QA harness can exercise immutable Review Screen mode',
  /reviewRevision=\{search\.get\('reviewRevision'\) \?\? undefined\}/.test(
    read('app/src/qa/mountCanonicalPaperBrowse.tsx'),
  ),
  'QA harness does not pass reviewRevision through to PaperBrowsePage',
)
assert(
  'PaperBrowsePage opens lecture from the handle and dismisses the entry selection on close',
  /onClick=\{toggleLecturePanel\}/.test(pageSrc) &&
    /if \(lectureOpen\) closeLecturePanel\(\)\s*else setLectureOpen\(true\)/.test(pageSrc) &&
    /function closeLecturePanel\(\)[\s\S]{0,220}setLectureOpen\(false\)\s*setLectureSelection\(null\)/.test(pageSrc),
  'missing the toggle handler',
)
assert(
  'PaperBrowsePage renders the lecture panel and backdrop only when lecture is open and the dictionary panel is absent',
  /\{paperSelection\.dictionaryPanel\s*\?\?\s*\(\(?lectureOpen(?:\s*\|\|\s*lectureLeaving\))?\s*&&\s*\(\s*<aside className="paper-browse-lecture-panel"/.test(pageSrc) &&
    /\{lectureOpen\s*&&\s*!paperSelection\.dictionaryPanel\s*&&\s*<div className="paper-browse-lecture-backdrop"/.test(pageSrc),
  'panel or backdrop missing the lecture and dictionary panel guards',
)

const buildAnswerRowFnBody =
  pageSrc.match(/function buildAnswerRowText\([\s\S]*?\n\}/)?.[0] || ''
assert('buildAnswerRowText function body extracted from PaperBrowsePage.tsx', buildAnswerRowFnBody.length > 0)
assert(
  'buildAnswerRowText: writing groups return null (no answer row at all)',
  /groupType\s*===\s*['"]writing['"]\s*\)\s*return null/.test(buildAnswerRowFnBody),
  buildAnswerRowFnBody,
)
assert(
  'buildAnswerRowText: no-hit groups fall back to "答案未入库"',
  /entries\.length\s*===\s*0\s*\)\s*return\s*['"]答案未入库['"]/.test(buildAnswerRowFnBody),
  buildAnswerRowFnBody,
)
assert(
  'buildAnswerRowText: matched entries sorted by questionNo before joining',
  /\.sort\(\s*\(a,\s*b\)\s*=>\s*a\.questionNo\s*-\s*b\.questionNo\s*\)/.test(buildAnswerRowFnBody) &&
    /\.join\(/.test(buildAnswerRowFnBody),
  buildAnswerRowFnBody,
)

// ─── 26-32. flow-panel 刀 2: 点题联动 + 五解析面板搬家 ───

assert(
  'PaperBrowsePage imports four objective panels and the continuation four-section panel',
  [
    /import\s*\{\s*SevenChoicesAnalysisPanel\s*\}\s*from\s*['"]\.\.\/paper-intelligence\/SevenChoicesAnalysisPanel['"]/,
    /import\s*\{\s*PaperAssetAnalysisPanel\s*\}\s*from\s*['"]\.\.\/paper-intelligence\/PaperAssetAnalysisPanel['"]/,
    /import\s*\{\s*ClozeAnalysisPanel\s*\}\s*from\s*['"]\.\.\/paper-intelligence\/ClozeAnalysisPanel['"]/,
    /import\s*\{\s*GrammarFillAnalysisPanel\s*\}\s*from\s*['"]\.\.\/paper-intelligence\/GrammarFillAnalysisPanel['"]/,
    /import\s*\{\s*ContinuationAnalysisPanel\s*\}\s*from\s*['"]\.\/ContinuationAnalysisPanel['"]/,
  ].every((re) => re.test(pageSrc)),
  'missing an objective or continuation analysis panel import',
)
assert(
  'PaperBrowsePage imports the cloze/grammar-fill analysis adapters + paperIntelligence.css',
  /buildClozeAnalysisSurfaceModel/.test(pageSrc) &&
    /buildGrammarFillAnalysisSurfaceModel/.test(pageSrc) &&
    /import\s*['"]\.\.\/paper-intelligence\/paperIntelligence\.css['"]/.test(pageSrc),
  'missing analysis adapter imports or the paperIntelligence.css import',
)
assert(
  'cloze/grammar-fill lecture-analysis fetch stays gated on lectureOpen',
  /if\s*\(!lectureOpen\)\s*return/.test(pageSrc),
  'missing the lectureOpen early-return guard on the lazy analysis fetch effect',
)
// First-open writing activation and its deferred sidecars are exercised on the
// real Screen route in verify-universal-nck1-publish.mjs.
assert(
  'selectLectureQuestion seeds cloze/grammarFill/reading evidence, mirroring the harness request-lecture-focus branch',
  /lectureEntry\?\.kind\s*===\s*['"]cloze['"]/.test(pageSrc) &&
    /lectureEntry\?\.kind\s*===\s*['"]grammarFill['"]/.test(pageSrc) &&
    /plainEntry\?\.kind\s*===\s*['"]reading['"]/.test(pageSrc) &&
    /supportEvidenceId/.test(pageSrc),
  'missing one or more of the seed branches in selectLectureQuestion',
)
assert(
  '讲评栏 shows "解析未发布" when a cloze/grammarFill/writing analysis is missing/unavailable',
  (pageSrc.match(/解析未发布/g) || []).length >= 3,
  'expected the "解析未发布" fallback string on all three lazily-fetched group types',
)
assert(
  '讲评栏 tells "analysis exists but cannot render" apart from "解析未发布" and leaves a tagged console error (BUB-629)',
  /kind === 'unrenderable'/.test(pageSrc) && /data-lecture-state="unrenderable"/.test(pageSrc)
    && /console\.error\(`\[lecture-unrenderable\]/.test(readFileSync(path.join(rootDir, 'app/src/features/paper-browse/lectureAvailability.ts'), 'utf8')),
  'expected the unrenderable state, its DOM marker and its console tag',
)
assert(
  '深读解析 deep-link is fully retired — no paperSurfaceHref/深读解析 reference remains',
  !/paperSurfaceHref/.test(pageSrc) && !/深读解析/.test(pageSrc),
  'a retired deep-link reference is still present',
)
assert(
  'paperBrowsePage.css normalizes 五面板 width via a .paper-browse-lecture-analysis container selector',
  /\.paper-browse-lecture-analysis\b/.test(pageCssSrc),
  'missing the .paper-browse-lecture-analysis container selector',
)

// Behavioral: the cloze/grammar-fill analysis adapters this cut newly
// wires into the lecture panel actually resolve against the real
// paper-2026-i analysis fixtures (proves the 按需补拉 call has real data
// to run against, not just a source-shape match).
const cloze2026iAsset = JSON.parse(
  read('test-fixtures/retired-paper-assets/paper-2026-i/latest/paper-asset.json'),
)
const cloze2026iAnalysis = JSON.parse(
  read('test-fixtures/retired-paper-assets/paper-2026-i/latest/analyses/cloze-analysis-v1.json'),
)
const grammarFill2026iAnalysis = JSON.parse(
  read('test-fixtures/retired-paper-assets/paper-2026-i/latest/analyses/grammar-fill-analysis-v1.json'),
)
try {
  const { buildClozeAnalysisSurfaceModel } = await import(
    path.join(rootDir, 'app', 'src', 'features', 'paper-intelligence', 'clozeAnalysisSurfaceAdapter.ts')
  )
  const clozeModel = buildClozeAnalysisSurfaceModel({
    asset: cloze2026iAsset,
    analysis: cloze2026iAnalysis,
    groupId: 'group-2026-i-cloze',
  })
  assert(
    'buildClozeAnalysisSurfaceModel resolves against the real paper-2026-i cloze-analysis-v1 fixture',
    Object.keys(clozeModel.analysisByQuestionId).length > 0,
    'analysisByQuestionId is empty',
  )
} catch (e) {
  assert('buildClozeAnalysisSurfaceModel resolves against the real paper-2026-i fixture', false, String(e))
}
try {
  const { buildGrammarFillAnalysisSurfaceModel } = await import(
    path.join(
      rootDir,
      'app',
      'src',
      'features',
      'paper-intelligence',
      'grammarFillAnalysisSurfaceAdapter.ts',
    )
  )
  const grammarFillModel = buildGrammarFillAnalysisSurfaceModel({
    asset: cloze2026iAsset,
    analysis: grammarFill2026iAnalysis,
    groupId: 'group-2026-i-grammar-fill',
  })
  assert(
    'buildGrammarFillAnalysisSurfaceModel resolves against the real paper-2026-i grammar-fill-analysis-v1 fixture',
    Object.keys(grammarFillModel.analysisByQuestionId).length > 0,
    'analysisByQuestionId is empty',
  )
} catch (e) {
  assert(
    'buildGrammarFillAnalysisSurfaceModel resolves against the real paper-2026-i fixture',
    false,
    String(e),
  )
}

// Fixture-shape checks against the real paper-2026-i asset. NOTE (CR
// 刀1): this does NOT execute buildAnswerRowText/buildGroupRangeLabel
// (they are not exported) — it only proves the fixture data the source
// branches consume is present and well-formed. Output-level evidence
// comes from browser QA; an execution-level regression test would need
// the helpers exported first.
const readingGroup2026i = asset.content.groups['group-2026-i-reading-a']
assert(
  '2026-i fixture sanity: a reading group with answerKey entries exists',
  Boolean(readingGroup2026i) &&
    readingGroup2026i.questionIds.some((qid) => asset.answerKey.answers[qid]),
  'fixture missing group-2026-i-reading-a or its answerKey coverage',
)
const writingGroup2026i = Object.values(asset.content.groups).find((g) => g.groupType === 'writing')
assert(
  '2026-i fixture: a writing group exists to prove the no-answer-row branch',
  Boolean(writingGroup2026i),
)

// ─── 34-38. flow-panel 刀 2 修复轮 (dao2-fix): 七选五原文高亮接线 +
//     阅读动线 parity — owner 2026-07-09 实测抓到的两个卷面显影缺口 ───

assert(
  'PaperBrowsePage imports useSevenChoicesPaperHighlights (only-import contract — the hook file itself is untouched)',
  /import\s*\{\s*useSevenChoicesPaperHighlights\s*\}\s*from\s*['"]\.\.\/paper-intelligence\/useSevenChoicesPaperHighlights\.ts['"]/.test(
    pageSrc,
  ),
  'missing the useSevenChoicesPaperHighlights import',
)
assert(
  'useSevenChoicesPaperHighlights is enabled only when 讲评栏当前面板组是七选五, scoped to the whole-paper scroller',
  /enabled:\s*lectureOpen\s*&&\s*panelGroupModel\?\.kind\s*===\s*['"]sevenChoices['"]/.test(pageSrc) &&
    /leftScrollerRef:\s*scrollerRef/.test(pageSrc),
  'missing the lectureOpen+sevenChoices enabled gate or the scrollerRef wiring',
)
assert(
  '小卡标记晚到会把字往后挪：七选五线索色块跟着重量 (BUB-647)',
  /layoutKey:\s*readingCards\.marks/.test(pageSrc),
  'the clue blocks no longer re-measure when reading-card marks arrive',
)
assert(
  '七选五高亮覆盖层的渲染门控与 hook 的 enabled 同款 (panelGroupModel?.kind, not just marks.length) — avoids a stale-marks ghost overlay after switching to another 题组',
  /lectureOpen\s*&&\s*panelGroupModel\?\.kind\s*===\s*['"]sevenChoices['"]\s*&&\s*sevenChoiceOverlay\.marks\.length\s*>\s*0/.test(
    pageSrc,
  ),
  'overlay render condition does not match the enabled gate — risk of ghost marks from a previous group',
)
assert(
  'paperBrowsePage.css never imports the Forbidden paperIntelligencePaperSurfaceHarness.css (colors come from the shared paperSurfaceLectureHighlights.css instead — flow-panel 刀 3)',
  !/paperIntelligencePaperSurfaceHarness\.css/.test(pageSrc),
  'PaperBrowsePage.tsx imports the harness-only stylesheet — Forbidden scope violation',
)
// flow-panel 刀 3: the .paper-browse-seven-blank-overlay / .paper-browse-
// seven-clue-mark rules moved out of paperBrowsePage.css into the shared
// paperSurfaceLectureHighlights.css (single source with the harness's
// equivalent .pi-seven-* marks) — check the shared file directly, plus
// that paperBrowsePage.css actually @imports it. .paper-browse-content's
// own position:relative anchor stays page-local (not part of the shared
// file) and is still checked against pageCssSrc.
const lectureHighlightsCssSrc = read(
  'app/src/features/paper-intelligence/paperSurfaceLectureHighlights.css',
)
assert(
  'paperBrowsePage.css @imports the shared paperSurfaceLectureHighlights.css',
  /@import\s*["']\.\.\/paper-intelligence\/paperSurfaceLectureHighlights\.css["']/.test(pageCssSrc),
  'missing the @import of the shared highlights stylesheet',
)
assert(
  'shared paperSurfaceLectureHighlights.css defines the .paper-browse-seven-blank-overlay and .paper-browse-seven-clue-mark rules (the retired .pi-seven-* half went with BUB-670)',
  /\.paper-browse-seven-blank-overlay\s*\{[^}]*position:\s*absolute/.test(
    lectureHighlightsCssSrc,
  ) &&
    /\.paper-browse-seven-clue-mark\s*\{[^}]*position:\s*absolute/.test(
      lectureHighlightsCssSrc,
    ),
  'missing the overlay/mark rules in the shared stylesheet',
)
assert(
  'paperBrowsePage.css no longer hand-copies .paper-browse-seven-blank-overlay / .paper-browse-seven-clue-mark itself (moved to the shared file, not duplicated)',
  !/\.paper-browse-seven-blank-overlay\s*\{/.test(pageCssSrc) &&
    !/\.paper-browse-seven-clue-mark\s*\{/.test(pageCssSrc),
  'paperBrowsePage.css still declares these rules locally — not a single source',
)
assert(
  '.paper-browse-content establishes position: relative for the shared overlay to anchor against (page-local, stays in paperBrowsePage.css)',
  /\.paper-browse-content(?:,\s*\.paper-browse-skeleton-content)?\s*\{[^}]*position:\s*relative/.test(pageCssSrc),
  'missing the position: relative anchor on .paper-browse-content',
)
assert(
  'paper-2026-i sevenChoices model: at least one chain has non-empty leftHighlights ranges (proves the highlight hook has real geometry data to consume, not just an empty-marks no-op)',
  sevenChoicesModel2026i.chains.length > 0 &&
    sevenChoicesModel2026i.chains.some((chain) => chain.leftHighlights.length > 0),
  'no chain has leftHighlights — useSevenChoicesPaperHighlights would always render zero marks for this fixture',
)
assert(
  '阅读动线: an effect scrolls the active [data-paper-evidence-id] anchor into view, gated to reading groups only (完形/语法填空/七选五 stay 原位/混血 per 卷面显影原则, no scroll)',
  /data-paper-evidence-id/.test(pageSrc) &&
    /groupModels\[lectureSelection\.groupId\]\?\.kind\s*!==\s*['"]reading['"]\)\s*return/.test(pageSrc),
  'missing the evidence-scroll effect, or it is not gated to reading-only groups',
)
assert(
  '阅读动线 effect uses immediate high-frequency navigation',
  /scrollIntoView\(\{[^}]*behavior:\s*['"]auto['"]/.test(pageSrc) &&
    !/scrollBehavior\(\)/.test(pageSrc),
  'the evidence-scroll effect still animates a frequent navigation jump',
)

assert(
  'Paper Browse rail navigation has no long-distance rAF scroll animation',
  !/Math\.min\(520/.test(pageSrc) &&
    !/requestAnimationFrame\(animate\)/.test(pageSrc),
  'the long-distance custom scroll animation is still present',
)

assert(
  'Paper Browse shell does not animate grid-template-columns',
  !/transition:\s*grid-template-columns/.test(pageCssSrc),
  'layout-driving grid-template-columns transition is still present',
)

assert(
  'Evidence connector stays static instead of replaying a draw-in class',
  !/pi-line-path--animated/.test(evidenceLineSrc) &&
    !/pi-line-draw|stroke-dashoffset/.test(paperIntelligenceCssSrc),
  'evidence line still attaches an animated class',
)

assert(
  '七选五跳卡使用静态打开态，不再重播 900ms attention keyframe',
  !/data-jumped/.test(sevenChoicesAnalysisSrc) &&
    !/pi-seven-card-jump|data-jumped/.test(lectureAnalysisCssSrc),
  'the replayed seven-choices jump animation is still present',
)

assert(
  'paperBrowsePage.css: .paper-browse-shell is not centered via max-width + margin auto (rail glued to viewport edge)',
  /\.paper-browse-shell(?:,\s*\.paper-browse-skeleton-shell)?\s*\{[^}]*\}/.exec(pageCssSrc) &&
    !/\.paper-browse-shell(?:,\s*\.paper-browse-skeleton-shell)?\s*\{[^}]*max-width[^}]*\}/.test(pageCssSrc),
  'shell rule still constrains max-width — rail would stay centered, not edge-glued',
)
assert(
  'paperBrowsePage.css: a min-width: 1440px breakpoint docks notes without squeezing the 794px paper',
  /@media \(min-width: 1440px\)\s*\{\s*\.paper-browse-lecture-panel\s*\{[^}]*position:\s*sticky/.test(
    pageCssSrc,
  ),
  'missing the docked (sticky) desktop lecture panel rule',
)
assert(
  'paperBrowsePage.css: below 1440px the lecture panel is a fixed drawer with a backdrop',
  /@media \(max-width: 1439\.98px\)\s*\{\s*\.paper-browse-lecture-panel\s*\{[^}]*position:\s*fixed/.test(
    pageCssSrc,
  ) && pageCssSrc.includes('.paper-browse-lecture-backdrop'),
  'missing the narrow-viewport fixed-drawer + backdrop rule',
)

// ─── 39-43. flow-panel 刀 2 修复轮 ③: 阅读跨栏证据动线 ───

assert(
  'PaperBrowsePage imports PaperIntelligenceEvidenceLine (only-import contract — component + geometry untouched)',
  /import\s*\{\s*PaperIntelligenceEvidenceLine\s*\}\s*from\s*['"]\.\.\/paper-intelligence\/preview\/paperIntelligenceEvidenceLine['"]/.test(
    pageSrc,
  ),
  'missing the PaperIntelligenceEvidenceLine import',
)
assert(
  'PaperIntelligenceEvidenceLine mounts only when 讲评开 AND the panel目标题组是阅读题组 (卷面显影原则: 完形/语法填空/七选五/写作 do not get the motion line)',
  /\{lectureOpen[\s\S]{0,160}panelGroupModel\?\.kind\s*===\s*['"]reading['"][\s\S]{0,220}<PaperIntelligenceEvidenceLine/.test(
    pageSrc,
  ),
  'evidence line render condition is missing or not gated to lectureOpen+reading',
)
assert(
  'Canonical Reading restores one exact page-local evidence anchor before mounting the shared connector (no PaperSurface contract change)',
  /= mountCanonicalReadingEvidenceAnchor\(card, /.test(pageSrc) &&
    /\.ps-canonical-reading \[data-canonical-content-node-id\]/.test(readingAnchorSrc) &&
    /mark\.setAttribute\('data-paper-evidence-id', evidenceId\)/.test(markTextRangeSrc) &&
    /readingEvidenceAnchorReadyId === readingEvidenceLineContext\.evidenceId/.test(pageSrc),
  'missing the Canonical Reading quote anchor bridge or connector-ready gate',
)
assert(
  'PaperIntelligenceEvidenceLine wired with shellRef/scrollerRef/rightPanelRef + leftSelectorPreset="paper-surface"',
  /containerRef=\{shellRef\}/.test(pageSrc) &&
    /leftScrollerRef=\{scrollerRef\}/.test(pageSrc) &&
    /rightPanelRef=\{rightPanelRef\}/.test(pageSrc) &&
    /leftSelectorPreset="paper-surface"/.test(pageSrc),
  'missing one or more of the containerRef/leftScrollerRef/rightPanelRef/leftSelectorPreset props',
)
assert(
  'PaperIntelligenceEvidenceLine recomputes on document scroll so its endpoint follows the sticky lecture panel',
  /window\.addEventListener\('scroll', handler, \{ passive: true \}\)/.test(evidenceLineSrc) &&
    /window\.removeEventListener\('scroll', handler\)/.test(evidenceLineSrc),
  'missing the passive window scroll listener or its cleanup',
)
assert(
  '.paper-browse-shell carries ref={shellRef} and the 讲评栏 <aside> carries ref={rightPanelRef}',
  /className=\{`paper-browse-shell[\s\S]{0,120}`\}\s*\n\s*ref=\{shellRef\}/.test(pageSrc) &&
    /<aside className="paper-browse-lecture-panel" aria-label="讲评" ref=\{rightPanelRef\}[\s>]/.test(pageSrc),
  'shellRef or rightPanelRef is not attached to the expected DOM node',
)
assert(
  'PaperBrowsePage.tsx does not import the Forbidden paperIntelligencePaperSurfaceHarness.css (no such import statement)',
  !/import\s*['"][^'"]*paperIntelligencePaperSurfaceHarness\.css['"]/.test(pageSrc),
  'a Forbidden stylesheet import leaked into PaperBrowsePage.tsx',
)
assert(
  'paperBrowsePage.css does not @import the Forbidden paperIntelligencePaperSurfaceHarness.css (a plain source-comment citation of the file as a hand-copy origin is fine)',
  !/@import[^;]*paperIntelligencePaperSurfaceHarness\.css/.test(pageCssSrc),
  'a Forbidden stylesheet @import leaked into paperBrowsePage.css',
)
// flow-panel 刀 3: the .paper-browse-shell-scoped support/trap stroke
// palette moved out of paperBrowsePage.css into the shared
// paperSurfaceLectureHighlights.css — check the shared file, plus that
// pageCssSrc no longer duplicates it.
assert(
  'shared paperSurfaceLectureHighlights.css carries the support/trap stroke palette scoped to .paper-browse-shell (the retired .pi-ps-harness-shell scope went with BUB-670)',
  /\.paper-browse-shell \.pi-line-path--support[\s\S]{0,200}stroke:\s*rgba\(var\(--eqb-color-success-rgb\),\s*0\.55\)/.test(
    lectureHighlightsCssSrc,
  ) &&
    /\.paper-browse-shell \.pi-line-path--trap[\s\S]{0,200}stroke:\s*rgba\(var\(--eqb-color-warning-rgb\),\s*0\.6\)/.test(
      lectureHighlightsCssSrc,
    ),
  'missing one or more of the support/trap palette rules in the shared stylesheet',
)
assert(
  'paperBrowsePage.css no longer hand-copies the support/trap stroke palette itself (moved to the shared file, not duplicated)',
  !/\.paper-browse-shell \.pi-line-path--support/.test(pageCssSrc) &&
    !/\.paper-browse-shell \.pi-line-path--trap/.test(pageCssSrc),
  'paperBrowsePage.css still declares the support/trap palette locally — not a single source',
)
// reading-analysis-retire (2026-07-16, A-class re-anchor, rationale): the
// two assertions that used to read `paperIntelligencePaperSurfaceHarness.css`
// here (its shared-file @import + its option-card/jump-chip selector) are
// retired along with that stylesheet and its sole consumer, the harness
// (plan.md Scope 步 3). `paperSurfaceLectureHighlights.css` is the shared
// single source of truth these rules moved INTO — its half of the contract
// is still fully checked above (@import + selector assertions against
// `lectureHighlightsCssSrc`); only the now-deleted second consumer's mirror
// checks are dropped.
assert(
  'paperIntelligencePaperSurfaceHarness.css no longer exists (its half of the shared-stylesheet contract retired with it)',
  !existsSync(path.join(rootDir, 'app/src/features/paper-intelligence/paperIntelligencePaperSurfaceHarness.css')),
)
assert(
  'paperBrowsePage.css hides the evidence line below the 1440px docked breakpoint (drawer geometry is not meaningful)',
  /@media \(max-width: 1439\.98px\)\s*\{\s*\.paper-browse-shell \.pi-line-overlay\s*\{\s*display:\s*none/.test(
    pageCssSrc,
  ),
  'missing the narrow-viewport display:none rule for .paper-browse-shell .pi-line-overlay',
)
assert(
  'paper-2026-i reading group evidenceKindById has both support and trap entries (real data for the activeEvidenceKind palette split)',
  (() => {
    const readingModel2026i = buildPaperAssetSurfaceModel({
      asset,
      analysis: JSON.parse(
        read('test-fixtures/retired-paper-assets/paper-2026-i/latest/analyses/reading-choice-analysis-v1.json'),
      ),
      groupId: 'group-2026-i-reading-a',
    })
    const kinds = new Set(Object.values(readingModel2026i.evidenceKindById))
    return kinds.has('support') && kinds.has('trap')
  })(),
  'reading group evidenceKindById does not exercise both support and trap kinds',
)

// ─── 44-56. flow-panel 刀 3: 入口带态 + 链接迁移 + URL/popstate + 样式抽
//     共享 + 小尾巴 ───

console.log('\n-- 44-56. flow-panel 刀 3 --')

// 44-46. App.tsx: paperBrowseRoute URL contract extended with
// questionId/lecture; openPaperBrowse takes an options bag; popstate
// listener replays the boot-read parse.
assert(
  'App.tsx boot-reads questionId/lecture into paperBrowseRoute (刀 3 URL contract extension)',
  /questionId:\s*params\.get\(\s*['"]questionId['"]\s*\)/.test(appSrc) &&
    /lecture:\s*params\.get\(\s*['"]lecture['"]\s*\)\s*===\s*['"]1['"]/.test(appSrc),
  'missing questionId/lecture boot-read on paperBrowseRoute',
)
assert(
  'openPaperBrowse clears reviewRevision and writes the question focus and lecture/similar route',
  /questionId: options\?\.questionId \|\| null/.test(openPaperBrowseBody) &&
    /reviewRevision: null/.test(openPaperBrowseBody) &&
    /lecture: options\?\.lecture \? '1' : null/.test(openPaperBrowseBody) &&
    /similar: options\?\.lecture && options\.similar \? '1' : null/.test(openPaperBrowseBody),
  'openPaperBrowse does not accept/thread the options bag',
)
assert(
  'App.tsx defines openPaperBrowseLectureFromDetail (detail-page 看解析 SPA fast-path, opens 讲评态 with questionId)',
  /const openPaperBrowseLectureFromDetail\s*=\s*useCallback/.test(appSrc) &&
    /openPaperBrowse\(paperId,\s*groupId,\s*\{\s*questionId,\s*lecture:\s*true\s*\}\)/.test(appSrc),
  'missing openPaperBrowseLectureFromDetail or it does not open 讲评态',
)
assert(
  'App.tsx wires onOpenPaperBrowseLecture={openPaperBrowseLectureFromDetail} into QuestionGroupDetailView',
  /onOpenPaperBrowseLecture=\{openPaperBrowseLectureFromDetail\}/.test(appSrc),
  'missing onOpenPaperBrowseLecture prop wiring',
)
assert(
  'App.tsx passes questionId/lecture through to <PaperBrowsePage>',
  /questionId=\{route\.questionId\}/.test(appSrc) &&
    /lecture=\{route\.lecture\}/.test(appSrc),
  'missing questionId/lecture prop pass-through to PaperBrowsePage',
)
const popstateBody = appSrc.match(/function onPopState\(\) \{([\s\S]*?)\n    \}/)?.[1] || ''
assert(
  'App.tsx uses the shared parser on browser Back/Forward',
  /window\.addEventListener\('popstate', onPopState\)/.test(appSrc) &&
    /const next = parseAppRoute\(\)[\s\S]{0,240}commitRoute\(next,/.test(popstateBody) &&
    /case 'admin': return isOwnerView \? route\.view : null/.test(appSrc) &&
    /const adminRouteActive = view === 'admin'/.test(appSrc),
  'missing popstate route sync or admin permission gate',
)
// reading-analysis-retire (2026-07-16, A-class re-anchor, rationale): the
// popstate handler's `view === 'paper-intelligence' || view ===
// 'reading-analysis'` full-reload short-circuit is retired along with both
// routes (plan.md Scope 步 1) — neither route pushes a history entry a user
// could Back/Forward into any more, so there is nothing left for popstate to
// fall back on. The self-heal contract that replaces it lives at BOOT, in
// main.tsx, via `history.replaceState` (so the broken URL never enters
// history in the first place): re-anchor the assertion there instead.
const mainSrc = read('app/src/main.tsx')
assert(
  'App.tsx no longer short-circuits popstate on the retired paper-intelligence/reading-analysis views',
  !/view\s*===\s*['"]paper-intelligence['"]\s*\|\|\s*view\s*===\s*['"]reading-analysis['"]/.test(appSrc),
  'App.tsx still references the retired view values in its popstate handler',
)
assert(
  'main.tsx self-heals ?view=paper-intelligence&paperId=<id> to the paper-browse lecture view via replaceState',
  /view\s*===\s*['"]paper-intelligence['"][\s\S]{0,400}history\.replaceState[\s\S]{0,200}view['"'`]?\s*,\s*['"]paper-browse['"]/.test(
    mainSrc,
  ) || (mainSrc.includes("'paper-intelligence'") && mainSrc.includes("'paper-browse'") && mainSrc.includes('replaceState')),
  'main.tsx does not self-heal the old paper-intelligence URL to paper-browse',
)
assert(
  'main.tsx self-heals ?view=reading-analysis / ?demo=reading-analysis / #reading-analysis to the home URL via replaceState',
  mainSrc.includes("'reading-analysis'") &&
    mainSrc.includes("'#reading-analysis'") &&
    mainSrc.includes('replaceState'),
  'main.tsx does not self-heal the retired reading-analysis URL aliases',
)
assert(
  'paperBrowseOnBackToWorkbench strips reviewRevision and the ordinary Paper Browse route params',
  ['paperId', 'focusGroupId', 'questionId', 'reviewRevision', 'lecture', 'similar']
    .every((param) => backBody.includes(`${param}: null`)),
  'paperBrowseOnBackToWorkbench leaves a stale Paper Browse or review parameter in the workbench URL',
)

// 47-48. ConciergeGroupCard.tsx / QuestionGroupDetailView.tsx: 看解析 href
// migration to buildPaperBrowseLectureHref.
assert(
  // similar-passages-entry (E6): the E3-era sibling import
  // (buildPaperBrowseSimilarHref) is retired — 相似篇章 opens an in-place
  // panel now, only the 看解析 lecture href remains.
  "ConciergeGroupCard imports buildPaperBrowseLectureHref and uses it to build the 看解析 href (search-card entry, plain <a href> — no SPA intercept, ConciergeDesk/ConciergePaperRow are out of this cut's Scope whitelist)",
  /import\s*\{\s*buildPaperBrowseLectureHref[\s\S]{0,80}\}\s*from\s*['"]\.\/paperSurfaceHref\.ts['"]/.test(
    conciergeGroupCardSrc,
  ) &&
    /buildPaperBrowseLectureHref\(group\.paperSurfaceHref\)/.test(conciergeGroupCardSrc),
  'missing the import or the href-building call',
)
assert(
  'paperSurfaceHref.ts exports buildPaperBrowseLectureHref, converting the server paper-intelligence href into a paper-browse 讲评态 href (view/paperId/focusGroupId/questionId/lecture=1)',
  /export function buildPaperBrowseLectureHref/.test(hrefHelperSrc) &&
    /nextParams\.set\(\s*['"]view['"]\s*,\s*['"]paper-browse['"]\s*\)/.test(hrefHelperSrc) &&
    /nextParams\.set\(\s*['"]lecture['"]\s*,\s*['"]1['"]\s*\)/.test(hrefHelperSrc),
  'buildPaperBrowseLectureHref missing or does not build a paper-browse&lecture=1 href',
)
assert(
  'QuestionGroupDetailView 看解析 entry uses buildPaperBrowseLectureHref for its href and intercepts plain left-clicks via onOpenPaperBrowseLecture (SPA fast-path); the <a href> fallback keeps 中键/新标签 working',
  /href=\{buildPaperBrowseLectureHref\(selectedDetail\.paperSurfaceHref\)/.test(detailViewSrc) &&
    /onOpenPaperBrowseLecture\(selectedDetail\)/.test(detailViewSrc) &&
    /event\.metaKey\s*\|\|\s*event\.ctrlKey\s*\|\|\s*event\.shiftKey\s*\|\|\s*event\.altKey/.test(detailViewSrc),
  'missing the migrated href, the SPA click-intercept, or the modifier-key bailout',
)
assert(
  'QuestionGroupDetailView props type declares onOpenPaperBrowseLecture, separate from onOpenPaperBrowse (看解析 ≠ 看整卷)',
  /onOpenPaperBrowseLecture:\s*\(detail:\s*QuestionGroupDetail\)\s*=>\s*void/.test(detailViewSrc),
  'missing onOpenPaperBrowseLecture in props type',
)

// 49-53. PaperBrowsePage.tsx: questionId deep-link selection, URL
// replaceState sync, scrollspy-clear race fix, cross-group jitter debounce,
// narrow-drawer empty-state copy.
assert(
  'PaperBrowsePage declares questionId/lecture props and seeds a deep-link selection effect that calls selectLectureQuestion once asset (and, for cloze/grammarFill/writing, lectureAnalysisFetched) are ready',
  /questionId\?:\s*string\s*\|\s*null/.test(pageSrc) &&
    /lecture\?:\s*boolean/.test(pageSrc) &&
    /deepLinkQuestionHandled/.test(pageSrc) &&
    /selectLectureQuestion\(groupId,\s*questionId\)/.test(pageSrc),
  'missing the questionId/lecture props or the deep-link selection effect',
)
const lectureUrlWrite = pageSrc.indexOf("window.history.replaceState(window.history.state, '', nextUrl)")
const lectureUrlSyncStart = pageSrc.lastIndexOf('  useEffect(() => {', lectureUrlWrite)
const lectureUrlSyncEffect = lectureUrlSyncStart >= 0 && lectureUrlWrite >= 0
  ? pageSrc.slice(lectureUrlSyncStart, lectureUrlWrite + "window.history.replaceState(window.history.state, '', nextUrl)".length)
  : ''
assert(
  'PaperBrowsePage replaceState-syncs lectureOpen/lectureSelection/similarView/similarSeed into the URL (lecture=1 + focusGroupId/questionId when selected, similar=1 when the CTA result is open; all cleared when 讲评关)',
  /window\.history\.replaceState\(window\.history\.state,\s*['"]['"],\s*nextUrl\)/.test(lectureUrlSyncEffect) &&
    /if \(loading \|\| settledTargetKey !== productTargetKey\) return/.test(lectureUrlSyncEffect) &&
    /if \(group.groupType !== 'listening' && !lectureAnalysisFetched && !analysisLoadError\) return\s*\n\s*suppressScrollspyClear\(\)\s*\n\s*selectLectureQuestion\(groupId, questionId\)\s*\n\s*return/.test(lectureUrlSyncEffect),
  'missing the URL-sync effect or the guard for a pending entry selection',
)
assert(
  'PaperBrowsePage embedded review skips lecture URL sync',
  /if \(embeddedReview\) return\s*\n\s*if \(typeof window/.test(lectureUrlSyncEffect),
  'embedded review must return before the effect accesses browser history',
)
assert(
  'lecture panel follows an explicit left-side click, not scrollspy',
  /lectureSelection\?\.groupId \?\? null/.test(pageSrc)
    && !/shouldClearLectureSelectionForActiveGroup/.test(pageSrc)
    && !/滚动离开当前选中题所在的题组时清空/.test(pageSrc),
  'right rail still follows scrollspy or still clears the click selection on scroll',
)
assert(
  'suppressScrollspyClear is called before every programmatic scrollIntoView (rail click / deep-link focus / evidence scroll) so the clear-effect race cannot wipe a just-made selection mid-settle',
  (pageSrc.match(/suppressScrollspyClear\(\)/g) || []).length >= 3,
  'expected suppressScrollspyClear() at all three programmatic-scroll call sites',
)
assert(
  '刀 3 小尾巴 ②: the scrollspy IntersectionObserver debounces setActiveAnchor (slow cross-group scroll should not flicker)',
  /debounceTimer\s*=\s*window\.setTimeout\(\s*\(\)\s*=>\s*\{\s*\n\s*debounceTimer\s*=\s*null\s*\n\s*setActiveAnchor\(current\)/.test(
    pageSrc,
  ),
  'missing the debounced setActiveAnchor commit in the scrollspy observer',
)
assert(
  'lecture empty-state asks for a left-side click, not scroll-follow',
  !/滚动到题组查看速览/.test(pageSrc)
    && !/滚动卷面或点选题目后/.test(pageSrc)
    && /选一道题看讲评/.test(pageSrc),
  'empty-state copy still describes scroll-follow',
)
assert(
  'BUB-556 (Owner 2026-12-21): selecting a sevenChoices question opens only that chain and expands its correct option — 讲评栏一次讲一题，卷面线索高亮也只留这一题',
  /groupType\s*===\s*'sevenChoices'/.test(pageSrc)
    && /setOpenSevenChoiceQuestionIds\(\[questionId\]\)/.test(pageSrc)
    && /optionLabel:\s*chain\?\.correctOptionLabel \?\? null/.test(pageSrc),
  'selectLectureQuestion does not reset openSevenChoiceQuestionIds to the one question / seed its correct option',
)
assert(
  'BUB-556: reading, sevenChoices, cloze and grammarFill share the 整篇 | 题号 答案 switch and the 整篇 view; long lists wrap',
  /OBJECTIVE_LECTURE_GROUP_TYPES[^\n]*new Set\(\['reading', 'sevenChoices', 'cloze', 'grammarFill'\]\)/.test(pageSrc)
    && /const readingWhole = objectiveGroup && /.test(pageSrc)
    && /wrap=\{readingQuestions\.length > 5\}/.test(pageSrc)
    && /<ObjectiveTeachingContent content=\{wholeMaterial\.teachingContent\} discourseOpen \/>/.test(pageSrc),
  'objective group types no longer share the reading switch / 整篇 view',
)

// ─── canonical Reading passage letters: explicit shared projection ───
//
// Ticket 20 owner QA supersedes the historical renderer-local
// section/title-tail inference. The behavioral A/B/C/D and non-Reading
// zero-occurrence proof lives at the public canonical-consumption seam in
// verify-paper-canonical-import-pilot.mjs; this long-lived PaperBrowse guard
// only prevents that retired inference from being reintroduced locally.
assert(
  'canonical Reading passage letters are wired from the shared projection, never inferred from a free-form section/title suffix',
  /canonicalReadingPassageLetter:\s*canonicalReading\.passageLetter/.test(pageSrc)
    && /canonicalReadingPassageLetter=\{/.test(pageSrc)
    && /data-canonical-passage-letter/.test(paperSurfaceSrc)
    && !/const passageLetter = \/\(\[A-D\]\)\$\/\.exec\(section\)/.test(paperSurfaceSrc)
    && !/ps-passage-letter/.test(paperSurfaceSrc),
  'missing shared projection wiring or renderer-local A-D inference remains',
)

// ─── 44-52. one-sheet-paper (毛边⑤): single-sheet layout + 剪刀线语义 ───
//
// docs/cuts/one-sheet-paper/plan.md. Source-level checks on the scissor-line
// computation (`scissorPlan`) plus the single-sheet CSS shell, then a
// behavioral re-run of the SAME算法（sectionGroupCounts → scissorGroupIndices
// / mergedGroupByInstructionIndex）against the real paper-2026-i blocks array
// — proves the 9-line plan (4 reading + 5 single-group sections, 2 of which
// render via the writing CSS-sibling path instead of a DOM div) has real
// data landing in each bucket, not just a source-level pattern match.

assert(
  '44. PaperBrowsePage computes a scissorPlan (useMemo) keyed off per-section group counts (not a hardcoded groupType list)',
  /const scissorPlan = useMemo\(/.test(pageSrc) &&
    /sectionGroupCounts/.test(pageSrc) &&
    /scissorGroupIndices/.test(pageSrc) &&
    /mergedGroupByInstructionIndex/.test(pageSrc),
  'missing the scissorPlan useMemo / sectionGroupCounts derivation',
)
assert(
  '45. scissorPlan excludes writing groups from the DOM scissor-line + merge machinery (writing gets a CSS-only sibling-selector line instead — see item 50)',
  /group\.groupType === 'writing'\) continue/.test(pageSrc),
  'missing the writing-group exclusion in the scissorPlan group loop',
)
assert(
  '46. renderGroupCard renders .paper-browse-scissor-line as a zero-footprint overlay child of the card (scissor-select-feel: no longer a flow sibling before it) when showScissorLine is set, and folds a merged 指导语 in as well',
  /showScissorLine && \(\s*<div className="paper-browse-scissor-line"/.test(pageSrc) &&
    /options\?\.mergedInstructionText &&/.test(pageSrc),
  'missing the scissor-line overlay render or merged-instruction render in renderGroupCard',
)

assert(
  '47. paperBrowsePage.css: .paper-browse-zoom is the single sheet — one background + one box-shadow, page-margin padding driven by the shared --ps-page-margin tokens; .paper-browse-content is the desk',
  /\.paper-browse-content(?:,\s*\.paper-browse-skeleton-content)? \{[^}]*background:\s*var\(--eqb-color-bg/.test(pageCssSrc) &&
    /\.paper-browse-zoom(?:,\s*\.paper-browse-skeleton-sheet)? \{[^}]*background:\s*#fff/.test(pageCssSrc) &&
    /\.paper-browse-zoom(?:,\s*\.paper-browse-skeleton-sheet)? \{[^}]*box-shadow:/.test(pageCssSrc) &&
    /\.paper-browse-zoom(?:,\s*\.paper-browse-skeleton-sheet)? \{[^}]*padding:\s*var\(--ps-page-margin-top/.test(pageCssSrc),
  'missing the desk background on .paper-browse-content or single-sheet background/box-shadow/padding on .paper-browse-zoom',
)
assert(
  '48. paperBrowsePage.css retires each nested PaperSurface/WritingPaperPage\'s own texture+shadow+padding when mounted inside the one sheet (.ps-surface / .ps-page / .pi-writing-page all zeroed, scoped under .paper-browse-content)',
  /\.paper-browse-content \.ps-surface \{/.test(pageCssSrc) &&
    /\.paper-browse-content \.ps-page \{/.test(pageCssSrc) &&
    /\.paper-browse-content \.pi-writing-page \{/.test(pageCssSrc),
  'missing the scoped retirement rules for nested PaperSurface/WritingPaperPage chrome',
)
assert(
  '49. paperBrowsePage.css declares the dashed .paper-browse-scissor-line rule as a zero-footprint overlay (position: absolute, no margin — scissor-select-feel retired the flow-affecting margin so the line never doubles up the block gap; screen-only, this stylesheet is never consumed by print/export) plus the hover selection band on .paper-browse-group-card::after',
  /\.paper-browse-scissor-line \{[^}]*position:\s*absolute[^}]*border-top:\s*1px dashed/.test(pageCssSrc) &&
    /\.paper-browse-group-card::after \{[^}]*border-top:\s*1px dashed/.test(pageCssSrc),
  'missing .paper-browse-scissor-line overlay rule or .paper-browse-group-card::after hover band rule',
)
assert(
  '50. paperBrowsePage.css draws the writing-section scissor line via a CSS-only sibling selector on the Forbidden .pi-writing-section element (no edit to writingPageModel.mjs/WritingPaperPage.tsx) instead of a DOM div',
  /\.paper-browse-content \.pi-writing-section \+ \*/.test(pageCssSrc) &&
    /\.paper-browse-content \.pi-writing-section \+ \*::before/.test(pageCssSrc),
  'missing the CSS-only writing-section scissor line sibling-selector rules',
)

// ─── 51-52. Real paper-2026-i fixture: re-run the scissorPlan algorithm ───

{
  const blocks = asset.content.blocks
  const sectionGroupCounts = new Map()
  let sectionId = null
  for (const block of blocks) {
    if (block.type === 'sectionHeading') {
      sectionId = block.sectionId
      if (!sectionGroupCounts.has(sectionId)) sectionGroupCounts.set(sectionId, 0)
    } else if (block.type === 'group' && sectionId) {
      sectionGroupCounts.set(sectionId, (sectionGroupCounts.get(sectionId) ?? 0) + 1)
    }
  }

  const scissorGroupIds = new Set()
  const mergedGroupIds = new Set()
  sectionId = null
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    if (block.type === 'sectionHeading') {
      sectionId = block.sectionId
      continue
    }
    if (block.type !== 'group') continue
    const group = asset.content.groups[block.groupId]
    if (!group || group.groupType === 'writing') continue
    const count = sectionId ? sectionGroupCounts.get(sectionId) ?? 0 : 0
    if (count > 1) {
      scissorGroupIds.add(block.groupId)
      continue
    }
    if (count === 1) {
      const prev = blocks[i - 1]
      if (prev && prev.type === 'instruction') {
        mergedGroupIds.add(block.groupId)
      } else {
        scissorGroupIds.add(block.groupId)
      }
    }
  }

  assert(
    '51. paper-2026-i: all four reading groups (multi-group section) get a standalone scissor line each — line sits at the group card itself, i.e. right before each article\'s letter',
    ['group-2026-i-reading-a', 'group-2026-i-reading-b', 'group-2026-i-reading-c', 'group-2026-i-reading-d'].every(
      (id) => scissorGroupIds.has(id),
    ),
    `scissorGroupIds=${JSON.stringify([...scissorGroupIds])}`,
  )
  assert(
    '52. paper-2026-i: the three single-group non-writing sections (七选五/完形/语法填空) each fold their leading 指导语 into the group card (merged unit) instead of getting a standalone pre-card line',
    ['group-2026-i-seven-choices', 'group-2026-i-cloze', 'group-2026-i-grammar-fill'].every((id) =>
      mergedGroupIds.has(id),
    ) &&
      !['group-2026-i-seven-choices', 'group-2026-i-cloze', 'group-2026-i-grammar-fill'].some((id) =>
        scissorGroupIds.has(id),
      ),
    `mergedGroupIds=${JSON.stringify([...mergedGroupIds])}, scissorGroupIds=${JSON.stringify([...scissorGroupIds])}`,
  )
}

// ─── 53-59. similar-rail (E2 — 讲评栏「配相似」UI, docs/cuts/similar-rail/plan.md) ───

assert(
  '53. PaperBrowsePage declares a similarView view state (\'analysis\'|\'similar\') and the CTA only renders when a question is selected AND its groupType is one of the four E1-supported types (program.md Q5 — writing/listening excluded)',
  /const\s*\[\s*similarView\s*,\s*setSimilarView\s*\]\s*=\s*useState<'analysis' \| 'similar'>/.test(pageSrc) &&
    /!hasActiveQuestion \|\| !activeQuestionId \|\| !SIMILAR_SUPPORTED_GROUP_TYPES\.has\(group\.groupType\)/.test(pageSrc) &&
    /SIMILAR_SUPPORTED_GROUP_TYPES = new Set\(\['reading', 'cloze', 'sevenChoices', 'grammarFill'\]\)/.test(pageSrc),
  'missing similarView state, the CTA gate, or the 4-groupType whitelist',
)
assert(
  '54. selectLectureQuestion (换题) resets similarView back to \'analysis\' on every call; the separate scroll-away-clears-lectureSelection effect does NOT touch similarView (结果列表 persists across scroll, only resets on explicit换题/返回)',
  /function selectLectureQuestion\([\s\S]*?setSimilarView\('analysis'\)/.test(pageSrc) &&
    !/setLectureSelection\(\(prev\) => \(prev && prev\.groupId !== activeAnchor \? null : prev\)\)\)[\s\S]{0,80}setSimilarView/.test(
      pageSrc,
    ),
  'similarView is not reset inside selectLectureQuestion, or is wrongly coupled to the scroll-away clear effect',
)
assert(
  '55. (engine-rewire 撤刀) SimilarQuestionsRailView no longer suppresses the SW-1 constant-discourse reason — 真值落库后 discourse_type 不再恒真, isConstantDiscourseReason is fully removed and reasons render unfiltered',
  !/isConstantDiscourseReason/.test(railViewSrc) && /\{reasons\.map\(\(reason, index\) =>/.test(railViewSrc),
  'expected isConstantDiscourseReason to be removed and reasons.map to render the full reasons array unfiltered',
)
assert(
  '56. SW-2: the "含 N 题" matchedQuestionIds chip only renders when matchedQuestionIds.length > 0 — no assumption of non-empty',
  /matchedQuestionIds\.length > 0 &&[\s\S]{0,120}含 \{matchedQuestionIds\.length\} 题/.test(railViewSrc),
  'missing the matchedQuestionIds.length > 0 guard around the "含 N 题" chip',
)
assert(
  '57. SW-3: a thin candidate (questionGroupById has no card for result.groupId) disables its checkbox and carries an explanatory title, but the card itself still renders (池子诚实, not hidden)',
  /const isThin = !card/.test(railViewSrc) &&
    /disabled=\{isThin\}/.test(railViewSrc) &&
    /title=\{isThin \? '该卷未入库存，暂不能加入' : undefined\}/.test(railViewSrc),
  'missing the thin-candidate disabled checkbox + title, or the card is conditionally hidden instead',
)
assert(
  // 2026-12-02：共用的报错写法从 errorMessageFromResponse 换成 apiErrorFromResponse（抛 ApiError，中文由 errorCopy 换）。
  '58. similarQuestions.ts POSTs `{ seeds: [{ questionId }] }` to /api/similar-questions (E1 contract, server/search/similarQuestions.mjs parseSeedQuestionIds) and reuses the shared apiErrorFromResponse convention (draftPapers.ts pattern)',
  /apiPath\('\/api\/similar-questions'\)/.test(similarServiceSrc) &&
    /seeds:\s*\[\{\s*questionId:\s*seedQuestionId\s*\}\]/.test(similarServiceSrc) &&
    /throw await apiErrorFromResponse\(response\)/.test(similarServiceSrc),
  'similarQuestions.ts request shape or error-handling convention drifted from the E1 contract / draftPapers.ts pattern',
)
const handleSimilarAddToDraftBody =
  pageSrc.match(/async function handleSimilarAddToDraft\(ids: Iterable<string>, retry = false\): Promise<void> \{([\s\S]*?)\n  \}/)?.[1] || ''
assert(
  '59. Similar add uses App.addGroupsToBasket, clears selection on success, and retries only current cards for definite failures without closing results',
  /onAddGroupsToBasket=\{addGroupsToBasket\}/.test(appSrc) &&
    /Array\.from\(ids, groupId => questionGroupById\.get\(groupId\)\)/.test(handleSimilarAddToDraftBody) &&
    /!retry \|\| \(card\.draftPaperButtonState === 'add' && card\.canAddToDraftPaper\)/.test(handleSimilarAddToDraftBody) &&
    /outcome = await onAddGroupsToBasket\(cards\)/.test(handleSimilarAddToDraftBody) &&
    /if \(outcome\.kind === 'failed'\) \{\s*setSimilarSelectedGroupIds\(new Set\(outcome\.failedIds\)\)[\s\S]*?\bretryIds: outcome\.failedIds,\s*\}\)\s*return\s*\}/.test(handleSimilarAddToDraftBody) &&
    /if \(outcome\.kind === 'blocked'\) \{[^\n]*\n[\s\S]*?\breturn\s*\}\s*setSimilarSelectedGroupIds\(new Set\(\)\)/.test(handleSimilarAddToDraftBody) &&
    /onAddToDraft=\{\(\) => void handleSimilarAddToDraft\(similarSelectedGroupIds\)\}/.test(pageSrc) &&
    /onRetryAdd=\{ids => void handleSimilarAddToDraft\(ids, true\)\}/.test(pageSrc) &&
    !handleSimilarAddToDraftBody.includes('setSimilarView'),
  'the shared add path, current-card retry, selection handling, or open result list drifted',
)

// ─── 60-67. lecture-rail-scroll-fix (讲评态 cloze/七选五 点空显解析) ───

assert(
  "60. PaperBrowsePage: blankFocusMode local type widened to include 'paper-blank'",
  /let blankFocusMode:\s*'rail'\s*\|\s*'in-passage'\s*\|\s*'paper-blank'\s*\|\s*undefined/.test(pageSrc),
  "missing the widened blankFocusMode local type",
)
assert(
  "61. PaperBrowsePage: 讲评态 cloze/sevenChoices wire blankFocusMode='paper-blank', independent of whether lectureEntry has resolved",
  /if \(lectureOpen && \(entry\.kind === 'cloze' \|\| entry\.kind === 'sevenChoices'\)\) \{\s*\n\s*blankFocusMode = 'paper-blank'/.test(
    pageSrc,
  ),
  "missing the lectureOpen-gated, lectureEntry-independent 'paper-blank' wiring",
)
assert(
  '62. PaperBrowsePage: every blankFocusMode assignment is gated on lectureOpen (挑题态 stays undefined — no click-noise)',
  (pageSrc.match(/blankFocusMode = /g) || []).length === 2 &&
    /lectureOpen && entry\.kind === 'grammarFill'[\s\S]{0,160}blankFocusMode = 'in-passage'/.test(pageSrc) &&
    /if \(lectureOpen && \(entry\.kind === 'cloze'[\s\S]{0,120}blankFocusMode = 'paper-blank'/.test(pageSrc),
  'a blankFocusMode assignment is not lectureOpen-gated, or the count drifted',
)
assert(
  "63. PaperSurface.tsx: the __global__ option-pool and rail suppression conditions are narrowed to blankFocus?.renderer !== 'grammar-fill' (was bare !blankFocus) — 'paper-blank' mode no longer suppresses either",
  (paperSurfaceSrc.match(/blankFocus\?\.renderer !== 'grammar-fill'/g) || []).length === 2 &&
    !/&&\s*!blankFocus\s*&&/.test(paperSurfaceSrc),
  "expected exactly 2 occurrences of the narrowed condition and zero remaining bare '!blankFocus' suppression checks",
)
assert(
  "64. legacyPaperBlankRenderer.tsx: 'paper-blank' mode has its own clickable-blank renderer (renderTextWithClickablePaperBlanks) isolated from I15's grammar-fill renderer, with a defensive static-span fallback when a blank number resolves to no question",
  /function renderTextWithClickablePaperBlanks/.test(legacyPaperBlankRendererSrc) &&
    /blankFocus\?\.renderer === 'paper-blank'[\s\S]{0,40}renderTextWithClickablePaperBlanks/.test(legacyPaperBlankRendererSrc) &&
    /if \(questionId\) \{[\s\S]{0,700}\} else \{[\s\S]{0,120}<span key=\{key\} className="ps-paper-blank">/.test(
      legacyPaperBlankRendererSrc,
    ),
  'missing the isolated paper-blank renderer or its non-interactive fallback span',
)
assert(
  "65. legacyPaperBlankRenderer.tsx: 'rail'/'in-passage' behavior is preserved — the historical static span renderer (paperBlankPattern loop, {match[1]} content, .ps-paper-blank class) and renderTextWithGrammarFillBlanks both remain",
  /paperBlankPattern\.exec\(text\)\) !== null\) \{[\s\S]{0,200}\{match\[1\]\}/.test(legacyPaperBlankRendererSrc) &&
    /function renderTextWithGrammarFillBlanks/.test(legacyPaperBlankRendererSrc),
  'the historical rail-mode static renderer or the grammar-fill renderer appears to have been disturbed',
)
assert(
  '66. PaperSurface.css declares a clickable paper-blank button variant that keeps the .ps-paper-blank box (button.ps-paper-blank.ps-paper-blank--clickable) plus hover/focus-visible affordance and an --active focused state',
  /button\.ps-paper-blank\.ps-paper-blank--clickable/.test(paperSurfaceCssSrc) &&
    /\.ps-paper-blank--clickable:hover/.test(paperSurfaceCssSrc) &&
    /\.ps-paper-blank--clickable:focus-visible/.test(paperSurfaceCssSrc) &&
    /\.ps-paper-blank--active/.test(paperSurfaceCssSrc),
  'missing the paper-blank clickable button CSS variant',
)
assert(
  '67. The dock follows the entry group, hides during side-panel use, and only exposes the active group actions',
  /const pickingGroups = !reviewRevision && !lectureOpen && !dictionaryOpen/.test(pageSrc) &&
    /if \(pickingGroups\) setRailClickedAnchor\(targetGroupId\)/.test(pageSrc) &&
    /const showGroupDock = pickingGroups && Boolean\(activeDockGroup\)/.test(pageSrc) &&
    /hidden=\{!showGroupDock(?: && !groupDockStillFading)?\}/.test(pageSrc) &&
    /hidden=\{groupId !== activeDockGroup.groupId/.test(pageSrc) &&
    /\.paper-browse-group-dock\[hidden\],\s*\.paper-browse-group-dock-slot\[hidden\]\s*\{\s*display: none;/.test(pageCssSrc),
  'current-group actions must be reachable only in picking mode and only for the active group',
)

// ─── 68-70. lecture-rail-scroll-fix QA round（真机 QA 抓出的两笔）───

assert(
  '69. PaperSurface: blankQuestionIdByNo 补充映射只填缺口、从不覆盖 questions 派生条目（questions-derived wins on conflict）',
  /readonly blankQuestionIdByNo\?: Record<string, string>/.test(paperSurfaceSrc) &&
    /if \(no && id && !questionIdByNo\.has\(no\)\) questionIdByNo\.set\(no, id\)/.test(paperSurfaceSrc),
  'missing the fill-gaps-only supplemental blankQuestionIdByNo merge',
)
assert(
  '70. scrollToAnchor 沉降巡检修：setTimeout 驱动（遮挡态也能运行）、每拍重查询锚点（detached 节点防御）、静止 ≥3 拍且偏离 >4px 才 behavior:auto 校准、wheel/touchstart/keydown 立即取消、5s 到点退出',
  /stillChecks >= 3 && Math\.abs\(top\) > 4/.test(pageSrc) &&
    /timer = setTimeout\(settle, 150\)/.test(pageSrc) &&
    /scrollerRef\.current\?\.querySelector<HTMLElement>/.test(pageSrc) &&
    /window\.addEventListener\('wheel', cancel, \{ passive: true \}\)/.test(pageSrc) &&
    /window\.addEventListener\('touchstart', cancel, \{ passive: true \}\)/.test(pageSrc) &&
    /window\.addEventListener\('keydown', cancel\)/.test(pageSrc) &&
    /performance\.now\(\) > deadline/.test(pageSrc) &&
    !/requestAnimationFrame\(settle\)/.test(pageSrc),
  'missing the setTimeout-driven settle loop (re-query, still-checks gate, user-input cancel, deadline) or a leftover rAF-driven variant',
)
assert(
  '71. scrollToAnchor 重入防护（CR D-MF1）：retire-then-replace——入口先退掉上一轮巡检（scrollSettleCancelRef），cancel 自清把手（仅当把手仍指向自己），杜绝连点 rail 项时双循环互抢滚动',
  /scrollSettleCancelRef\.current\?\.\(\)/.test(pageSrc) &&
    /scrollSettleCancelRef\.current = cancel/.test(pageSrc) &&
    /if \(scrollSettleCancelRef\.current === cancel\) scrollSettleCancelRef\.current = null/.test(pageSrc),
  'missing the retire-then-replace reentry guard on the settle loop',
)

// ─── 72-76. quiet TOC rail (northstar redesign) ───

assert(
  '72. 挑题态与讲评态复用同一 88px directory surface；真实部分头在两态均保留',
  pageSrc.includes('export function PaperRailPanel({ compact,') &&
    pageSrc.includes("compact ? ' paper-browse-rail-panel--compact' : ''") &&
    pageSrc.includes('<PaperRailPanel compact={dockedLecture}') &&
    !pageSrc.includes('renderPianoRail') &&
    !pageSrc.includes('paper-browse-piano-') &&
    /\.paper-browse-rail(?:,\s*\.paper-browse-skeleton-rail)?\s*\{[^}]*width:\s*88px[^}]*margin-left:\s*-8px/.test(pageCssSrc) &&
    /\.paper-browse-rail-panel(?:,\s*\.paper-browse-skeleton-rail-panel)?\s*\{[^}]*gap:\s*16px[^}]*padding:\s*12px 6px[^}]*border-radius:\s*12px[^}]*var\(--desk-surface, #FAFCF8\)/.test(pageCssSrc) &&
    !/\.paper-browse-shell--lecture-open \.paper-browse-rail-part-head\s*\{[^}]*display:\s*none/.test(pageCssSrc),
  'the shared 88px directory surface, visible data-driven section heads, or existing rail reuse is missing',
)
assert(
  '73. ordinary and Review use the same adaptive zoom, while Print stays unscaled',
  /new ResizeObserver\(computeZoom\)/.test(pageSrc) &&
    /const raw = Math\.max\(1, Math\.min\(1\.35, available \/ PAPER_BASE_WIDTH\)\)/.test(pageSrc) &&
    /Math\.floor\(raw \/ 0\.05\) \* 0\.05/.test(pageSrc) &&
    /\.paper-browse-zoom(?:,\s*\.paper-browse-skeleton-sheet)?\s*\{[^}]*zoom:\s*var\(--paper-screen-zoom/.test(pageCssSrc) &&
    /@media print\s*\{[^}]*\.paper-browse-zoom\s*\{[^}]*zoom:\s*1/.test(pageCssSrc),
  'shared adaptive Screen zoom or Print guard is missing',
)
assert(
  'lecture toggle keeps the screen zoom and desktop content column independent of open state',
  !pageSrc.slice(pageSrc.indexOf('function computeZoom()'), pageSrc.indexOf('    computeZoom()')).includes('lectureOpen') &&
    /@media screen and \(min-width: 1440px\)\s*\{\s*\.paper-browse-shell(?:,\s*\.paper-browse-skeleton-shell)?\s*\{\s*grid-template-columns: minmax\(0, 1fr\) 410px/.test(pageCssSrc) &&
    /const DOCKED_LECTURE_MIN_WIDTH = 1440/.test(pageSrc) &&
    /transition: transform var\(--motion-(?:reveal-drawer|travel-large(?:-exit)?)\)/.test(pageCssSrc),
  'lecture still resizes the paper instead of translating the fixed-width column',
)
assert(
  'lecture reopening preserves selection scroll and redraws evidence only after the paper settles',
  pageSrc.includes('lastScrolledSelectionRef.current === lectureSelection') &&
    pageSrc.includes("content.toggleAttribute('data-moving'") &&
    pageSrc.includes('key={paperPositionVersion}') &&
    pageSrc.includes("['transitionrun', 'transitionend', 'transitioncancel']") &&
    pageSrc.includes('content.removeEventListener(event, syncMotion)'),
  'reopening can scroll to old evidence or leave a connector at its pre-slide coordinates',
)
assert(
  // Owner 2026-12-02：全站用全称（阅读 A、完形填空、应用文写作），只有 88 像素宽的左栏用简称（A篇、完形、应用文、读后续写、第一节）。
  '74. 左栏 Reading A-D 显示为 A篇-D篇、其余用简称；悬停和读屏给全称；TOC 项左对齐',
  /\^\[A-D\]\$/.test(pageSrc) &&
    pageSrc.includes('return `${readingLetter}篇`') &&
    pageSrc.includes("应用文写作: '应用文'") &&
    !pageSrc.includes("'续写'") &&
    pageSrc.includes('title={fullTitle}') &&
    !/paper-browse-rail-group--letter/.test(pageSrc) &&
    !/\.paper-browse-rail-group--letter\s*\{[^}]*justify-content:\s*center/.test(pageCssSrc),
  'missing A篇-D篇 / short rail labels with full-name tooltip, or letter centering remains',
)
assert(
  '75. directory 只显示部分名与无分数节名；current 是独立白 plate，hover 仍由不同色的 FluidHoverList 承担',
  !pageSrc.includes('paper-browse-rail-part-score') &&
    !pageSrc.includes('paper-browse-rail-group-chip') &&
    /trimmed\.replace\(\/\\s\*\[（\(\][\s\S]*满分[\s\S]*\$\/, ''\)/.test(pageSrc) &&
    !pageSrc.includes('PointingHand') &&
    pageSrc.includes('paper-browse-rail-current') &&
    /\.paper-browse-rail-current\s*\{[^}]*background:\s*#fff[^}]*box-shadow:\s*var\(--elev-1\)/.test(pageCssSrc) &&
    /\.paper-browse-rail-group-list\.fluid-hover-list\s*\{[^}]*--fh-radius:\s*8px/.test(pageCssSrc) &&
    /\.paper-browse-rail-group-list:has\(\.paper-browse-rail-group--active\[data-fluid-hover-active\]\)::before\s*\{[^}]*visibility:\s*hidden/.test(pageCssSrc) &&
    pageSrc.includes('itemSelector=".paper-browse-rail-group"') &&
    pageSrc.includes('gapClick={false}') &&
    !/\.paper-browse-rail-group--active::before/.test(pageCssSrc),
  'score/range/hand chrome remains, or selected plate and continuous hover are not independent',
)
assert(
  'selected plate glides only within a column; far/cross-column jumps relocate and reflows snap',
  pageSrc.includes("Math.abs(previousIndex - nextIndex) === 1 && sameColumn ? 'adjacent' : 'relocate'") &&
    pageSrc.includes('Math.abs(previousButton.getBoundingClientRect().left - buttonRect.left) < 1') &&
    pageSrc.includes('const syncGeometry = (): void => updateRailActivePlate(false)') &&
    pageSrc.includes('new ResizeObserver(syncGeometry)') &&
    /\.paper-browse-rail-current--adjacent\s*\{[^}]*transition:\s*transform var\(--motion-glide\)/.test(pageCssSrc) &&
    /\.paper-browse-rail-current--relocate\s*\{[^}]*animation:[^}]*var\(--motion-reveal\)/.test(pageCssSrc) &&
    /@media \(prefers-reduced-motion: no-preference\)[\s\S]{0,500}paper-browse-rail-current--relocate/.test(pageCssSrc),
  'selected plate can sweep on far/cross-column jumps, animate stale resize geometry, or ignore reduced motion',
)
assert(
  '76. 高频钢琴目录点键直接定位，不播放原生或自绘 smooth 滚动',
  /target\?\.scrollIntoView\(\{ block: 'start', inline: 'nearest', behavior: 'auto' \}\)/.test(pageSrc) &&
    !/behavior:\s*['"]smooth['"]/.test(pageSrc) &&
    !/requestAnimationFrame\(animate\)/.test(pageSrc),
  'rail navigation still animates a frequent scroll jump',
)

// ─── 77-79. owner 2026-08-04 cut-line optical correction ───

assert(
  '77. hover/focus keeps the full-width dashed boundary but no longer tints the whole question-group band',
  /\.paper-browse-group-card::after\s*\{[^}]*border-top:\s*1px dashed[^}]*border-bottom:\s*1px dashed/.test(pageCssSrc) &&
    !/\.paper-browse-group-card::after\s*\{[^}]*background(?:-color)?:/.test(pageCssSrc),
  'the full dashed selection boundary is missing or the retired hover/focus fill remains',
)
assert(
  '78. Reading A resting/full-width cut line moves to the passage-letter top edge',
  /data-canonical-group-type='reading'\]:has\([\s\S]{0,180}data-canonical-passage-letter='A'[\s\S]{0,120}--pb-scissor-top:\s*calc\(var\(--pb-block-gap\) \* -1\)/.test(pageCssSrc),
  'missing the Reading A upward optical correction',
)
assert(
  '79. 七选五/完形/语法填空 resting/full-width cut line matches Writing Section 2 at the next content block edge',
  /data-canonical-group-type='sevenChoices'[\s\S]{0,160}data-canonical-group-type='cloze'[\s\S]{0,160}data-canonical-group-type='grammarFill'[\s\S]{0,140}--pb-scissor-top:\s*0\s*;/.test(pageCssSrc),
  'missing the Writing Section 2-aligned cut-line position for one or more single-group sections',
)

// ─── 80-81. owner 2026-08-04 compact UI type ramp ───

assert(
  '80. DESIGN.md defines the approved four-step UI type ramp including 14px Compact Body',
  /Compact Body 紧凑正文[^\n]*14px/.test(designSrc) &&
    /28px Display \/ 16px Body \/ 14px Compact Body \/ 12px Label/.test(designSrc),
  'the approved 12/14/16/28 role scale is missing from DESIGN.md',
)

const expectedPaperBrowseTypeRoles = [
  ['.paper-browse-placeholder', '12px'],
  ['.paper-browse-page .paper-browse-lecture-toggle', '13px'],
  ['.paper-browse-lecture-title', '16px'],
  ['.retained-writing-card', '14px'],
  ['.retained-writing-card-row dt', '12px'],
  ['.retained-writing-card-row dd', '14px'],
  ['.retained-writing-card-points li', '14px'],
  ['.continuation-analysis-model-answer p', '14px'],
  ['.similar-rcard-title', '14px'],
  // 胶囊构件（2026-11-14）：理由小签换成 shared-ui/Chip.tsx，12px 由 chip.css 的 --eqb-font-size-xs 给，这里不再有 .similar-chip 规则。
]
assert(
  '81. paper-browse assigns the twelve approved UI declarations to Label, Compact Body, and Body roles',
  expectedPaperBrowseTypeRoles.every(([selector, fontSize]) => {
    const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`${escapedSelector}\\s*\\{[^}]*font-size:\\s*${fontSize}`).test(pageCssSrc)
  }) &&
    /--pb-lecture-font-base:\s*14px/.test(pageCssSrc) &&
    /--pb-lecture-font-body:\s*14px/.test(pageCssSrc),
  'one or more paper-browse type roles drifted from the approved 12/14/16 mapping',
)

// ─── 82-84. owner 2026-08-04 paper annotation grammar ───

assert(
  '82. DESIGN.md names the durable no-side-stripe rule and its paper/evidence replacements',
  designSrc.includes('The No Side-Stripe Rule（禁侧条原则）') &&
    designSrc.includes('上下范围角标 + 题号强调') &&
    designSrc.includes('轻底纹 + 与虚线同位的连接点'),
  'the approved no-side-stripe annotation rule is missing from DESIGN.md',
)
assert(
  '83. active questions replace the continuous shared rail with static top/bottom ink range corners and no mint on the question number (BRAND 第 72、123 条)',
  /\.paper-browse-content \.ps-question--active::before,\s*\n\.paper-browse-content \.ps-question--active::after\s*\{[^}]*left:\s*-8px[^}]*width:\s*8px[^}]*height:\s*8px[^}]*background:\s*transparent/s.test(pageCssSrc) &&
    /\.paper-browse-content \.ps-question--active::before\s*\{[^}]*bottom:\s*auto[^}]*border-top:\s*1px solid var\(--eqb-color-text\)[^}]*border-left:\s*1px solid var\(--eqb-color-text\)[^}]*transition:\s*none/s.test(pageCssSrc) &&
    /\.paper-browse-content \.ps-question--active::after\s*\{[^}]*border-bottom:\s*1px solid var\(--eqb-color-text\)[^}]*border-left:\s*1px solid var\(--eqb-color-text\)/s.test(pageCssSrc) &&
    !/\.ps-question--active \.ps-question-no\s*\{[^}]*color:\s*var\(--eqb-color-primary/s.test(pageCssSrc),
  'the bounded ink active-question corners or rail reset is missing, or the question number is back on mint',
)
assert(
  '84. lecture evidence removes quote side bars, keeps semantic washes, and aligns a selected socket with the dashed connector endpoint',
  /\.paper-browse-lecture-panel \.pi-ps-analysis-evidence blockquote,\s*\n\.paper-browse-lecture-panel \.pi-ps-analysis-distractor-quote\s*\{[^}]*border-left:\s*0[^}]*border-radius:\s*4px/s.test(pageCssSrc) &&
    /\.paper-browse-lecture-panel \.pi-ps-analysis-evidence--selected::before,\s*\n\.paper-browse-lecture-panel \.pi-ps-analysis-distractor--selected::before\s*\{[^}]*top:\s*50%[^}]*left:\s*0[^}]*width:\s*8px[^}]*height:\s*8px[^}]*border:\s*2px solid var\(--eqb-color-paper\)[^}]*transform:\s*translate\(-50%, -50%\)/s.test(pageCssSrc) &&
    /\.paper-browse-lecture-panel \[data-pi-evidence-kind='support'\]\[aria-pressed='true'\]::before\s*\{[^}]*background:\s*var\(--eqb-color-success\)/s.test(pageCssSrc) &&
    /\.paper-browse-lecture-panel \[data-pi-evidence-kind='trap'\]\[aria-pressed='true'\]::before\s*\{[^}]*background:\s*var\(--eqb-color-warning\)/s.test(pageCssSrc),
  'the quote-bar removal, selected connector socket, or semantic socket colors are missing',
)
assert(
  // icon-system v2 (2026-11-02): sizes collapse to six tiers, so 15 → 16.
  '85. the similar CTA uses the shared EQB icon system instead of an Emoji glyph',
  /import\s*\{[^}]*RefreshCw[^}]*\}\s*from\s*['"]\.\.\/\.\.\/icons['"]/.test(pageSrc) &&
    /<RefreshCw\s+aria-hidden="true"\s+size=\{16\}\s*\/>/.test(pageSrc) &&
    !pageSrc.includes('🔁'),
  'the similar CTA is missing its EQB RefreshCw icon or still contains the retired Emoji glyph',
)

// Owner-approved reading lecture header: execute the real display-title
// function with adversarial metadata and render the real reading panel.
// Extracting this local pure function avoids exporting a UI helper just for QA.
const railLabelFunction = pageSrc.match(/function canonicalRailLabel\([\s\S]*?\n\}/)?.[0]
const canonicalRailLabel = new Function(`${stripTypeScriptTypes(railLabelFunction)}; return canonicalRailLabel`)()
for (const [slotId, expected] of [
  ['reading.a', '阅读 A'], ['reading.b', '阅读 B'], ['reading.c', '阅读 C'], ['reading.d', '阅读 D'],
  ['reading.seven-choices', '七选五'], ['language.cloze', '完形填空'], ['language.grammar-fill', '语法填空'],
  ['writing.application', '应用文写作'], ['writing.continuation', '读后续写'],
  ['listening.short-dialogue', '听力第一节'], ['listening.long-form', '听力第二节'],
]) {
  assert(`canonical rail labels ${slotId} without search cards or title parsing`,
    canonicalRailLabel({ visibleStructure: [
      { kind: 'group', groupId: 'other', slotId: 'reading.a' },
      { kind: 'group', groupId: 'opaque-id', slotId },
    ] }, 'opaque-id') === expected)
}
assert('canonical rail preserves fallback for absent and unknown slots',
  canonicalRailLabel(null, 'missing') === null &&
  canonicalRailLabel({ visibleStructure: [] }, 'missing') === null &&
  canonicalRailLabel({ visibleStructure: [{ kind: 'group', groupId: 'x', slotId: 'future.slot' }] }, 'x') === null)
assert('读屏念题组用左栏同一套中文名，不念库里的题位代号',
  pageSrc.includes('aria-label={groupLabel}') && !/aria-label=\{group\?\.title/.test(pageSrc)
    && /const groupLabel = sheetReadingLabel\(groupId\)\s*\?\? canonicalRailLabel\(consumptionForGroup\(groupId\), groupId\)\s*\?\? \(railFullLabel\(/.test(pageSrc))
assert('canonical rail labels take precedence over incomplete search cards',
  pageSrc.includes('const fullTitle = canonicalTitle ?? railFullLabel(g.title, card)')
    && pageSrc.includes('const displayTitle = railShortLabel(fullTitle)'))
// BUB-325: the page reads each group's consumption through consumptionForGroup
// (a draft sheet's group answers to its own source paper) and lets a draft
// sheet name a passage by its draft letter (sheetReadingLabel); outside a
// sheet both reduce to the page's consumption and no override, as below.
const lectureTitleSelection = pageSrc.match(/    let lectureTitle: string \| null = group\.title[\s\S]*?(?=    if \(group\.groupType === 'writing' && consumptionForGroup\(groupId\)\))/)?.[0]
const readingLabelFunction = pageSrc.match(/function readingLectureLabel\([\s\S]*?\n\}/)?.[0]
const railGroupLabelFunction = pageSrc.match(/function railGroupLabel\([\s\S]*?\n\}/)?.[0]
const selectLectureTitle = new Function('group', 'canonicalConsumption', 'groupId',
  `const consumptionForGroup = () => canonicalConsumption
   const sheetReadingLabel = () => null
   ${stripTypeScriptTypes(railGroupLabelFunction)}
   ${stripTypeScriptTypes(readingLabelFunction)}
   ${stripTypeScriptTypes(railLabelFunction)}
   ${stripTypeScriptTypes(lectureTitleSelection)}
   return lectureTitle`)
for (const [groupType, title, slotId, expected] of [
  ['reading', 'reading.a', 'reading.a', '阅读 A'],
  ['sevenChoices', 'seven-choices', 'reading.seven-choices', '七选五'],
  ['listening', 'listening.long-form', 'listening.long-form', '听力第二节'],
  ['writing', '第一节（满分 15 分）', 'writing.application', '第一节（满分 15 分）'],
]) {
  assert(`lecture title uses canonical labels and preserves writing: ${groupType}`,
    selectLectureTitle({ groupType, title }, { visibleStructure: [
      { kind: 'group', groupId: 'opaque-id', slotId },
    ] }, 'opaque-id') === expected)
}
assert('lecture titles retain original reading and general fallbacks without canonical labels',
  selectLectureTitle({ groupType: 'reading', title: 'Reading A' }, null, 'missing') === '阅读 A' &&
  selectLectureTitle({ groupType: 'sevenChoices', title: '原题组标题' }, { visibleStructure: [] }, 'missing') === '原题组标题')
const titleFunction = pageSrc.match(/function paperBrowseDisplayTitle\([\s\S]*?\n\}/)?.[0]
const displayTitle = new Function(`${stripTypeScriptTypes(titleFunction)}; return paperBrowseDisplayTitle`)()
const titleAsset = {
  paper: { title: 'Original revision title' },
  content: { blocks: [{ type: 'group', groupId: 'first' }, { type: 'group', groupId: 'second' }] },
}
const titleCards = new Map([
  ['unrelated', { canonicalPaperId: 'current', paperName: 'Wrong group' }],
  ['first', { canonicalPaperId: 'other', paperName: 'Wrong paper' }],
  ['second', { canonicalPaperId: 'current', paperName: '  Correct exam  ' }],
])
assert('display title rejects unrelated groups and wrong-paper cards',
  displayTitle(titleAsset, 'current', titleCards) === 'Correct exam')
titleCards.set('second', { canonicalPaperId: 'current', paperName: '  ' })
assert('blank or absent metadata falls back to the original title',
  displayTitle(titleAsset, 'current', titleCards) === 'Original revision title'
    && displayTitle(titleAsset, 'current', new Map()) === 'Original revision title')

const { createServer } = await import('../app/node_modules/vite/dist/node/index.js')
const panelRenderer = await createServer({
  root: path.join(rootDir, 'app'),
  server: { middlewareMode: true, hmr: false, watch: null },
})
try {
  const { createElement } = await import('../app/node_modules/react/index.js')
  const { renderToStaticMarkup } = await import('../app/node_modules/react-dom/server.node.js')
  const { PaperAssetAnalysisPanel } = await panelRenderer.ssrLoadModule(
    '/src/features/paper-intelligence/PaperAssetAnalysisPanel.tsx',
  )
  const model = buildPaperAssetSurfaceModel({
    asset: lecturePrototypeAsset,
    analysis: lecturePrototypeAnalysis,
    groupId: 'group-mock-gd-2026-m1-reading-a',
  })
  const analysis = model.analysisByQuestionId['q-mock-gd-2026-m1-021']
  const props = {
    analysis,
    hasActiveQuestion: true,
    activeOptionLabel: 'B',
    activeEvidenceId: analysis.supportEvidenceId,
    onSelectOption() {},
    onSelectEvidence() {},
  }
  const isolatedAsset = structuredClone(lecturePrototypeAsset)
  const isolatedAnalysis = structuredClone(lecturePrototypeAnalysis)
  const goodId = 'group-mock-gd-2026-m1-reading-a'
  const badId = 'reading-bad-teaching'
  isolatedAsset.content.groups[badId] = structuredClone(isolatedAsset.content.groups[goodId])
  isolatedAnalysis.groups[goodId] = { fullTranslationZh: '正常译文' }
  isolatedAnalysis.groups[badId] = {
    selectedLongSentences: [{
      displayText: 'A sentence.', relatedQuestionIds: [], translationZh: '', analysisZh: '',
      underlineRanges: [{ start: 0, end: 1, quote: 'wrong quote' }],
    }],
  }
  const warnings = []
  const originalError = console.error
  let isolatedModels
  try {
    console.error = (...args) => warnings.push(args)
    isolatedModels = [badId, goodId].map((groupId) => buildPaperAssetSurfaceModel({
      asset: isolatedAsset, analysis: isolatedAnalysis, groupId,
    }))
  } finally {
    console.error = originalError
  }
  const [badModel, goodModel] = isolatedModels
  assert('bad teaching group degrades once while the next group and exam content survive',
    badModel.teachingContent?.unavailable === true && warnings.length === 1
      && goodModel.teachingContent.translationParagraphs[0].segments[0].text === '正常译文'
      && JSON.stringify(badModel.surfaceData.questions) === JSON.stringify(goodModel.surfaceData.questions)
      && JSON.stringify(goodModel.surfaceData.questions) === JSON.stringify(model.surfaceData.questions)
      && badModel.surfaceData.textMap.paragraphs.length > 0
      && badModel.surfaceData.annotations.length === 0)
  assert('unavailable teaching renders its honest group message',
    renderToStaticMarkup(createElement(PaperAssetAnalysisPanel, {
      ...props, teachingContent: badModel.teachingContent,
    })).includes('这组讲评暂不可用'))
  isolatedAsset.content.groups[badId].passage.paragraphs = []
  let sourceError = false
  try {
    buildPaperAssetSurfaceModel({ asset: isolatedAsset, analysis: isolatedAnalysis, groupId: badId })
  } catch (error) {
    sourceError = /no confirmed passage paragraphs/.test(error.message)
  }
  assert('missing exam passage still throws instead of becoming unavailable teaching', sourceError)
  const markup = renderToStaticMarkup(createElement(PaperAssetAnalysisPanel, props))
  // Encode fixture text independently of the panel; truncating to keywords or
  // swapping source/target must fail, including punctuation and full notes.
  const encoded = (text) => renderToStaticMarkup(createElement('span', null, text)).slice(6, -7)
  // BUB-522：原文句子已在「答案依据」引文里（引文内画定位词/答案词）时，
  // 「怎么定位 / 为什么选 X」不再重复整句；但每条的原文要么单独列出、要么完整出现在引文里。
  // 引文和单列的原文里可能有画线 / 加粗的小段（span、strong），比字时先去掉标签。
  const quoteTexts = [...markup.matchAll(/<blockquote>([\s\S]*?)<\/blockquote>|class="pi-ps-analysis-pair-target">([\s\S]*?)<\/span><\/span>/g)]
    .map((match) => (match[1] ?? match[2]).replace(/<[^>]+>/g, ''))
  const targetShown = (pair) => quoteTexts.some((quote) => quote.includes(encoded(pair.targetText.trim())))
  assert('reading panel keeps every phrase pair readable: stem source, full target and full note',
    analysis.locationParaphrases.length > 0 && analysis.locationParaphrases.every((pair) =>
      (pair.sourceRole !== 'stem'
        || markup.includes(`class="pi-ps-analysis-pair-source">${encoded(pair.sourceText)}</span>`))
      && targetShown(pair)
      && (!pair.note || markup.includes(`<p>${encoded(pair.note)}</p>`))))
  assert('reading panel splits locate pairs and why-this-option pairs under their own headings',
    !analysis.locationParaphrases.some((pair) => pair.sourceRole === 'stem') || markup.includes('<h4>怎么定位</h4>'))
  assert('reading panel renders skill and stem without duplicate question/answer chrome',
    markup.includes(encoded(analysis.skillLabel)) && markup.includes(encoded(analysis.stem))
      && !markup.includes('pi-ps-analysis-qno') && !markup.includes('pi-ps-analysis-answer'))
  assert('no-selection and unpublished analysis keep distinct honest empty states',
    renderToStaticMarkup(createElement(PaperAssetAnalysisPanel, { ...props, hasActiveQuestion: false }))
      .includes('选一道题看讲评')
      && renderToStaticMarkup(createElement(PaperAssetAnalysisPanel, { ...props, analysis: null }))
        .includes('解析未发布'))

  // 应用文 V4 工单 03、读后续写 V3 工单 03：新版写作讲评（spec D5）。
  const { validateApplicationAnalysisV4 } = await import('../server/paper-import-ai/applicationWritingWorkflow.mjs')
  const { validateContinuationAnalysisV3 } = await import('../server/paper-import-ai/analyzeNarrativeContinuation.mjs')
  const readFixture = (file) => JSON.parse(readFileSync(path.join(rootDir, file), 'utf8'))
  const appFixture = readFixture('docs/cuts/application-writing-v4/qa/fixtures/paper-gaokao-2026-i.json')
  const contFixture = readFixture('docs/cuts/continuation-writing-v3/qa/fixtures/round3-paper-2026-i.json')
  const appWriting = validateApplicationAnalysisV4({
    analysis: appFixture.output, writingTask: appFixture.writingTask, groupPassage: appFixture.groupPassage,
  }).writing
  const contWriting = validateContinuationAnalysisV3({ analysis: contFixture.output, writingTask: contFixture.writingTask }).writing
  const lectureV4 = await panelRenderer.ssrLoadModule('/src/features/paper-browse/WritingLectureV4.tsx')
  const appLecture = lectureV4.writingLectureV4Of('application', appWriting)
  const contLecture = lectureV4.writingLectureV4Of('continuation', contWriting)
  assert('V4 application and V3 continuation writing resolve to the new lecture',
    appLecture?.taskType === 'application' && contLecture?.taskType === 'continuation')
  assert('legacy reviewCard and continuation V1/V2 stay on the old lecture',
    lectureV4.writingLectureV4Of('application', { taskType: 'application', reviewCard: {} }) === null
      && lectureV4.writingLectureV4Of('continuation', {
        taskType: 'continuation', continuationAnalysis: { schemaVersion: 'continuation-analysis-v2' },
      }) === null
      && lectureV4.writingLectureV4Of('continuation', appWriting) === null)
  assert('lecture is handed over only while open on its own group',
    lectureV4.getWritingLectureV4({ lectureOpen: false, panelGroupId: 'g', groupId: 'g', sourceTaskType: 'application', analysis: appWriting }) === null
      && lectureV4.getWritingLectureV4({ lectureOpen: true, panelGroupId: 'h', groupId: 'g', sourceTaskType: 'application', analysis: appWriting }) === null
      && lectureV4.getWritingLectureV4({ lectureOpen: true, panelGroupId: 'g', groupId: 'g', sourceTaskType: 'application', analysis: appWriting }) !== null)
  const blocksOf = (markup) => [...markup.matchAll(/data-writing-lecture-block="(\w+)"/g)].map((match) => match[1])
  const railMarkup = (lecture, variant) => renderToStaticMarkup(
    createElement(lectureV4.WritingLectureV4Rail, { lecture, variant }))
  const appStandard = railMarkup(appLecture, 'standard')
  const appAdvanced = railMarkup(appLecture, 'advanced')
  const contStandard = railMarkup(contLecture, 'standard')
  const contAdvanced = railMarkup(contLecture, 'advanced')
  assert('application rail: task card, paragraph notes, expressions; what the advanced essay adds only with it',
    blocksOf(appStandard).join() === 'taskCard,notes,expressions'
      && blocksOf(appAdvanced).join() === 'taskCard,notes,expressions,beyondStandard',
    blocksOf(appAdvanced).join())
  assert('continuation rail: the six D5 blocks in order',
    blocksOf(contStandard).join() === 'reading,taskCard,notes,expressions,pitfalls'
      && blocksOf(contAdvanced).join() === 'reading,taskCard,notes,expressions,pitfalls,beyondStandard',
    blocksOf(contAdvanced).join())
  const appWithBasics = structuredClone(appLecture)
  appWithBasics.analysis.taskCard.basics = {
    form: '建议帖', personTense: '第一人称、一般现在时', readerTone: '对同龄人说话', goal: '分享时间分配建议',
  }
  const appWithBasicsMarkup = railMarkup(appWithBasics, 'standard')
  assert('application rail: basics, content points, then model essay choices',
    /文体格式[\s\S]*人称时态[\s\S]*读者语气[\s\S]*交际目的[\s\S]*内容要点[\s\S]*范文的选择（可以换）/.test(appWithBasicsMarkup))
  const contWithRoute = structuredClone(contLecture)
  const contEvidence = contFixture.writingTask.materialText.split(/\s+/).slice(0, 6).join(' ')
  contWithRoute.analysis.reading.questions = [
    { question: '人物', answer: 'Emily 和帮助她的夫妇。' },
    { question: '视角与风格', answer: '第三人称叙述。', evidence: [contEvidence] },
    { question: '待解决问题', answer: 'Emily 的车被困在雪里。' },
  ]
  contWithRoute.analysis.taskCard = {
    route: '夫妇先帮 Emily 脱困，再接她回来取车。',
    paragraphs: [
      { paragraph: 1, must: '交代怎样离开。', draft: '夫妇送 Emily 去车站。', bridgeQuote: contFixture.writingTask.continuationStarters[1], bridge: '她回来时，车拖出来了吗？' },
      { paragraph: 2, must: '接上她回来取车。', draft: '他们一起喝热巧克力。' },
    ],
  }
  const contWithRouteMarkup = railMarkup(contWithRoute, 'advanced')
  assert('continuation rail: evidence, source links and route replace the old task card',
    blocksOf(contWithRouteMarkup).join() === 'reading,sourceLinks,route,notes,expressions,pitfalls,beyondStandard'
      && /人物[\s\S]*视角与风格[\s\S]*待解决问题[\s\S]*可用伏笔[\s\S]*两段怎么写[\s\S]*题目要求[\s\S]*范文这样写[\s\S]*两段之间/.test(contWithRouteMarkup)
      && contWithRouteMarkup.includes(encoded(contEvidence))
      && !contWithRouteMarkup.includes('审题卡'))
  assert('rails show every quote, expression, pitfall and reading answer from the fixtures',
    [appLecture, contLecture].every((lecture) => {
      const markup = railMarkup(lecture, 'advanced')
      const a = lecture.analysis
      return a.taskCard.taskRequires.every((text) => markup.includes(encoded(text)))
        && markup.includes(encoded(a.taskCard.thisEssayChooses))
        && a.standard.notes.every((note) => markup.includes(encoded(note.role))
          && note.items.every((item) => markup.includes(encoded(item.quote)) && markup.includes(encoded(item.explain))))
        && a.standard.expressions.every((item) => markup.includes(encoded(item.expression)) && markup.includes(encoded(item.function)))
        && a.advanced.beyondStandard.every((item) => markup.includes(encoded(item.quote)) && markup.includes(encoded(item.explain)))
    })
      && contLecture.analysis.reading.questions.every((item) => contAdvanced.includes(encoded(item.answer)))
      && contLecture.analysis.reading.sourceLinks.every((item) => contAdvanced.includes(encoded(item.sourceQuote)))
      && contLecture.analysis.standard.pitfalls.every((item) => contAdvanced.includes(encoded(item.pitfall))))
  assert('rails and essays have no empty paragraph lines',
    ![appStandard, appAdvanced, contStandard, contAdvanced].some((markup) => /<p[^>]*>\s*<\/p>/.test(markup))
      && [appLecture, contLecture].every((lecture) => ['standard', 'advanced'].every((variant) => {
        const paragraphs = lectureV4.essayParagraphs(lectureV4.essayOf(lecture, variant))
        return paragraphs.length >= 2 && paragraphs.every((paragraph) => paragraph.trim() === paragraph && paragraph.length > 0)
      }))
      && lectureV4.essayParagraphs(contLecture.analysis.standard.essay).length === 2)
  const barMarkup = renderToStaticMarkup(createElement(lectureV4.EssayVariantBar, { value: 'advanced', onChange: () => {} }))
  assert('essay switch is one radiogroup with 标准版 / 提高版 and a single tab stop on the chosen one',
    barMarkup.includes('role="radiogroup"')
      && (barMarkup.match(/role="radio"/g) ?? []).length === 2
      && /aria-checked="true" tabindex="0" data-value="advanced"/.test(barMarkup)
      && /aria-checked="false" tabindex="-1" data-value="standard"/.test(barMarkup)
      && barMarkup.includes('标准版') && barMarkup.includes('提高版'))
} finally {
  await panelRenderer.close()
}

assert('原卷范文在作答框下面单独成篇，框里给定的标题、称呼、落款各只出现一次（BUB-683）',
  spawnSync(process.execPath, ['--test', path.join(rootDir, 'scripts/import-pipeline/writing-source-essay-render.test.mjs')],
    { stdio: 'inherit' }).status === 0)

if (failed > 0) {
  console.error(`\npaper-browse verify FAILED: ${passed} passed, ${failed} failed`)
  process.exit(1)
}

console.log(`\npaper-browse verify passed: ${passed} passed, 0 failed`)
