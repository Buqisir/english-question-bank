#!/usr/bin/env node
// Verifies the shared sendDraftMutationError classifier (404 / 503 / 400) across
// the draft-papers route family:
//   - POST /api/draft-papers/:id/print-pdf   (render path)
//   - GET  /api/draft-papers/:id/pagination  (render path, sibling parity)
//   - POST /api/draft-papers/:id/items       (item mutation — the ENOENT-substring
//                                            regression site)
//
// History: commit 359b0bc6 ("Distinguish missing data from unavailable PDF
// renderer") replaced the print-pdf route's inline `message.includes('not
// found')` 503 carve-out (which over-matched the per-item data error
// `questionGroupId not found: <id>`) with the shared sendDraftMutationError
// helper, classifying renderer-unavailable (503) by a typed
// `error.code === 'RENDERER_MISSING'`. It retained `message.includes('ENOENT')`
// as a fallback for unwrapped filesystem errors from the renderer toolchain —
// but that substring test also matched the per-item data error
// `questionGroupId not found: <id>` thrown by addGroupToDraftPaper
// (draftPaperStore.mjs:1106), where `<id>` is the raw user-supplied `groupId`
// from the POST /:id/items request body. A hand-crafted body with a groupId
// containing "ENOENT" (e.g. "ENOENT-xyz") was misclassified as 503 "精排 PDF
// 不可用" instead of 400 — a regression on an endpoint that does no rendering.
//
// The follow-up fix replaces the message substring with the typed
// `error.code === 'ENOENT'` (Node's native filesystem error code), so a plain
// Error data error (no `code`) always falls through to 400 regardless of its
// message text, while a genuine filesystem ENOENT (carrying `error.code ===
// 'ENOENT'`) still maps to 503.
//
// This script is hermetic: it imports createDraftPaperRoutes and invokes the
// route handlers directly with a stubbed context.draftPaperStore that throws
// the exact error shapes the real export/mutation paths throw. No HTTP server,
// no Chromium, no paper-asset store. Run: `node scripts/verify-print-pdf-error-classification.mjs`.

import { createDraftPaperRoutes } from '../server/draft-paper/draftPaperRoutes.mjs'
import { createExportRoutes } from '../server/exports/exportRoutes.mjs'
import { createImportReviewRoutes } from '../server/import-review/importReviewRoutes.mjs'
import { createMySpaceRoutes } from '../server/my-space/mySpaceRoutes.mjs'
import { PAPER_FONT_MISSING_TEXT, PAPER_FONT_UNAVAILABLE_TEXT } from '../server/paper-fonts.mjs'
import { sendVocabularyError } from '../server/vocabulary/vocabularyRoutes.mjs'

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

function findRoute(routes, method, pathname) {
  return routes.find((route) => route.method === method && pathname.match(route.pattern))
}

function createResponse() {
  return {
    statusCode: 0,
    body: null,
    writeHead(statusCode) {
      this.statusCode = statusCode
    },
    end(body) {
      this.body = body
    },
  }
}

// Build a stub handler invocation context. `storeThrows` is a function that
// throws the error shape under test (called as exportDraftPaperPdf /
// getDraftPaperPagination). The stub faithfully reproduces the real throw
// sites: resolveDraftExportItems throws a plain Error (no `code`), while
// resolvePagedjsPolyfillPath / chromium.launch set `error.code = 'RENDERER_MISSING'`.
function createContext(storeThrows) {
  return {
    resolveDataUserId() {
      return 'user-self'
    },
    async readJsonBody() {
      return { product: 'student' }
    },
    sendJson(response, statusCode, body) {
      response.writeHead(statusCode)
      response.end(JSON.stringify(body))
    },
    sendPdf(response, body) {
      response.writeHead(200)
      response.end(body)
    },
    draftPaperStore: {
      async exportDraftPaperPdf() {
        storeThrows()
      },
      async getDraftPaperPagination() {
        storeThrows()
      },
    },
  }
}

function decodeBody(response) {
  if (response.body == null) return null
  try {
    return JSON.parse(response.body)
  } catch {
    return null
  }
}

const routes = createDraftPaperRoutes()
const printPdfPath = '/api/draft-papers/draft-conflicted-asset/print-pdf'
const paginationPath = '/api/draft-papers/draft-conflicted-asset/pagination'
const printPdfRoute = findRoute(routes, 'POST', printPdfPath)
const paginationRoute = findRoute(routes, 'GET', paginationPath)

