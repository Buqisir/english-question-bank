import { randomUUID } from 'node:crypto'
import { defineRoute, readJsonRouteBody } from '../router/index.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { resolveDataUserId } from '../auth/auth.mjs'
import { NOTEBOOK_BATCH_BODY_LIMIT, NOTEBOOK_BODY_LIMIT } from '../../shared/vocabulary-notebook/constants.mjs'
import { grantReadingFinds, grantStudyDay } from '../my-space/keepsakes.mjs'
import { viewerFromContext } from './runtime.mjs'

function send(response, status, body) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, {
    'cache-control': 'private, no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(body))
}

// BUB-332：只有有意抛出的 4xx（带 status）把原话回给页面；没标 status 的和 5xx 是内部报错，
// 原话只进服务器日志，页面拿到一句通用的话和错误码（前端再按 errorCopy 换成中文）。
function publicErrorBody(error, fallback, fallbackCode, extra = {}) {
  const status = Number(error?.status) || 500
  if (status < 500 && typeof error?.message === 'string' && error.message) {
    return { status, body: { error: error.message, code: error.code || fallbackCode, ...extra } }
  }
  console.error('[vocabulary-notebook]', error)
  return { status: status >= 500 ? status : 500, body: { error: fallback, code: error?.code || 'NOTEBOOK_FAILED', ...extra } }
}

function sendError(response, error, fallback, fallbackCode = 'NOTEBOOK_FAILED', extra) {
  const { status, body } = publicErrorBody(error, fallback, fallbackCode, extra)
  send(response, status, body)
}

function userIdFrom(context) {
  return resolveDataUserId(context)
}

/** 收词成功以后记一天（小海湾花田）；没收成就照原样抛出。 */
export async function keepWord(request, context, userId, save) {
  let place = null
  const result = await save({ viewer: viewerFromContext(context), onSaved: saved => { place = saved } })
  // 批量收词一个都没收进去时也是正常返回（逐条报错），那不算收过词。
  if (!place) return result
  grantStudyDay(context, request, userId, 'word')
  grantReadingFinds(context, request, userId, place)
  return result
}

