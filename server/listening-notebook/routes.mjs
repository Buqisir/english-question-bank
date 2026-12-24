import { grantStudyDay } from '../my-space/keepsakes.mjs'
import { defineRoute } from '../router/index.mjs'
import { createRequestId } from '../user-data/createRequests.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { ensureFreshState, notebookProgress } from '../listening-rec/state.mjs'
import { createListeningNotebookProjection } from './projection.mjs'
import { createNotebookShare, createPublicListeningNotebookRoutes } from './sharing.mjs'
import { listeningNotebookStore, notebookError } from './store.mjs'
import { listeningNotebookRowTargets } from './projection.mjs'
import { prepareBodyCanonicalTargets } from '../paper-canonical/routeCanonicalTargets.mjs'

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

const ID = /^[0-9a-f-]{36}$/
const MAX_ITEMS = 2000

function itemIds(value) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_ITEMS || value.some(id => typeof id !== 'string' || !ID.test(id))
    || new Set(value).size !== value.length) throw invalid('题目编号不对。')
  return value
}

function transferTarget(to) {
  if (typeof to?.notebookId === 'string' && ID.test(to.notebookId) && to.name === undefined) return { notebookId: to.notebookId }
  if (to?.notebookId === undefined) return { name: notebookName(to) }
  throw invalid('请选择要换到的题本。')
}

function transferReceipt(input) {
  const { notebookId, created, moved } = input || {}
  if (typeof notebookId !== 'string' || !ID.test(notebookId) || typeof created !== 'boolean' || !Array.isArray(moved)
    || moved.some(item => !(item?.newItemId === null || (typeof item?.newItemId === 'string' && ID.test(item.newItemId))))) throw invalid('撤销的内容不对。')
  itemIds(moved.map(item => item.itemId))
  return { notebookId, created, moved: moved.map(({ itemId, newItemId }) => ({ itemId, newItemId })) }
}

/** 每本带上练到哪（一段一格）。进度读不出来时题本照样列出来，只是没有进度格。 */
function listWithProgress({ store, db, context }) {
  const notebooks = store.list()
  if (!notebooks.length) return { notebooks }
  try {
    const userId = context.resolveDataUserId(context)
    const snapshot = context.listeningRecLabelStore?.getSnapshot() ?? null
    ensureFreshState(db, userId, snapshot, () => context.openUserDatabase({ readOnly: false }))
    const progress = notebookProgress(db, userId, snapshot)
    return { notebooks: notebooks.map(notebook => ({ ...notebook, progress: progress.get(notebook.id) ?? { units: 0, practised: 0, wrong: 0, marks: [] } })) }
  } catch (error) {
    console.warn(`[listening-notebook] progress skipped: ${error?.message ?? error}`)
    return { notebooks }
  }
}

function notebookRoute(method, path, handle, { json = false, status = 200, canonicalTargets = null, inputTargets = null } = {}) {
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
      // BUB-554: papers named only by the body are validated in the worker first.
      if (inputTargets) await prepareBodyCanonicalTargets(context, safeTargets(() => inputTargets(input)))
      const result = await handle({ context, request, response, input, notebookId: match[1], itemId: match[2] })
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
  }, { canonicalTargets })
}

function safeTargets(list) {
  try {
    return list() ?? []
  } catch {
    return []
  }
}

// BUB-554: presenting a notebook opens each item's paper, current and the stored
// version (projection.mjs); a cold one validated on the main thread. Routes on one
// notebook declare those papers (canonicalTargets) so the worker validates them first.
function notebookPaperTargets({ context, match }) {
  if (context.session?.accountKind !== 'human' || !['owner', 'member'].includes(context.session?.role)) return []
  const db = context.openUserDatabase({ readOnly: true })
  try {
    return listeningNotebookRowTargets(listeningNotebookStore(db, context.resolveDataUserId(context)).detail(match[1]).rows)
  } finally {
    db.close()
  }
}

