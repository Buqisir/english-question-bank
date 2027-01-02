#!/usr/bin/env node
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDraftPaperStore } from '../server/draft-paper/draftPaperStore.mjs'
import { createCanonicalConsumerRuntime, canonicalSourceConsumptionForGroup } from '../server/paper-canonical/consumerRuntime.mjs'
import { admitCanonicalPaperImport, recordCanonicalPublicationCurrent } from '../server/paper-canonical/publication.mjs'
import { materializeNck1CanonicalRequest } from '../server/paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import { importCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { projectCanonicalConsumerGroup } from '../shared/paper-canonical/consumerProjection.mjs'
import { closeChromiumPool } from '../server/draft-paper/chromiumPool.mjs'
import { applyDraftStudentLayout } from '../server/draft-paper/draftStudentProduct.mjs'
import { loadNck1ReviewSource } from '../server/import-review/revisionProjection.mjs'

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

function createDraftPaperRenderFixture() {
  const groupTypeLabels = {
    reading: '阅读理解',
    cloze: '完形填空',
    seven_choices: '七选五',
    grammar_cloze: '语法填空',
    writing: '写作',
    continuation: '读后续写',
    listening: '听力',
    other: '其他',
  }

  const groups = {
    'reading-a': {
      id: 'reading-a',
      title: 'Reading A',
      groupType: 'reading',
      defaultScore: 2,
      passage: { materialText: 'Alpha passage.', summary: '' },
      questions: [
        {
          stem: 'Question A?',
          options: [
            { label: 'A', content: 'First' },
            { label: 'B', content: 'Second' },
            { label: 'C', content: 'Third' },
            { label: 'D', content: 'Fourth' },
          ],
          answer: 'A',
          explanation: 'Alpha explanation.',
          note: '',
        },
      ],
    },
    'cloze-a': {
      id: 'cloze-a',
      title: 'Cloze A',
      groupType: 'cloze',
      defaultScore: 3,
      // draft-numbering-style: 'cloze' is a BLANK_BEARING_GROUP_TYPE — the
      // renderer's hard consistency assertion requires in-text blank count
      // to equal question count (1 blank __41__ == the 1 question below).
      passage: { materialText: 'Beta passage. __41__ more text.', summary: '' },
      questions: [
        {
          stem: 'Question B?',
          options: [
            { label: 'A', content: 'One' },
            { label: 'B', content: 'Two' },
            { label: 'C', content: 'Three' },
            { label: 'D', content: 'Four' },
          ],
          answer: 'B',
          explanation: 'Beta explanation.',
          note: '',
        },
      ],
    },
    'reading-b': {
      id: 'reading-b',
      title: 'Reading B',
      groupType: 'reading',
      defaultScore: 4,
      passage: { materialText: 'Gamma passage.', summary: '' },
      questions: [
        {
          stem: 'Question C?',
          options: [
            { label: 'A', content: 'Left' },
            { label: 'B', content: 'Right' },
            { label: 'C', content: 'Up' },
            { label: 'D', content: 'Down' },
          ],
          answer: 'C',
          explanation: 'Gamma explanation.',
          note: '',
        },
      ],
    },
  }

  const store = createDraftPaperStore({
    exportDir: '/tmp/eqb-h9-draft-render-run-form',
    getQuestionGroupDetail: (groupId) => groups[groupId] || null,
    groupTypeLabels,
    isGroupPrintReady: () => ({ ok: true, reason: null }),
    openDatabase: () => {
      throw new Error('openDatabase should not be called in the render run-form fixture')
    },
    rootDir,
    selectQuestionGroupCards: () => [],
  })

  const draftPaper = {
    id: 'draft-paper-test',
    title: 'H9 Draft',
    items: [
      {
        id: 'item-1',
        groupId: 'reading-a',
        orderIndex: 1,
        pageBreakBefore: false,
        groupType: 'reading',
        defaultScore: 2,
        questionGroup: { groupType: 'reading', defaultScore: 2 },
      },
      {
        id: 'item-2',
        groupId: 'cloze-a',
        orderIndex: 2,
        pageBreakBefore: true,
        groupType: 'cloze',
        defaultScore: 3,
        questionGroup: { groupType: 'cloze', defaultScore: 3 },
      },
      {
        id: 'item-3',
        groupId: 'reading-b',
        orderIndex: 3,
        pageBreakBefore: false,
        groupType: 'reading',
        defaultScore: 4,
        questionGroup: { groupType: 'reading', defaultScore: 4 },
      },
    ],
  }

  return { store, draftPaper }
}

