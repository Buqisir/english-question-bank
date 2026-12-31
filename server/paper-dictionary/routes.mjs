import { prepareBodyCanonicalTargets } from '../paper-canonical/routeCanonicalTargets.mjs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { readScopeExclusions } from './otterPublications.mjs'
import { recordServerPhase, withServerTiming } from '../serverTiming.mjs'
import { runNamed } from '../observability.mjs'
import { defineRoute, readJsonRouteBody } from '../router/index.mjs'
import { MAX_DICTIONARY_BODY_BYTES } from '../../shared/paper-dictionary/constants.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { createPaperDictionaryRuntime } from './runtime.mjs'
import { readPaperVocabularyInTurns } from './paperVocabulary.mjs'
import { createOtterInsightRoutes } from './otterInsightRoutes.mjs'
import { sharedInsightsClient } from './otterInsightsClient.mjs'
import { isPlaceRetry } from './sideLookup.mjs'
import { otterViewerFromRequest } from './otterViewer.mjs'
import { requestPublicationReader } from '../paper-canonical/visibility.mjs'

const REPO_ROOT = path.join(import.meta.dirname, '../..')

function sendPrivateJson(response, status, body) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, {
    'cache-control': 'private, no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  runNamed('dictionary:send', () => response.end(JSON.stringify(body)))
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

function userMessage(code) {
  switch (code) {
    case 'not_authenticated':
      return '请先登录后再查词'
    case 'DICTIONARY_UNAVAILABLE':
      return '词典暂不可用'
    case 'DICTIONARY_RATE_LIMITED':
      return '查词正忙，请稍后再试'
    case 'SELECTION_SOURCE_MISMATCH':
    case 'SELECTION_SOURCE_UNAVAILABLE':
      return '试卷来源已更新，请重新选择'
    case 'SENSE_UNAVAILABLE':
      return '本文义暂不可用'
    case 'SENSE_BUDGET_EXHAUSTED':
      return '本月本文义额度已用完，已缓存的结果仍可查看'
    case 'SENSE_RATE_LIMITED':
    case 'TRANSLATION_USER_RATE_LIMIT':
    case 'TRANSLATION_GLOBAL_RATE_LIMIT':
    case 'TRANSLATION_QUEUE_TIMEOUT':
    case 'TRANSLATION_INFLIGHT_LIMIT':
      return '本文义正忙，请稍后再试'
    case 'SENSE_TIMEOUT':
      return '本文义超时，请重试'
    case 'SENSE_BAD_REPLY':
    case 'SENSE_BAD_PAYLOAD':
    case 'SENSE_EMPTY':
    case 'SENSE_TRUNCATED':
    case 'SENSE_INCOMPLETE':
    case 'SENSE_MODEL_MISMATCH':
    case 'SENSE_USAGE_MISSING':
    case 'SENSE_UPSTREAM_ERROR':
    case 'SENSE_UPSTREAM_UNREACHABLE':
    case 'SENSE_PROVIDER_AUTH':
      return '本文义暂时没有得到'
    default:
      return '这个选择暂时不能查词'
  }
}

// 查词结果（BUB-639）：只记 /lookup（卷面点词）和 /search（听力原文点词、词典搜索框）；后续的 /entry、/breakdown、/sense 不记。
// 503 是词典还在载，前端会等一下自动再查一次（retryOnceWhenWarming），再查时带 x-eqb-retry：头一次的 503 不记，免得算成两次。
// 没登录的、请求本身不合格的（跨站、不是 JSON）也不记。
function noteLookup({ request, context }, { status = 200, ...entry }) {
  if (status === 401 || (status === 503 && !request?.headers?.['x-eqb-retry'])) return
  void context.improvementLog?.lookup(context, entry)
}

// 翻译/本文义路由同一套中断接线：客户端断开就取消上行调用。
function abortOnDisconnect(request, response) {
  const controller = new AbortController()
  const onAborted = () => controller.abort()
  const onClose = () => {
    if (!response.writableEnded) controller.abort()
  }
  request.once?.('aborted', onAborted)
  response.once?.('close', onClose)
  if (request.aborted || response.destroyed) controller.abort()
  return {
    signal: controller.signal,
    dispose() {
      request.off?.('aborted', onAborted)
      response.off?.('close', onClose)
    },
  }
}

export function createPaperDictionaryRoutes() {
  return [
    ...createOtterInsightRoutes(),
    defineRoute('GET', /^\/api\/paper-dictionary\/status$/, ({ response, context }) => {
      const runtime = context.paperDictionary
      sendPrivateJson(response, 200, runtime.status())
    }),
    defineRoute('GET', /^\/api\/paper-dictionary\/(?:entry|search)$/, async ({ request, response, url, context }) => {
      const search = url.pathname.endsWith('/search')
      const note = entry => { if (search) noteLookup({ request, context }, { from: 'other', word: url.searchParams.get('w'), ...entry }) }
      try {
        const input = {
          surface: url.searchParams.get('w'),
          entryId: url.searchParams.get('id'),
          context,
          userId: context.resolveDataUserId(context),
        }
        const result = search ? context.paperDictionary.search(input) : await context.paperDictionary.entry(input)
        sendPrivateJson(response, result ? 200 : 404, result || { error: '该词暂未加入' })
        note({ result: !result ? 'not-found' : result.alternatives?.length ? 'ambiguous' : 'found' })
      } catch (error) {
        sendPrivateJson(response, error.status || 500, { error: userMessage(error.code) })
        note({ result: 'error', code: error.code, status: error.status || 500 })
      }
    }),
    // 拆词卡（BUB-518）：獭獭词典没有词条的派生词，给拆解和通用词典释义。查词 404 后前端再问这里。
    defineRoute('GET', /^\/api\/paper-dictionary\/breakdown$/, async ({ response, url, context }) => {
      try {
        const result = await context.paperDictionary.breakdown({
          surface: url.searchParams.get('w'),
          // 点词所在段落（可选）：侧表原文义按它排序。
          sentence: url.searchParams.get('c') ?? '',
          context,
          userId: context.resolveDataUserId(context),
        })
        sendPrivateJson(response, result ? 200 : 404, result || { error: '该词暂未加入' })
      } catch (error) {
        sendPrivateJson(response, error.status || 500, { error: userMessage(error.code) })
      }
    }),
    // 本卷词汇表（獭獭第五期）：超纲词、低频课标词、熟词生义、短语、考点词。要登录；卷面权限沿用卷子本身。
    defineRoute('GET', /^\/api\/paper-dictionary\/papers\/([^/]+)\/vocabulary$/, input => withServerTiming(input.response, async () => {
      const { response, match, url, context } = input
      let paperId = ''
      try { paperId = decodeURIComponent(match[1]) } catch { /* 坏编码按编号不对处理 */ }
      if (context?.authMode === 'enforced' && !context?.session?.userId) {
        sendPrivateJson(response, 401, { error: '请先登录后再看本卷词汇', code: 'not_authenticated' })
        return
      }
      const version = url.searchParams.get('version')
      if (!/^paper-[a-z0-9-]{1,120}$/.test(paperId) || (version !== null && !/^v[1-9]\d*$/.test(version))) {
        sendPrivateJson(response, 400, { error: '试卷编号不对', code: 'PAPER_VOCABULARY_TARGET_INVALID' })
        return
      }
      const runtime = context.paperDictionary
      if (!runtime?.otter?.available) {
        sendPrivateJson(response, 503, { error: '词典暂不可用', code: 'DICTIONARY_UNAVAILABLE' })
        return
      }
      try {
        // 词汇报告不用开好的卷面：和 worker 开卷同时开始（BUB-707），所以卷子在这里备，不走 canonicalTargets。
        // 两样都回来以后才判这个人能不能读这份卷；报告先回来也不会先发。
        const asked = performance.now()
        let reportMs = 0
        const [report] = await Promise.all([
          vocabReportFor(context, paperId).then(value => { reportMs = performance.now() - asked; return value }),
          prepareBodyCanonicalTargets(context, [{ paperId, consumerId: 'screen', ...(version ? { version } : {}) }]),
        ])
        recordServerPhase('vocab_wait', performance.now() - asked)
        // 等的时候卷子可能撤下或换了可见范围：发布读取器会记住第一次读到的，换新的再查。
        requestPublicationReader({ refresh: true })
        const result = await readPaperVocabularyInTurns({ context, paperId, version, otter: runtime.otter, report },
          { refreshAccess: () => requestPublicationReader({ refresh: true }) })
        // 能读这份卷才记报告等了多久：这一栏也在响应头里，读不了的人不该看出有没有报告。
        recordServerPhase('vocab_report', reportMs)
        if (!result) {
          // 词典不收的卷（多是高二卷）和建索引用同一份名单，页面据此不说「稍后再来」。
          sendPrivateJson(response, 404, readScopeExclusions(REPO_ROOT).has(paperId)
            ? { error: '这份卷不在词汇整理范围', code: 'PAPER_VOCABULARY_OUT_OF_SCOPE' }
            : { error: '这份卷还没有进词典', code: 'PAPER_VOCABULARY_NOT_INDEXED' })
          return
        }
        sendPrivateJson(response, 200, result)
      } catch (error) {
        const notFound = error?.code === 'PUBLICATION_NOT_FOUND' || error?.status === 404
        sendPrivateJson(response, notFound ? 404 : error?.status === 503 ? 503 : 500, {
          error: notFound ? '没有找到这份卷' : '本卷词汇暂时打不开',
          code: error?.code || 'PAPER_VOCABULARY_FAILED',
        })
      }
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/frequency$/, async ({ response, url, context }) => {
      try {
        const read = name => url.searchParams.get(name) ?? undefined
        const result = await context.paperDictionary.frequency({
          query: { sort: read('sort'), level: read('level'), type: read('type'), q: read('q')?.slice(0, 64),
            offset: read('offset'), limit: read('limit') },
          context,
          userId: context.resolveDataUserId(context),
        })
        sendPrivateJson(response, 200, result)
      } catch (error) {
        sendPrivateJson(response, error.status || 500, { error: userMessage(error.code) })
      }
    }),
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/passages$/, async ({ response, url, match, context }) => {
      try {
        const result = await context.paperDictionary.passages({
          entryId: safeDecode(match[1]),
          source: url.searchParams.get('source'),
          type: url.searchParams.get('type'),
          senseId: url.searchParams.get('senseId'),
          context,
          userId: context.resolveDataUserId(context),
        })
        sendPrivateJson(response, result ? 200 : 404, result || { error: '该词暂未加入' })
      } catch (error) {
        sendPrivateJson(response, error.status || 500, { error: userMessage(error.code) })
      }
    }),
    // 词条页缺例句的义项补一句（BUB-479）：词条先出，前端再发这个请求。
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/sense-examples$/, async ({ response, url, match, context }) => {
      try {
        const senseIds = (url.searchParams.get('senses') ?? '').split(',').filter(Boolean).slice(0, 16)
          .filter(id => id.length <= 128)
        const result = await context.paperDictionary.senseExamples({
          entryId: safeDecode(match[1]),
          senseIds,
          context,
          userId: context.resolveDataUserId(context),
        })
        sendPrivateJson(response, result ? 200 : 404, result || { error: '该词暂未加入' })
      } catch (error) {
        sendPrivateJson(response, error.status || 500, { error: userMessage(error.code) })
      }
    }),
    defineRoute('POST', /^\/api\/paper-dictionary\/lookup$/, async ({ request, response, context }) => {
      const runtime = context.paperDictionary
      const requestId = randomUUID()
      let asked = null
      const note = entry => {
        if (asked) noteLookup({ request, context }, { from: 'paper', paperId: asked.paperId,
          word: Array.isArray(asked.segments) ? asked.segments.map(segment => segment?.selectedText).filter(text => typeof text === 'string').join(' ') : '', ...entry })
      }
      try {
        assertSameOrigin(request, { publicOrigin: runtime.config.publicOrigin })
        assertJsonContentType(request)
        let body
        try {
          body = await readJsonRouteBody(request, { maxBytes: MAX_DICTIONARY_BODY_BYTES })
        } catch (error) {
          const tooLarge = error?.message === 'Request body too large'
          sendPrivateJson(response, tooLarge ? 413 : 400, {
            error: tooLarge ? 'Request body too large' : 'Invalid JSON body',
            code: tooLarge ? 'DICTIONARY_LIMIT' : 'DICTIONARY_REQUEST_INVALID',
            requestId,
          })
          return
        }
        asked = body
        const userId = context.resolveDataUserId(context)
        const result = await runtime.lookup({ body, context, requestId, userId, placeRetry: isPlaceRetry(request) })
        sendPrivateJson(response, 200, result)
        // 没查完的头一次不记：前端马上再查一次，记那次。
        if (!result.placePending || isPlaceRetry(request)) note({ result: result.status })
      } catch (error) {
        if (error?.code === 'TRANSLATION_CSRF' || error?.code === 'TRANSLATION_CONTENT_TYPE') {
          const contentType = error.code === 'TRANSLATION_CONTENT_TYPE'
          sendPrivateJson(response, error.status || 403, {
            error: contentType
              ? 'Content-Type must be application/json'
              : 'Cross-origin dictionary requests are not allowed',
            code: contentType ? 'DICTIONARY_CONTENT_TYPE' : 'DICTIONARY_CSRF',
            requestId,
          })
          return
        }
        const status = Number.isInteger(error.status) ? error.status : 500
        sendPrivateJson(response, status, {
          error: userMessage(error.code),
          code: error.code || 'DICTIONARY_FAILED',
          requestId,
        })
        note({ result: 'error', code: error.code || 'DICTIONARY_FAILED', status })
      }
    }),
    defineRoute('POST', /^\/api\/paper-dictionary\/sense$/, async ({ request, response, context }) => {
      const runtime = context.paperDictionary
      const requestId = randomUUID()
      const link = abortOnDisconnect(request, response)
      try {
        assertSameOrigin(request, { publicOrigin: runtime.config.publicOrigin })
        assertJsonContentType(request)
        let body
        try {
          body = await readJsonRouteBody(request, { maxBytes: MAX_DICTIONARY_BODY_BYTES })
        } catch (error) {
          const tooLarge = error?.message === 'Request body too large'
          sendPrivateJson(response, tooLarge ? 413 : 400, {
            error: tooLarge ? 'Request body too large' : 'Invalid JSON body',
            code: tooLarge ? 'DICTIONARY_LIMIT' : 'DICTIONARY_REQUEST_INVALID',
            requestId,
          })
          return
        }
        const userId = context.resolveDataUserId(context)
        const result = await runtime.sense({
          body, context, requestId, userId, signal: link.signal,
        })
        sendPrivateJson(response, 200, result)
      } catch (error) {
        if (error?.code === 'TRANSLATION_CSRF' || error?.code === 'TRANSLATION_CONTENT_TYPE') {
          const contentType = error.code === 'TRANSLATION_CONTENT_TYPE'
          sendPrivateJson(response, error.status || 403, {
            error: contentType
              ? 'Content-Type must be application/json'
              : 'Cross-origin dictionary requests are not allowed',
            code: contentType ? 'DICTIONARY_CONTENT_TYPE' : 'DICTIONARY_CSRF',
            requestId,
          })
          return
        }
        const status = Number.isInteger(error.status) ? error.status : 500
        sendPrivateJson(response, status, {
          error: userMessage(error.code),
          code: error.code || 'DICTIONARY_FAILED',
          requestId,
        })
      } finally {
        link.dispose()
      }
    }),
  ]
}

export { createPaperDictionaryRuntime }

// 超纲词跟着词汇报告走（BUB-634）。报告在 worker 里算，算过的有缓存；取不到（索引没启用、worker 停用或超时）就照旧口径。
// 看不看得到这份卷由后面的 readPaperVocabularyInTurns 判。
async function vocabReportFor(context, paperId) {
  const client = context.otterIndex?.ready ? sharedInsightsClient(context) : null
  if (!client || client.halted?.()) return null
  try {
    const viewer = otterViewerFromRequest(context)
    return await client.call(context.otterIndex, 'vocabReport', { paperId, version: null, viewer, textbookDir: context.unitPackStore?.directoryOf?.('pep-2019') ?? null }, { timeoutMs: 5000 })
  } catch (error) {
    console.warn(`[paper-vocabulary] no vocab report for ${paperId}: ${error.message}`)
    return null
  }
}