assert('print-pdf route is registered', Boolean(printPdfRoute))
assert('pagination route is registered', Boolean(paginationRoute))

async function runPrintPdf(storeThrows) {
  const response = createResponse()
  const context = createContext(storeThrows)
  const match = printPdfPath.match(printPdfRoute.pattern)
  const url = new URL(`http://localhost${printPdfPath}`)
  await printPdfRoute.handle({ request: {}, response, url, match, context })
  return response
}

async function runPagination(storeThrows) {
  const response = createResponse()
  const context = createContext(storeThrows)
  const match = paginationPath.match(paginationRoute.pattern)
  const url = new URL(`http://localhost${paginationPath}?versionType=student`)
  await paginationRoute.handle({ request: {}, response, url, match, context })
  return response
}

// --- POST /:id/items route helpers -------------------------------------------
// The items route echoes an unavailable group ID as a plain validation
// error. The store now owns the transaction and returns the lightweight draft.
function createItemsContext(insertDraftPaperItem) {
  return {
    resolveDataUserId() {
      return 'user-self'
    },
    async readJsonBody() {
      return { groupId: 'ENOENT-xyz', insertIndex: 0, pageBreakBefore: true }
    },
    sendJson(response, statusCode, body) {
      response.writeHead(statusCode)
      response.end(JSON.stringify(body))
    },
    draftPaperStore: { insertDraftPaperItem },
  }
}

const itemsPath = '/api/draft-papers/draft-enoent/items'
const itemsRoute = findRoute(routes, 'POST', itemsPath)
assert('POST /:id/items route is registered', Boolean(itemsRoute))

async function runItems(insertDraftPaperItem) {
  const response = createResponse()
  const context = createItemsContext(insertDraftPaperItem)
  const match = itemsPath.match(itemsRoute.pattern)
  const url = new URL(`http://localhost${itemsPath}`)
  await itemsRoute.handle({ request: {}, response, url, match, context })
  return response
}

console.log('print-pdf error classification verify')

// --- Case A: the per-item data error "questionGroupId not found: <id>" -----
// Faithfully reproduces resolveDraftExportItems (draftPaperStore.mjs:764): a
// plain Error with no `code`. Before the fix this hit
// `message.includes('not found')` → 503 (the bug). After the fix it has no
// RENDERER_MISSING code and no ENOENT, so it falls through to 400.
const dataErrorThrow = () => {
  throw new Error('questionGroupId not found: g-conflicted-asset')
}

const caseA = await runPrintPdf(dataErrorThrow)
const caseABody = decodeBody(caseA)
assert(
  'A. print-pdf maps "questionGroupId not found" data error to 400 (bug fixed)',
  caseA.statusCode === 400,
  `expected 400, got ${caseA.statusCode} body=${JSON.stringify(caseABody)}`,
)
assert(
  'A. response body carries the data-error message unchanged',
  caseABody?.error === 'questionGroupId not found: g-conflicted-asset',
  `body=${JSON.stringify(caseABody)}`,
)

// --- Case B: sibling parity — the SAME throw via the pagination route -------
// The pagination route always classified via sendDraftMutationError (400 for
// this throw). The fix makes print-pdf use the same helper, so both routes
// now agree.
const caseB = await runPagination(dataErrorThrow)
assert(
  'B. pagination maps the SAME throw to 400 (sibling parity)',
  caseB.statusCode === 400,
  `expected 400, got ${caseB.statusCode}`,
)
assert(
  'B. pagination & print-pdf see the same throw and agree on status',
  caseA.statusCode === caseB.statusCode,
  `print-pdf=${caseA.statusCode} pagination=${caseB.statusCode}`,
)

// --- Case C: renderer-missing lane must stay 503 (regression guard) --------
// Faithfully reproduces resolvePagedjsPolyfillPath (paginationRenderer.mjs)
// AFTER the fix: the message still says "pagedjs polyfill not found (...)" but
// the error now carries `code === 'RENDERER_MISSING'`. Without the typed code
// this would wrongly fall through to 400 — this case is the guard against
// that regression.
const rendererMissingThrow = () => {
  const error = new Error(
    'pagedjs polyfill not found (dist/paged.polyfill.js in any of the usual node_modules locations). ' +
      'Install with: npm install pagedjs --prefix server',
  )
  error.code = 'RENDERER_MISSING'
  throw error
}