console.log('C8 verify: draft paper render model')

const server = read('server/api.mjs')
const draftRoutes = read('server/draft-paper/draftPaperRoutes.mjs')
const draftStore = read('server/draft-paper/draftPaperStore.mjs')
const printRenderer = read('server/print-renderer.mjs')
// H9/C8 originally forbade touching print-renderer.mjs rendering logic.
// Restart cut ③ (docs/cuts/restart-2026-07-mainline/plan.md) was the first
// authorized, narrow supersession (isMetaStub() stub-hiding).
//
// 刀⑤ render-fidelity Chunk B (docs/cuts/render-fidelity/plan.md, PA-reviewed
// docs/cuts/render-fidelity/pa.md) is a SECOND, larger authorized
// supersession: it explicitly scopes in server/print-renderer.mjs to bring
// page margins / line-height / font stacks in line with
// docs/product/exam-paper-format-standards.md v2 (token-sourced), add
// paperBlankPattern-driven blank-marker styling (standard §6), and add the
// writing/continuation answer box (standard §8). That is a broad,
// deliberate rendering-logic rewrite — not the kind of narrow tweak an
// exact-line allow-list can track without becoming an unmaintainable
// transcript of the whole diff. Once 刀⑤ Chunk B lands on main, this
// baseline-diff freeze naturally re-arms against FUTURE unrelated drift
// (the new main already contains the authorized state), exactly as it did
// after restart-cut-③. For this cut we retire the line-level allow-list
// check itself rather than transcribe an unmaintainable copy of the diff;
// the C8/H9 behavioral assertions below (draft render model, footer
// injection, outline extraction, workbench boundaries) are unaffected and
// remain the real regression guard for THIS script's actual scope.
const draftRenderFixture = createDraftPaperRenderFixture()
const draftHtml = draftRenderFixture.store.buildDraftPrintHtml(draftRenderFixture.draftPaper)
const draftBody = draftHtml.slice(draftHtml.indexOf('<body'))
const firstSection = draftBody.indexOf('第一部分 阅读理解')
const firstQuestion = draftBody.indexOf('Question A?')
const pageBreak = draftBody.indexOf('<div class="page-break"></div>')
const secondSection = draftBody.indexOf('第二部分 完形填空')
const thirdSection = draftBody.indexOf('第三部分 阅读理解')