// The restored item is not among the notebook's active rows: read it by id.
function restoredItemTargets({ context, match }) {
  if (context.session?.accountKind !== 'human' || !['owner', 'member'].includes(context.session?.role)) return []
  const db = context.openUserDatabase({ readOnly: true })
  try {
    const row = listeningNotebookStore(db, context.resolveDataUserId(context)).item(match[1], match[2])
    return row ? listeningNotebookRowTargets([row]) : []
  } finally {
    db.close()
  }
}

function selectionTargets(input) {
  return (Array.isArray(input?.items) ? input.items : [])
    .filter(item => typeof item?.paperId === 'string')
    .map(item => ({ paperId: item.paperId, consumerId: 'screen' }))
}

function route(method, path, handle, options) {
  return notebookRoute(method, path, ({ context, ...params }) => {
    const db = context.openUserDatabase({ readOnly: method === 'GET' })
    try {
      const store = listeningNotebookStore(db, context.resolveDataUserId(context))
      return handle({ store, db, context, ...params })
    } finally { db.close() }
  }, options)
}

export function createListeningNotebookRoutes() {
  return [
    route('GET', root, listWithProgress),
    route('POST', root, ({ store, request, input }) => ({
      notebook: store.create(notebookName(input), { requestId: createRequestId(request) }),
    }), { json: true, status: 201 }),
    route('GET', notebookPath, ({ store, context, notebookId }) => {
      const { notebook, rows } = store.detail(notebookId)
      const projection = createListeningNotebookProjection(context)
      return { notebook, items: rows.map(row => projection.present(row)) }
    }, { canonicalTargets: notebookPaperTargets }),
    route('PATCH', notebookPath, ({ store, input, notebookId }) => {
      store.notebook(notebookId)
      return { notebook: store.rename(notebookId, notebookName(input)) }
    }, { json: true }),
    route('DELETE', notebookPath, ({ store, notebookId }) => {
      store.delete(notebookId)
      return { deleted: true }
    }),
    notebookRoute('POST', `${notebookPath}/share`, createNotebookShare, { canonicalTargets: notebookPaperTargets }),
    route('DELETE', `${notebookPath}/share`, ({ store, notebookId }) => {
      store.revokeShare(notebookId)
      return { shareId: null }
    }),
    route('POST', `${notebookPath}/items`, ({ store, context, request, input, notebookId }) => {
      store.notebook(notebookId)
      const projection = createListeningNotebookProjection(context)
      const selected = selections(input).map(projection.selection)
      const { rows, addedCount } = store.add(notebookId, selected)
      // 小海湾花田：今天往题本里收了题。
      if (addedCount) grantStudyDay(context, request, context.resolveDataUserId(context), 'notebook')
      const items = rows.map(({ row, selection }) => projection.present(row, selection))
      return { items, addedCount }
    }, { json: true, canonicalTargets: notebookPaperTargets, inputTargets: selectionTargets }),
    route('DELETE', itemPath, ({ store, notebookId, itemId }) => {
      store.remove(notebookId, itemId)
      return { removed: true }
    }),
    route('POST', `${itemPath}/restore`, ({ store, context, notebookId, itemId }) => {
      const row = store.restore(notebookId, itemId)
      return { item: createListeningNotebookProjection(context).present(row) }
    }, { canonicalTargets: restoredItemTargets }),
    route('POST', `${itemPath}/move`, ({ store, input, notebookId, itemId }) => {
      store.notebook(notebookId)
      if (!['up', 'down'].includes(input?.direction)) throw invalid('请选择上移或下移。')
      return { positions: store.move(notebookId, itemId, input.direction) }
    }, { json: true }),
    route('PUT', `${notebookPath}/order`, ({ store, input, notebookId }) => ({ positions: store.reorder(notebookId, itemIds(input?.itemIds)) }), { json: true }),
    route('POST', `${notebookPath}/transfer`, ({ store, input, notebookId }) =>
      store.transfer(notebookId, itemIds(input?.itemIds), transferTarget(input?.to)), { json: true }),
    route('POST', `${notebookPath}/transfer/undo`, ({ store, input, notebookId }) =>
      store.undoTransfer(notebookId, transferReceipt(input)), { json: true }),
    ...createPublicListeningNotebookRoutes(),
  ]
}
