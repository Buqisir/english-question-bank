#!/usr/bin/env node
// a3-imposition (docs/cuts/a3-imposition/plan.md): verifies the plan's Must
// Do 1-4 acceptance shape.
//
// Phase A (pure, no dev server — always runs, fast): loads
// app/src/features/draft-paper/draftPaperPreviewHtml.ts's actual TS source
// (type-stripped via node:module's stripTypeScriptTypes, same function —
// not a reimplementation) into a real headless Chromium page via Playwright
// (`app`'s `playwright` devDependency) so `applyA3Imposition` runs against a
// REAL DOMParser, matching production. Against a synthetic 7-page DOM-
// contract-shaped fixture (paginationDomContract.mjs's frozen shape):
//   ① buildA4PreviewHtml's own source is byte-identical to the pre-cut
//     version (git-diff based — this cut never edits that function, only
//     appends new code after it) — 裁点4's zero-diff requirement.
//   ② face/sheet pairing is correct: 7 pages -> faces (1,2)(3,4)(5,6)(7,留白),
//     sheets (face1+face2)(face3+face4), matching prototype.html's example.
//   ③ every face/sheet label + fold/seam text from prototype.html's 方案C is
//     present in the wrapped output.
//   ④ every seam is tagged `data-seam-before-group` with the id of the
//     group that actually starts the page right after it (cross-checked
//     against server/draftPaperStore.mjs's evaluatePageBreakAcrossPages
//     firstPage%4 rule, independently re-derived here).
//
// Phase B (live, real dev server + real click — plan.md "必须真点实证，不
// 许只靠源码断言"): seeds a temp DB from one already confirmed Canonical
// Paper to force multi-page pagination, boots api+vite against it, drives a real
// Playwright browser through the actual DraftPaperWorkbench UI: A3 toggle,
// persistent overlay buttons (上移/下移/前置分页), rail click-to-scroll,
// scrollspy highlight-on-scroll, and (if the fixture produces one) a real
// click on the seam suggestion pill — every one asserted via an actual
// mutation response or an actual measured DOM/scroll position, never a
// source-only assertion.
//
// Phase A/B clicks and server pagination both use the one pinned full Chromium
// installed by the e2e job. This stays outside verify-ci.mjs with the other
// browser-heavy pagination routes.
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import { derivePageBreakSuggestions } from '../server/draft-paper/draftPaperStore.mjs'
import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'
import { cleanupDraftBrowserFixture } from './lib/cleanupDraftBrowserFixture.mjs'
import { pdfPageSizes } from './lib/pdfPageSizes.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'

// 左栏是 72px 页轨，题组列表在可钉住的「结构」栏里（草稿卷第二轮，2026-12-10；以前是「目录」浮层）。
// 顺序读页轨的 data-draft-order / data-draft-item-order；上移 / 下移 / 移除在每一行的「…」里，做完收起结构栏（页轨回来）。
async function openStructure(page) {
  if (!(await page.locator('.draft-structure-panel[data-open="true"]').count())) await page.locator('.draft-page-rail-structure').click()
  await page.locator('.draft-structure-panel[data-open="true"] .draft-toc-row').first().waitFor()
}
async function closeStructure(page) {
  if (!(await page.locator('.draft-structure-panel').count())) return
  await page.getByRole('button', { name: '收起结构栏' }).click()
  await page.locator('.draft-structure-panel').waitFor({ state: 'detached' })
}
// 纸型 A4 / A3 在右栏「卷面设置」里（草稿卷第二轮 2026-12-10；以前在卷面上方的选项行）。开着就留着，免得开合挪动纸。
async function pickPaperForm(page, label) {
  if (!(await page.locator('#draft-settings-panel').count())) await page.locator('.draft-settings-toggle').click()
  await page.getByRole('radio', { name: label }).click()
}
async function tocAction(page, itemId, label) {
  await openStructure(page)
  const row = page.locator(`.draft-structure-panel [data-flip-key="${itemId}"]`)
  await row.hover()
  await row.locator('.draft-toc-row-more').click()
  await page.getByRole('menuitem', { name: label, exact: true }).click()
  await closeStructure(page)
}
// 结构栏钉住时页轨让位不在页面上，顺序从结构栏的行读。
const railItemOrder = (page) => page.evaluate(() => {
  const rail = document.querySelector('.draft-page-rail')
  if (rail) return (rail.dataset.draftItemOrder ?? '').split(' ').filter(Boolean)
  return [...document.querySelectorAll('.draft-structure-panel .draft-toc-row')].map(row => row.dataset.flipKey).filter(Boolean)
})


const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const require = createRequire(import.meta.url)
const playwrightPath = require.resolve('playwright', { paths: [path.join(rootDir, 'app')] })
const { chromium } = require(playwrightPath)