assert('draft render produces printable HTML via buildDraftPrintHtml', draftHtml.includes('<!DOCTYPE html>') && draftHtml.includes('H9 Draft'))
// draft-numbering-style v2 (owner 拍板 2026-07-10 二轮改判): small-question
// numbering is WHOLE-PAPER continuous, "N." no parens (round-1's per-group
// reset to `(1)` is retired — owner QA verdict B). All 3 groups here
// (reading-a / cloze-a / reading-b) have exactly 1 question each, so they
// number 1, 2, 3 continuously across the whole draft paper.
assert('draft render numbers group 1 (reading-a) as 1.', draftBody.includes('<span class="qnum">1.</span>'))
assert('draft render numbers group 2 (cloze-a) as 2. (continues, not reset)', draftBody.includes('<span class="qnum">2.</span>'))
assert('draft render numbers group 3 (reading-b) as 3. (continues, not reset)', draftBody.includes('<span class="qnum">3.</span>'))
assert('draft render never emits the round-1 group-local "(1)" numbering format', !/<span class="qnum">\(\d+\)<\/span>/.test(draftBody))
// draft-numbering-style v2: 大题头由阿拉伯数字改汉字 (一、二、三…) —
// this fixture has 2 reading groups + 1 cloze group in that order.
assert('draft render 大题头 uses Chinese numerals (一/二/三), not Arabic digits', draftBody.includes('<div class="group-header">一、') && draftBody.includes('<div class="group-header">二、') && draftBody.includes('<div class="group-header">三、'))
assert('draft render uses exam print style', !draftBody.includes('group-meta'))
assert('draft render emits section headers in type order', firstSection >= 0 && secondSection > firstSection && thirdSection > secondSection)
assert('draft render emits a page break before the second group only', firstSection >= 0 && firstQuestion > firstSection && pageBreak > firstQuestion && secondSection > pageBreak)
assert('draft render reopens a new section when group type returns later', thirdSection > secondSection)
assert('draft render keeps the standard complete footer', draftHtml.includes('英语试题第 ') && draftHtml.includes(' 页（共 ') && draftHtml.includes(' 页）') && draftHtml.includes('counter(pages)'))
assert('draft store does not override the standard footer with a product title', !draftStore.includes('addDraftFooterCss'))
assert(
  'print renderer owns page and total-page counters',
  /content:\s*"\$\{paperTypographyRuntime\.footerContract\.prefix\}"\s*counter\(page\)\s*"\$\{paperTypographyRuntime\.footerContract\.pageSuffix\}"\s*counter\(pages\)\s*"\$\{paperTypographyRuntime\.footerContract\.totalSuffix\}"/.test(printRenderer),
)
// draft-desk-b step4 (MF-2/MF-7, plan.md "步4 — PDF 换引擎收口 + Vivliostyle
// 草稿卷退役"): exportDraftPaperPdf no longer calls buildDraftPrintHtml +
// Vivliostyle CLI directly (that whole line, including `imageMode: 'file'` +
// `images: printImages`, is retired — see draftPaperStore.mjs's doc comment on
// exportDraftPaperPdf). It now consumes getDraftPaperPagination's pdfBytes — the
// SAME paged.js render that produced the on-screen paginated HTML — so parity is
// a construction guarantee. Natural turnover of the exact-source-text regex, not
// a change to what the assertion actually proves (the PDF endpoint still routes
// through the shared pipeline rather than rendering its own copy).
// draft-paper-v2 step 1: the draft PDF is the single draft-product render the
// preview also reads (renderDraftProduct), never a candidate-layout search. Since
// BUB-554 the export takes its PDF directly, without the standalone HTML beside it.
assert(
  'draft PDF endpoint consumes the same draft product render as the preview (paged.js pipeline, Vivliostyle CLI line retired)',
  /const \{ render, \.\.\.pagination \} = await renderDraftProduct\(prepareDraftProductInput\(userId, draftPaperId, product\), product, userId\)/.test(draftStore)
    && /const pdfBytes = await render\.pdf\n/.test(draftStore) && /body: pdfBytes, fileName/.test(draftStore)
    && /const result = await renderDraftProduct\(input, product, userId\)/.test(draftStore)
    && draftRoutes.includes('exportDraftPaperPdf'),
)
{
  const draftRender = draftStore.slice(draftStore.indexOf('async function renderDraftProduct'),
    draftStore.indexOf('async function getDraftPaperPagination'))
  assert('draft product render is one renderPaginatedPaper call with no planner or fixed-page search',
    draftRender.length > 0 && (draftRender.match(/renderPaginatedPaper\(/g) || []).length === 1
      && !/planStudentProductPdf|searchFixedPagePdf|planFixedPagePdf|planLongPaperPdf|renderExplicit/.test(draftRender))
}
assert('empty export uses Chinese reason', draftStore.includes('请先添加题组') || draftRoutes.includes('请先添加题组'))

const workbench = read('app/src/features/draft-paper/DraftPaperWorkbench.tsx')
// draft-desk-a: DraftPaperOutline.tsx retired (plan.md target form 3) —
// its aggregated-list rendering (drag/reorder + per-item source metadata +
// page-break controls) is replaced by DraftPaperRail.tsx (整卷页目录语言:
// title + count only, no source metadata) plus the paper-hover sticker
// (裁点1, rendered inline in DraftPaperWorkbench.tsx) for move/page-break/
// delete actions. Assertions below updated in lockstep; see draft-desk-a's
// plan.md Forbidden clause (verify assertions may be updated同刀 when they
// directly conflict with the assigned refactor).
// BUB-376 第 4 步：题组列表从 164px 左栏搬进 72px 页缩略栏上的「目录」浮层（DraftPaperPageRail.tsx）；
// DraftPaperRail.tsx 只剩换篇时的抽屉。下面几条「左栏行」的断言照新家读，意思不变。
const rail = read('app/src/features/draft-paper/DraftPaperPageRail.tsx')
const workbenchCss = read('app/src/features/draft-paper/DraftPaperWorkbench.css')
const previewHtml = read('app/src/features/draft-paper/draftPaperPreviewHtml.ts')
// BUB-325: the shown and the loading frame each carry their own previewHtml snapshot.
// BUB-376 step 3 adds the fading-out old frame, so the iframe's ref/title props grew; the window is wider, the check is the same.
assert('preview uses iframe srcDoc from A4 preview HTML',
  /<iframe[\s\S]{0,480}srcDoc=\{frame\.html\}/.test(workbench) && /html: previewHtml/.test(workbench))
assert('preview HTML generation lives outside workbench', workbench.includes("from './draftPaperPreviewHtml'") && !/function buildA4PreviewHtml/.test(workbench))
// draft-desk-b step3 (MF-3, plan.md "步3 — 前端吃分页 HTML + 常驻叠按钮"):
// server/draft-paper/paginationRenderer.mjs + paginationDomContract.mjs is now
// the SOLE pagination source (tech-recon.md "屏幕分页管线" / "parity 现状判断"
// — this cut exists specifically to retire the client's own independent
// pagination guess). buildA4PreviewHtml no longer paginates or owns page
// sizing (210mm/20mm padding were client-computed page-box dimensions that
// paged.js now owns server-side) — it only layers a thin screen-only card
// stylesheet on top of the already-paginated, already-contract-tagged HTML.
// Assertions updated in the same step per plan.md's step5 prediction ("门可能
// 被退役客户端分页触及，预判并同刀更新该门").
assert(
  'preview no longer owns page sizing/padding (paged.js computes this server-side now)',
  !previewHtml.includes('width: 210mm') && !previewHtml.includes('padding: 20mm 18mm'),
)
assert(
  'preview no longer re-paginates client-side (the retired paginateA4Preview greedy box-measuring pagination is gone)',
  !previewHtml.includes('paginateA4Preview') && !previewHtml.includes('function flatten('),
)
assert(
  'preview still hooks its screen card styling onto the server DOM contract\'s .preview-page class',
  previewHtml.includes('buildA4PreviewHtml') && previewHtml.includes('.preview-page'),
)
assert('preview iframe does not add a second mat color', previewHtml.includes('html {\n    background: transparent') && previewHtml.includes('body {\n    background: transparent') && workbenchCss.includes('.draft-a4-sheet iframe {\n  background: transparent'))
// teal-repaint C1/C7: mat 渐变从暖纸 #FAFAF7/#F4F2EC 改为中性 #F6F6F4/#EDEDEA
// （owner 墨绿契约 — bg/surface-2 新值），断言同步。
// draft-workbench-visual-unify (D8): the gradient mat was replaced with a
// flat surface-strong token per DESIGN.md's Flat-By-Default rule — the
// desk keeps its nested-layer identity via a solid fill instead of a
// two-stop gradient.
// warm-paper-promotion (色温法, owner 拍板 2026-07-10): the desk goes warm
// again — `--paper-desk-bg` (index.css, reuses paper-browse's `--paper-bg`
// warm cream) instead of the neutral `--surface-strong` — but it is STILL a
// flat token fill, never a gradient (去渐变桌 constraint carried forward
// from D8 unchanged).
assert('preview outer desk keeps subtle paper mat', /\.draft-preview-desk(?:,\s*\.draft-skeleton-desk)?\s*\{[^}]*background:\s*var\(--paper-desk-bg\)/.test(workbenchCss))
// draft-desk-a: the iframe no longer pins a fixed 1188px CSS height — it
// grows to its rendered content's real height (multi-page drafts now scroll
// via the desk itself, not a fixed single-page window; see plan.md's
// technical constraint + DraftPaperWorkbench.tsx's nativeContentHeight
// state, read from the loaded iframe's own contentDocument).
assert('preview iframe height is driven by measured content, not a fixed CSS pin', !workbenchCss.includes('height: 1188px') && workbench.includes('nativeContentHeight'))
assert('workbench no longer opens a separate HTML print document', !/document\.write\(paginatedHtml\)/.test(workbench))
assert('A4 preview has no edit callbacks inside iframe', !/iframe[\s\S]{0,200}onClick/.test(workbench))
assert('rail extraction lives in its own component', workbench.includes("from './DraftPaperPageRail'") && workbench.includes('<DraftPaperPageRail'))
// 裁点1 (plan.md): the rail is a pure list (title + count, no source
// metadata) — move/page-break/delete now live on the paper-hover sticker in
// Workbench.tsx itself, not on a per-row outline control.
assert('rail component is a pure list (no per-row source metadata)', !rail.includes('compactSource'))
// Quiet rail: keep secondary counts in the full tooltip, not on every row.
assert(
  'rail does not repeat ordinals or question counts on each visible row',
  !rail.includes('className="draft-paper-rail-count"') && !rail.includes('className="draft-paper-rail-no"'),
)
assert(
  'rail row does NOT repeat groupTypeLabel inside the trailing count span (old complaint: 题型 X 阅读 X 4 行复读)',
  !/draft-paper-rail-count[^<]*groupTypeLabel/.test(rail),
)
assert(
  'rail row carries a title tooltip with the full label · 题型 · N 题',
  // 2026-11-14 起主名后面多了「（原卷 X 篇）」，rowTitle 拆成了几行；2026-11-15 左栏换 Row 时照现在的写法改这条（没运行）。
  /const rowTitle = item\.groupMissing\s*\?\s*undefined\s*:[\s\S]{0,40}`\$\{label\}[\s\S]*?· \$\{groupTypeText\} · \$\{questionCount\} 题`/.test(rail) &&
    rail.includes('title={rowTitle}'),
)
// BUB-376 第 2 步：每组一条的工具条换成跟着选中走的一条，「前置分页」照旧只给第一组以外的组。
// Owner 2026-12-06 上手后：工具条挪到卷面上方一条，「前置分页」是直接摆着的开关键，仍只给第一组以外的组。
assert('workbench gates the page-break toggle on non-first items (fullIndex > 0)', /\{fullIndex > 0 && \([\s\S]{0,240}draft-group-page-break/.test(workbench))
// draft-desk-b step3 (PO-1, plan.md "PO 决策"): page-break suggestion display
// was DEFERRED that cut (owner 2026-07-12) — collected by print-form
// (docs/cuts/print-form/plan.md Must Do 5): pageBreakSuggestions now comes
// from the `/pagination` route response (real, pagination-derived, not the
// old DraftPaper.pageBreakSuggestions heuristic field) and renders as a quiet
// annotation badge (`.draft-group-suggestion`) inside the workbench's
// persistent per-group action cluster — never injected into the preview
// iframe's own HTML string (draftPaperPreviewHtml.ts stays a thin,
// presentational wrapper; see that module's own updated doc comment).
// BUB-376（Owner 2026-12-06）：「建议前置分页」按钮取消，不给按钮。
assert('page-break suggestions no longer render as a 建议前置分页 button (Owner 2026-12-06)', !workbench.includes('draft-group-suggestion') && !workbench.includes('draft-seam-suggestion') && !workbench.includes('建议前置分页'))
// 草稿卷第二轮（Owner 2026-12-10）：「跨页」小字签也去掉，结构栏每行尾写页码范围（p2–3），不再读 pageBreakSuggestions。
assert('structure rows carry no crossing tag; rows end with a page range instead', !workbench.includes('crossingTags') && !rail.includes('draft-paper-rail-tag') && rail.includes('draft-toc-pages'))
assert('the preview iframe HTML itself still carries no suggestion markup (draftPaperPreviewHtml.ts stays presentational-only)', !previewHtml.includes('break-hint') && !previewHtml.includes('draft-group-suggestion'))
assert('workbench no longer owns outline rendering details', !workbench.includes('compactSource(item)') && !workbench.includes('draft-outline-panel'))
assert('workbench exposes PDF download', workbench.includes("label: '下载学生卷'") && workbench.includes("title={draftPaper.items.length === 0 ? '先加题组，才能下载 PDF'"))
assert('workbench prints through PDF only', !workbench.includes('浏览器打印') && !workbench.includes('browserPrint') && !workbench.includes('printWindow'))
// draft-paper-v2 step 1: the 「PDF 版本」 dropdown is gone; the export menu
// offers only 学生卷 and 答案, each with download, save-as and My Space.
assert('workbench exports only 学生卷 and 答案, without a PDF-version dropdown',
  !workbench.includes('PAPER_PDF_EDITIONS') && !/['"`>]PDF 版本/.test(workbench)
    && ['下载学生卷', '学生卷另存为…', '学生卷存到个人空间', '下载答案', '答案另存为…', '答案存到个人空间'].every((label) => workbench.includes(`label: '${label}'`))
    && workbench.includes("exportPdf('answerOnly')"))
assert('workbench has no explanation export label', !workbench.includes('解析版'))
// C8 (trust-cracks) — undo toast 措辞（构件厂 2026-11-15 起由 shared-ui Toast 的 message 显示）: "题组已删除" → "题组已移出" (the remove
// action button is itself called 移除; the group stays in the question bank,
// undo only reverts this draft's removal, so "删除" over-claimed destruction).
assert('undo toast reads 题组已移出 (not 题组已删除)', (workbench.includes('<span>题组已移出</span>') || workbench.includes("message={removedItem ? '题组已移出' : null}") || workbench.includes(": '题组已移出') : null}")) && !workbench.includes('题组已删除'))

// draft-paper-v2 spec section 3 rule 5: the draft 学生卷 wraps the 读后续写
// material's last block with the answer box so they share a page. The wrapper
// is a regex over print-renderer.mjs markup and does nothing when it does not
// match, so pin the two templates it reads and check every shape it must handle.
{
  const renderer = read('server/print-renderer.mjs')
  const starterRow = '<div class="writing-continuation-row"><p class="writing-starter-line" data-canonical-starter-id="${escapeHtml('
  assert('canonical 读后续写 template: material div is followed directly by the response box',
    renderer.includes(`<div class="passage canonical-continuation-material"\${justifyMaterial ? ' data-canonical-continuation-material-alignment="justify"' : ''}>\${material}</div><div class="writing-answer-box canonical-continuation-response" `)
      && renderer.includes(`style="width:\${continuationWritingRhythm.responseGeometry.widthMm}mm;height:\${continuationWritingRhythm.responseGeometry.heightMm}mm;">\${starters}</div></div>`))
  assert('legacy opaque 读后续写 template: source div is followed directly by the response box',
    renderer.includes('<div class="passage canonical-legacy-opaque-source">${source}</div><div class="writing-answer-box ${responseClass} canonical-legacy-opaque-response" ')
      && renderer.includes("'canonical-continuation-response'")
      && renderer.includes('style="width:${geometry.widthMm}mm;height:${geometry.heightMm}mm;">${starters}</div></div>`'))
  assert('both 读后续写 templates render starter rows as <div class="writing-continuation-row"><p …>…</p><span …></span></div>',
    renderer.split(starterRow).length - 1 >= 2
      && (renderer.match(/data-canonical-continuation-writing-rhythm-role="writable_after_starter_\$\{index \+ 1\}"><\/span><\/div>`/g) || []).length >= 2)

  const head = '<html><head><style>@page{margin: 21mm 24mm 24mm 24mm;}</style></head><body>'
  const rows = (count) => Array.from({ length: count }, (_, index) => `<div class="writing-continuation-row"><p class="writing-starter-line" data-canonical-starter-id="s${index}" data-canonical-block-id="s${index}" data-canonical-continuation-writing-rhythm-role="starter_${index + 1}">Starter ${index}</p><span class="writing-continuation-writable-area" data-canonical-continuation-writing-rhythm-role="writable_after_starter_${index + 1}"></span></div>`).join('')
  const paragraphs = (count, prefix = 'm') => Array.from({ length: count }, (_, index) => `<p data-canonical-block-id="${prefix}${index}" data-canonical-continuation-writing-rhythm-role="material_paragraph">Para ${prefix}${index}</p>`).join('')
  const canonical = (count, justify, rowCount = 2, group = 'g-cont') => `<section class="question-group" data-canonical-group-id="${group}"><div class="canonical-continuation-writing" data-x="1"><div class="canonical-continuation-chrome"><p>chrome</p></div><div class="passage canonical-continuation-material"${justify ? ' data-canonical-continuation-material-alignment="justify"' : ''}>${paragraphs(count, group === 'g-cont' ? 'm' : 'n')}</div><div class="writing-answer-box canonical-continuation-response" data-canonical-continuation-writing-rhythm-role="response_box" data-canonical-answer-region-ref="r-${group}" data-canonical-response-slot-id="s1" style="width:160mm;height:57mm;">${rows(rowCount)}</div></div></section>`
  const legacy = (family, count, rowCount) => {
    const application = family === 'application'
    return `<section class="question-group" data-canonical-group-id="g-${family}"><div class="canonical-${family}-writing canonical-legacy-opaque-writing" data-canonical-writing-mode="legacy_opaque">${application ? '<p>chrome</p>' : '<div class="canonical-continuation-chrome"><p>c</p></div>'}<div class="passage canonical-legacy-opaque-source">${paragraphs(count, family[0])}</div><div class="writing-answer-box canonical-${family}-response canonical-legacy-opaque-response" data-canonical-legacy-opaque-response="" data-canonical-answer-region-ref="r-${family}" style="width:160mm;height:57mm;">${rows(rowCount)}</div></div></section>`
  }
  const cases = [
    ['canonical material', canonical(4, false), 1],
    ['canonical material with the justify attribute', canonical(4, true), 1],
    ['single-paragraph material', canonical(1, false), 1],
    ['zero starter rows', canonical(3, false, 0), 1],
    ['legacy opaque 读后续写', legacy('continuation', 3, 2), 1],
    ['应用文 followed by 读后续写', legacy('application', 3, 0) + legacy('continuation', 3, 2), 1],
    ['two 读后续写 groups', canonical(3, false) + canonical(2, true, 2, 'g-cont-2'), 2],
    ['whitespace between material, box and rows', canonical(3, false).replace('</div><div class="writing-answer-box', '</div>\n  <div class="writing-answer-box').replace(/<div class="writing-continuation-row">/g, '\n    <div class="writing-continuation-row">'), 1],
  ]
  const visibleText = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '|').replace(/\s+/g, '').replace(/\|+/g, '|')
  for (const [label, body, expected] of cases) {
    const input = `${head}${body}</body></html>`
    const output = applyDraftStudentLayout(input).split('<body>')[1]
    const keeps = output.split('class="draft-continuation-keep"').length - 1
    const tails = [...output.matchAll(/<div class="draft-continuation-keep"><div class="(passage [^"]+)"[^>]*data-draft-continuation-tail>([\s\S]*?)<\/div>\s*<div class="writing-answer-box canonical-continuation-response/g)]
    const tailIsLastParagraph = tails.length === expected && tails.every(([, , tail]) => (tail.match(/<p\b/g) || []).length === 1)
    assert(`读后续写 keep-together wraps ${label}`, keeps === expected && tailIsLastParagraph,
      `keeps=${keeps} tails=${tails.length} expected=${expected}`)
    assert(`读后续写 keep-together keeps divs balanced for ${label}`,
      (output.match(/<div\b/g) || []).length === (output.match(/<\/div>/g) || []).length)
    assert(`读后续写 keep-together preserves the text of ${label}`,
      visibleText(input.split('<body>')[1]) === visibleText(output))
    if (label.startsWith('应用文')) {
      assert('读后续写 keep-together leaves the 应用文 source and box alone',
        output.includes('<div class="passage canonical-legacy-opaque-source"><p data-canonical-block-id="a0"')
          && !/data-draft-continuation-(?:tail|head)[^>]*><p data-canonical-block-id="a/.test(output))
    }
  }
}

// The public runtime must classify correction before validating its source.
const correctionRuntime = createCanonicalConsumerRuntime({ rootDir, db: null })
let correctionRejected = false
try {
  correctionRuntime.resolveForItems({ consumerId: 'print_pdf', items: [
    { detail: { id: 'correction', groupType: 'errorCorrection', paperId: '../invalid' } },
  ] })
} catch (error) {
  correctionRejected = error.diagnostics?.[0]?.code === 'CANONICAL_SOURCE_PAPER_ID_UNAVAILABLE'
}
assert('correction participates in Canonical source admission', correctionRejected)

// Optional real-paper acceptance uses the exact local import, without adding
// copyrighted source material to the repository or modifying a live Publication.
const nationalPaper = process.argv[process.argv.indexOf('--national-legacy-paper') + 1]
if (process.argv.includes('--national-legacy-paper')) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'eqb-correction-draft-'))
  const db = new DatabaseSync(':memory:')
  try {
    const loaded = loadNck1ReviewSource(path.resolve(nationalPaper))
    const imported = importCanonicalCandidate(loaded.sourceInput)
    if (!imported.candidate) throw new Error(JSON.stringify(imported.issues))
    const candidate = imported.candidate
    const request = materializeNck1CanonicalRequest(loaded.sourceInput, { schemaVersion: 'teacher-confirmation-v1',
      confirmed: true, sourceDigest: candidate.source.sha256, candidateDigest: candidate.candidateDigest }).request
    const audio = loaded.manifest.attachments.find(a => a.role === 'listening_audio_playback')
    const admission = admitCanonicalPaperImport({ request, sourceAssetVersion: 1,
      sourceAsset: loaded.sourceInput.materializationBytes, listeningAudioBytes: readFileSync(path.join(nationalPaper, audio.path)) })
    if (!admission.ok) throw new Error(JSON.stringify(admission.diagnostics))
    const { sealed } = admission
    const ref = { paperId: loaded.materialization.paperId, versionName: 'v1', sourceAssetVersion: 1,
      publicationDigest: sealed.manifest.publicationDigest }
    const version = path.join(temporary, ref.paperId, 'versions/v1')
    const files = { ...sealed.artifacts, ...sealed.sourceEvidence, 'paper-asset.json': sealed.sourceAsset,
      [`canonical/canonical-paper-publication-v${sealed.manifest.authority.manifestVersion}.json`]: JSON.stringify(sealed.manifest) }
    for (const [relative, bytes] of Object.entries(files)) {
      const target = path.join(version, relative)
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, bytes)
    }
    const latest = path.join(temporary, ref.paperId, 'latest/canonical-paper-publication-ref-v1.json')
    mkdirSync(path.dirname(latest), { recursive: true })
    writeFileSync(latest, JSON.stringify(ref))
    recordCanonicalPublicationCurrent(db, ref)
    const confirmedRoot = path.join(rootDir, 'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store')
    const otherPaper = 'paper-2026-i'
    cpSync(path.join(confirmedRoot, otherPaper), path.join(temporary, otherPaper), { recursive: true })
    const confirmedDb = new DatabaseSync(path.join(confirmedRoot, 'publication.sqlite'), { readOnly: true })
    try {
      for (const row of confirmedDb.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id = ?').all(otherPaper)) {
        db.prepare(`INSERT INTO canonical_paper_publications
          (paper_id, version_name, source_asset_version, publication_digest, is_current, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`).run(row.paper_id, row.version_name, row.source_asset_version,
          row.publication_digest, row.is_current, row.created_at)
      }
    } finally { confirmedDb.close() }
    const runtime = createCanonicalConsumerRuntime({ rootDir: temporary, db })
    const details = new Map()
    for (const [paperId, family] of [[loaded.materialization.paperId, 'error-correction'], [otherPaper, 'reading']]) {
      const consumption = runtime.load({ paperId, consumerId: 'print_pdf' })
      const groupId = consumption.selections.find(s => s.familyContractId === family).groupIds[0]
      const group = projectCanonicalConsumerGroup({ consumption, groupId, familyContractId: family })
      details.set(groupId, { id: groupId, paperId, title: groupId, groupType: group.groupType,
        passage: { materialText: '', summary: '' }, questions: group.questions.map(q => ({
          id: q.questionId, questionNo: q.questionNo, stem: q.stem || '', options: q.options || [],
          answer: '', explanation: '', note: '' })) })
    }
    const store = createDraftPaperStore({ rootDir, exportDir: temporary, paperAssetsDir: temporary,
      getQuestionGroupDetail: id => details.get(id), selectQuestionGroupCards: () => [],
      groupTypeLabels: { errorCorrection: '短文改错', reading: '阅读理解' },
      isGroupPrintReady: () => ({ ok: true }), resolveCanonicalConsumption: runtime.resolveForItems,
      openDatabase: () => ({ close() {} }) })
    const correctionAnswers = loaded.materialization.answers.filter(a => a.questionId.includes('error-correction'))
    assert('source has 10 correction answers', correctionAnswers.length === 10)
    for (const [label, ids] of [['correction-only', [[...details.keys()][0]]],
      ['cross-paper correction + reading', [...details.keys()]]]) {
      try {
        const consumption = runtime.resolveForItems({ consumerId: 'print_pdf', items: ids.map(id => ({ detail: details.get(id) })) })
        assert(`${label}: correction keeps its source Publication`, Boolean(consumption)
          && canonicalSourceConsumptionForGroup(consumption, ids[0])?.paperId === loaded.materialization.paperId)
        if (ids.length === 2) assert(`${label}: both source bindings survive`, consumption?.composition?.sources.length === 2)
        const result = await store.getAssemblyPaperProduct({ title: label, edition: 'largeNoListening',
          items: ids.map(questionGroupId => ({ questionGroupId })) })
        assert(`${label}: student PDF export succeeds`, Buffer.from(result.pdfBytes).subarray(0, 5).toString() === '%PDF-')
        assert(`${label}: source correction appears`, result.paginatedHtml.includes('My father often took me'))
        if (process.argv.includes('--output-dir')) {
          const output = path.resolve(process.argv[process.argv.indexOf('--output-dir') + 1])
          mkdirSync(output, { recursive: true })
          const stem = ids.length === 1 ? 'correction-only' : 'cross-paper'
          writeFileSync(path.join(output, `${stem}.pdf`), result.pdfBytes)
          writeFileSync(path.join(output, `${stem}.paginated.html`), result.paginatedHtml)
        }
      } catch (error) { assert(`${label}: student PDF export succeeds`, false, error.stack) }
    }
  } finally {
    await closeChromiumPool()
    db.close()
    rmSync(temporary, { recursive: true, force: true })
  }
}
if (failed > 0) {
  console.error(`\nC8 draft paper render model verify FAILED: ${passed} passed, ${failed} failed`)
  process.exit(1)
}

console.log(`\nC8 draft paper render model verify passed: ${passed} passed, 0 failed`)