const caseC = await runPrintPdf(rendererMissingThrow)
const caseCBody = decodeBody(caseC)
assert(
  'C. print-pdf maps legitimate RENDERER_MISSING "pagedjs polyfill not found" to 503',
  caseC.statusCode === 503,
  `expected 503, got ${caseC.statusCode} body=${JSON.stringify(caseCBody)}`,
)
assert(
  'C. 503 body keeps the 精排 PDF 不可用 envelope + root-cause message',
  typeof caseCBody?.error === 'string' &&
    caseCBody.error.startsWith('精排 PDF 不可用: ') &&
    caseCBody.error.includes('pagedjs polyfill not found'),
  `body=${JSON.stringify(caseCBody)}`,
)

// --- Case D: Chromium launch failure (ENOENT-style) stays 503 ---------------
// Reproduces the chromium.launch wrapper (chromiumPool.mjs) after the fix: a
// launch failure is rethrown with `code === 'RENDERER_MISSING'`.
const chromiumLaunchThrow = () => {
  const error = new Error('chromium channel: executable not found at /path/to/chromium')
  error.code = 'RENDERER_MISSING'
  throw error
}

const caseD = await runPrintPdf(chromiumLaunchThrow)
assert(
  'D. print-pdf maps chromium launch failure (RENDERER_MISSING) to 503',
  caseD.statusCode === 503,
  `expected 503, got ${caseD.statusCode}`,
)

// --- Case E: raw ENOENT fallback still 503 ---------------------------------
// A filesystem ENOENT from the renderer toolchain that escaped the typed-code
// wrappers (e.g. a polyfill file that vanished between resolve and
// addScriptTag) is still classified as renderer-missing via the ENOENT
// fallback in sendDraftMutationError.
const enoentThrow = () => {
  const error = new Error("ENOENT: no such file or directory, open '/srv/paged.polyfill.js'")
  error.code = 'ENOENT'
  throw error
}

const caseE = await runPrintPdf(enoentThrow)
assert(
  'E. print-pdf maps a raw ENOENT (renderer toolchain) to 503',
  caseE.statusCode === 503,
  `expected 503, got ${caseE.statusCode}`,
)

// --- Case F: baseline non-"not found" throw stays 400 -----------------------
// A validation-style throw with no "not found" substring and no renderer
// code is unaffected by the fix (it always was 400).
const validationThrow = () => {
  throw new Error('请先添加题组')
}

const caseF = await runPrintPdf(validationThrow)
assert(
  'F. print-pdf maps a non-"not found" throw to 400 (baseline unaffected)',
  caseF.statusCode === 400,
  `expected 400, got ${caseF.statusCode}`,
)

// --- Case G: draft-not-found sentinel stays 404 on both routes -------------
// NOT_FOUND_MESSAGES carve-out: "Draft paper not found" is a draft-level
// sentinel that must 404, not 503/400 — the M0-4 carve-out preserved by the
// fix on both routes.
const draftNotFoundThrow = () => {
  throw new Error('Draft paper not found')
}

const caseGPrint = await runPrintPdf(draftNotFoundThrow)
const caseGPage = await runPagination(draftNotFoundThrow)
assert(
  'G. print-pdf maps "Draft paper not found" sentinel to 404',
  caseGPrint.statusCode === 404,
  `expected 404, got ${caseGPrint.statusCode}`,
)
assert(
  'G. pagination maps "Draft paper not found" sentinel to 404 (parity)',
  caseGPage.statusCode === 404,
  `expected 404, got ${caseGPage.statusCode}`,
)

// --- Case H: "Draft item not found" sentinel stays 404 ---------------------
const draftItemNotFoundThrow = () => {
  throw new Error('Draft item not found')
}

const caseH = await runPrintPdf(draftItemNotFoundThrow)
assert(
  'H. print-pdf maps "Draft item not found" sentinel to 404',
  caseH.statusCode === 404,
  `expected 404, got ${caseH.statusCode}`,
)

// --- Case I: pagination route also classifies RENDERER_MISSING as 503 -------
// Confirms the shared classifier keeps the sibling route consistent for the
// renderer-missing lane too (defense-in-depth: both routes agree).
const caseI = await runPagination(rendererMissingThrow)
assert(
  'I. pagination maps RENDERER_MISSING to 503 (shared classifier, both lanes agree)',
  caseI.statusCode === 503,
  `expected 503, got ${caseI.statusCode}`,
)

