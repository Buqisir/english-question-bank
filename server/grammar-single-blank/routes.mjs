// 语法单空题库接口（规格「语法单空题库与两个入口」，接口约定 grammar-single-blank-api-v1）。
// 启用开关 QUESTION_BANK_GRAMMAR_SINGLE_BLANK=1，默认关：关着时所有学生接口 404，质检上传照收（先预制后开放）。
//   GET  /api/grammar-single-blank/facets           入口一：按考点、判断路线数题（只数能做的题）
//   GET  /api/grammar-single-blank/items            入口一：按考点/路线列题（题面，不带答案和讲评）
//   GET  /api/grammar-single-blank/by-question      入口二：整卷页某个空 → 对应的单空题（题面）
//   POST /api/grammar-single-blank/check            做完对答案：判对错，回答案、思考点（依据、解析、方法）
//   GET  /api/grammar-single-blank/similar          入口二：同考点同路线的单空题（题面）
//   GET  /api/grammar-single-blank/qc-queue         质检工具取待做清单（导题账号 / Owner，带答案）
//   PUT  /api/grammar-single-blank/qc               质检结果写回（导题账号 / Owner）
// 答案隔离：题面接口只给题面（片段里别的空已填答案，这是规格定的）；本空答案、解析、依据只在 check 之后给。
// 可见性：每道题按所属卷的发布可见性过滤（软发布卷只 Owner 看得到），版本对不上当前发布版的不给。
import { defineRoute } from '../router/index.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { publicErrorMessage } from '../publicError.mjs'
import { requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { matchesGrammarFillAnswer } from './cut.mjs'
import { GRAMMAR_SINGLE_BLANK_QC_SCHEMA, GrammarSingleBlankError } from './store.mjs'

export const GRAMMAR_SINGLE_BLANK_API_VERSION = 'grammar-single-blank-api-v1'
const ITEM_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}:[A-Za-z0-9._:-]{1,160}:\d{1,3}$/
const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const FACET_PATTERN = /^grammar-fill\.[a-z0-9.-]{1,80}$/
const ROUTE_PATTERN = /^[a-z0-9-]{1,60}$/
const MAX_LIMIT = 50
const DEFAULT_LIMIT = 20
const SIMILAR_DEFAULT = 5
const QC_UPLOAD_MAX_BYTES = 1_000_000

export function grammarSingleBlankEnabled(env = process.env) {
  return env.QUESTION_BANK_GRAMMAR_SINGLE_BLANK === '1'
}

const invalid = message => new GrammarSingleBlankError(message, 400, 'GRAMMAR_SINGLE_BLANK_REQUEST_INVALID')
const notFound = () => new GrammarSingleBlankError('这道题暂时打不开。', 404, 'GRAMMAR_SINGLE_BLANK_NOT_FOUND')

function signedIn(context) {
  return context.session?.accountKind === 'human' && ['owner', 'member'].includes(context.session.role)
}

function ownerOrImportAgent(context) {
  const session = context.session
  return context.authMode !== 'enforced'
    || (session?.role === 'owner' && session?.accountKind === 'human')
    || session?.accountKind === 'import_agent'
}

function isOwner(context) {
  return context.authMode !== 'enforced' || (context.session?.role === 'owner' && context.session?.accountKind === 'human')
}

/** 本次请求能看到的题：所属卷当前发布版可读，且切题用的版本就是当前发布版。 */
function visibility() {
  const reader = requestPublicationReader()
  const memo = new Map()
  return item => {
    if (!reader) return true
    if (!memo.has(item.paperId)) {
      const row = reader.assetPublication(item.paperId)
      memo.set(item.paperId, row ?? null)
    }
    const row = memo.get(item.paperId)
    if (!row) return false
    const version = row.source_asset_version ?? row.assetVersion ?? null
    return version === null || item.sourceAssetVersion === null || Number(version) === Number(item.sourceAssetVersion)
  }
}