let passed = 0
let failed = 0
function assert(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

console.log('a3-imposition verify: face/sheet imposition + real-click interaction re-anchor')

// ─────────────────────────────────────────────────────────────────────────
// Phase A: pure imposition-algorithm checks against a real DOMParser
// ─────────────────────────────────────────────────────────────────────────
async function runPhaseA(browser) {
  console.log('\n--- Phase A: imposition algorithm (synthetic fixture, real DOMParser) ---')

  // 裁点4 / ①: buildA4PreviewHtml's own source must be byte-identical to the
  // pre-cut version. This cut's diff against 9e8154a (the a3-imposition plan
  // commit this cut builds on) is purely additive after that function — see
  // docs/cuts/a3-imposition/plan.md's Forbidden list intent (a4 zero-diff).
  const currentSource = readFileSync(
    path.join(rootDir, 'app/src/features/draft-paper/draftPaperPreviewHtml.ts'),
    'utf8',
  )
  const sliceFn = (source, name) => {
    const startMarker = `export function ${name}`
    const start = source.indexOf(startMarker)
    if (start < 0) return null
    // Find the matching closing brace by brace-depth counting from the
    // function's own opening brace.
    const openBrace = source.indexOf('{', start)
    let depth = 0
    let i = openBrace
    for (; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1
      else if (source[i] === '}') {
        depth -= 1
        if (depth === 0) break
      }
    }
    return source.slice(start, i + 1)
  }
  const baseSource = execGitShow('HEAD', 'app/src/features/draft-paper/draftPaperPreviewHtml.ts')
  const baseFn = sliceFn(baseSource, 'buildA4PreviewHtml')
  const currentFn = sliceFn(currentSource, 'buildA4PreviewHtml')
  assert(
    '① buildA4PreviewHtml source is byte-identical to the pre-cut version (a4 zero-diff, 裁点4)',
    baseFn !== null && baseFn === currentFn,
  )
  assert(
    'DraftPaperWorkbench.tsx a4 branch returns buildA4PreviewHtml output unwrapped (applyA3Imposition only called for a3)',
    // 纸型点下就换（乐观，shownPrintForm）；A3 拼版按同一份 base 只拼一次（imposeA3 缓存 applyA3Imposition）。
    /shownPrintForm === 'a3' \? imposeA3\(previewBase\) : previewBase/.test(
      readFileSync(path.join(rootDir, 'app/src/features/draft-paper/DraftPaperWorkbench.tsx'), 'utf8'),
    ),
  )

  // Load the REAL module (type-stripped, not reimplemented) into a page with
  // a real DOMParser.
  const strippedRaw = stripTypeScriptTypes(currentSource, { mode: 'strip' })
  const browserScript = strippedRaw
    .replace(/^export function /gm, 'function ')
    .replace(/^export const /gm, 'const ')
    .concat('\nwindow.__a3 = { buildA4PreviewHtml, applyA3Imposition, A3_FACE_NATIVE_WIDTH_PX };')

  const page = await browser.newPage()
  await page.addScriptTag({ content: browserScript })

  const fixture = buildFixtureHtml(7)
  const result = await page.evaluate((html) => {
    const wrapped = window.__a3.buildA4PreviewHtml(html)
    return window.__a3.applyA3Imposition(wrapped)
  }, fixture)

  const analysis = await page.evaluate((html) => {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    return {
      faceCount: doc.querySelectorAll('.a3-face').length,
      sheetCount: doc.querySelectorAll('.a3-sheet').length,
      faceLabels: Array.from(doc.querySelectorAll('.a3-face-label')).map((el) => el.textContent),
      sheetLabels: Array.from(doc.querySelectorAll('.a3-sheet-label')).map((el) => el.textContent),
      faceGroups: Array.from(doc.querySelectorAll('.a3-face')).map((face) => Array.from(face.querySelectorAll('[data-group-id]')).map((el) => el.getAttribute('data-group-id'))),
      seams: Array.from(doc.querySelectorAll('.a3-seam')).map((el) => ({
        kind: el.className.includes('a3-seam-flip') ? 'flip' : 'cut',
        text: el.textContent,
        groupId: el.getAttribute('data-seam-before-group'),
      })),
      blankHalves: doc.querySelectorAll('.a3-half-blank').length,
      foldTags: doc.querySelectorAll('.a3-foldtag').length,
      preservedGroupIds: Array.from(doc.querySelectorAll('[data-group-id]')).map((el) => el.getAttribute('data-group-id')),
    }
  }, result)

  // ② face/sheet pairing: 7 pages -> 4 faces (1,2)(3,4)(5,6)(7,blank), 2 sheets.
  assert('② 7 pages produce 4 faces', analysis.faceCount === 4, JSON.stringify(analysis.faceCount))
  assert('② 7 pages produce 2 sheets', analysis.sheetCount === 2, JSON.stringify(analysis.sheetCount))
  // Owner 2026-12-06：面签只写「第 N 张 · 正面 / 背面」，不再写「版 1 + 版 2」；配对改从每一面里实际装了哪几版来查。
  assert('② face labels read 第 N 张 · 正面 / 背面 only (no 版 range)', JSON.stringify(analysis.faceLabels) === JSON.stringify(['第 1 张 · 正面', '第 1 张 · 背面', '第 2 张 · 正面', '第 2 张 · 背面']), JSON.stringify(analysis.faceLabels))
  assert('② faces pair pages (1,2)(3,4)(5,6)(7,blank)', JSON.stringify(analysis.faceGroups) === JSON.stringify([['g-0', 'g-1'], ['g-2', 'g-3'], ['g-4', 'g-5'], ['g-6']]), JSON.stringify(analysis.faceGroups))
  assert('② exactly one blank half placeholder rendered', analysis.blankHalves === 1, String(analysis.blankHalves))
  assert('② every face carries a fold-line tag (对折线)', analysis.foldTags === analysis.faceCount, JSON.stringify(analysis))
  assert('② all 7 original data-group-id tags survive the imposition (no content loss)', analysis.preservedGroupIds.length === 7, JSON.stringify(analysis.preservedGroupIds))

  // ③ sheet/seam copy matches prototype.html's 方案C wording.
  assert('③ no 「─── 第 N 张 A3 ───」 sheet label (Owner 2026-12-06: the page rail already names faces)', analysis.sheetLabels.length === 0, JSON.stringify(analysis.sheetLabels))
  assert('③ seam count is 3 (between the 4 faces)', analysis.seams.length === 3, JSON.stringify(analysis.seams))
  assert('③ flip seam reads "翻面" without a Unicode glyph icon', analysis.seams.filter((s) => s.kind === 'flip').every((s) => s.text.trim() === '翻面'), JSON.stringify(analysis.seams))
  assert('③ cut seam reads "换张" without a Unicode glyph icon', analysis.seams.filter((s) => s.kind === 'cut').every((s) => s.text.trim() === '换张'), JSON.stringify(analysis.seams))

  // ④ seam groupId matches the group that actually starts the next page —
  // independently re-derived from evaluatePageBreakAcrossPages's firstPage%4
  // rule (server/draft-paper/draftPaperStore.mjs) rather than copy-pasting
  // this module's own findSeamGroupId: page index i (0-based) is g-${i};
  // the seam before face-pair boundary at 0-based page p corresponds to
  // 1-indexed firstPage=p (the boundary p/p+1), and firstPage%4===2 is a
  // flip, firstPage%4===0 is a cut (evaluatePageBreakAcrossPages, a3 branch).
  const expectedSeams = [2, 4, 6].map((pageIndex) => ({
    groupId: `g-${pageIndex}`,
    kind: pageIndex % 4 === 2 ? 'flip' : 'cut',
  }))
  for (const expected of expectedSeams) {
    const found = analysis.seams.find((s) => s.groupId === expected.groupId)
    assert(
      `④ seam before page ${expected.groupId} is tagged data-seam-before-group and is a ${expected.kind}`,
      Boolean(found) && found.kind === expected.kind,
      JSON.stringify({ expected, seams: analysis.seams }),
    )
  }

  // Idempotence / empty-input safety.
  const emptyResult = await page.evaluate(() => window.__a3.applyA3Imposition(''))
  assert('applyA3Imposition("") is a safe no-op', emptyResult === '', JSON.stringify(emptyResult))

  await page.close()
}

function execGitShow(ref, relPath) {
  const { execFileSync } = require('node:child_process')
  return execFileSync('git', ['show', `${ref}:${relPath}`], { cwd: rootDir, encoding: 'utf8' })
}

// Builds a synthetic paginationDomContract.mjs-shaped fixture: `pageCount`
// `.pagedjs_page preview-page` divs, each with ONE `.question-group
// data-group-id="g-<index>"` section (index 0-based) — deliberately simple
// (one group per page, no straddling) since Phase A only needs to exercise
// face/seam PAIRING, not group-span derivation (that is print-form's own
// verify-print-form.mjs's job, unchanged/untouched by this cut).
function buildFixtureHtml(pageCount) {
  const pages = []
  for (let i = 0; i < pageCount; i += 1) {
    pages.push(
      `<div class="pagedjs_page preview-page"><section class="question-group" data-group-id="g-${i}"><p>page ${i} content</p></section></div>`,
    )
  }
  return `<!doctype html><html><head><style>.pagedjs_page{width:794px}</style></head><body><div class="pagedjs_pages">${pages.join('\n')}</div></body></html>`
}

// ─────────────────────────────────────────────────────────────────────────
// Phase B: live dev server + real-click interaction re-anchor
// ─────────────────────────────────────────────────────────────────────────
async function verifyOverlappingRenderIsolation(page, draftId, gateDirectory) {
  const draftUrl = new URL(`/api/draft-papers/${draftId}`, page.url()).href
  const studentUrl = `${draftUrl}/pagination?product=student`
  const patch = async data => {
    const response = await page.request.patch(draftUrl, { data })
    if (!response.ok()) throw new Error(`A3 render isolation fixture PATCH failed: ${response.status()}`)
    return (await response.json()).draftPaper
  }
  const waitForGate = async predicate => {
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (predicate()) return
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    throw new Error('A3 render isolation fixture did not reach its held checkpoint')
  }
  const initial = await patch({ title: 'QA render signature A', printForm: 'a4' })
  const itemsByGroupId = new Map(initial.items.map(item => [item.groupId, item.id]))
  const otherDraftId = 'a3-qa-different-draft'
  const userDb = new DatabaseSync(path.join(gateDirectory, 'user-data.sqlite'))
  try {
    userDb.prepare(`
      INSERT INTO draft_papers (id, user_id, title, print_form)
      SELECT ?, user_id, title, print_form FROM draft_papers WHERE id = ?
    `).run(otherDraftId, draftId)
    userDb.prepare(`
      INSERT INTO draft_paper_items (id, draft_paper_id, group_id, source_paper_id, order_index, page_break_before)
      SELECT ? || id, ?, group_id, source_paper_id, order_index, page_break_before
      FROM draft_paper_items WHERE draft_paper_id = ?
    `).run('other-', otherDraftId, draftId)
  } finally {
    userDb.close()
  }
  const arrivals = path.join(gateDirectory, 'product-requests.log')
  const publicationHandles = path.join(gateDirectory, 'publication-handles.log')
  writeFileSync(publicationHandles, '')
  const readPublicationHandles = () => readFileSync(publicationHandles, 'utf8').trim().split('\n')
    .filter(Boolean).map(line => JSON.parse(line))
  writeFileSync(arrivals, '')
  writeFileSync(path.join(gateDirectory, 'hold-next-render'), '')
  // Guard both started promises immediately so a failed assertion can still
  // release the fixture without creating an unhandled rejection.
  const a4 = page.request.get(studentUrl).catch(error => error)
  let a3
  try {
    await waitForGate(() => existsSync(path.join(gateDirectory, 'render-held')))
    await patch({ printForm: 'a3' })
    a3 = page.request.get(studentUrl).catch(error => error)
    await waitForGate(() => existsSync(arrivals) && readFileSync(arrivals, 'utf8').split('\n').filter(Boolean).length >= 2)
    const waiting = readPublicationHandles().filter(entry => entry.phase === 'waiting-for-product')
    assert('both overlapping product requests are measured while waiting', waiting.length === 2)
    for (const [index, handles] of waiting.entries()) {
      assert(`waiting request ${index + 1} has no live outer publication reader`, handles.opened === handles.closed,
        JSON.stringify(handles))
    }
    console.log(`A3 publication-reader handles while the product is pending: ${JSON.stringify(waiting)}`)
    const answerUrl = `${draftUrl}/pagination?product=answerOnly`
    const noAnswerSource = await page.request.get(answerUrl, { timeout: 10_000 })
    assert('the actual answer route first rejects an unreviewed answer source',
      noAnswerSource.status() === 400 && /同版本已审源参考答案/.test(await noAnswerSource.text()))
    writeFileSync(path.join(gateDirectory, 'allow-fixture-answer-body'), '')
    const answerRender = page.request.get(answerUrl, { timeout: 25_000 })
    await patch({ title: 'QA render signature B' })
    const [revised, answer, otherDraft] = await Promise.all([
      page.request.get(studentUrl, { timeout: 25_000 }),
      answerRender,
      page.request.get(new URL(`/api/draft-papers/${otherDraftId}/pagination?product=student`, page.url()).href, { timeout: 25_000 }),
    ])
    const [studentBody, answerBody, otherBody] = await Promise.all([revised.json(), answer.json(), otherDraft.json()])
    assert('distinct signature, product and draft complete independently while an older render is held',
      revised.ok() && answer.ok() && otherDraft.ok() && !studentBody.reused && !answerBody.reused && !otherBody.reused
      && /data-qa-answer-product/.test(answerBody.paginatedHtml)
      && !/data-qa-answer-product/.test(studentBody.paginatedHtml),
      `student=${revised.status()} answer=${answer.status()} other=${otherDraft.status()}`)
  } finally {
    writeFileSync(path.join(gateDirectory, 'release-render'), '')
  }
  const [first, joined] = await Promise.all([a4, a3])
  if (first instanceof Error || joined instanceof Error) throw new Error('A3 original render did not finish', { cause: first ?? joined })
  const [firstBody, joinedBody] = await Promise.all([first.json(), joined.json()])
  await waitForGate(() => readPublicationHandles().filter(entry => entry.phase === 'request-closed').length >= 6)
  const closedReaders = readPublicationHandles().filter(entry => entry.phase === 'request-closed')
  assert('outer HTTP publication-reader handles close on request completion',
    closedReaders.every(entry => entry.opened === entry.closed), JSON.stringify(closedReaders))
  const expectedA4 = derivePageBreakSuggestions(firstBody.paginatedHtml, { itemsByGroupId, printForm: 'a4' })
  const expectedA3 = derivePageBreakSuggestions(joinedBody.paginatedHtml, { itemsByGroupId, printForm: 'a3' })
  assert('unchanged content shares the pending bytes and computes suggestions for each caller’s print form',
    first.ok() && joined.ok() && firstBody.reused === false && joinedBody.reused === true
    && firstBody.paginatedHtml === joinedBody.paginatedHtml
    && JSON.stringify(firstBody.pageBreakSuggestions) === JSON.stringify(expectedA4)
    && JSON.stringify(joinedBody.pageBreakSuggestions) === JSON.stringify(expectedA3)
    && JSON.stringify(expectedA4) !== JSON.stringify(expectedA3),
    JSON.stringify({ a4: expectedA4, a3: expectedA3, firstStatus: first.status(), joinedStatus: joined.status() }))
}

async function verifyDraftNavigation(page, draftId) {
  const origin = '/?view=paper-browse&paperId=paper-2026-i&focusGroupId=group-2026-i-reading-c'
  await page.goto(new URL(origin, page.url()).href)
  await page.locator('.paper-browse-content').waitFor({ timeout: 15_000 })
  await page.waitForFunction(() => document.documentElement.scrollHeight >= window.innerHeight + 4200, undefined, { timeout: 15_000 })
  await page.evaluate(() => {
    const original = window.scrollTo.bind(window)
    window.__draftReturnScrollTrace = []
    document.documentElement.style.overflowAnchor = 'auto'
    window.scrollTo = (...args) => {
      original(...args)
      window.__draftReturnScrollTrace.push({ args, scrollY: window.scrollY })
    }
    window.scrollTo({ top: 4200, behavior: 'instant' })
  })
  const sourceY = await page.evaluate(() => window.scrollY)
  assert('real published Screen supports scrolling beyond 4000px', sourceY > 4000, String(sourceY))
  const draftEntry = page.getByRole('button', { name: /草稿卷.*打开草稿卷/ })
  await draftEntry.click()
  await page.waitForURL(/view=draft-paper/)
  const recordedY = await page.evaluate(() => window.history.state?.draftReturnOrigin?.top ?? null)
  await page.locator('.draft-paper-rail').waitFor()
  assert('opening the draft from a deep Screen scroll starts at the top', await page.evaluate(() => window.scrollY) === 0)
  // 返回键回到来处（Owner 2026-12-10）：从整卷打开的草稿卷，键上写「返回整卷」。
  assert('draft opened from the Screen says 返回整卷', (await page.locator('header.topbar .topbar-back').textContent())?.trim() === '返回整卷')
  await page.locator('header.topbar .topbar-back').click()
  assert('return restores the exact Screen query including the focus group', new URL(page.url()).search === new URL(origin, page.url()).search, page.url())
  try {
    await page.waitForFunction(top => window.scrollY === top && document.documentElement.style.overflowAnchor === 'auto',
      sourceY, { timeout: 15_000 })
  } catch (error) {
    const observed = await page.evaluate(() => ({
      top: window.scrollY, maxTop: document.documentElement.scrollHeight - window.innerHeight,
      scrollCalls: window.__draftReturnScrollTrace,
    }))
    throw new Error(`Draft return scroll mismatch: ${JSON.stringify({ sourceY, recordedY, ...observed })}`, { cause: error })
  }
  pass('return waits for the Screen, restores its natural scroll, and releases the original anchoring style')

  // A second independent return keeps its own point after the first cleanup.
  await page.evaluate(() => window.scrollTo({ top: 4500, behavior: 'instant' }))
  await draftEntry.click()
  await page.waitForURL(/view=draft-paper/)
  await page.locator('header.topbar .topbar-back').click()
  await page.waitForFunction(() => window.scrollY === 4500 && document.documentElement.style.overflowAnchor === 'auto',
    undefined, { timeout: 15_000 })
  pass('two consecutive returns restore distinct scroll points and release their temporary styles')

  const viewport = page.viewportSize()
  const savedBottom = await page.evaluate(() => {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
    return window.scrollY
  })
  await draftEntry.click()
  await page.waitForURL(/view=draft-paper/)
  await page.setViewportSize({ ...viewport, height: viewport.height + 350 })
  await page.locator('header.topbar .topbar-back').click()
  await page.waitForFunction(savedTop => {
    const maxTop = document.documentElement.scrollHeight - document.documentElement.clientHeight
    return maxTop > 0 && maxTop < savedTop && window.scrollY === maxTop
      && document.documentElement.style.overflowAnchor === 'auto'
  }, savedBottom, { timeout: 15_000 })
  const callsAfterClamp = await page.evaluate(() => window.__draftReturnScrollTrace.length)
  await page.setViewportSize(viewport)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert('completed shorter layout clamps once, releases anchoring, and never steals scroll after growing',
    await page.evaluate(calls => window.__draftReturnScrollTrace.length === calls, callsAfterClamp))
  await page.evaluate(() => window.scrollTo({ top: 4500, behavior: 'instant' }))


  // The Screen and its product layout now arrive together. Wheel during
  // the pending return, before releasing that real aggregate response.
  await draftEntry.click()
  await page.waitForURL(/view=draft-paper/)
  await page.evaluate(() => {
    const fetch = window.fetch.bind(window)
    const gate = { release: null, response: null, wheeled: false }
    window.__draftReturnOpenGate = gate
    window.fetch = async (input, init) => {
      const pathname = new URL(input instanceof Request ? input.url : String(input), location.href).pathname
      const response = await fetch(input, init)
      if (pathname === '/api/paper-browse/open' && !init?.signal?.aborted) {
        window.fetch = fetch
        gate.response = response
        await new Promise(resolve => { gate.release = resolve })
      }
      return response
    }
    window.addEventListener('wheel', event => { gate.wheeled = event.isTrusted }, { once: true })
  })
  await page.locator('header.topbar .topbar-back').click()
  await page.waitForFunction(() => Boolean(window.__draftReturnOpenGate.release), undefined, { timeout: 15_000 })
  assert('return keeps the Screen pending until the aggregate is released', await page.locator('.paper-browse-content').count() === 0)
  const framesBeforeWheel = await page.evaluate(() => window.__draftReturnScrollTrace.length)
  await page.mouse.move(700, 380)
  await page.mouse.wheel(0, 600)
  await page.waitForFunction(() => window.__draftReturnOpenGate.wheeled, undefined, { timeout: 15_000 })
  const inventoryStatus = await page.evaluate(async () => {
    const gate = window.__draftReturnOpenGate
    const receipt = gate.response.clone()
    try {
      const payload = receipt.headers.get('content-type')?.startsWith('multipart/form-data')
        ? JSON.parse((await receipt.formData()).get('meta'))
        : await receipt.json()
      return payload.pdfInventory?.status
    } finally {
      gate.release()
    }
  })
  await page.locator('.paper-browse-content').waitFor({ timeout: 15_000 })
  const edition = page.locator('.paper-browse-pdf-edition')
  const inventoryError = page.locator('.paper-browse-export-error').filter({ hasText: 'PDF 版本加载失败' })
  if (inventoryStatus === 'ok') await edition.waitFor({ timeout: 15_000 })
  if (inventoryStatus === 'error') await inventoryError.waitFor({ timeout: 15_000 })
  // 练习用答题卡（2026-12-10）不是冻结产品，库存读不到时「PDF 版本」下拉也在，只剩答题卡几项。
  const frozenOptions = async () => (await edition.count()) === 0 ? 0
    : (await edition.locator('option').evaluateAll(options => options.filter(option => !option.value.startsWith('answerSheet:')).length))
  const visibleInventory = { editions: await edition.count(), frozen: await frozenOptions(), errors: await inventoryError.count() }
  assert('returned Screen reflects the aggregate PDF inventory status',
    (inventoryStatus === 'ok' && visibleInventory.editions === 1 && visibleInventory.frozen > 0 && visibleInventory.errors === 0)
    || (inventoryStatus === 'error' && visibleInventory.frozen === 0 && visibleInventory.errors === 1)
    || (inventoryStatus === 'unavailable' && visibleInventory.frozen === 0 && visibleInventory.errors === 0),
    JSON.stringify({ inventoryStatus, ...visibleInventory }))
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const interrupted = await page.evaluate(() => ({
    top: window.scrollY, count: window.__draftReturnScrollTrace.length, style: document.documentElement.style.overflowAnchor,
  }))
  assert('user wheel cancels pending restoration and keeps the original anchoring style',
    interrupted.top < 3500 && interrupted.count === framesBeforeWheel && interrupted.style === 'auto', JSON.stringify(interrupted))
  await page.mouse.wheel(0, 600)
  await page.waitForFunction(() => window.scrollY > 0 && window.scrollY < 3500, undefined, { timeout: 15_000 })

  await draftEntry.click()
  await page.waitForURL(/view=draft-paper/)
  await page.goBack()
  await page.waitForURL(url => url.searchParams.get('view') === 'paper-browse')
  pass('native browser Back keeps its own history navigation')
  await page.goto(new URL(`/?view=draft-paper&draftPaperId=${draftId}`, page.url()).href)
  await page.locator('header.topbar .topbar-back').click()
  assert('a directly opened draft returns to the homepage without an inherited source', new URL(page.url()).search === '', page.url())
  await page.goto(new URL(`/?view=draft-paper&draftPaperId=${draftId}`, page.url()).href)
  await page.evaluate(() => history.replaceState({
    ...history.state,
    draftReturnOrigin: { scope: 'different-user', search: '?view=paper-browse&paperId=paper-2026-i', hash: '', top: 4200 },
  }, ''))
  await page.locator('header.topbar .topbar-back').click()
  assert('an origin associated with a different account is discarded', new URL(page.url()).search === '', page.url())
}

async function runPhaseB(browser) {
  console.log('\n--- Phase B: live UI, real clicks (plan.md 裁点4 教训 — 不许只靠源码断言) ---')

  const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-a3-imposition-'))
  const dbPath = path.join(tempRoot, 'question-bank.sqlite')
  const userDataDbPath = path.join(tempRoot, 'user-data.sqlite')
  const paperAssetsDir = path.join(tempRoot, 'paper-assets')
  const apiPort = Number(process.env.AMP_ORB_CI_API_PORT || 9897)
  const vitePort = Number(process.env.AMP_ORB_CI_VITE_PORT || 5187)
  const children = []

  // Give each test service its own process group. Run Vite directly so
  // macOS can still clean up the exact child if group signalling is denied.
  function startProcess(command, args, options) {
    const child = spawn(command, args, { ...options, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    children.push({ child, closed: new Promise((resolve) => child.once('close', resolve)) })
    child.stdout.on('data', (chunk) => process.stdout.write(`[${options.name}] ${chunk}`))
    child.stderr.on('data', (chunk) => process.stderr.write(`[${options.name}] ${chunk}`))
    return child
  }

  async function waitForHttp(url, timeoutMs = 20_000) {
    const startedAt = Date.now()
    while (Date.now() - startedAt < timeoutMs) {
      try {
        const response = await fetch(url)
        if (response.ok) return
      } catch {
        // keep waiting
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error(`Timed out waiting for ${url}`)
  }

  const { groupIds } = seedConfirmedCanonicalDraftFixture({
    repositoryRoot: rootDir,
    bankDbPath: dbPath,
    paperAssetsDir,
    // Four real reading groups still require >=3 actual pages below. Full
    // writing/product conformance is a separate check, not A3 interaction.
    groupIds: ['group-2026-i-reading-a', 'group-2026-i-reading-b',
      'group-2026-i-reading-c', 'group-2026-i-reading-d'],
  })

  startProcess(process.execPath, ['--import', './scripts/lib/a3RenderFaultFixture.mjs', 'server/api.mjs'], {
    cwd: rootDir,
    name: 'api',
    env: {
      ...process.env, ...checkDataRoots(tempRoot),
      QUESTION_BANK_DB: dbPath,
      USER_DATA_DB: userDataDbPath,
      QUESTION_BANK_PAPER_ASSET_ROOT: paperAssetsDir,
      QUESTION_BANK_API_PORT: String(apiPort),
      A3_FIXTURE_GATE_DIR: tempRoot,
    },
  })
  await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`)

  const viteConfig = process.env.DRAFT_VERIFY_VITE_CONFIG
  startProcess(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort',
    ...(viteConfig ? ['--config', viteConfig] : [])], {
    cwd: path.join(rootDir, 'app'),
    name: 'vite',
    env: { ...process.env, QUESTION_BANK_API_PORT: String(apiPort) },
  })
  await waitForHttp(`http://127.0.0.1:${vitePort}/`)

  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  // Exercise a slow ResizeObserver delivery at the narrow breakpoint. The old
  // fixed 200ms sleep measures the previous scale and reports 270px overflow.
  await page.addInitScript(() => {
    const NativeResizeObserver = window.ResizeObserver
    window.ResizeObserver = class extends NativeResizeObserver {
      constructor(callback) {
        super((entries, observer) => {
          if (window.innerWidth === 900) setTimeout(() => callback(entries, observer), 600)
          else callback(entries, observer)
        })
      }
    }
  })
  const pageErrors = []
  const previewRequests = []
  const startedAt = Date.now()
  // Observe the browser's own fetch/JSON boundary, including requests that
  // React later discards. A head-only marker lets us identify the response
  // actually adopted by srcDoc without changing page content or layout.
  await page.addInitScript(() => {
    if (window !== window.top) return
    const state = window.__a3Pagination = { requests: [], successfulPatches: 0, loads: [] }
    const log = (event) => console.log(`[A3 pagination] ${JSON.stringify(event)}`)
    const nativeFetch = window.fetch.bind(window)
    window.fetch = async (input, options) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href)
      const method = (options?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
      const pagination = /^\/api\/draft-papers\/[^/]+\/pagination$/.test(url.pathname) && method === 'GET'
      const request = pagination ? {
        id: state.requests.length + 1, path: url.pathname,
        patch: state.successfulPatches, issuedAt: Date.now(),
      } : null
      if (request) {
        state.requests.push(request)
        log({ event: 'issued', ...request })
      }
      try {
        const response = await nativeFetch(input, options)
        if (method === 'PATCH' && /^\/api\/draft-papers\/[^/]+(?:\/items\/[^/]+)?$/.test(url.pathname) && response.ok) {
          state.successfulPatches += 1
          log({ event: 'patch succeeded', patch: state.successfulPatches, at: Date.now() })
        }
        if (request) {
          request.status = response.status
          const nativeJson = response.json.bind(response)
          response.json = async () => {
            try {
              const data = await nativeJson()
              if (typeof data.paginatedHtml === 'string') {
                data.paginatedHtml = data.paginatedHtml.replace('</head>',
                  `<meta name="a3-qa-pagination-request" content="${request.id}"></head>`)
              }
              return data
            } finally {
              request.finishedAt = Date.now()
              log({ event: 'completed', ...request, duration: request.finishedAt - request.issuedAt })
            }
          }
        }
        return response
      } catch (error) {
        if (request) {
          request.finishedAt = Date.now()
          request.failure = String(error)
          log({ event: 'failed', ...request })
        }
        throw error
      }
    }
    document.addEventListener('load', (event) => {
      if (!(event.target instanceof HTMLIFrameElement)) return
      const doc = event.target.contentDocument
      const requestId = Number(doc?.querySelector('meta[name="a3-qa-pagination-request"]')?.content)
      const load = {
        requestId, at: Date.now(), readyState: doc?.readyState,
        fonts: doc?.fonts.status, pages: doc?.querySelectorAll('.preview-page').length,
        a3: Boolean(doc?.querySelector('.a3-imposition-wrap')),
      }
      state.loads.push(load)
      log({ event: 'iframe loaded', ...load })
    }, true)
  })
  page.on('console', (message) => {
    if (message.text().startsWith('[A3 pagination]')) console.log(message.text())
  })
  // draft-paper-v2 step 1 retired the background reorder-suggestion request;
  // the workbench must never ask for it (asserted after the flow below).
  const retiredDraftRequests = []
  page.on('request', (request) => {
    if (/\/api\/draft-papers\/[^/]+\/(reorder-suggestion|pdf-editions)\b|[?&](check|edition)=/.test(request.url())) retiredDraftRequests.push(request.url())
  })
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('request', (request) => {
    if (request.url().includes('/pagination?')) previewRequests.push({ event: 'request', elapsed: Date.now() - startedAt })
  })
  page.on('response', (response) => {
    if (response.url().includes('/api/draft-papers/')) {
      previewRequests.push({ url: response.url(), status: response.status(), elapsed: Date.now() - startedAt })
    }
  })
  page.on('requestfailed', (request) => {
    previewRequests.push({ url: request.url(), failure: request.failure()?.errorText })
  })

  try {
    await page.goto(`http://127.0.0.1:${vitePort}/`, { waitUntil: 'networkidle' })

    // Bulk-add the selected confirmed groups directly via the API
    // (mirrors scripts/smoke-c8-draft-paper-composer.mjs's pattern) — the
    // slow search-and-click-add UI flow isn't what this script exists to
    // exercise; the a3 imposition/interaction surface is.
    const addResult = await page.evaluate(async (canonicalGroupIds) => {
      const results = []
      for (const groupId of canonicalGroupIds) {
        const response = await fetch('/api/draft-papers/current/items', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ groupId }),
        })
        results.push({
          groupId,
          ok: response.ok,
          status: response.status,
          ...(response.ok ? {} : { body: await response.text() }),
        })
      }
      return results
    }, groupIds)
    assert(
      'all confirmed Canonical groups added to draft via API',
      addResult.every((result) => result.ok),
      JSON.stringify(addResult),
    )

    const draftId = await page.evaluate(async () => {
      const response = await fetch('/api/draft-papers/current')
      const data = await response.json()
      return data.draftPaper.id
    })

    if (process.env.BUB327_DRAFT_NAVIGATION_ONLY === '1') {
      await verifyDraftNavigation(page, draftId)
      return
    }

    {
      const paginationUrl = new URL(`/api/draft-papers/${draftId}/pagination?product=student`, page.url()).href
      const failedPair = await Promise.all([page.request.get(paginationUrl), page.request.get(paginationUrl)])
      const failures = await Promise.all(failedPair.map(response => response.json()))
      assert('one failed render reaches both waiting requests as a retryable 503',
        failedPair.every(response => response.status() === 503)
          && failures.every(result => result.code === 'RENDER_TIMEOUT' && result.retryable === true),
        JSON.stringify(failures))
      const concurrent = await Promise.all([page.request.get(paginationUrl), page.request.get(paginationUrl)])
      const snapshots = await Promise.all(concurrent.map(response => response.json()))
      assert('two simultaneous real student requests reuse one render',
        concurrent.every(response => response.ok())
          && snapshots.filter(result => result.reused === false).length === 1
          && snapshots.filter(result => result.reused === true).length === 1
          && snapshots[0].paginatedHtml === snapshots[1].paginatedHtml,
        JSON.stringify(snapshots.map(result => ({ reused: result.reused, pageCount: result.pageCount }))))
    }

    // React fetches the current product after navigation and a debounce;
    // networkidle is not pagination readiness. This historical subset has no
    // saved product plan: the bounded search compares multiple real renders.
    // Budget that setup separately from
    // the unchanged 15s browser visibility/layout checks below.
    const paginationDeadline = Date.now() + 180_000
    const [paginationResponse] = await Promise.all([
      page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/api/draft-papers/${draftId}/pagination`
        && response.request().method() === 'GET', { timeout: 180_000 }),
      page.goto(`http://127.0.0.1:${vitePort}/?view=draft-paper&draftPaperId=${draftId}&surface=print`, { waitUntil: 'domcontentloaded' }),
    ])
    if (!paginationResponse.ok()) throw new Error(`Initial pagination failed: HTTP ${paginationResponse.status()}`)
    let bodyTimer
    try {
      const responseError = await Promise.race([
        paginationResponse.finished(),
        new Promise((_, reject) => {
          bodyTimer = setTimeout(() => reject(new Error('Initial pagination response body timed out')),
            Math.max(0, paginationDeadline - Date.now()))
        }),
      ])
      if (responseError) throw responseError
    } finally { clearTimeout(bodyTimer) }
    previewRequests.push({ event: 'pagination received', elapsed: Date.now() - startedAt })
    await page.locator('.draft-a4-sheet iframe:not(.draft-preview-spare)').waitFor({ timeout: 15_000 })
    await page.waitForFunction(() => {
      const doc = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-spare)')?.contentDocument
      return doc?.readyState === 'complete' && doc.fonts.status === 'loaded'
        && doc.querySelectorAll('.preview-page').length >= 3
    }, undefined, { timeout: 15_000 })
    await page.waitForFunction(
      (expected) => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).length >= expected,
      groupIds.length,
      { timeout: 15_000 },
    )

    const a4PageCount = await page.evaluate(() => {
      const iframe = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-spare)')
      return iframe?.contentDocument?.querySelectorAll('.preview-page').length || 0
    })
    assert('fixture produces multiple A4 pages (imposition needs >=3 to be meaningful)', a4PageCount >= 3, `pageCount=${a4PageCount}`)

    // ── Toggle to A3 ──
    // 草稿卷提速第 1 步（BUB-325）：A4/A3 是同一次排版，A3 在前端套版，两种版式的分页建议
    // 在同一个响应里，所以切换不再发分页请求。下面等切换的 PATCH 回来、A3 卷面就绪，并断言没有新请求。
    const togglePatch = await page.evaluate(() => window.__a3Pagination.successfulPatches + 1)
    const requestsBeforeToggle = await page.evaluate(() => window.__a3Pagination.requests.length)
    const toggleDeadline = Date.now() + 180_000
    await pickPaperForm(page, 'A3 对折')
    await page.waitForFunction(
      () => document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-spare)')?.contentDocument?.querySelector('.a3-imposition-wrap'),
      { timeout: 15_000 },
    )
    pass('A3 toggle click renders the imposition wrapper')

    const a3Structure = await page.evaluate(() => {
      const doc = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-spare)').contentDocument
      return {
        faceCount: doc.querySelectorAll('.a3-face').length,
        sheetCount: doc.querySelectorAll('.a3-sheet').length,
        pageCount: doc.querySelectorAll('.preview-page').length,
      }
    })
    assert(
      'a3 face/sheet counts match ceil(pageCount/2) / ceil(pageCount/4)',
      a3Structure.faceCount === Math.ceil(a3Structure.pageCount / 2) && a3Structure.sheetCount === Math.ceil(a3Structure.pageCount / 4),
      JSON.stringify(a3Structure),
    )

    await page.waitForFunction((patch) => window.__a3Pagination.successfulPatches >= patch, togglePatch,
      { timeout: Math.max(1, toggleDeadline - Date.now()) })
    await page.waitForFunction(() => {
      const doc = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-spare)')?.contentDocument
      return doc?.readyState === 'complete' && doc.fonts.status === 'loaded' && doc.querySelector('.a3-imposition-wrap')
        && document.querySelectorAll('.draft-selection-ring').length > 0
    }, undefined, { timeout: 15_000 })
    await page.waitForTimeout(1_500)
    assert('A4 -> A3 switch sends no pagination request (same render, both forms\' suggestions already loaded)',
      await page.evaluate(() => window.__a3Pagination.requests.length) === requestsBeforeToggle,
      JSON.stringify(await page.evaluate(() => window.__a3Pagination.requests.slice(-3))))

    {
      assert('A3 Screen imposes 5 actual A4 pages as 3 faces and 2 sheets', a3Structure.pageCount === 5
        && a3Structure.faceCount === 3 && a3Structure.sheetCount === 2, JSON.stringify(a3Structure))
      const lastFace = page.frameLocator('.draft-a4-sheet iframe:not(.draft-preview-spare)').locator('.a3-face').last()
      assert('only the right half of the final rendered A3 face is blank',
        await lastFace.locator('.a3-half-blank').count() === 1
          && await lastFace.locator('.a3-half-blank').evaluate(node => node.previousElementSibling?.classList.contains('a3-half')))
      // 草稿卷第二轮（2026-12-10）起页数统计写在卷面上方的操作带里（没选中时）；页轨上两页一对标「1 正」「1 反」…，最后一面右半空白画成空页。
      const stats = await page.locator('.draft-band-summary-text').innerText()
      const faceLabels = await page.locator('.draft-page-rail-label').allInnerTexts()
      assert('A3 directory distinguishes page, face, sheet and the odd blank half',
        /5 页 · A3 双面 2 张$/.test(stats)
          && JSON.stringify(faceLabels) === JSON.stringify(['1 正', '1 反', '2 正'])
          && await page.locator('.draft-page-rail-face').last().locator('.draft-page-rail-page.is-blank').count() === 1,
        JSON.stringify({ stats, faceLabels }))
      const print = await page.request.get(new URL(`/api/draft-papers/${draftId}/print-html?product=student`, page.url()).href)
      const printCounts = await page.evaluate(html => {
        const doc = new DOMParser().parseFromString(html, 'text/html')
        return { pages: doc.querySelectorAll('.preview-page').length, faces: doc.querySelectorAll('.a3-face').length }
      }, await print.text())
      assert('student Print HTML remains five A4 pages', print.ok() && printCounts.pages === 5 && printCounts.faces === 0,
        JSON.stringify(printCounts))
      const pdf = await page.request.post(new URL(`/api/draft-papers/${draftId}/print-pdf`, page.url()).href, { data: { product: 'student' } })
      const pdfDirectory = process.env.A3_QA_ARTIFACT_DIR || tempRoot
      mkdirSync(pdfDirectory, { recursive: true })
      const pdfPath = path.join(pdfDirectory, 'a3-screen-student-a4.pdf')
      const pdfBytes = await pdf.body()
      writeFileSync(pdfPath, pdfBytes)
      const pageSizes = pdfPageSizes(pdfBytes)
      assert('student PDF still has five physical A4 pages', pdf.ok() && pageSizes.length === 5
        && pageSizes.every(({ width, height }) => Math.abs(width - 595.28) < 2 && Math.abs(height - 841.89) < 2),
      JSON.stringify(pageSizes))
    }

    // ── Real click: selecting a group on the A3 face shows its one toolbar (BUB-376 第 2 步) ──
    const a3Frame = page.frameLocator('.draft-a4-sheet iframe:not(.draft-preview-spare)')
    const selectFirstGroup = async () => {
      await a3Frame.locator('[data-group-id]').first().click()
      await page.locator('.draft-object-toolbar-anchor').waitFor({ state: 'attached', timeout: 10_000 })
    }
    await selectFirstGroup()
    const firstGroupActions = page.locator('.draft-object-toolbar-anchor').first()
    const toolbarCount = await page.locator('.eqb-object-toolbar').count()
    const selectedRing = await page.evaluate(() => [...document.querySelectorAll('.draft-selection-ring[data-state="selected"]')].map(r => r.dataset.ringGroupId))
    const firstGroupId = await a3Frame.locator('[data-group-id]').first().getAttribute('data-group-id')
    assert('clicking a group on the A3 face selects it and shows exactly one toolbar',
      toolbarCount === 1 && selectedRing.length > 0 && selectedRing.every(id => id === firstGroupId)
        && await firstGroupActions.getAttribute('data-draft-tools-group-id') === firstGroupId,
      JSON.stringify({ toolbarCount, selectedRing, firstGroupId }))

    if (process.env.A3_QA_ARTIFACT_DIR) {
      const artifactDir = path.resolve(process.env.A3_QA_ARTIFACT_DIR)
      mkdirSync(artifactDir, { recursive: true })
      writeFileSync(path.join(artifactDir, 'ready.json'), JSON.stringify({
        a4PageCount, a3Structure, previewRequests, elapsed: Date.now() - startedAt,
      }, null, 2))
      await page.screenshot({ path: path.join(artifactDir, 'a3-ready.png') })
    }

    // Products hide stale content after a mutation. Scroll/anchor assertions
    // must target the new rendered document, not its loading placeholder.
    async function waitForRevisedA3Preview(patch, deadline, afterRequestId = 0) {
      // An optimistic GET (or the A3-toggle GET) can finish after PATCH while
      // belonging to an obsolete render. Require issuance AFTER PATCH success,
      // and the newest such response to be adopted by the real frontend.
      // Body delivery + React adoption share the original pagination budget;
      // only then does the unchanged iframe load/layout budget begin.
      const adopted = await page.waitForFunction(({ patch, pathname, afterRequestId }) => {
        const latest = window.__a3Pagination.requests
          .filter((request) => request.path === pathname && request.patch >= patch && request.id > afterRequestId).at(-1)
        const frame = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-spare)')
        return latest?.finishedAt && latest.status === 200
          && frame?.srcdoc.includes(`name="a3-qa-pagination-request" content="${latest.id}"`)
          && latest.id
      }, { patch, pathname: `/api/draft-papers/${draftId}/pagination`, afterRequestId },
      { timeout: Math.max(1, deadline - Date.now()) })
      const requestId = await adopted.jsonValue()
      await adopted.dispose()
      const ready = await page.waitForFunction((requestId) => {
        const state = window.__a3Pagination
        const doc = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-spare)')?.contentDocument
        return state.requests.at(-1)?.id === requestId
          && state.loads.some((load) => load.requestId === requestId)
          && doc?.querySelector('meta[name="a3-qa-pagination-request"]')?.content === String(requestId)
          && doc.readyState === 'complete' && doc.fonts.status === 'loaded'
          && doc.querySelector('.a3-imposition-wrap') && doc.querySelectorAll('.preview-page').length >= 3
          && { event: 'iframe ready', requestId, at: Date.now(), readyState: doc.readyState,
            fonts: doc.fonts.status, pages: doc.querySelectorAll('.preview-page').length, a3: true }
      }, requestId, { timeout: 15_000 })
      console.log(`[A3 pagination] ${JSON.stringify(await ready.jsonValue())}`)
      await ready.dispose()
    }

    const reorderPatch = await page.evaluate(() => window.__a3Pagination.successfulPatches + 1)
    const reorderDeadline = Date.now() + 180_000
    const reorderMutation = page.waitForResponse(
      (response) => new URL(response.url()).pathname === `/api/draft-papers/${draftId}`
        && response.request().method() === 'PATCH',
      { timeout: 10_000 },
    )
    await page.locator('.draft-object-toolbar-anchor').getByRole('button', { name: '下移', exact: true }).click()
    const reorderResponse = await reorderMutation
    assert('real click on 下移 menu action in A3 mode triggers a successful PATCH', reorderResponse.ok(), String(reorderResponse.status()))
    await waitForRevisedA3Preview(reorderPatch, reorderDeadline)

    {
      const fullDraftPath = new URL(`/api/draft-papers/${draftId}`, page.url()).href
      const currentRead = await page.request.get(fullDraftPath)
      const currentDraft = (await currentRead.json()).draftPaper
      const requestedOrder = currentDraft.items.toSpliced(0, 2, currentDraft.items[1], currentDraft.items[0]).map(item => item.id)
      const requestsBeforeLostReceipt = await page.evaluate(() => window.__a3Pagination.requests.length)
      let committed
      let lostRequests = 0
      const loseReceipt = async route => {
        if (route.request().method() !== 'PATCH') return route.continue()
        lostRequests += 1
        const response = await route.fetch()
        committed = { status: response.status(), body: await response.json() }
        await route.fulfill({ status: 502, json: { error: 'QA: committed response lost' } })
      }
      await page.route(fullDraftPath, loseReceipt)
      try {
        const reconciliation = page.waitForResponse(response =>
          response.request().method() === 'GET' && response.url().startsWith(`${fullDraftPath}?versionType=student`))
        await tocAction(page, (await railItemOrder(page))[0], '下移')
        const { draftPaper: reconciled } = await (await reconciliation).json()
        assert('a real committed ordering PATCH with a lost receipt converges through one authoritative GET',
          lostRequests === 1 && committed?.status === 200
            && JSON.stringify(reconciled.items.map(item => item.id)) === JSON.stringify(requestedOrder)
            && JSON.stringify(committed.body.draftPaper.items.map(item => item.id)) === JSON.stringify(requestedOrder))
        await page.waitForFunction(() => Boolean(document.querySelector('.draft-save-status.saved')))
        const updatedGroups = await railItemOrder(page)
        assert('the real sidebar stays in the committed order after a lost acknowledgement',
          JSON.stringify(updatedGroups) === JSON.stringify(requestedOrder))
      } finally {
        await page.unroute(fullDraftPath, loseReceipt)
      }
      await waitForRevisedA3Preview(reorderPatch, Date.now() + 180_000, requestsBeforeLostReceipt)
    }

    // ── Real click: the last face on the page rail scrolls the desk to a group on that face ──
    const scrollYBefore = await page.evaluate(() => window.scrollY)
    await page.locator('.draft-page-rail-thumb').last().click({ position: { x: 6, y: 6 } })
    await page.waitForFunction((before) => window.scrollY > before + 40, scrollYBefore, { timeout: 8000 }).catch(() => null)
    const scrollYAfter = await page.evaluate(() => window.scrollY)
    assert('real click on the last rail face scrolls the desk down (A3 mode)', scrollYAfter > scrollYBefore, `${scrollYBefore} -> ${scrollYAfter}`)

    // Give control back to a real scrolling gesture after the rail jump.
    // Scripted scrollTo alone cannot interrupt the rail's settle behavior.
    const view = page.viewportSize()
    await page.mouse.move(view.width * 0.74, view.height * 0.65)
    await page.mouse.wheel(0, -16000)
    await page.waitForFunction(() => window.scrollY <= 2)
    // 页轨上「正在看的那一面」描墨边（is-current）：滚到顶是第一面，滚到底换成后面的一面。
    await page.waitForFunction(() => document.querySelector('.draft-page-rail-face.is-current .draft-page-rail-label')?.textContent === '1 正')
    const activeAtTop = '1 正'
    await page.mouse.wheel(0, 16000)
    await page.waitForFunction(() => document.documentElement.scrollHeight - window.innerHeight - window.scrollY <= 2)
    await page.waitForFunction(label => {
      const active = document.querySelector('.draft-page-rail-face.is-current .draft-page-rail-label')?.textContent
      return active && active !== label
    }, activeAtTop)
    const activeAtBottom = await page.locator('.draft-page-rail-face.is-current .draft-page-rail-label').innerText()
    assert('scrollspy current face on the page rail changes after a real scroll from top to bottom (A3 mode)',
      Boolean(activeAtTop) && Boolean(activeAtBottom) && activeAtTop !== activeAtBottom,
      `${activeAtTop} -> ${activeAtBottom}`)

    // ── 「建议前置分页」小签取消了（BUB-376，Owner 2026-12-06）：A3 接缝上不再有按钮 ──
    assert('A3 renders no seam suggestion pill', await page.locator('.draft-seam-suggestion, .draft-group-suggestion').count() === 0)
    // 草稿卷第二轮（2026-12-10）起结构栏不再写「跨面」小签，行尾写页码范围。
    await openStructure(page)
    const crossingTags = await page.locator('.draft-structure-panel .draft-paper-rail-tag').count()
    await closeStructure(page)
    assert('A3 structure rows carry no 跨面 tags', crossingTags === 0, String(crossingTags))

    // ── Narrow viewport: a3 stays within the page, no horizontal overflow ──
    await page.setViewportSize({ width: 900, height: 900 })
    // Wait for the actual fit-to-container transform, not a machine-speed
    // dependent delay. A permanently stale scale still fails within 5s; the
    // outer-page overflow assertion below remains independent and unchanged.
    await page.waitForFunction(() => {
      const sheet = document.querySelector('.draft-a4-sheet.is-a3')
      const frame = sheet?.querySelector('iframe')
      // The frame carries a shadow gutter each side; the A3 face itself must fit the sheet.
      const face = frame?.contentDocument?.querySelector('.a3-face-paper')
      const scale = frame ? frame.getBoundingClientRect().width / frame.offsetWidth : 0
      return sheet?.clientWidth > 0 && face
        && Math.abs(face.getBoundingClientRect().width * scale - sheet.clientWidth) <= 1
    }, undefined, { timeout: 5000 })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert('A3 mode does not force outer-page horizontal overflow on a 900px viewport', overflow <= 4, String(overflow))

    // 只有一条工具条（跟着选中走），窄屏时它也要整条在视口里。
    await selectFirstGroup()
    const toolbarFits = await page.waitForFunction(() => {
      const bar = document.querySelector('.eqb-object-toolbar')?.getBoundingClientRect()
      return bar && bar.width > 0 && bar.left >= 0 && bar.right <= window.innerWidth
    }, undefined, { timeout: 5000 }).then(() => true, () => false)
    assert('the A3 group toolbar stays inside the viewport at the narrow breakpoint', toolbarFits,
      toolbarFits ? '' : JSON.stringify(await page.locator('.eqb-object-toolbar').evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()))))
    const swapButton = page.getByRole('button', { name: '换篇：换一篇相似篇章', exact: true }).first()
    await page.route('**/api/similar-passages', (route) => route.fulfill({ status: 503, json: { error: 'QA: unavailable' } }))
    await swapButton.click()
    const drawer = page.locator('.draft-paper-rail--swap')
    await drawer.waitFor({ state: 'visible' })
    await drawer.locator('.similar-rail-error').waitFor({ state: 'visible' })
    assert('narrow 换篇 opens its error/retry state in the viewport', await drawer.getByRole('button', { name: '重试' }).evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= window.innerHeight
    }))
    await drawer.getByRole('button', { name: '收起换篇' }).click()  // 2026-12-10 起换篇在右栏 SidePanel 里，收起键写「收起换篇」（以前是抽屉头上的「返回目录」）。
    await page.unroute('**/api/similar-passages')
    await page.setViewportSize({ width: 1440, height: 920 })
    // BUB-319: Allow the trigger click to bring the topbar into view. Measure
    // the menu before clicking any item, which would otherwise auto-scroll.
    const scrollBeforeExport = await page.evaluate(() => window.scrollY)
    await page.getByRole('button', { name: '导出', exact: true }).click()
    const exportPanel = await page.locator('.eqb-menu').evaluate((el) => {
      const r = el.getBoundingClientRect()
      return { position: getComputedStyle(el).position, top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, scrollY: window.scrollY, vw: window.innerWidth, vh: window.innerHeight }
    })
    assert(
      'export menu panel is position: fixed, inside the viewport and not page-wide',
      exportPanel.position === 'fixed' && exportPanel.top >= 0 && exportPanel.left >= 0 &&
        exportPanel.bottom <= exportPanel.vh && exportPanel.right <= exportPanel.vw && exportPanel.width < 400,
      JSON.stringify({ ...exportPanel, scrollBeforeExport }),
    )

    // Save modal uses real native modality; it must not strand keyboard users
    // on the now-unmounted export menu item or allow focus behind the dialog.
    await page.getByRole('menuitem', { name: '学生卷存到个人空间', exact: true }).click()
    const saveDialog = page.getByRole('dialog', { name: '保存学生卷到个人空间', exact: true })
    await saveDialog.waitFor({ state: 'visible' })
    assert('save dialog opens with native modality and focus inside', await saveDialog.evaluate((el) =>
      el.matches(':modal') && el.contains(document.activeElement)))
    await saveDialog.getByRole('button', { name: '保存', exact: true }).focus()
    await page.keyboard.press('Tab')
    assert('Tab cannot reach the workbench behind the save modal', await saveDialog.evaluate((el) => el.contains(document.activeElement)))
    await page.keyboard.press('Escape')
    await saveDialog.waitFor({ state: 'detached' })
    assert('Escape closes the save dialog and restores the export trigger', await page.getByRole('button', { name: '导出', exact: true }).evaluate((el) => el === document.activeElement))

    // ── Toggle back to A4: imposition wrapper disappears ──
    await pickPaperForm(page, 'A4 散页')
    await page.waitForFunction(
      () => !document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-spare)')?.contentDocument?.querySelector('.a3-imposition-wrap'),
      { timeout: 15_000 },
    )
    pass('A4 toggle click removes the imposition wrapper')
    assert('the workbench never requests the retired reorder, pdf-editions, economy-check or edition endpoints',
      retiredDraftRequests.length === 0, retiredDraftRequests.join(', '))

    await page.goto(new URL('/', page.url()).href)
    await verifyOverlappingRenderIsolation(page, draftId, tempRoot)
    await verifyDraftNavigation(page, draftId)

    if (pageErrors.length > 0) {
      failed += 1
      console.error(`FAIL no browser page errors expected\n  ${pageErrors.join('\n  ')}`)
    } else {
      pass('no browser page errors during the A3 flow')
    }
  } catch (error) {
    const state = await page.evaluate(() => ({
      readyState: document.readyState,
      pagination: window.__a3Pagination,
      text: document.body.innerText,
      iframeCount: document.querySelectorAll('.draft-a4-sheet iframe:not(.draft-preview-spare)').length,
      frames: [...document.querySelectorAll('.draft-a4-sheet iframe:not(.draft-preview-spare)')].map((frame) => ({
        bounds: frame.getBoundingClientRect().toJSON(),
        style: frame.getAttribute('style'),
        readyState: frame.contentDocument?.readyState,
        fontStatus: frame.contentDocument?.fonts.status,
        pages: frame.contentDocument?.querySelectorAll('.preview-page').length,
        resources: frame.contentWindow?.performance.getEntriesByType('resource').map(({ name, duration }) => ({ name: name.slice(0, 200), duration })),
      })),
    }))
    const evidence = { error: String(error), pageErrors, previewRequests, state }
    console.error(`A3 Phase B failure evidence: ${JSON.stringify(evidence)}`)
    if (process.env.A3_QA_ARTIFACT_DIR) {
      const artifactDir = path.resolve(process.env.A3_QA_ARTIFACT_DIR)
      mkdirSync(artifactDir, { recursive: true })
      writeFileSync(path.join(artifactDir, 'failure.json'), JSON.stringify(evidence, null, 2))
      writeFileSync(path.join(artifactDir, 'failure.html'), await page.content())
      await page.screenshot({ path: path.join(artifactDir, 'failure.png') })
    }
    throw error
  } finally {
    try { await page.close() } finally { await cleanupDraftBrowserFixture(children, tempRoot) }
  }
}

function pass(name) {
  passed += 1
  console.log(`PASS ${name}`)
}

async function main() {
  const browser = await chromium.launch({ headless: true, channel: 'chromium' })
  try {
    await runPhaseA(browser)
    await runPhaseB(browser)
  } finally {
    await browser.close()
  }

  if (!failed && process.env.BUB327_DRAFT_NAVIGATION_ONLY !== '1') {
    for (const script of ['verify-a3-cleanup.mjs', 'verify-draft-switch-mutations.mjs']) {
      execFileSync(process.execPath, [path.join(__dirname, script)], { cwd: rootDir, stdio: 'inherit', timeout: 480_000 })
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed > 0) process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => {
    // Explicit exit — same documented fix as scripts/smoke-golden-path.mjs's
    // main().finally(): detached process groups can leave dangling fds/
    // handles referenced by this process even after every child is killed,
    // keeping Node's event loop alive indefinitely instead of returning.
    process.exit(process.exitCode || 0)
  })
