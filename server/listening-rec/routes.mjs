// 听力「再练同类」接口（Spec v2 第一刀）：
//   POST /api/listening-attempts             核对答案后记作答
//   GET  /api/listening-recommendations      按一道错题推 3 段同类材料（mode=new 只推没做过的，mode=seen 只在做过的里挑）
//   PUT  /api/listening-rec-labels/:paperId  上传一卷离线标好的设问类型和陷阱（只限 Owner）
import { defineRoute } from '../router/index.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { createListeningNotebookProjection } from '../listening-notebook/projection.mjs'
import { STEM_TYPES, TRAP_TYPES } from '../../shared/listening-rec/taxonomy.mjs'
import { attemptedMaterials, recordAttempts } from './attempts.mjs'
import { rankMaterials, seedOf } from './rank.mjs'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const QUESTION_ID_PATTERN = /^question:listening:\d{1,3}$/
const MAX_ATTEMPTS = 20
const LABEL_UPLOAD_MAX_BYTES = 200_000
const RECOMMENDATIONS = 3

function requestError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

const invalid = message => requestError(400, 'LISTENING_REC_REQUEST_INVALID', message)

function attemptItems(input) {
  if (!Array.isArray(input?.items) || input.items.length === 0 || input.items.length > MAX_ATTEMPTS) {
    throw invalid(`一次记 1 到 ${MAX_ATTEMPTS} 道题。`)
  }
  return input.items.map(item => {
    const { paperId, groupId, questionId, sourceAssetVersion, publicationDigest, choice } = item || {}
    if (typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)
      || typeof groupId !== 'string' || !groupId || typeof questionId !== 'string' || !QUESTION_ID_PATTERN.test(questionId)
      || !Number.isSafeInteger(sourceAssetVersion) || sourceAssetVersion < 1
      || typeof publicationDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(publicationDigest)
      || !(choice === null || (typeof choice === 'string' && /^[A-D]$/.test(choice)))) {
      throw invalid('作答缺少精确的试卷版本、题目或选项。')
    }
    return { paperId, groupId, questionId, sourceAssetVersion, publicationDigest, choice }
  })
}

function signedIn(context) {
  return context.session?.accountKind === 'human' && ['owner', 'member'].includes(context.session.role)
}

