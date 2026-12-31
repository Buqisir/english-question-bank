import { randomUUID } from 'node:crypto'
import { defineRoute, readJsonRouteBody } from '../router/index.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { assertStudyOwner } from '../auth/requestOwner.mjs'
import { resolveDataUserId } from '../auth/auth.mjs'
import { viewerFromContext } from '../vocabulary-notebook/runtime.mjs'

// 单词复习接口。全部要登录（路由表外层的登录门），只读写当前账号自己的卡。
const BODY_LIMIT = 64 * 1024

function send(response, status, body) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, {
    'cache-control': 'private, no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(body))
}

function sendError(response, error, fallback, requestId) {
  const status = Number(error?.status) || 500
  if (status < 500 && typeof error?.message === 'string' && error.message) {
    send(response, status, { error: error.message, code: error.code || 'WORD_REVIEW_FAILED', requestId })
    return
  }
  console.error('[word-review]', error)
  send(response, 500, { error: fallback, code: 'WORD_REVIEW_FAILED', requestId })
}

function publicOrigin(context) {
  return context.paperTranslation?.config?.publicOrigin || ''
}

function query(url) {
  return {
    learner: url.searchParams.get('learner'),
    timeZone: url.searchParams.get('tz'),
    sources: url.searchParams.get('sources') === 'listening' ? 'listening' : 'word',
  }
}

async function write(request, response, context, run) {
  const requestId = randomUUID()
  try {
    assertSameOrigin(request, { publicOrigin: publicOrigin(context) })
    assertStudyOwner(request, context)
    assertJsonContentType(request)
    const body = await readJsonRouteBody(request, { maxBytes: BODY_LIMIT })
    send(response, 200, run(context.wordReview, resolveDataUserId(context), body))
  } catch (error) {
    if (error?.message === 'Request body too large') {
      send(response, 413, { error: '请求太大', code: 'WORD_REVIEW_LIMIT', requestId })
      return
    }
    if (error?.message === 'Invalid JSON body') {
      send(response, 400, { error: '请求格式不对', code: 'WORD_REVIEW_REQUEST_INVALID', requestId })
      return
    }
    sendError(response, error, '复习记录暂时没有存上', requestId)
  }
}

export function createWordReviewRoutes() {
  return [
    defineRoute('GET', /^\/api\/word-review\/queue$/, ({ response, context, url }) => {
      try {
        send(response, 200, context.wordReview.queue(resolveDataUserId(context), { ...query(url), viewer: viewerFromContext(context) }))
      } catch (error) {
        sendError(response, error, '今天的复习暂时取不到')
      }
    }),
    defineRoute('GET', /^\/api\/word-review\/summary$/, ({ response, context, url }) => {
      try {
        send(response, 200, context.wordReview.summary(resolveDataUserId(context), { ...query(url), viewer: viewerFromContext(context) }))
      } catch (error) {
        sendError(response, error, '复习情况暂时取不到')
      }
    }),
    defineRoute('GET', /^\/api\/word-review\/session$/, ({ response, context, url }) => {
      try {
        const { learner, timeZone } = query(url)
        send(response, 200, context.wordReview.session(resolveDataUserId(context), {
          learner, timeZone, more: url.searchParams.get('more') === '1', viewer: viewerFromContext(context),
        }))
      } catch (error) {
        sendError(response, error, '今天的单词暂时取不到')
      }
    }),
    defineRoute('POST', /^\/api\/word-review\/undo$/, async ({ request, response, context }) => {
      await write(request, response, context, (runtime, userId, body) => runtime.undo(userId, body))
    }),
    defineRoute('POST', /^\/api\/word-review\/answers$/, async ({ request, response, context }) => {
      await write(request, response, context, (runtime, userId, body) => runtime.answer(userId, body))
    }),
    defineRoute('PUT', /^\/api\/word-review\/prefs$/, async ({ request, response, context }) => {
      await write(request, response, context, (runtime, userId, body) => runtime.savePrefs(userId, body))
    }),
  ]
}
