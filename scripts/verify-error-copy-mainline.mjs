#!/usr/bin/env node
/**
 * Cut ⑧ (error-copy-mainline) verification: MySpacePage +
 * DraftPaperWorkbench error strings turned into teacher-readable copy via
 * `describeError`. 2026-12-02 起也管统一的报错模型：services 抛 ApiError
 * （状态、错误码、服务器原话），errorCopy 把它换成中文（不存在、权限、有理由的拒绝、
 * 暂时没连上、认不出来），防住线上「Question group not found」「Publication not found」
 * 「登录失败: 502」这类英文和裸状态码直接给老师看。
 *
 * Covers:
 *   1. describeError() pure-function contract: never leaks the raw Error.message /
 *      String(error) into the returned string, and calls console.error with
 *      the original error for devtools troubleshooting.
 *   2. Source-level negative grep: the old
 *      `error instanceof Error ? error.message : String(error)` pattern has
 *      zero remaining occurrences in the two target files.
 *   3. MySpacePage failure state: renders the shared EmptyState (offline scene) with a "重试" button wired to
 *      the existing load() function, and the error message renders in one
 *      place only (not duplicated header + content area).
 *   4. DraftPaperWorkbench regression guard: save/export error catch blocks
 *      do not clear draftPaper / titleDraft (no lost work on failure).
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PAPER_BROWSE_PAGE_PARTS } from './lib/paperBrowsePageSource.mjs'

const here = path.dirname(new URL(import.meta.url).pathname)
const root = path.resolve(here, '..')

let passed = 0
let failed = 0
function assert(name, condition, detail = '') {
  if (condition) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    // 直接写 stderr：下面有几段会临时屏蔽 console.error（describeError 会往里打原始报错）。
    process.stderr.write(`  ✗ ${name}${detail ? `: ${detail}` : ''}\n`)
  }
}

function readSrc(relPath) {
  return readFileSync(path.join(root, relPath), 'utf8')
}

const MY_SPACE_PATH = 'app/src/features/my-space/MySpacePage.tsx'
const WORKBENCH_PATH = 'app/src/features/draft-paper/DraftPaperWorkbench.tsx'
const ERROR_COPY_PATH = 'app/src/features/shared/errorCopy.ts'

console.log('== describeError pure-function contract ==')
{
  // errorCopy.ts 从 2026-12-02 起不止一个函数（分类和中文映射也在这里），改成直接载入 .ts
  // （Node 自带的类型擦除，和 verify-h11a-http-client.mjs 一样），不再拿字符串替换去掉类型。
  const { describeError } = await import(path.join(root, ERROR_COPY_PATH))

  const calls = []
  const originalConsoleError = console.error
  console.error = (...args) => calls.push(args)

  const fromError = describeError('加载个人空间', new Error('502 Bad Gateway from upstream'))
  const fromString = describeError('保存草稿卷', 'plain string failure')
  const fromUndefined = describeError('导出 PDF', undefined)

  console.error = originalConsoleError

  assert('each input produces nonempty copy',
    [fromError, fromString, fromUndefined].every(copy => typeof copy === 'string' && copy.trim().length > 0))
  assert('Error.message never leaks into output', !fromError.includes('502 Bad Gateway'), fromError)
  assert('raw string never leaks into output', !fromString.includes('plain string failure'), fromString)
  assert('console.error receives the original error object', calls[0][1] instanceof Error, String(calls[0]?.[1]))
}

console.log('== errorCopy: status / code / known server messages -> Chinese copy ==')
{
  const { errorCopy, errorText, describeError, isChineseReason, notFoundSubject, isDraftItemAlreadyGone } = await import(path.join(root, ERROR_COPY_PATH))
  const { ApiError, apiErrorFromResponse, apiFetch, NETWORK_ERROR_CODE } = await import(path.join(root, 'app/src/services/httpClient.ts'))
  const silenced = console.error
  console.error = () => {}
  const english = /[A-Za-z]{3,}/
  const noRawEnglish = (copy) => !english.test(copy.replace(/PDF|AI/g, ''))
  const noBareStatus = (copy) => !/\b[1-5]\d\d\b/.test(copy)

  // 线上原样复现：题组不存在、卷不存在（服务器只给英文）。
  const groupGone = errorCopy(new ApiError(404, 'Question group not found'), { subject: '这个题组' })
  assert('404 Question group not found -> not-found, no retry', groupGone.kind === 'not-found' && groupGone.retryable === false, JSON.stringify(groupGone))
  assert('404 copy names the subject in Chinese', groupGone.text.startsWith('这个题组已经不在了') && noRawEnglish(groupGone.text), groupGone.text)
  const paperGone = errorCopy(new ApiError(404, 'Publication not found', 'PUBLICATION_NOT_FOUND'), { subject: '这份卷' })
  assert('PUBLICATION_NOT_FOUND -> not-found', paperGone.kind === 'not-found' && paperGone.text.startsWith('这份卷') && !paperGone.retryable, JSON.stringify(paperGone))
  // 草稿卷加题组时题组已经没了：服务器回 400 + 英文。
  const addGone = errorCopy(new ApiError(400, 'questionGroupId not found: group-x'))
  assert('400 questionGroupId not found -> not-found (known English message)', addGone.kind === 'not-found' && !addGone.retryable, JSON.stringify(addGone))
  assert('code IMPORT_REVIEW_NOT_FOUND -> not-found', errorCopy(new ApiError(409, 'Finalized revision not found', 'IMPORT_REVIEW_NOT_FOUND')).kind === 'not-found')

  // 有理由的拒绝：服务器原话是中文就照登（去掉句末标点），英文换成通用中文。
  const emptyOption = errorCopy(new ApiError(400, '存在空选项'))
  assert('400 Chinese reason is shown as-is, no retry', emptyOption.kind === 'rejected' && emptyOption.text === '存在空选项' && !emptyOption.retryable, JSON.stringify(emptyOption))
  const listeningPair = errorCopy(new ApiError(400, '大字完整版需要同一源卷完整的两个听力题组', 'LISTENING_PAIR_SAME_SOURCE'))
  assert('400 listening-pair rule is shown as-is', listeningPair.text === '大字完整版需要同一源卷完整的两个听力题组', listeningPair.text)
  assert('trailing Chinese full stop is dropped (Notice / describeError add their own)', errorText(new ApiError(400, '起始题号必须是正整数。')) === '起始题号必须是正整数')
  // 410（入口退役）带中文原因：照登原因，不说成「已经不在了」。
  assert('410 with a Chinese reason shows the reason', errorText(new ApiError(410, '配套解析导出已退役，请选择四款 PDF 产品；历史文件保持原样')) === '配套解析导出已退役，请选择四款 PDF 产品；历史文件保持原样')
  const englishReject = errorCopy(new ApiError(400, 'groupId is required'))
  assert('400 English reason -> generic Chinese rejection', englishReject.kind === 'rejected' && noRawEnglish(englishReject.text) && !englishReject.retryable, JSON.stringify(englishReject))
  const mixed = errorCopy(new ApiError(400, '精排 PDF 不可用: renderer missing at /opt/x'))
  assert('mixed Chinese + English sentence is not treated as a Chinese reason', noRawEnglish(mixed.text), mixed.text)

  // 权限。
  const unauth = errorCopy(new ApiError(401, 'not_authenticated'))
  assert('401 -> permission, no retry', unauth.kind === 'permission' && !unauth.retryable && noRawEnglish(unauth.text), JSON.stringify(unauth))
  const forbidden = errorCopy(new ApiError(403, 'forbidden'))
  assert('403 forbidden -> permission', forbidden.kind === 'permission' && noRawEnglish(forbidden.text), JSON.stringify(forbidden))
  assert('403 with Chinese reason shows it', errorText(new ApiError(403, '请求须来自题库页面。', 'same_origin_required')) === '请求须来自题库页面')

  // 暂时性失败：5xx、断网、限流，给「重试」。
  for (const [label, error] of [
    ['502 proxy page', new ApiError(502, '')],
    ['500 English', new ApiError(500, 'SQLITE_BUSY: database is locked')],
    ['503 mixed', new ApiError(503, '精排 PDF 不可用: renderer missing')],
    ['network (status 0)', new ApiError(0, '', NETWORK_ERROR_CODE)],
    ['429 without reason', new ApiError(429, 'Too Many Requests')],
    ['browser TypeError Failed to fetch', new TypeError('Failed to fetch')],
  ]) {
    const copy = errorCopy(error)
    assert(`${label} -> temporary with retry`, copy.kind === 'temporary' && copy.retryable && copy.text === '暂时没连上，稍后再试', JSON.stringify(copy))
  }
  const limited = errorCopy(new ApiError(429, '今天的 AI 次数用完了', 'ai-daily-limit-exceeded'))
  assert('429 with Chinese reason shows it, no retry', limited.text === '今天的 AI 次数用完了' && !limited.retryable, JSON.stringify(limited))

  // 认不出来的：不登原文。代码异常（TypeError）不当成断网。
  const crash = errorCopy(new TypeError("Cannot read properties of undefined (reading 'x')"))
  assert('code crash -> unknown, raw text hidden', crash.kind === 'unknown' && noRawEnglish(crash.text), JSON.stringify(crash))
  assert('plain English Error -> unknown, raw text hidden', noRawEnglish(errorText(new Error('Canonical consumption response is incomplete'))))
  assert('client-side Chinese Error is kept without the id', errorText(new Error('没找到这份卷面（p1），可能已被移除。')) === '没找到这份卷面，可能已被移除')
  assert('non-Error values -> unknown', errorCopy('boom').kind === 'unknown' && errorCopy(undefined).kind === 'unknown')
  // 词汇服务的 VocabularyApiError 形状（status + code + message）按字段认。
  const vocab = Object.assign(new Error('学生不存在。'), { status: 404, code: 'student_not_found' })
  assert('duck-typed {status, code, message} errors are classified', errorCopy(vocab).kind === 'not-found')

  // describeError 用同一套分类：不同的失败不再一律「可以再试一次」。
  assert('describeError: not-found does not invite a retry', describeError('加入草稿卷', new ApiError(400, 'questionGroupId not found: g')) === '加入草稿卷没成功：要找的内容已经不在了，可能已被删除或下架。')
  assert('describeError: Chinese server reason', describeError('加入草稿卷', new ApiError(400, '存在空选项')) === '加入草稿卷没成功：存在空选项。')
  assert('describeError: temporary', describeError('加入草稿卷', new ApiError(502, '')) === '加入草稿卷没成功：暂时没连上，稍后再试。')
  assert('describeError: unknown keeps the old sentence', describeError('加入草稿卷', new Error('x')) === '加入草稿卷没成功，可以再试一次。')

  // 每一类的中文：不带英文、不带裸状态码、不在句子里用「·」。
  const samples = [groupGone, paperGone, addGone, emptyOption, englishReject, crash, unauth, forbidden, errorCopy(new ApiError(502, ''))]
  assert('no copy contains raw English, a bare status code or 「·」',
    samples.every((c) => noRawEnglish(c.text) && noBareStatus(c.text) && !c.text.includes('·')), samples.map((c) => c.text).join(' / '))
  assert('isChineseReason rejects English and accepts short Chinese', !isChineseReason('Question group not found') && isChineseReason('存在空选项'))
  // 真实的中文原因：照登，但不登编号、块号和内部字段（括号里的编号去掉，几类带编号的句子改写）。
  for (const [real, shown] of [
    ['没找到这份卷面（paper-does-not-exist），可能已被移除。回到找题页重新打开吧。', '没找到这份卷面，可能已被移除。回到找题页重新打开吧'],
    ['无法定位题组 group-2026-i-reading-a 的 PDF 分页锚点', '有题组在 PDF 里定位不到'],
    ['定页版需要按原顺序排列的同源完整试卷；部分题组或混编练习请使用普通 PDF 导出', '定页版需要按原顺序排列的同源完整试卷；部分题组或混编练习请使用普通 PDF 导出'],
    ['试卷内容超出排版区域：block-q3-options (content exceeds its layout box)', '试卷内容超出排版区域'],
    ['选项文字超出列宽：q-12, q-13', '选项文字超出列宽'],
    ['paper-asset 引用了不存在的小题 q-2026-1', '卷面引用了不存在的小题'],
    ['无法生成指定页数的友好 PDF：economy8 overflow on page 9。正文版式未压缩；请使用普通 PDF 查看具体分页，不必删改试题或打乱原顺序。', '无法生成指定页数的友好 PDF。正文版式未压缩；请使用普通 PDF 查看具体分页，不必删改试题或打乱原顺序'],
    ['跨页断篇（第3/4版，换张）', '跨页断篇（第3/4版，换张）'],
    // draft-paper-v2 step 1: an old open tab sending a retired edition/check gets this, verbatim.
    ['页面版本已更新，请刷新页面后再试', '页面版本已更新，请刷新页面后再试'],
    // 产品名、选项字母、单位、文件后缀不算内部字段（server/ 和前端里真有的原因）。
    ['第 3 题选项 C 为空', '第 3 题选项 C 为空'],
    ['七选五选项要 A-G 七个', '七选五选项要 A-G 七个'],
    ['DeepSeek 未返回有效题目解析。', 'DeepSeek 未返回有效题目解析'],
    ['未设置 API Key。请在右上角输入自己的 DeepSeek Key。', '未设置 API Key。请在右上角输入自己的 DeepSeek Key'],
    ['单文件超过 5MB。', '单文件超过 5MB'],
    ['只允许 .docx、.pdf 和 .json。', '只允许 .docx、.pdf 和 .json'],
    ['听写日期必须是有效的 YYYY-MM-DD。', '听写日期必须是有效的 YYYY-MM-DD'],
    ['扩展页上限省纸版须保持10.5pt正文及18pt行距', '扩展页上限省纸版须保持10.5pt正文及18pt行距'],
    ['今天的 AI 额度用完了，明天自动恢复。', '今天的 AI 额度用完了，明天自动恢复'],
  ]) {
    assert(`real Chinese reason is shown without ids: ${real}`, errorText(new ApiError(400, real)) === shown, errorText(new ApiError(400, real)))
  }
  // 夹着内部字段名的中文（edition、versionType、economy8、Canonical）不给老师看。
  for (const internal of ['edition 不与 versionType 混用', 'check 只支持 economy8，且不与 edition 或 versionType 混用', '选中的题组没有完整 Canonical 来源', '当前产品只使用 edition', '当前产品只使用 product', 'product 不与 versionType 混用', 'AI JSON groups.overview 不能为空。', 'sentence-scene 视觉显示合同无效。', 'Explicit 范文略 conflicts with captured source sample text']) {
    assert(`Chinese text with internal field names is hidden: ${internal}`, !isChineseReason(internal) && errorText(new ApiError(400, internal)) === '这一步做不了')
  }

  // 真实服务器的状态和正文（server/api.mjs 顶层、draftPaperRoutes 的分类、各 404）。
  const realPairs = [
    ['409 DATABASE_BUSY (server/api.mjs)', 409, { error: '数据库正忙，稍后重试。', code: 'DATABASE_BUSY', retryable: true }, 'temporary', true, '系统正忙，稍后再试'],
    ['503 RENDER_TIMEOUT (draftPaperRoutes)', 503, { error: '排版超时了，稍后再试', code: 'RENDER_TIMEOUT', retryable: true }, 'temporary', true, '排版超时了，稍后再试'],
    ['503 RENDERER_DISCONNECTED', 503, { error: '排版服务刚断开了，稍后再试', code: 'RENDERER_DISCONNECTED', retryable: true }, 'temporary', true, '排版服务刚断开了，稍后再试'],
    ['503 DATABASE_BUSY (draftPaperRoutes)', 503, { error: '数据库正忙，稍后重试', code: 'DATABASE_BUSY', retryable: true }, 'temporary', true, '系统正忙，稍后再试'],
    ['503 PAPER_FONT_UNAVAILABLE (paper-fonts.mjs)', 503, { error: '试卷字体这次没有加载成功，请稍后再试', code: 'PAPER_FONT_UNAVAILABLE', retryable: true }, 'temporary', true, '试卷字体这次没有加载成功，请稍后再试'],
    ['422 PAPER_FONT_UNAVAILABLE undeclared face', 422, { error: '这份试卷缺少排版用的字体，重试也不会成功，请联系维护者', code: 'PAPER_FONT_UNAVAILABLE', retryable: false }, 'rejected', false, '这份试卷缺少排版用的字体，重试也不会成功，请联系维护者'],
    ['503 RENDER_TIMEOUT (my-space / exports, BUB-323)', 503, { error: '排版超时了，稍后再试', code: 'RENDER_TIMEOUT', retryable: true }, 'temporary', true, '排版超时了，稍后再试'],
    ['400 English (groupId is required)', 400, { error: 'groupId is required' }, 'rejected', false, '这一步做不了'],
    ['400 Chinese print-ready reason', 400, { error: '存在空选项' }, 'rejected', false, '存在空选项'],
    ['400 listening pair', 400, { error: '大字完整版需要完整的两个听力题组' }, 'rejected', false, '大字完整版需要完整的两个听力题组'],
    ['404 Question group not found', 404, { error: 'Question group not found' }, 'not-found', false, null],
    ['404 PUBLICATION_NOT_FOUND', 404, { error: 'Publication not found', code: 'PUBLICATION_NOT_FOUND', diagnostics: [] }, 'not-found', false, null],
    ['400 questionGroupId not found', 400, { error: 'questionGroupId not found: g1' }, 'not-found', false, null],
    ['404 Draft paper not found', 404, { error: 'Draft paper not found' }, 'not-found', false, null],
    ['401 invalid_credentials', 401, { error: 'invalid_credentials' }, 'permission', false, null],
  ]
  for (const [label, status, body, kind, retryable, text] of realPairs) {
    const error = await apiErrorFromResponse(new Response(JSON.stringify(body), { status }))
    const copy = errorCopy(error)
    assert(`real pair ${label} -> ${kind}${retryable ? ' with retry' : ''}`,
      copy.kind === kind && copy.retryable === retryable && (text === null || copy.text === text) && noRawEnglish(copy.text), JSON.stringify(copy))
  }
  assert('ApiError carries retryable from the body', (await apiErrorFromResponse(new Response(JSON.stringify({ error: 'x', code: 'DATABASE_BUSY', retryable: true }), { status: 409 }))).retryable === true)

  // 不在了的是什么：按服务器的话认，不一律说成草稿卷。
  assert('notFoundSubject: questionGroupId not found -> 这个题组', notFoundSubject(new ApiError(400, 'questionGroupId not found: g')) === '这个题组')
  assert('notFoundSubject: PUBLICATION_NOT_FOUND -> 原卷', notFoundSubject(new ApiError(404, 'Publication not found', 'PUBLICATION_NOT_FOUND')) === '原卷')
  assert('notFoundSubject: Draft paper not found -> 这份草稿卷', notFoundSubject(new ApiError(404, 'Draft paper not found')) === '这份草稿卷')
  assert('notFoundSubject: Draft item not found -> 这一组', notFoundSubject(new ApiError(404, 'Draft item not found')) === '这一组')
  assert('notFoundSubject: unknown -> null', notFoundSubject(new ApiError(404, 'Paper set not found')) === null)
  assert('Draft item not found counts as already removed', isDraftItemAlreadyGone(new ApiError(404, 'Draft item not found')) && !isDraftItemAlreadyGone(new ApiError(404, 'Draft paper not found')))

  // apiErrorFromResponse 读三种正文：{error, code}、词汇的 {error: 码, message}、非 JSON 的代理页。
  const withCode = await apiErrorFromResponse(new Response(JSON.stringify({ error: 'Publication not found', code: 'PUBLICATION_NOT_FOUND' }), { status: 404 }))
  assert('apiErrorFromResponse keeps status, code and server message', withCode instanceof ApiError && withCode.status === 404 && withCode.code === 'PUBLICATION_NOT_FOUND' && withCode.serverMessage === 'Publication not found')
  const vocabShape = await apiErrorFromResponse(new Response(JSON.stringify({ error: 'student_not_found', message: '学生不存在。' }), { status: 404 }))
  assert('apiErrorFromResponse reads {error: code, message}', vocabShape.code === 'student_not_found' && vocabShape.serverMessage === '学生不存在。')
  const proxyPage = await apiErrorFromResponse(new Response('<html>502 Bad Gateway</html>', { status: 502 }))
  assert('apiErrorFromResponse tolerates a non-JSON proxy page', proxyPage.status === 502 && proxyPage.serverMessage === '' && proxyPage.code === null)
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
    let networkError = null
    try { await apiFetch('/api/x') } catch (error) { networkError = error }
    assert('apiFetch turns a rejected fetch into ApiError status 0', networkError instanceof ApiError && networkError.status === 0 && networkError.code === NETWORK_ERROR_CODE)
    assert('apiFetch keeps the browser error as cause and marks it retryable', networkError?.cause instanceof TypeError && networkError.cause.message === 'Failed to fetch' && networkError.retryable === true)
    globalThis.fetch = async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }) }
    let abortError = null
    try { await apiFetch('/api/x') } catch (error) { abortError = error }
    assert('apiFetch rethrows AbortError unchanged', abortError?.name === 'AbortError' && !(abortError instanceof ApiError))
  } finally {
    globalThis.fetch = originalFetch
  }
  console.error = silenced
}

console.log('== services throw ApiError, never English sentences meant for users ==')
{
  for (const service of ['app/src/services/questionGroups.ts', 'app/src/services/draftPapers.ts', 'app/src/services/mySpace.ts', 'app/src/services/similarQuestions.ts', 'app/src/auth/session.ts', 'app/src/features/paper-intelligence/canonicalConsumptionClient.ts']) {
    const src = readSrc(service)
    assert(`${service} has no English "Failed to …" fallbacks`, !/Failed to [a-z]/.test(src))
    assert(`${service} has no status-code fallbacks like 「登录失败: 502」`, !/new Error\([^\n]*\$\{response\.status\}/.test(src))
  }
}

console.log('== negative grep: old error-string pattern has zero residue ==')
{
  const oldPattern = /error instanceof Error \? error\.message : String\(error\)/
  const mySpaceSrc = readSrc(MY_SPACE_PATH)
  const workbenchSrc = readSrc(WORKBENCH_PATH)
  assert('MySpacePage.tsx has zero raw error-string occurrences', !oldPattern.test(mySpaceSrc))
  assert('DraftPaperWorkbench.tsx has zero raw error-string occurrences', !oldPattern.test(workbenchSrc))
  // 2026-12-02：接口报错统一走 errorCopy 以后，这些页面不再把 e.message 直接给老师看。
  const rawMessagePattern = /\b(\w+) instanceof Error\s*\?\s*\1\.message/
  for (const file of [
    'app/src/App.tsx',
    'app/src/auth/LoginPage.tsx',
    'app/src/workbench/EntryModal.tsx',
    'app/src/paperAssembly/usePaperExports.ts',
    'app/src/features/question-detail/QuestionGroupDetailView.tsx',
    ...PAPER_BROWSE_PAGE_PARTS.map((part) => path.relative(root, fileURLToPath(part))),
    'app/src/concierge/ConciergeDesk.tsx',
    WORKBENCH_PATH,
  ]) {
    // 整卷页把拒绝原文挂在 data-error-reason 上（不显示），给控制台和校验脚本对照，那一行除外。
    const shown = readSrc(file).split('\n').filter((line) => !line.includes('setErrorReason('))
    assert(`${file} does not show raw error.message`, !shown.some((line) => rawMessagePattern.test(line)))
  }
}

console.log('== MySpacePage failure-state recovery + de-duplication ==')
{
  const src = readSrc(MY_SPACE_PATH)
  const errorBlockStart = src.indexOf("loadState === 'error' && (")
  assert('error-state block exists', errorBlockStart >= 0)
  const errorBlock = errorBlockStart >= 0 ? src.slice(errorBlockStart, errorBlockStart + 400) : ''
  // 整页报错归共用的 EmptyState（没连上 = 合着的贝壳，BRAND.md §7 第 133 条），键上写「重试」。
  assert('error-state block is the shared EmptyState offline scene', /<EmptyState[^>]*scene="offline"[^>]*role="alert"/.test(errorBlock))
  assert('its retry action wires to the existing load() function', /action=\{\{ label: '重试', onClick: \(\) => void load\(\) \}\}/.test(errorBlock))

  // De-dup: the header message paragraph must not render while in error
  // state (content-area error block is now the single render site).
  assert(
    'header message is gated off during error state (single render site)',
    // PDF 提示仅在 PDF 分区显示，出错态仍由内容区单独呈现。
    /\{!notebooksActive && message && loadState !== 'error' && <Notice kind=\{message\.kind\} className="my-space-message"/.test(src),
  )
}

console.log('== DraftPaperWorkbench: errors do not clear work in progress ==')
{
  const src = readSrc(WORKBENCH_PATH)
  // Every catch block that sets an *Error / *Message state must not also
  // call setDraftPaper(null) / setTitleDraft('') in the same block — i.e.
  // the only setDraftPaper calls with a null/empty-reset payload appear
  // outside error handling.
  const catchBlocks = src.match(/catch \(error\) \{[\s\S]*?\n {4}\}/g) || []
  assert('found catch(error) blocks to inspect', catchBlocks.length > 0)
  const clearsState = catchBlocks.filter((block) => /setDraftPaper\(null\)|setTitleDraft\(''\)/.test(block))
  assert('no catch(error) block clears draftPaper or titleDraft', clearsState.length === 0, `${clearsState.length} block(s) clear state`)
}

console.log('== BUB-332: vocabulary, dictionary and notebook pages never render error.message ==')
{
  // 防住：报错原文（not_authenticated、Failed to fetch、服务器英文或内部中文）直接进界面。
  // 2026-12-05 清零前词汇模块有 18 + 24 处 `x instanceof Error ? x.message : '…'`。
  const dirs = ['vocabulary-review', 'vocabulary-notebook', 'vocabulary-practice', 'vocabulary-dictation-workbench',
    'dictionary', 'listening-notebook']
  const files = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) files.push(full)
    }
  }
  for (const dir of dirs) walk(path.join(root, 'app/src/features', dir))
  const offenders = []
  for (const file of files) {
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      if (/instanceof Error \? \w+\.message\b/.test(line) || /set\w*\(\s*\w*[eE]rror\.message\s*\)/.test(line)
        || /\{\s*\w*[eE]rror\.message\s*\}/.test(line)) offenders.push(`${path.relative(root, file)}:${index + 1}`)
    })
  }
  assert(`no error.message rendered in ${files.length} vocabulary/dictionary/notebook files`, offenders.length === 0, offenders.join(', '))
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  process.exit(1)
}