function userRoute(method, pattern, handle, { json = false } = {}) {
  return defineRoute(method, pattern, async ({ request, response, context, url }) => {
    response.setHeader('cache-control', 'private, no-store')
    if (!signedIn(context)) {
      context.sendJson(response, 401, { error: 'not_authenticated' })
      return
    }
    try {
      if (method !== 'GET') assertSameOrigin(request, { publicOrigin: context.paperTranslation?.config?.publicOrigin })
      let input
      if (json) {
        assertJsonContentType(request)
        try { input = await context.readJsonBody(request, { maxBytes: 50_000 }) }
        catch (error) {
          if (error.message !== 'Invalid JSON body') throw error
          throw invalid('请求正文不是有效的 JSON。')
        }
      }
      context.sendJson(response, 200, await handle({ context, input, url }))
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

function withUserDb(context, readOnly, action) {
  const db = context.openUserDatabase({ readOnly })
  try { return action(db, context.resolveDataUserId(context)) } finally { db.close() }
}

function saveAttempts({ context, input }) {
  const items = attemptItems(input)
  const projection = createListeningNotebookProjection(context)
  const attempts = items.map(item => {
    const { choice, ...source } = item
    const selected = projection.selection(source)
    if (choice && !selected.question.options.some(option => option.label === choice)) throw invalid('所选选项不属于这道题。')
    const segmentId = selected.audio?.segmentId ?? selected.material?.segmentId
    if (!segmentId) throw requestError(409, 'LISTENING_REC_SEGMENT_UNAVAILABLE', '这道题找不到对应的录音段。')
    const answer = selected.question.answer
    return { ...source, segmentId, choice, correct: choice && answer ? choice === answer : null }
  })
  const recorded = withUserDb(context, false, (db, userId) => recordAttempts(db, userId, attempts))
  return { recorded }
}

function recommendations({ context, url }) {
  const paperId = url.searchParams.get('paperId') ?? ''
  const questionId = url.searchParams.get('questionId') ?? ''
  const choice = url.searchParams.get('choice') || null
  const mode = url.searchParams.get('mode') ?? 'new'
  if (!PAPER_ID_PATTERN.test(paperId) || !QUESTION_ID_PATTERN.test(questionId)
    || (choice !== null && !/^[A-D]$/.test(choice)) || !['new', 'seen'].includes(mode)) {
    throw invalid('缺少种子题或参数不对。')
  }
  const store = context.listeningRecLabelStore
  const snapshot = store?.getSnapshot()
  const seed = snapshot && seedOf(snapshot, { paperId, questionId, choice })
  if (!seed) return { available: false, mode, seed: null, materials: [] }
  const projection = createListeningNotebookProjection(context)
  // 种子题本身这个账号要读得到，且标签和当前发布版本是同一版（卷子刚重发、缓存还没过期时不推）。
  const own = projection.presentCurrent({ paperId, groupId: seed.material.groupId, questionId })
  if (!own || own.publication.sourceAssetVersion !== snapshot.labels.get(paperId)?.sourceAssetVersion) {
    return { available: false, mode, seed: null, materials: [] }
  }
  const attempted = withUserDb(context, true, (db, userId) => attemptedMaterials(db, userId))
  const materials = []
  for (const candidate of rankMaterials(snapshot, seed, { mode, attempted, limit: RECOMMENDATIONS })) {
    const { material } = candidate
    const entries = material.questionIds.map(id => projection.presentCurrent({ paperId: material.paperId, groupId: material.groupId, questionId: id }))
    // 推荐出来就要能直接练：录音、题都得在当前发布版本里对得上。
    if (entries.some(entry => !entry?.audio || entry.audio.segmentId !== material.segmentId
      || entry.publication.sourceAssetVersion !== snapshot.labels.get(material.paperId)?.sourceAssetVersion)) continue
    materials.push({
      paperId: material.paperId, segmentId: material.segmentId, paperTitle: entries[0].paperTitle,
      topic: material.topic, reasons: candidate.reasons, entries,
    })
    if (materials.length === RECOMMENDATIONS) break
  }
  return {
    available: true,
    mode,
    seed: {
      stemType: { id: seed.stemType, label: STEM_TYPES[seed.stemType] },
      trap: seed.trap ? { id: seed.trap, label: TRAP_TYPES[seed.trap] } : null,
    },
    materials,
  }
}

async function uploadLabels({ request, response, match, context }) {
  const session = context.session
  // 第一刀只有 Owner 能传（离线回填）。导题 Agent 上传要另加账号白名单（server/api.mjs importAgentAccountRouteAllowed），接导题时再做。
  const allowed = session?.role === 'owner' && session?.accountKind === 'human'
  if (context.authMode === 'enforced' && !allowed) {
    context.sendJson(response, 403, { error: 'forbidden' })
    return
  }
  if (!context.listeningRecLabelStore) {
    context.sendJson(response, 503, { error: '听力推荐标签存储未启用' })
    return
  }
  let paperId
  let body
  try {
    paperId = decodeURIComponent(match[1])
    body = await context.readJsonBody(request, { maxBytes: LABEL_UPLOAD_MAX_BYTES })
  } catch (error) {
    context.sendJson(response, 400, { error: error.message || '请求不对' })
    return
  }
  try {
    context.sendJson(response, 200, { ok: true, ...context.listeningRecLabelStore.writePaperLabels(paperId, body) })
  } catch (error) {
    context.sendJson(response, error.status || 500, { error: error.message })
  }
}

export function createListeningRecRoutes() {
  return [
    userRoute('POST', /^\/api\/listening-attempts$/, saveAttempts, { json: true }),
    userRoute('GET', /^\/api\/listening-recommendations$/, recommendations),
    defineRoute('PUT', /^\/api\/listening-rec-labels\/([^/]+)$/, uploadLabels),
  ]
}