/** 学生能做的题：质检过了（ready），或 Owner 带 qc=all 看全部（预制期间自查）。 */
function practiceFilter(context, url) {
  const all = url.searchParams.get('qc') === 'all' && isOwner(context)
  return item => (all ? item.contextKind !== 'passage' || item.qcStatus !== 'rejected' : item.qcStatus === 'ready' && item.contextKind !== 'passage')
}

/** 同一片段（同一篇文章被多套卷收录）只出一道，出处列全，真题在前、年份新的在前。 */
function sourcesOf(snapshot, item, visible) {
  return (snapshot.byFingerprint.get(item.fingerprint) ?? [])
    .map(id => snapshot.items.get(id)).filter(entry => entry && visible(entry))
    .map(entry => ({ ...entry.source, itemId: entry.itemId, blankNo: entry.blankNo }))
    .sort((a, b) => Number(b.real) - Number(a.real) || (b.year ?? 0) - (a.year ?? 0) || a.paperId.localeCompare(b.paperId))
}

/** 题面：不带本空答案、解析、依据。 */
export function presentItem(snapshot, item, visible) {
  return {
    itemId: item.itemId,
    fingerprint: item.fingerprint,
    paperId: item.paperId,
    questionId: item.questionId,
    blankNo: item.blankNo,
    stem: item.stem,
    facetKey: item.facetKey,
    route: item.route,
    contextKind: item.contextKind,
    sentenceCount: item.sentenceCount,
    qcStatus: item.qcStatus,
    sources: sourcesOf(snapshot, item, visible),
  }
}

/** 对答案后给的：答案、思考点（依据在片段里的位置 + 解析 + 方法提示）。 */
export function presentFeedback(item) {
  return {
    answers: item.answers,
    reason: item.reason,
    teachingNote: item.teachingNote,
    evidence: item.evidence,
    facetKey: item.facetKey,
    route: item.route,
  }
}

function uniqueVisible(snapshot, items, visible) {
  const seen = new Set()
  const out = []
  for (const item of items) {
    if (!visible(item) || seen.has(item.fingerprint)) continue
    seen.add(item.fingerprint)
    out.push(item)
  }
  return out
}

const preference = (a, b) => Number(b.source.real) - Number(a.source.real) || (b.source.year ?? 0) - (a.source.year ?? 0)
  || a.itemId.localeCompare(b.itemId)

/** 相似度：同考点是门槛；同判断路线 +4，谓语时态/语态、非谓语形式、句子成分各 +2，辅助特征每个重合 +1。 */
export function similarityScore(seed, candidate) {
  if (!seed.facetKey || candidate.facetKey !== seed.facetKey) return -1
  let score = 0
  if (seed.route && candidate.route === seed.route) score += 4
  for (const key of ['tense', 'voice', 'form', 'role']) if (seed[key] && candidate[key] === seed[key]) score += 2
  for (const feature of seed.features ?? []) if (candidate.features?.includes(feature)) score += 1
  return score
}

function limitOf(url, fallback) {
  const raw = url.searchParams.get('limit')
  if (raw === null) return fallback
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_LIMIT) throw invalid(`limit 应为 1–${MAX_LIMIT}`)
  return value
}

function snapshotOf(context) {
  const snapshot = context.grammarSingleBlankStore?.getSnapshot()
  if (!snapshot) throw new GrammarSingleBlankError('语法单空题库未启用', 503, 'GRAMMAR_SINGLE_BLANK_UNAVAILABLE')
  return snapshot
}

function facets({ context, url }) {
  const snapshot = snapshotOf(context)
  const visible = visibility()
  const practicable = practiceFilter(context, url)
  const counts = new Map()
  for (const item of uniqueVisible(snapshot, [...snapshot.items.values()].filter(practicable).sort(preference), visible)) {
    const facet = counts.get(item.facetKey) ?? { facetKey: item.facetKey, count: 0, routes: new Map() }
    facet.count += 1
    if (item.route) facet.routes.set(item.route, (facet.routes.get(item.route) ?? 0) + 1)
    counts.set(item.facetKey, facet)
  }
  return {
    apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION,
    facets: [...counts.values()].sort((a, b) => b.count - a.count || a.facetKey.localeCompare(b.facetKey))
      .map(facet => ({ facetKey: facet.facetKey, count: facet.count,
        routes: [...facet.routes].map(([route, count]) => ({ route, count })).sort((a, b) => b.count - a.count || a.route.localeCompare(b.route)) })),
  }
}