// --- Case J: POST /:id/items maps the ENOENT-substring data error to 400 -----
// The bug: addGroupToDraftPaper (draftPaperStore.mjs:1106) throws a plain Error
// `questionGroupId not found: ${groupId}` with no `code`, where `groupId` is the
// raw request-body value "ENOENT-xyz". Before the follow-up fix
// `message.includes('ENOENT')` matched the substring → 503 "精排 PDF 不可用"
// (wrong status + misleading banner on an endpoint that does no rendering).
// After the fix (`error?.code === 'ENOENT'`) a plain Error has no `code`, so it
// falls through to 400 — restoring the pre-359b0bc6 behavior for item mutations.
const enoentGroupIdThrow = () => {
  throw new Error('questionGroupId not found: ENOENT-xyz')
}

const caseJ = await runItems(enoentGroupIdThrow)
const caseJBody = decodeBody(caseJ)
assert(
  'J. POST /:id/items maps "questionGroupId not found: ENOENT-xyz" data error to 400 (regression fixed)',
  caseJ.statusCode === 400,
  `expected 400, got ${caseJ.statusCode} body=${JSON.stringify(caseJBody)}`,
)
assert(
  'J. POST /:id/items 400 body carries the data-error message with no 精排 PDF 不可用 banner',
  caseJBody?.error === 'questionGroupId not found: ENOENT-xyz',
  `body=${JSON.stringify(caseJBody)}`,
)

// --- Case K: a groupId NOT containing ENOENT stays 400 (normal data path) ---
// Guards against the fix accidentally changing the normal bad-groupId path.
const plainGroupIdThrow = () => {
  throw new Error('questionGroupId not found: g-missing')
}

const caseK = await runItems(plainGroupIdThrow)
assert(
  'K. POST /:id/items maps a non-ENOENT bad groupId data error to 400 (no regression)',
  caseK.statusCode === 400,
  `expected 400, got ${caseK.statusCode}`,
)

// --- Case L: a typed filesystem error from source validation stays 503 ----
// Draft insert no longer renders a print document. The route still preserves
// the typed ENOENT classification if a source read throws it.
const itemsSourceEnoent = () => {
  const error = new Error("ENOENT: no such file or directory, open '/srv/source.json'")
  error.code = 'ENOENT'
  throw error
}

const caseL = await runItems(itemsSourceEnoent)
const caseLBody = decodeBody(caseL)
assert(
  'L. POST /:id/items maps a typed source ENOENT to 503',
  caseL.statusCode === 503,
  `expected 503, got ${caseL.statusCode} body=${JSON.stringify(caseLBody)}`,
)
assert(
  'L. POST /:id/items 503 body keeps the 精排 PDF 不可用 envelope',
  typeof caseLBody?.error === 'string' && caseLBody.error.startsWith('精排 PDF 不可用: '),
  `body=${JSON.stringify(caseLBody)}`,
)

// --- Case M: "Draft paper not found" (ownership miss) -> 404 on items route --
// addGroupToDraftPaper throws `Draft paper not found` at draftPaperStore.mjs:1104
// when the (id, user_id) ownership check misses — NOT_FOUND_MESSAGES carve-out
// must still 404 on the items route, not 400/503.
const itemsDraftNotFoundThrow = () => {
  throw new Error('Draft paper not found')
}

const caseM = await runItems(itemsDraftNotFoundThrow)
assert(
  'M. POST /:id/items maps "Draft paper not found" (ownership miss) to 404',
  caseM.statusCode === 404,
  `expected 404, got ${caseM.statusCode}`,
)

// --- Case N: successful inserts preserve positioning options and payload ----
const insertedDraft = { id: 'draft-enoent', items: [{ id: 'draft-item-stub' }], printHtml: '' }
let insertArgs
const caseN = await runItems((...args) => {
  insertArgs = args
  return insertedDraft
})
assert(
  'N. POST /:id/items returns 201 and the lightweight draft from the store',
  caseN.statusCode === 201 && JSON.stringify(decodeBody(caseN)) === JSON.stringify({ draftPaper: insertedDraft }),
  `status=${caseN.statusCode} body=${caseN.body}`,
)
assert(
  'N. POST /:id/items forwards the caller, draft, group and positioning options',
  JSON.stringify(insertArgs) === JSON.stringify(['user-self', 'draft-enoent', 'ENOENT-xyz', { insertIndex: 0, pageBreakBefore: true }]),
  JSON.stringify(insertArgs),
)

