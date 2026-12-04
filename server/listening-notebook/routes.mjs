import { defineRoute } from '../router/index.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { createListeningNotebookProjection } from './projection.mjs'
import { createNotebookShare, createPublicListeningNotebookRoutes } from './sharing.mjs'
import { listeningNotebookStore, notebookError } from './store.mjs'

const root = '/api/listening-notebooks'
const notebookPath = `${root}/([^/]+)`
const itemPath = `${notebookPath}/items/([^/]+)`

function invalid(message) {
  return notebookError(400, 'LISTENING_NOTEBOOK_REQUEST_INVALID', message)
}

function notebookName(input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : ''
  if (!name || [...name].length > 100) throw invalid('题本名称须为 1 到 100 个字符。')
  return name
}

function selections(input) {
  if (!Array.isArray(input?.items) || input.items.length === 0) throw invalid('请至少选择一道听力题。')
  return input.items.map(item => {
    const { paperId, groupId, questionId, sourceAssetVersion, publicationDigest } = item || {}
    if (typeof paperId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(paperId)
      || typeof groupId !== 'string' || !groupId || typeof questionId !== 'string' || !questionId
      || !Number.isSafeInteger(sourceAssetVersion) || sourceAssetVersion < 1
      || typeof publicationDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(publicationDigest)) {
      throw invalid('选题缺少精确的试卷版本或题目标识。')
    }
    return { paperId, groupId, questionId, sourceAssetVersion, publicationDigest }
  })
}

function notebookRoute(method, path, handle, { json = false, status = 200 } = {}) {
  return defineRoute(method, new RegExp(`^${path}$`), async ({ request, response, context, match }) => {
    response.setHeader('cache-control', 'private, no-store')
    if (context.session?.accountKind !== 'human' || !['owner', 'member'].includes(context.session.role)) {
      context.sendJson(response, 401, { error: 'not_authenticated' })
      return
    }
    try {
      if (method !== 'GET') assertSameOrigin(request, { publicOrigin: context.paperTranslation?.config?.publicOrigin })
      let input
      if (json) {
        assertJsonContentType(request)
        try { input = await context.readJsonBody(request, { maxBytes: 100_000 }) }
        catch (error) {
          if (error.message !== 'Invalid JSON body') throw error
          throw invalid('请求正文不是有效的 JSON。')
        }
      }
      const result = await handle({ context, response, input, notebookId: match[1], itemId: match[2] })
      context.sendJson(response, status, result)
    } catch (error) {
      if (response.destroyed) return
      if (error.code === 'TRANSLATION_CSRF') {
        context.sendJson(response, 403, { error: '请求须来自题库页面。', code: 'same_origin_required' })
        return
      }
      if (!error.status) throw error
      context.sendJson(response, error.status, { error: error.message, code: error.code })
    }
  })
}

function route(method, path, handle, { verifyExpectedUser = false, ...options } = {}) {
  return notebookRoute(method, path, ({ context, ...params }) => {
    const userId = context.resolveDataUserId(context)
    const expectedUserId = params.input?.expectedUserId
    if (verifyExpectedUser && expectedUserId !== undefined && expectedUserId !== userId) {
      throw notebookError(409, 'LISTENING_NOTEBOOK_ACTOR_CHANGED', '当前登录账号已变化。')
    }
    const db = context.openUserDatabase({ readOnly: method === 'GET' })
    try {
      const store = listeningNotebookStore(db, userId)
      return handle({ store, context, userId, ...params })
    } finally { db.close() }
  }, options)
}

export function createListeningNotebookRoutes() {
  return [
    route('GET', root, ({ store, userId }) => ({ userId, notebooks: store.list() })),
    route('POST', root, ({ store, input }) => ({ notebook: store.create(notebookName(input)) }), {
      json: true, status: 201, verifyExpectedUser: true,
    }),
    route('GET', notebookPath, ({ store, context, notebookId }) => {
      const { notebook, rows } = store.detail(notebookId)
      const projection = createListeningNotebookProjection(context)
      return { notebook, items: rows.map(row => projection.present(row)) }
    }),
    route('PATCH', notebookPath, ({ store, input, notebookId }) => {
      store.notebook(notebookId)
      return { notebook: store.rename(notebookId, notebookName(input)) }
    }, { json: true }),
    route('DELETE', notebookPath, ({ store, notebookId }) => {
      store.delete(notebookId)
      return { deleted: true }
    }),
    notebookRoute('POST', `${notebookPath}/share`, createNotebookShare),
    route('DELETE', `${notebookPath}/share`, ({ store, notebookId }) => {
      store.revokeShare(notebookId)
      return { shareId: null }
    }),
    route('POST', `${notebookPath}/items`, ({ store, context, input, notebookId }) => {
      store.notebook(notebookId)
      const projection = createListeningNotebookProjection(context)
      const selected = selections(input).map(projection.selection)
      const { rows, addedCount } = store.add(notebookId, selected)
      const items = rows.map(({ row, selection }) => projection.present(row, selection))
      return { items, addedCount }
    }, { json: true }),
    route('DELETE', itemPath, ({ store, notebookId, itemId }) => {
      store.remove(notebookId, itemId)
      return { removed: true }
    }),
    route('POST', `${itemPath}/restore`, ({ store, context, notebookId, itemId }) => {
      const row = store.restore(notebookId, itemId)
      return { item: createListeningNotebookProjection(context).present(row) }
    }),
    route('POST', `${itemPath}/move`, ({ store, input, notebookId, itemId }) => {
      store.notebook(notebookId)
      if (!['up', 'down'].includes(input?.direction)) throw invalid('请选择上移或下移。')
      return { positions: store.move(notebookId, itemId, input.direction) }
    }, { json: true }),
    ...createPublicListeningNotebookRoutes(),
  ]
}