function list({ context, url }) {
  const facetKey = url.searchParams.get('facet')
  const route = url.searchParams.get('route')
  const contextKind = url.searchParams.get('context')
  const cursor = url.searchParams.get('cursor')
  if (facetKey !== null && !FACET_PATTERN.test(facetKey)) throw invalid('facet 不对')
  if (route !== null && !ROUTE_PATTERN.test(route)) throw invalid('route 不对')
  if (contextKind !== null && !['single', 'context'].includes(contextKind)) throw invalid('context 应为 single 或 context')
  if (cursor !== null && !ITEM_ID_PATTERN.test(cursor)) throw invalid('cursor 不对')
  const limit = limitOf(url, DEFAULT_LIMIT)
  const snapshot = snapshotOf(context)
  const visible = visibility()
  const practicable = practiceFilter(context, url)
  const matched = uniqueVisible(snapshot, [...snapshot.items.values()]
    .filter(item => practicable(item) && (!facetKey || item.facetKey === facetKey) && (!route || item.route === route)
      && (!contextKind || item.contextKind === contextKind))
    .sort(preference), visible)
  const start = cursor ? matched.findIndex(item => item.itemId === cursor) + 1 : 0
  const page = matched.slice(start, start + limit)
  return {
    apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION,
    total: matched.length,
    items: page.map(item => presentItem(snapshot, item, visible)),
    nextCursor: start + limit < matched.length ? page.at(-1)?.itemId ?? null : null,
  }
}

function visibleItem(context, itemId) {
  if (typeof itemId !== 'string' || !ITEM_ID_PATTERN.test(itemId)) throw invalid('itemId 不对')
  const snapshot = snapshotOf(context)
  const item = snapshot.items.get(itemId)
  const visible = visibility()
  if (!item || !visible(item)) throw notFound()
  return { snapshot, item, visible }
}

function byQuestion({ context, url }) {
  const paperId = url.searchParams.get('paperId') ?? ''
  const questionId = url.searchParams.get('questionId') ?? ''
  if (!PAPER_ID_PATTERN.test(paperId) || !/^[A-Za-z0-9._:-]{1,160}$/.test(questionId)) throw invalid('缺少卷或题')
  const snapshot = snapshotOf(context)
  const itemId = snapshot.byQuestion.get(`${paperId}|${questionId}`)
  if (!itemId) throw notFound()
  const { item, visible } = visibleItem(context, itemId)
  // 整卷页做错的空：需整篇的题也给出处信息，但标出来，前端只给思考点、不出单空练习。
  return { apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION, item: presentItem(snapshot, item, visible), practicable: practiceFilter(context, url)(item) }
}

function check({ context, input }) {
  const { itemId, response } = input ?? {}
  if (typeof response !== 'string' || response.length > 80) throw invalid('作答应为 80 字以内的文字')
  const { item } = visibleItem(context, itemId)
  return {
    apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION,
    itemId: item.itemId,
    correct: matchesGrammarFillAnswer(response, item.answers),
    ...presentFeedback(item),
  }
}