// --- Case O: transient failures are 503 + retryable, never 400 ---------------
// 排版超时、Chromium 断开、SQLite 忙/锁原来落进 400，前端说「这一步做不了」且不给「重试」。
// 现在回 503 + 中文原因 + code + retryable:true，原话不出服务器。
for (const [label, thrower, expectedCode] of [
  ['paged.js timeout (RENDER_TIMEOUT)', () => { throw Object.assign(new Error('renderPaginatedPaper: paged.js pagination did not complete within 30000ms (Timeout)'), { code: 'RENDER_TIMEOUT' }) }, 'RENDER_TIMEOUT'],
  ['Playwright TimeoutError', () => { throw Object.assign(new Error('page.setContent: Timeout 30000ms exceeded.'), { name: 'TimeoutError' }) }, 'RENDER_TIMEOUT'],
  ['Chromium disconnected', () => { throw new Error('page.pdf: Target page, context or browser has been closed') }, 'RENDERER_DISCONNECTED'],
  ['SQLite database is locked', () => { throw Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR', errcode: 5 }) }, 'DATABASE_BUSY'],
]) {
  for (const [lane, run] of [['print-pdf', runPrintPdf], ['pagination', runPagination], ['items', runItems]]) {
    const result = await run(thrower)
    const body = decodeBody(result)
    assert(`O. ${lane}: ${label} -> 503 retryable ${expectedCode} with a Chinese reason`,
      result.statusCode === 503 && body?.code === expectedCode && body?.retryable === true && /[一-鿿]/.test(body?.error || '') && !/Target|Timeout|locked/.test(body?.error || ''),
      `status=${result.statusCode} body=${result.body}`)
  }
}

// --- Case P: a failed paper font check is 503 + retryable + fixed Chinese ---
// paper-fonts.mjs throws PAPER_FONT_UNAVAILABLE with an English diagnostic.
// Every route that renders paper must answer with the fixed Chinese text, the
// code and retryable:true, never the English diagnostic.
// A face that failed to load may load next time: 503 and retryable. A paper
// face the HTML never declares fails every time: 422 and not retryable.
const fontThrower = () => {
  throw Object.assign(new Error('Paper fonts unavailable: Font face failed to load: EQB Source Han Serif normal 700'),
    { code: 'PAPER_FONT_UNAVAILABLE', retryable: true })
}
const undeclaredFontThrower = () => {
  throw Object.assign(new Error('Paper fonts unavailable: Paper font face is not declared: EQB Source Han Serif normal 700'),
    { code: 'PAPER_FONT_UNAVAILABLE', retryable: false })
}
const realConsoleError = console.error
console.error = () => {}
// Server-side error logs (observability.mjs) write to stderr directly.
const realStderrWriteP = process.stderr.write
process.stderr.write = () => true
const isFontResponse = (result, { status = 503, retryable = true } = {}) => {
  const body = decodeBody(result)
  return result.statusCode === status && body?.code === 'PAPER_FONT_UNAVAILABLE' && body?.retryable === retryable
    && body?.error === (retryable ? PAPER_FONT_UNAVAILABLE_TEXT : PAPER_FONT_MISSING_TEXT)
}
const fontResults = []
const undeclaredFontResults = []
for (const [lane, run] of [['draft print-pdf', runPrintPdf], ['draft pagination', runPagination]]) {
  fontResults.push([lane, await run(fontThrower)])
  undeclaredFontResults.push([lane, await run(undeclaredFontThrower)])
}
const exportRoutes = createExportRoutes({ sendPdf() {} })
const exportContext = {
  async readJsonBody() { return { edition: 'largeComplete', draftPaperId: 'draft-1' } },
  sendJson(response, statusCode, body) { response.writeHead(statusCode); response.end(JSON.stringify(body)) },
  draftPaperStore: { getAssemblyPaperProduct: fontThrower, getPublishedPaperProduct: fontThrower },
}
for (const [lane, method, pathname] of [
  ['export print-pdf', 'POST', '/api/exports/print-pdf'],
  ['export published paper pdf', 'GET', '/api/exports/papers/paper-1/pdf'],
]) {
  const route = findRoute(exportRoutes, method, pathname)
  const response = { ...createResponse(), setHeader() {} }
  const url = new URL(`http://localhost${pathname}?edition=largeComplete`)
  await route.handle({ request: { method }, response, url, match: pathname.match(route.pattern), context: exportContext })
  fontResults.push([lane, response])
}
{
  const route = findRoute(exportRoutes, 'POST', '/api/exports/print-pdf')
  const response = { ...createResponse(), setHeader() {} }
  await route.handle({ request: { method: 'POST' }, response, url: new URL('http://localhost/api/exports/print-pdf'),
    match: '/api/exports/print-pdf'.match(route.pattern),
    context: { ...exportContext, draftPaperStore: { getAssemblyPaperProduct: undeclaredFontThrower } } })
  undeclaredFontResults.push(['export print-pdf', response])
}
{
  const pathname = '/api/my-space/artifacts'
  const route = findRoute(createMySpaceRoutes(), 'POST', pathname)
  const response = createResponse()
  await route.handle({ request: {}, response, url: new URL(`http://localhost${pathname}`), match: pathname.match(route.pattern), context: {
    resolveDataUserId() { return 'user-self' },
    async readJsonBody() { return { draftPaperId: 'draft-1', product: 'student' } },
    sendJson(res, statusCode, body) { res.writeHead(statusCode); res.end(JSON.stringify(body)) },
    draftPaperStore: { exportDraftPaperPdf: fontThrower },
  } })
  fontResults.push(['my-space save PDF', response])
}
{
  // Import review routes share sendError; the natural PDF route is one of them.
  const pathname = '/api/import-review-preview/revisions/rev-1/pdf'
  const route = findRoute(createImportReviewRoutes({ getStore: fontThrower, buildPrintHtml: () => '' }), 'GET', pathname)
  const response = { ...createResponse(), setHeader() {} }
  await route.handle({ request: { headers: {} }, response, url: new URL(`http://localhost${pathname}?version=student`),
    match: pathname.match(route.pattern), context: {
      session: { role: 'owner', accountKind: 'human' },
      sendJson(res, statusCode, body) { res.writeHead(statusCode); res.end(JSON.stringify(body)) },
    } })
  fontResults.push(['import-review natural PDF', response])
}
console.error = realConsoleError
process.stderr.write = realStderrWriteP
for (const [lane, result] of fontResults) {
  assert(`P. ${lane}: PAPER_FONT_UNAVAILABLE -> 503 retryable with the fixed Chinese text`, isFontResponse(result),
    `status=${result.statusCode} body=${result.body}`)
}
for (const [lane, result] of undeclaredFontResults) {
  assert(`P. ${lane}: undeclared paper face -> 422 not retryable, text does not ask to retry`,
    isFontResponse(result, { status: 422, retryable: false }), `status=${result.statusCode} body=${result.body}`)
}

// BUB-323 B3: the two font texts differ, and the 422 one does not ask for a retry.
assert('P. retryable and non-retryable font texts differ', PAPER_FONT_UNAVAILABLE_TEXT !== PAPER_FONT_MISSING_TEXT)
assert('P. the non-retryable font text does not say 稍后再试', !PAPER_FONT_MISSING_TEXT.includes('稍后再试'))

// --- Case Q (BUB-323 B2): render timeouts and Chromium disconnects classify the
// same on every rendering route: 503, fixed Chinese, code, retryable — never
// 400/500 with the English Playwright message.
const transientThrows = {
  RENDER_TIMEOUT: () => {
    throw Object.assign(new Error('page.setContent: Timeout 30000ms exceeded.'), { name: 'TimeoutError' })
  },
  RENDERER_DISCONNECTED: () => {
    throw new Error('page.pdf: Target page, context or browser has been closed')
  },
}
const sendJsonStub = (res, statusCode, body) => { res.writeHead(statusCode); res.end(JSON.stringify(body)) }
const transientLanes = {
  'draft print-pdf': thrower => runPrintPdf(thrower),
  'export print-pdf': async (thrower) => {
    const route = findRoute(exportRoutes, 'POST', '/api/exports/print-pdf')
    const response = { ...createResponse(), setHeader() {} }
    await route.handle({ request: { method: 'POST' }, response, url: new URL('http://localhost/api/exports/print-pdf'),
      match: '/api/exports/print-pdf'.match(route.pattern),
      context: { ...exportContext, draftPaperStore: { getAssemblyPaperProduct: thrower } } })
    return response
  },
  'my-space save PDF': async (thrower) => {
    const pathname = '/api/my-space/artifacts'
    const route = findRoute(createMySpaceRoutes(), 'POST', pathname)
    const response = createResponse()
    await route.handle({ request: {}, response, url: new URL(`http://localhost${pathname}`), match: pathname.match(route.pattern), context: {
      resolveDataUserId() { return 'user-self' },
      async readJsonBody() { return { draftPaperId: 'draft-1', product: 'student' } },
      sendJson: sendJsonStub,
      draftPaperStore: { exportDraftPaperPdf: thrower },
    } })
    return response
  },
  'import-review natural PDF': async (thrower) => {
    const pathname = '/api/import-review-preview/revisions/rev-1/pdf'
    const route = findRoute(createImportReviewRoutes({ getStore: thrower, buildPrintHtml: () => '' }), 'GET', pathname)
    const response = { ...createResponse(), setHeader() {} }
    await route.handle({ request: { headers: {} }, response, url: new URL(`http://localhost${pathname}?version=student`),
      match: pathname.match(route.pattern), context: { session: { role: 'owner', accountKind: 'human' }, sendJson: sendJsonStub } })
    return response
  },
}
console.error = () => {}
const realStderrWrite = process.stderr.write
process.stderr.write = () => true
const transientResults = []
for (const [code, thrower] of Object.entries(transientThrows)) {
  for (const [lane, run] of Object.entries(transientLanes)) transientResults.push([lane, code, await run(thrower)])
}
process.stderr.write = realStderrWrite
console.error = realConsoleError
for (const [lane, code, result] of transientResults) {
  const body = decodeBody(result)
  assert(`Q. ${lane}: ${code} -> 503 + fixed Chinese + retryable`,
    result.statusCode === 503 && body?.code === code && body?.retryable === true
      && /[\u4e00-\u9fff]/.test(body?.error || '') && !/Timeout|Target page/.test(body?.error || ''),
    `status=${result.statusCode} body=${result.body}`)
}
// Vocabulary PDF routes all catch into sendVocabularyError.
{
  const silence = process.stderr.write
  process.stderr.write = () => true
  const results = {}
  for (const [code, thrower] of Object.entries(transientThrows)) {
    const response = { ...createResponse(), headersSent: false }
    try { thrower() } catch (error) { sendVocabularyError(response, { sendJson: sendJsonStub }, error) }
    results[code] = response
  }
  let busyRethrown = false
  try {
    sendVocabularyError({ ...createResponse(), headersSent: false }, { sendJson: sendJsonStub },
      Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }))
  } catch { busyRethrown = true }
  let sentRethrown = false
  try {
    transientThrows.RENDER_TIMEOUT()
  } catch (error) {
    try { sendVocabularyError({ ...createResponse(), headersSent: true }, { sendJson: sendJsonStub }, error) } catch { sentRethrown = true }
  }
  process.stderr.write = silence
  for (const [code, result] of Object.entries(results)) {
    const body = decodeBody(result)
    assert(`Q. vocabulary PDF: ${code} -> 503 + fixed Chinese (error and message) + retryable`,
      result.statusCode === 503 && body?.code === code && body?.retryable === true && body?.message === body?.error
        && /[\u4e00-\u9fff]/.test(body?.error || ''), `status=${result.statusCode} body=${result.body}`)
  }
  assert('Q. vocabulary: database busy still goes to the global 409 handler', busyRethrown)
  assert('Q. vocabulary: after headers were sent the error goes to the global handler', sentRethrown)
}
// My Space: a per-item data error whose message contains "not found" is a 400, not a 503.
{
  const response = await transientLanes['my-space save PDF'](() => { throw new Error('questionGroupId not found: g1') })
  assert('Q. my-space save: "questionGroupId not found" stays 400 (no substring 503)', response.statusCode === 400,
    `status=${response.statusCode} body=${response.body}`)
}

if (failed > 0) {
  console.error(`\nprint-pdf error classification verify FAILED: ${passed} passed, ${failed} failed`)
  process.exit(1)
}

console.log(`\nprint-pdf error classification verify passed: ${passed} passed, 0 failed`)