export function createVocabularyNotebookRoutes() {
  return [
    defineRoute('GET', /^\/api\/vocabulary-notebook\/status$/, ({ response, context }) => {
      send(response, 200, context.vocabularyNotebook.capability())
    }),
    defineRoute('GET', /^\/api\/vocabulary-notebook\/papers$/, async ({ response, context }) => {
      await get(response, () => context.vocabularyNotebook.listPapers(userIdFrom(context)))
    }),
    defineRoute('GET', /^\/api\/vocabulary-notebook\/papers\/([^/]+)$/, async ({ response, context, match }) => {
      await get(response, () => context.vocabularyNotebook.listPaper(userIdFrom(context), decodeURIComponent(match[1]), { viewer: viewerFromContext(context) }))
    }),
    defineRoute('GET', /^\/api\/vocabulary-notebook\/papers\/([^/]+)\/marks$/, async ({ response, context, match }) => {
      await get(response, () => context.vocabularyNotebook.marks(userIdFrom(context), decodeURIComponent(match[1]), { viewer: viewerFromContext(context) }))
    }),
    defineRoute('GET', /^\/api\/vocabulary-notebook\/words$/, async ({ response, context, url }) => {
      await get(response, () => context.vocabularyNotebook.listWords(userIdFrom(context), Object.fromEntries(url.searchParams), { viewer: viewerFromContext(context) }))
    }),
    defineRoute('GET', /^\/api\/vocabulary-notebook\/words\/([^/]+)$/, async ({ response, context, match }) => {
      await get(response, () => context.vocabularyNotebook.getWordDetail(userIdFrom(context), decodeURIComponent(match[1]), { viewer: viewerFromContext(context) }))
    }),
    defineRoute('POST', /^\/api\/vocabulary-notebook\/selection-state$/, async ({ request, response, context }) => {
      await post(request, response, context, (runtime, userId, body) => runtime.selectionState(userId, body, { viewer: viewerFromContext(context) }))
    }),
    defineRoute('POST', /^\/api\/vocabulary-notebook\/contexts$/, async ({ request, response, context }) => {
      await post(request, response, context, (runtime, userId, body) => keepWord(request, context, userId, options => runtime.add(userId, body, options)))
    }),
    defineRoute('POST', /^\/api\/vocabulary-notebook\/contexts\/batch$/, async ({ request, response, context }) => {
      await post(request, response, context, (runtime, userId, body) => keepWord(request, context, userId, options => runtime.addBatch(userId, body, options)), NOTEBOOK_BATCH_BODY_LIMIT)
    }),
    defineRoute('POST', /^\/api\/vocabulary-notebook\/contexts\/([^/]+)\/enrich$/, async ({ request, response, context, match }) => {
      const runtime = context.vocabularyNotebook
      const requestId = randomUUID()
      const controller = new AbortController()
      response.once?.('close', () => {
        if (!response.writableEnded) controller.abort()
      })
      try {
        assertSameOrigin(request, { publicOrigin: runtimePublicOrigin(context) })
        const result = await runtime.enrich(userIdFrom(context), decodeURIComponent(match[1]), {
          context,
          signal: controller.signal,
          requestId,
        })
        send(response, 200, result)
      } catch (error) {
        sendError(response, error, '译文暂时没有补上', 'NOTEBOOK_FAILED', { requestId })
      }
    }),
    defineRoute('DELETE', /^\/api\/vocabulary-notebook\/contexts\/([^/]+)$/, ({ request, response, context, match }) => {
      try {
        assertSameOrigin(request, { publicOrigin: runtimePublicOrigin(context), allowMissingOrigin: true })
        send(response, 200, context.vocabularyNotebook.deleteContext(userIdFrom(context), decodeURIComponent(match[1])))
      } catch (error) {
        sendError(response, error, '生词本暂时没有改成')
      }
    }),
    defineRoute('DELETE', /^\/api\/vocabulary-notebook\/entries\/([^/]+)$/, ({ request, response, context, match, url }) => {
      try {
        assertSameOrigin(request, { publicOrigin: runtimePublicOrigin(context), allowMissingOrigin: true })
        const paperId = url?.searchParams?.get('paperId') || null
        send(response, 200, context.vocabularyNotebook.deleteEntry(userIdFrom(context), decodeURIComponent(match[1]), { paperId }))
      } catch (error) {
        sendError(response, error, '生词本暂时没有改成')
      }
    }),
  ]
}

function runtimePublicOrigin(context) {
  return context.paperTranslation?.config?.publicOrigin || ''
}

async function get(response, run) {
  try {
    send(response, 200, await run())
  } catch (error) {
    sendError(response, error, '生词本暂时打不开')
  }
}

async function post(request, response, context, run, maxBytes = NOTEBOOK_BODY_LIMIT) {
  const requestId = randomUUID()
  try {
    assertSameOrigin(request, { publicOrigin: runtimePublicOrigin(context) })
    assertJsonContentType(request)
    const body = await readJsonRouteBody(request, { maxBytes })
    send(response, 200, await run(context.vocabularyNotebook, userIdFrom(context), body))
  } catch (error) {
    const tooLarge = error?.message === 'Request body too large'
    if (tooLarge) {
      send(response, 413, { error: '请求太大', code: 'NOTEBOOK_LIMIT', requestId })
      return
    }
    // 没标 status 的原来一律按 400 回、原话照登；现在只有请求正文不是 JSON 和有意抛出的 4xx 照 400 系回，
    // 其余当内部报错（BUB-332）。
    if (error?.message === 'Invalid JSON body') {
      send(response, 400, { error: '请求格式不对', code: 'NOTEBOOK_REQUEST_INVALID', requestId })
      return
    }
    // 共享选区层（shared/paper-selection）抛的 SELECTION_* 不带 status，是请求本身对不上卷面，再试也一样：按 400 回。
    if (typeof error?.code === 'string' && error.code.startsWith('SELECTION_')) {
      send(response, 400, { error: '选中的文字和卷面对不上，请重新选择', code: error.code, requestId })
      return
    }
    sendError(response, error, '加入生词本失败', 'NOTEBOOK_REQUEST_INVALID', { requestId })
  }
}