function similar({ context, url }) {
  const { snapshot, item: seed, visible } = visibleItem(context, url.searchParams.get('itemId'))
  const limit = limitOf(url, SIMILAR_DEFAULT)
  const practicable = practiceFilter(context, url)
  // 同一篇文章（其他卷收录的同一片段、同一组的其他空）不算相似题。
  const seedGroups = new Set((snapshot.byFingerprint.get(seed.fingerprint) ?? []).map(id => snapshot.items.get(id)?.groupId))
  const scored = [...snapshot.items.values()]
    .filter(item => item.fingerprint !== seed.fingerprint && !seedGroups.has(item.groupId) && practicable(item))
    .map(item => ({ item, score: similarityScore(seed, item) }))
    .filter(entry => entry.score >= 0)
    .sort((a, b) => b.score - a.score || preference(a.item, b.item))
  const picked = uniqueVisible(snapshot, scored.map(entry => entry.item), visible).slice(0, limit)
  const scores = new Map(scored.map(entry => [entry.item.itemId, entry.score]))
  return {
    apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION,
    seed: { itemId: seed.itemId, facetKey: seed.facetKey, route: seed.route },
    items: picked.map(item => ({ ...presentItem(snapshot, item, visible), sameRoute: Boolean(seed.route && item.route === seed.route),
      score: scores.get(item.itemId) })),
  }
}

function qcQueue({ context, url }) {
  if (!ownerOrImportAgent(context)) throw new GrammarSingleBlankError('forbidden', 403, 'forbidden')
  const store = context.grammarSingleBlankStore
  if (!store) throw new GrammarSingleBlankError('语法单空题库未启用', 503, 'GRAMMAR_SINGLE_BLANK_UNAVAILABLE')
  const limitRaw = url.searchParams.get('limit')
  const limit = limitRaw === null ? 500 : Number(limitRaw)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2000) throw invalid('limit 应为 1–2000')
  const snapshot = store.getSnapshot()
  return { apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION, stats: snapshot.stats, excluded: snapshot.excluded,
    ...store.qcQueue({ onlyPending: url.searchParams.get('all') !== '1', limit }) }
}

function route(method, pattern, handle, { student = true, json = false, maxBytes = 10_000 } = {}) {
  return defineRoute(method, pattern, async ({ request, response, context, url }) => {
    response.setHeader('cache-control', 'private, no-store')
    // 关着时学生接口当作不存在；质检接口一直在（先预制、后开放）。
    if (student && !grammarSingleBlankEnabled(context.env ?? process.env)) {
      context.sendJson(response, 404, { error: 'not_found' })
      return
    }
    if (student ? !signedIn(context) && context.authMode === 'enforced' : false) {
      context.sendJson(response, 401, { error: 'not_authenticated' })
      return
    }
    try {
      if (method !== 'GET') assertSameOrigin(request, { publicOrigin: context.paperTranslation?.config?.publicOrigin })
      let input
      if (json) {
        assertJsonContentType(request)
        try { input = await context.readJsonBody(request, { maxBytes }) }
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
      context.sendJson(response, error.status, { error: error.status >= 500 ? publicErrorMessage(error) : error.message, code: error.code })
    }
  })
}

async function uploadQc({ request, response, context }) {
  response.setHeader('cache-control', 'private, no-store')
  if (!ownerOrImportAgent(context)) {
    context.sendJson(response, 403, { error: 'forbidden' })
    return
  }
  const store = context.grammarSingleBlankStore
  if (!store) {
    context.sendJson(response, 503, { error: '语法单空题库未启用' })
    return
  }
  let body
  try {
    body = await context.readJsonBody(request, { maxBytes: QC_UPLOAD_MAX_BYTES })
  } catch (error) {
    context.sendJson(response, 400, { error: error.message || '请求不对' })
    return
  }
  try {
    context.sendJson(response, 200, { ok: true, schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, ...store.writeQc(body) })
  } catch (error) {
    const status = error.status || 500
    context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
  }
}

export function createGrammarSingleBlankRoutes() {
  return [
    route('GET', /^\/api\/grammar-single-blank\/facets$/, facets),
    route('GET', /^\/api\/grammar-single-blank\/items$/, list),
    route('GET', /^\/api\/grammar-single-blank\/by-question$/, byQuestion),
    route('POST', /^\/api\/grammar-single-blank\/check$/, check, { json: true }),
    route('GET', /^\/api\/grammar-single-blank\/similar$/, similar),
    route('GET', /^\/api\/grammar-single-blank\/qc-queue$/, qcQueue, { student: false }),
    defineRoute('PUT', /^\/api\/grammar-single-blank\/qc$/, uploadQc),
  ]
}
