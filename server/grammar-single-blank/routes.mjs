// 语法单空题库接口（规格「语法单空题库与两个入口」，接口约定 grammar-single-blank-api-v1）。
// 启用开关 QUESTION_BANK_GRAMMAR_SINGLE_BLANK=1，默认关：关着时所有学生接口 404，质检上传照收（先预制后开放）。
//   GET  /api/grammar-single-blank/facets           入口一：按考点、判断路线数题（只数能做的题）
//   GET  /api/grammar-single-blank/items            入口一：按考点/路线列题（题面，不带答案和讲评）
//   GET  /api/grammar-single-blank/by-question      入口二：整卷页某个空 → 对应的单空题（题面；没就绪的 404）
//   POST /api/grammar-single-blank/check            做完对答案：判对错，回答案、思考点（依据、解析）；每账号每分钟 60 次
//   POST /api/grammar-single-blank/answers          练习纸答案页：一批题（≤50）的答案和思考点
//   GET  /api/grammar-single-blank/similar          入口二：同考点同路线的单空题（题面）
//   GET  /api/grammar-single-blank/qc-queue         质检工具取待做清单（导题账号 / Owner，带答案）
//        ?paperId= 只报这一卷：空数、没质检的题（导题完工单用，BUB-626）
//   PUT  /api/grammar-single-blank/qc               质检结果写回（导题账号 / Owner）
// 答案隔离：题面接口只给题面；本空答案、解析、依据只从 check / answers 给，范围和题面相同（站内登录读者本来能看答案）。
// 注意：题面片段里同篇其他空已填上答案，等于露出那些空的答案——这依赖「登录读者能看答案」这条站内规则；
// 以后答案可见性规则变了（例如学生先做后看），这里和 answers 接口都要回来改。
// 可见性：每道题按所属卷的发布可见性过滤（软发布卷只 Owner 看得到），版本对不上当前发布版的不给。
import { defineRoute } from '../router/index.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { publicErrorMessage } from '../publicError.mjs'
import { requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { matchesGrammarFillAnswer } from './cut.mjs'
import { GRAMMAR_SINGLE_BLANK_QC_SCHEMA, GrammarSingleBlankError, ITEM_ID_PATTERN } from './store.mjs'

export const GRAMMAR_SINGLE_BLANK_API_VERSION = 'grammar-single-blank-api-v1'
const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const FACET_PATTERN = /^grammar-fill\.[a-z0-9.-]{1,80}$/
const ROUTE_PATTERN = /^[a-z0-9-]{1,60}$/
const VOICES = ['active', 'passive']
const TENSES = ['present', 'past', 'progressive', 'present-perfect', 'past-perfect', 'other']
const MAX_LIMIT = 50
const DEFAULT_LIMIT = 20
const SIMILAR_DEFAULT = 5
/** 按题号取题时等发布后重建的上限。 */
const REFRESH_WAIT_MS = 3_000
const MAX_ANSWER_BATCH = 50
const QC_UPLOAD_MAX_BYTES = 1_000_000
// 对答案限速：每个账号每分钟 60 次（练习纸一次取答案走批量接口，不走这里）。
const CHECK_WINDOW_MS = 60_000
const CHECK_LIMIT = 60

export function grammarSingleBlankEnabled(env = process.env) {
  return env.QUESTION_BANK_GRAMMAR_SINGLE_BLANK === '1'
}

const invalid = message => new GrammarSingleBlankError(message, 400, 'GRAMMAR_SINGLE_BLANK_REQUEST_INVALID')
const notFound = () => new GrammarSingleBlankError('这道题暂时打不开。', 404, 'GRAMMAR_SINGLE_BLANK_NOT_FOUND')

function signedIn(context) {
  return context.session?.accountKind === 'human' && ['owner', 'member'].includes(context.session.role)
}

export function ownerOrImportAgent(context) {
  const session = context.session
  return context.authMode !== 'enforced'
    || (session?.role === 'owner' && session?.accountKind === 'human')
    || session?.accountKind === 'import_agent'
}

function isOwner(context) {
  return context.authMode !== 'enforced' || (context.session?.role === 'owner' && context.session?.accountKind === 'human')
}

/**
 * 本次请求能看到的出处：所属卷当前发布版可读，且切题用的版本就是当前发布版。
 * 读者取请求里的发布读者；测试可以经 context.grammarSingleBlankPublicationReader 换一个。
 */
function visibility(context) {
  const reader = (context?.grammarSingleBlankPublicationReader ?? requestPublicationReader)()
  const memo = new Map()
  return occurrence => {
    if (!reader) return true
    if (!memo.has(occurrence.paperId)) memo.set(occurrence.paperId, reader.assetPublication(occurrence.paperId) ?? null)
    const row = memo.get(occurrence.paperId)
    if (!row) return false
    const version = row.source_asset_version ?? row.assetVersion ?? null
    return version === null || occurrence.sourceAssetVersion === null || Number(version) === Number(occurrence.sourceAssetVersion)
  }
}

/**
 * 能出给这个人的题：默认只出质检 ready 的（没有质检结论的新题算未就绪）；
 * Owner 带 qc=all 看全部（review / rejected / pending 都在，预制期间自查）。需整篇的题不进题库。
 */
function practiceFilter(context, url) {
  const all = url.searchParams.get('qc') === 'all' && isOwner(context)
  return item => item.contextKind !== 'passage' && (all || item.qcStatus === 'ready')
}

/** 一道题对这个人的样子：取第一个看得到的出处做代表，出处列全（真题在前）。看不到任何出处就是 null。 */
function resolve(snapshot, itemId, visible) {
  const occurrences = (snapshot.items.get(itemId) ?? []).filter(visible)
  return occurrences.length ? { item: occurrences[0], occurrences } : null
}

function* visibleItems(snapshot, visible) {
  for (const itemId of snapshot.items.keys()) {
    const resolved = resolve(snapshot, itemId, visible)
    if (resolved) yield resolved
  }
}

const sourceOf = occurrence => ({ ...occurrence.source, label: `${occurrence.source.title} 第 ${occurrence.blankNo} 题`,
  groupId: occurrence.groupId, questionId: occurrence.questionId, blankNo: occurrence.blankNo })

/** 题面：不带本空答案、解析、依据。 */
export function presentItem({ item, occurrences }) {
  return {
    itemId: item.itemId,
    stem: item.stem,
    facetKey: item.facetKey,
    route: item.route,
    contextKind: item.contextKind,
    sentenceCount: item.sentenceCount,
    multipleAnswers: Boolean(item.multipleAnswers),
    qcStatus: item.qcStatus,
    sources: occurrences.map(sourceOf),
  }
}

/** 答案和思考点：只用解析 reason 和依据（依据在片段里的位置）。不出教学提示（Owner 12-10 13:09 PT）。 */
export function presentFeedback(item) {
  return {
    answers: item.answers,
    reason: item.reason,
    evidence: item.evidence,
    facetKey: item.facetKey,
    route: item.route,
  }
}

const preference = (a, b) => Number(b.item.source.real) - Number(a.item.source.real) || (b.item.source.year ?? 0) - (a.item.source.year ?? 0)
  || a.item.itemId.localeCompare(b.item.itemId)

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
  const practicable = practiceFilter(context, url)
  const counts = new Map()
  for (const { item } of visibleItems(snapshot, visibility(context))) {
    if (!practicable(item)) continue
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
  // 谓语语态 / 时态（导题时按答案确定性推出，只有谓语动词的空有；单元包按教材语法项目取题用）。
  const voice = url.searchParams.get('voice')
  const tense = url.searchParams.get('tense')
  if (voice !== null && !VOICES.includes(voice)) throw invalid(`voice 应为 ${VOICES.join(' / ')}`)
  if (tense !== null && !TENSES.includes(tense)) throw invalid(`tense 应为 ${TENSES.join(' / ')}`)
  if (facetKey !== null && !FACET_PATTERN.test(facetKey)) throw invalid('facet 不对')
  if (route !== null && !ROUTE_PATTERN.test(route)) throw invalid('route 不对')
  if (contextKind !== null && !['single', 'context'].includes(contextKind)) throw invalid('context 应为 single 或 context')
  if (cursor !== null && !ITEM_ID_PATTERN.test(cursor)) throw invalid('cursor 不对')
  const limit = limitOf(url, DEFAULT_LIMIT)
  const snapshot = snapshotOf(context)
  const practicable = practiceFilter(context, url)
  const matched = [...visibleItems(snapshot, visibility(context))]
    .filter(({ item }) => practicable(item) && (!facetKey || item.facetKey === facetKey) && (!route || item.route === route)
      && (!contextKind || item.contextKind === contextKind) && (!voice || item.voice === voice) && (!tense || item.tense === tense))
    .sort(preference)
  // cursor 指的题这期间被过滤掉（撤卷、质检改了）：不从头再来（前端会转圈），当作翻到底。
  const found = cursor ? matched.findIndex(entry => entry.item.itemId === cursor) : -1
  const start = cursor ? (found >= 0 ? found + 1 : matched.length) : 0
  const page = matched.slice(start, start + limit)
  return {
    apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION,
    total: matched.length,
    items: page.map(presentItem),
    nextCursor: start + limit < matched.length ? page.at(-1)?.item.itemId ?? null : null,
  }
}

/** 按 itemId 取一道这个人能做的题（看不到出处、没过质检的都当不存在）。 */
function practicableItem(context, url, itemId) {
  if (typeof itemId !== 'string' || !ITEM_ID_PATTERN.test(itemId)) throw invalid('itemId 不对')
  const snapshot = snapshotOf(context)
  const resolved = resolve(snapshot, itemId, visibility(context))
  if (!resolved || !practiceFilter(context, url)(resolved.item)) throw notFound()
  return { snapshot, ...resolved }
}

/**
 * 按题号取题。发布后旧快照先顶着（BUB-559），刚返修的卷在里面对不上版本：没取全而且正在重建，
 * 就等它换好（最多 REFRESH_WAIT_MS）再取一次，不把还在的题当成下线。撤下的卷再取还是没有。
 */
async function lookupItems(context, lookup, complete) {
  const store = context.grammarSingleBlankStore
  const attempt = () => {
    try {
      const value = lookup()
      return { value, done: complete(value) }
    } catch (error) {
      if (error.status !== 404) throw error
      return { error, done: false }
    }
  }
  let result = attempt()
  if (!result.done && store?.isRefreshing?.()) {
    await store.settled(REFRESH_WAIT_MS)
    if (!context.grammarSingleBlankPublicationReader) requestPublicationReader({ refresh: true }) // 等的时候可能又撤了卷
    result = attempt()
  }
  if (result.error) throw result.error
  return result.value
}
const always = () => true

export const PRINTS_DRAFT_BLOCKS = /^\/api\/(?:draft-papers|exports|my-space\/artifacts)(?:\/|$)/
/** 草稿卷取题是同步的（resolveGrammarItemsForRequest）：会显示或打印题块的接口在进门时先等重建，不印缺题的卷。 */
export async function waitForGrammarRefresh(store, pathname, { enabled = grammarSingleBlankEnabled() } = {}) {
  // 题库没开时题块一律不出，等了没有用（质检上传也会触发重建）。
  if (enabled && store?.isRefreshing?.() && PRINTS_DRAFT_BLOCKS.test(pathname)) await store.settled(REFRESH_WAIT_MS)
}

function byQuestion({ context, url }) {
  const paperId = url.searchParams.get('paperId') ?? ''
  const questionId = url.searchParams.get('questionId') ?? ''
  if (!PAPER_ID_PATTERN.test(paperId) || !/^[A-Za-z0-9._:-]{1,160}$/.test(questionId)) throw invalid('缺少卷或题')
  const snapshot = snapshotOf(context)
  const itemId = snapshot.byQuestion.get(`${paperId}|${questionId}`)
  const visible = visibility(context)
  const resolved = itemId ? resolve(snapshot, itemId, visible) : null
  // 只认这个人看得到的这套卷；没过质检、需整篇的题不出（前端只给原卷讲评）。
  if (!resolved || !resolved.occurrences.some(entry => entry.paperId === paperId) || !practiceFilter(context, url)(resolved.item)) throw notFound()
  return { apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION, item: presentItem(resolved) }
}

function createCheckLimiter(now = Date.now) {
  const windows = new Map()
  return key => {
    const at = now()
    const window = windows.get(key)
    if (!window || at - window.start >= CHECK_WINDOW_MS) {
      if (windows.size > 10_000) windows.clear()
      windows.set(key, { start: at, count: 1 })
      return true
    }
    window.count += 1
    return window.count <= CHECK_LIMIT
  }
}

function userKey(context) {
  return String(context.resolveDataUserId?.(context) ?? context.session?.userId ?? context.session?.username ?? 'anonymous')
}

function checkHandler(allow) {
  return async ({ context, input, url }) => {
    const { itemId, response } = input ?? {}
    if (typeof response !== 'string' || response.length > 80) throw invalid('作答应为 80 字以内的文字')
    if (!allow(userKey(context))) throw new GrammarSingleBlankError('对答案太频繁，请稍后再试。', 429, 'GRAMMAR_SINGLE_BLANK_RATE_LIMITED')
    const { item } = await lookupItems(context, () => practicableItem(context, url, itemId), always)
    return {
      apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION,
      itemId: item.itemId,
      correct: matchesGrammarFillAnswer(response, item.answers),
      ...presentFeedback(item),
    }
  }
}

/** 练习纸的答案页：一次取一批题的答案和思考点。站内登录读者本来能看答案，所以和 check 同一可见范围。 */
function answers({ context, input, url }) {
  const itemIds = input?.itemIds
  if (!Array.isArray(itemIds) || itemIds.length === 0 || itemIds.length > MAX_ANSWER_BATCH
    || itemIds.some(id => typeof id !== 'string' || !ITEM_ID_PATTERN.test(id))) throw invalid(`itemIds 应为 1–${MAX_ANSWER_BATCH} 个题目 id`)
  const snapshot = snapshotOf(context)
  const visible = visibility(context)
  const practicable = practiceFilter(context, url)
  const items = []
  const missing = []
  for (const itemId of new Set(itemIds)) {
    const resolved = resolve(snapshot, itemId, visible)
    if (!resolved || !practicable(resolved.item)) { missing.push(itemId); continue }
    items.push({ itemId, ...presentFeedback(resolved.item) })
  }
  return { apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION, items, missing }
}

function similar({ context, url }) {
  const { snapshot, item: seed, occurrences: seedOccurrences } = practicableItem(context, url, url.searchParams.get('itemId'))
  const limit = limitOf(url, SIMILAR_DEFAULT)
  const practicable = practiceFilter(context, url)
  // 同一篇文章（同一道题的其他出处、同一组的其他空）不算相似题。
  const seedGroups = new Set((snapshot.items.get(seed.itemId) ?? seedOccurrences).map(entry => `${entry.paperId}|${entry.groupId}`))
  const scored = [...visibleItems(snapshot, visibility(context))]
    .filter(({ item, occurrences }) => item.itemId !== seed.itemId && practicable(item)
      && !(snapshot.items.get(item.itemId) ?? occurrences).some(entry => seedGroups.has(`${entry.paperId}|${entry.groupId}`)))
    .map(entry => ({ entry, score: similarityScore(seed, entry.item) }))
    .filter(({ score }) => score >= 0)
    .sort((a, b) => b.score - a.score || preference(a.entry, b.entry))
    .slice(0, limit)
  return {
    apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION,
    seed: { itemId: seed.itemId, facetKey: seed.facetKey, route: seed.route },
    items: scored.map(({ entry, score }) => ({ ...presentItem(entry), sameRoute: Boolean(seed.route && entry.item.route === seed.route), score })),
  }
}

async function qcQueue({ context, url }) {
  if (!ownerOrImportAgent(context)) throw new GrammarSingleBlankError('forbidden', 403, 'forbidden')
  const store = context.grammarSingleBlankStore
  if (!store) throw new GrammarSingleBlankError('语法单空题库未启用', 503, 'GRAMMAR_SINGLE_BLANK_UNAVAILABLE')
  await store.settled?.()
  const paperId = url.searchParams.get('paperId')
  if (paperId !== null) {
    if (!PAPER_ID_PATTERN.test(paperId)) throw invalid('paperId 格式不对')
    return { apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION, paper: store.paperQc(paperId) }
  }
  const limitRaw = url.searchParams.get('limit')
  const limit = limitRaw === null ? 500 : Number(limitRaw)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2000) throw invalid('limit 应为 1–2000')
  const snapshot = store.getSnapshot()
  return { apiVersion: GRAMMAR_SINGLE_BLANK_API_VERSION, stats: snapshot.stats, excluded: snapshot.excluded,
    ...await store.buildQcQueue({ onlyPending: url.searchParams.get('all') !== '1', limit, snapshot }) }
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

/**
 * 给草稿卷「单句语法填空」块用（线程 B）：按本次请求的可见性，把一批 itemId 解成题（题面 + 答案和思考点）。
 * 看不到、没就绪、需整篇的题给 null——块里显示「这道题已下线」。范围和 answers 接口相同（只出 ready）。
 * 题库没启用（store 不在或开关关着）时整批都是 null。
 */
export function resolveGrammarItemsForRequest(context, itemIds, { enabled = grammarSingleBlankEnabled() } = {}) {
  const out = new Map(itemIds.map(id => [id, null]))
  const snapshot = enabled ? context?.grammarSingleBlankStore?.getSnapshot() : null
  if (!snapshot) return out
  const visible = visibility(context)
  for (const itemId of out.keys()) {
    const resolved = resolve(snapshot, itemId, visible)
    if (!resolved || resolved.item.contextKind === 'passage' || resolved.item.qcStatus !== 'ready') continue
    out.set(itemId, { ...presentItem(resolved), ...presentFeedback(resolved.item) })
  }
  return out
}

export function createGrammarSingleBlankRoutes({ now = Date.now } = {}) {
  const allowCheck = createCheckLimiter(now)
  return [
    route('GET', /^\/api\/grammar-single-blank\/facets$/, facets),
    route('GET', /^\/api\/grammar-single-blank\/items$/, list),
    route('GET', /^\/api\/grammar-single-blank\/by-question$/, input => lookupItems(input.context, () => byQuestion(input), always)),
    route('POST', /^\/api\/grammar-single-blank\/check$/, checkHandler(allowCheck), { json: true }),
    route('POST', /^\/api\/grammar-single-blank\/answers$/, input => lookupItems(input.context, () => answers(input), result => !result.missing.length), { json: true }),
    route('GET', /^\/api\/grammar-single-blank\/similar$/, input => lookupItems(input.context, () => similar(input), always)),
    route('GET', /^\/api\/grammar-single-blank\/qc-queue$/, qcQueue, { student: false }),
    defineRoute('PUT', /^\/api\/grammar-single-blank\/qc$/, uploadQc),
  ]
}
