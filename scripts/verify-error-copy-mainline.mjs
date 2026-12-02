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
 *   3. MySpacePage failure state: renders a "重新加载" retry button wired to
 *      the existing load() function, and the error message renders in one
 *      place only (not duplicated header + content area).
 *   4. DraftPaperWorkbench regression guard: save/export error catch blocks
 *      do not clear draftPaper / titleDraft (no lost work on failure).
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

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
    console.error(`  ✗ ${name}${detail ? `: ${detail}` : ''}`)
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
  const { errorCopy, errorText, describeError, isChineseReason } = await import(path.join(root, ERROR_COPY_PATH))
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
  assert('client-side Chinese Error is kept', errorText(new Error('没找到这份卷面（p1），可能已被移除。')) === '没找到这份卷面（p1），可能已被移除')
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
  // 真实的中文原因里夹着编号（题族、卷号、题组号）也照登，不能被当成英文藏掉。
  for (const real of [
    'Canonical 题族（application-writing）暂不支持卷面预览。',
    '没找到这份卷面（paper-does-not-exist），可能已被移除。回到找题页重新打开吧。',
    '无法定位题组 group-2026-i-reading-a 的 PDF 分页锚点',
    '定页版需要按原顺序排列的同源完整试卷；部分题组或混编练习请使用普通 PDF 导出',
  ]) {
    assert(`real Chinese reason with an embedded id is kept: ${real}`, isChineseReason(real) && errorText(new Error(real)) === real.replace(/。$/, ''))
  }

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
    'app/src/features/paper-browse/PaperBrowsePage.tsx',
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
  assert('error-state block renders a retry button', /重新加载/.test(errorBlock))
  assert('retry button wires to the existing load() function', /onClick=\{\(\) => void load\(\)\}/.test(errorBlock))
  assert('retry button reuses the existing empty-cta style class', /my-space-empty-cta/.test(errorBlock))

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

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  process.exit(1)
}
