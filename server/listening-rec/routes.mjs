// 听力「再练同类」接口（Spec v2 第一刀）：
//   POST /api/listening-attempts             核对答案后记作答
//   GET  /api/listening-recommendations      按一道错题推 3 段同类材料（mode=new 只推没做过的，mode=seen 只在做过的里挑）
//   GET  /api/listening-recommendations/material  学生点「练这段 / 加入题本」时再取那一段的题和录音
//   GET  /api/listening-mistakes             我的错题（第二刀）：最近一次还错的题，按掉进的坑分组
//   GET  /api/listening-mistakes/material    点开一道错题时取它那一段（不依赖推荐标签）
// 推荐列表只用离线快照 + 发布表查版本（毫秒级）；完整读卷每卷约 1 秒、同步，只在学生点开那一段时读一卷。
//   PUT  /api/listening-rec-labels/:paperId  上传一卷的陷阱和证据词组标签（v2 按内容指纹：导题账号或 Owner；v1 只限 Owner）
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { createListeningNotebookProjection } from '../listening-notebook/projection.mjs'
import { requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { STEM_TYPES, TRAP_HINTS, TRAP_TYPES } from '../../shared/listening-rec/taxonomy.mjs'
import { LISTENING_REC_LABELS_V2_SCHEMA } from '../../shared/listening-rec/recLabels.mjs'
import { attemptedMaterials, currentMistakes, recordAttempts, recordDictation } from './attempts.mjs'
import { DICTATION_CAUSE_HINTS, DICTATION_CAUSES, DICTATION_WORD_KINDS, dictationCause } from '../../shared/listening-rec/dictation.mjs'
import { sharedGaokaoVocabulary } from '../paper-dictionary/gaokao.mjs'
import { materialKey, rankMaterials, seedOf } from './rank.mjs'
import { logEvent } from '../observability.mjs'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const QUESTION_ID_PATTERN = /^question:listening:\d{1,3}$/
const SEGMENT_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,127}$/
const MAX_ATTEMPTS = 20
const LABEL_UPLOAD_MAX_BYTES = 200_000
const RECOMMENDATIONS = 3
// 话题算法（BUB-475）：rules 旧规则；shadow 出旧规则、另算向量排序只记日志；vector 出向量排序。
// 环境变量 QUESTION_BANK_LISTENING_TOPIC_ENGINE，默认 shadow；切 vector 要 Owner 点头。
export const LISTENING_TOPIC_ENGINES = Object.freeze(['rules', 'shadow', 'vector'])
export function listeningTopicEngine(value) {
  return LISTENING_TOPIC_ENGINES.includes(value) ? value : 'shadow'
}

function requestError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

const invalid = message => requestError(400, 'LISTENING_REC_REQUEST_INVALID', message)

function attemptItems(input) {
  if (!Array.isArray(input?.items) || input.items.length === 0 || input.items.length > MAX_ATTEMPTS) {
    throw invalid(`一次记 1 到 ${MAX_ATTEMPTS} 道题。`)
  }
  return input.items.map(item => {
    const { paperId, groupId, questionId, sourceAssetVersion, publicationDigest, choice, marked = false } = item || {}
    if (typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)
      || typeof groupId !== 'string' || !groupId || typeof questionId !== 'string' || !QUESTION_ID_PATTERN.test(questionId)
      || !Number.isSafeInteger(sourceAssetVersion) || sourceAssetVersion < 1
      || typeof publicationDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(publicationDigest)
      || !(choice === null || (typeof choice === 'string' && /^[A-D]$/.test(choice))) || typeof marked !== 'boolean') {
      throw invalid('作答缺少精确的试卷版本、题目或选项。')
    }
    return { paperId, groupId, questionId, sourceAssetVersion, publicationDigest, choice, marked }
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
  const attempts = []
  const answeredCorrectly = []
  for (const item of items) {
    const { choice, marked, ...source } = item
    const selected = projection.selection(source)
    if (choice && !selected.question.options.some(option => option.label === choice)) throw invalid('所选选项不属于这道题。')
    const segmentId = selected.audio?.segmentId ?? selected.material?.segmentId
    if (!segmentId) throw requestError(409, 'LISTENING_REC_SEGMENT_UNAVAILABLE', '这道题找不到对应的录音段。')
    const answer = selected.question.answer
    // 自己记的错题（考完在整卷页记）：选的其实是正确答案就不记，告诉学生是哪几道；选「忘了」也算错题。
    if (marked && choice && choice === answer) {
      answeredCorrectly.push(source.questionId)
      continue
    }
    attempts.push({ ...source, segmentId, choice, marked, correct: marked ? false : choice && answer ? choice === answer : null })
  }
  const recorded = attempts.length ? withUserDb(context, false, (db, userId) => recordAttempts(db, userId, attempts)) : 0
  return { recorded, answeredCorrectly }
}

const DICTATION_WORD = /^[\p{L}\p{N}][\p{L}\p{N}'’‘ʼ.-]{0,39}$/u
const MAX_DICTATION_WORDS = 120

function dictationInput(input) {
  const { id = null, paperId, questionId, sourceAssetVersion, mode, asked, correct, missed, unknown = [] } = input || {}
  const count = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_DICTATION_WORDS
  if ((id !== null && (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)))
    || typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)
    || typeof questionId !== 'string' || !QUESTION_ID_PATTERN.test(questionId)
    || !Number.isSafeInteger(sourceAssetVersion) || sourceAssetVersion < 1
    || !['sentence', 'blanks'].includes(mode) || !count(asked) || !count(correct) || correct > asked
    || !Array.isArray(missed) || missed.length > MAX_DICTATION_WORDS || !Array.isArray(unknown) || unknown.length > MAX_DICTATION_WORDS
    || missed.some(item => typeof item?.word !== 'string' || !DICTATION_WORD.test(item.word) || !Object.hasOwn(DICTATION_WORD_KINDS, item.kind))
    || unknown.some(word => typeof word !== 'string' || !missed.some(item => item.word === word))) {
    throw invalid('听写结果缺少题目、版本或词。')
  }
  return { id, paperId, questionId, sourceAssetVersion, mode, asked, correct,
    missed: missed.map(({ word, kind }) => ({ word, kind })), unknown: [...new Set(unknown)] }
}

function knownWord() {
  try {
    const vocabulary = sharedGaokaoVocabulary()
    return word => Boolean(vocabulary.find(word))
  } catch {
    // 词表读不到时不把词判成超纲。
    return () => true
  }
}

function saveDictation({ context, input }) {
  const dictation = dictationInput(input)
  const cause = dictationCause({ missed: dictation.missed, unknown: dictation.unknown, isKnown: knownWord() })
  const id = withUserDb(context, false, (db, userId) => recordDictation(db, userId, { ...dictation, cause }))
  return { id, cause: { id: cause, label: DICTATION_CAUSES[cause], hint: DICTATION_CAUSE_HINTS[cause] } }
}

/** 这道错题选的错项掉进了哪类坑；标签版本和作答时的版本不一样就不算（选项字母可能变了）。 */
function trapOf(snapshot, { paperId, questionId, choice, sourceAssetVersion }) {
  const labels = snapshot?.labels.get(paperId)
  if (!choice || !labels || labels.sourceAssetVersion !== sourceAssetVersion) return null
  const trap = labels.questions[questionId]?.traps[choice]
  return trap && Object.hasOwn(TRAP_TYPES, trap) ? trap : null
}

function recommendations({ context, url }) {
  const paperId = url.searchParams.get('paperId') ?? ''
  const questionId = url.searchParams.get('questionId') ?? ''
  const choice = url.searchParams.get('choice') || null
  const mode = url.searchParams.get('mode') ?? 'new'
  const focus = url.searchParams.get('focus') ?? 'similar'
  if (!PAPER_ID_PATTERN.test(paperId) || !QUESTION_ID_PATTERN.test(questionId)
    || (choice !== null && !/^[A-D]$/.test(choice)) || !['new', 'seen'].includes(mode) || !['similar', 'trap'].includes(focus)) {
    throw invalid('缺少种子题或参数不对。')
  }
  const store = context.listeningRecLabelStore
  const snapshot = store?.getSnapshot()
  const seed = snapshot && seedOf(snapshot, { paperId, questionId, choice })
  if (!seed) return { available: false, mode, seed: null, materials: [] }
  // 这个账号读得到、且标签和当前发布版本是同一版的卷才算（卷子刚重发、快照缓存还没过期时不推）。
  const reader = requestPublicationReader()
  const readable = id => {
    const row = reader?.resolveReadablePublication(id)
    return Boolean(row && row.source_asset_version === snapshot.labels.get(id)?.sourceAssetVersion)
  }
  if (!readable(paperId)) return { available: false, mode, seed: null, materials: [] }
  const { attempted, mistakes } = withUserDb(context, true, (db, userId) => ({
    attempted: attemptedMaterials(db, userId), mistakes: currentMistakes(db, userId),
  }))
  // 同一类坑现在还错着几道（这一道 + 别的题；这一道的作答可能还在路上，不从库里数它）：到 2 道起，核对页温和提示一次。
  const trapMisses = seed.trap ? 1 + mistakes.filter(item => !(item.paperId === paperId && item.questionId === questionId)
    && trapOf(snapshot, item) === seed.trap).length : 0
  const engine = listeningTopicEngine(context.listeningTopicEngine)
  const options = { mode, attempted, limit: RECOMMENDATIONS, sameTrapOnly: focus === 'trap' }
  const pick = ranked => {
    const out = []
    for (const candidate of ranked) {
      if (!readable(candidate.material.paperId)) continue
      out.push(candidate)
      if (out.length === RECOMMENDATIONS) break
    }
    return out
  }
  const served = rankMaterials(snapshot, seed, { ...options, engine: engine === 'vector' ? 'vector' : 'rules' })
  const shown = pick(served)
  if (engine === 'shadow') {
    // 影子：给学生看的仍是旧规则；向量排序只记日志（材料编号和相似度，不记账号和作答）。
    try {
      const shadow = rankMaterials(snapshot, seed, { ...options, engine: 'vector' })
      if (shadow.ranker !== 'rules') {
        const keys = list => list.map(candidate => materialKey(candidate.material.paperId, candidate.material.segmentId))
        logEvent('listening_rec_shadow', {
          seed: materialKey(seed.material.paperId, seed.material.segmentId), focus, mode,
          ranker: shadow.ranker, shown: keys(shown),
          vector: pick(shadow).map(candidate => ({ key: materialKey(candidate.material.paperId, candidate.material.segmentId), similarity: candidate.similarity })),
        })
      }
    } catch (error) {
      logEvent('listening_rec_shadow_failed', { error: String(error?.message || error).slice(0, 200) })
    }
  }
  const materials = shown.map(({ material, reasons }) => ({
    paperId: material.paperId, segmentId: material.segmentId, paperTitle: material.paperTitle,
    questionNumbers: material.questionIds.map(id => Number(id.split(':').at(-1))),
    topic: material.topic, reasons,
  }))
  return {
    available: true,
    mode,
    ranker: served.ranker,
    seed: {
      stemType: { id: seed.stemType, label: STEM_TYPES[seed.stemType] },
      trap: seed.trap ? { id: seed.trap, label: TRAP_TYPES[seed.trap] } : null,
    },
    trapMisses,
    materials,
  }
}

function mistakes({ context }) {
  const snapshot = context.listeningRecLabelStore?.getSnapshot()
  const items = withUserDb(context, true, (db, userId) => currentMistakes(db, userId))
  const titles = new Map((snapshot?.materials ?? []).map(material => [material.paperId, material.paperTitle]))
  const groups = new Map()
  for (const item of items) {
    const trap = trapOf(snapshot, item)
    const key = trap ?? 'unlabelled'
    if (!groups.has(key)) {
      groups.set(key, {
        trap: trap ? { id: trap, label: TRAP_TYPES[trap], hint: TRAP_HINTS[trap] } : null,
        items: [],
      })
    }
    const stemType = snapshot?.labels.get(item.paperId)?.questions[item.questionId]?.stemType
    const { dictation, ...rest } = item
    groups.get(key).items.push({
      ...rest,
      cause: dictation ? { id: dictation.cause, label: DICTATION_CAUSES[dictation.cause], hint: DICTATION_CAUSE_HINTS[dictation.cause] } : null,
      paperTitle: titles.get(item.paperId) ?? null,
      questionNo: Number(item.questionId.split(':').at(-1)),
      stemType: stemType ? { id: stemType, label: STEM_TYPES[stemType] } : null,
    })
  }
  // 最常掉的坑排前面；「其他」和没标的放最后。
  const rank = group => (!group.trap ? 2 : group.trap.id === 'other' ? 1 : 0)
  return {
    total: items.length,
    groups: [...groups.values()].sort((a, b) => rank(a) - rank(b) || b.items.length - a.items.length),
  }
}

function recommendedMaterial({ context, url }) {
  const paperId = url.searchParams.get('paperId') ?? ''
  const segmentId = url.searchParams.get('segmentId') ?? ''
  if (!PAPER_ID_PATTERN.test(paperId) || !SEGMENT_ID_PATTERN.test(segmentId)) throw invalid('缺少材料或参数不对。')
  const snapshot = context.listeningRecLabelStore?.getSnapshot()
  const material = snapshot?.materials.find(entry => entry.paperId === paperId && entry.segmentId === segmentId)
  const unavailable = () => requestError(404, 'LISTENING_REC_MATERIAL_UNAVAILABLE', '这段材料暂时打不开。')
  if (!material) throw unavailable()
  const projection = createListeningNotebookProjection(context)
  const entries = material.questionIds.map(id => projection.presentCurrent({ paperId, groupId: material.groupId, questionId: id }))
  // 推荐出来就要能直接练：录音、题都得在当前发布版本里对得上。
  if (entries.some(entry => !entry?.audio || entry.audio.segmentId !== segmentId
    || entry.publication.sourceAssetVersion !== snapshot.labels.get(paperId)?.sourceAssetVersion)) throw unavailable()
  return { entries }
}

/** 我的错题点开一道：按题找它所在的那段录音，取当前发布版本里这一段的全部题。不看推荐标签，没标签的卷也能打开。 */
function mistakeMaterial({ context, url }) {
  const paperId = url.searchParams.get('paperId') ?? ''
  const groupId = url.searchParams.get('groupId') ?? ''
  const questionId = url.searchParams.get('questionId') ?? ''
  if (!PAPER_ID_PATTERN.test(paperId) || !groupId || groupId.length > 200 || !QUESTION_ID_PATTERN.test(questionId)) {
    throw invalid('缺少错题或参数不对。')
  }
  const unavailable = () => requestError(404, 'LISTENING_REC_MATERIAL_UNAVAILABLE', '这道题暂时打不开。')
  const projection = createListeningNotebookProjection(context)
  const seed = projection.presentCurrent({ paperId, groupId, questionId })
  if (!seed?.audio?.segmentId) throw unavailable()
  const { segmentId, questionNumbers } = seed.audio
  const entries = questionNumbers.map(no => `question:listening:${no}`)
    .map(id => id === questionId ? seed : projection.presentCurrent({ paperId, groupId, questionId: id }))
  if (entries.some(entry => !entry?.audio || entry.audio.segmentId !== segmentId)) throw unavailable()
  return { entries }
}

async function uploadLabels({ request, response, match, context }) {
  const session = context.session
  // v2（按内容指纹）由导题账号送审后上传，也允许 Owner；v1（按版本号和字母）只留给 Owner 离线回填。
  // 导题账号的路由白名单在 server/api.mjs importAgentAccountRouteAllowed。
  const owner = session?.role === 'owner' && session?.accountKind === 'human'
  const importAgent = session?.accountKind === 'import_agent'
  if (context.authMode === 'enforced' && !owner && !importAgent) {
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
  if (context.authMode === 'enforced' && !owner && body?.schemaVersion !== LISTENING_REC_LABELS_V2_SCHEMA) {
    context.sendJson(response, 403, { error: '导题账号只能上传 v2 标签' })
    return
  }
  try {
    context.sendJson(response, 200, { ok: true, ...context.listeningRecLabelStore.writePaperLabels(paperId, body) })
  } catch (error) {
    const status = error.status || 500
    context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
  }
}

export function createListeningRecRoutes() {
  return [
    userRoute('POST', /^\/api\/listening-attempts$/, saveAttempts, { json: true }),
    userRoute('GET', /^\/api\/listening-recommendations$/, recommendations),
    userRoute('GET', /^\/api\/listening-recommendations\/material$/, recommendedMaterial),
    userRoute('GET', /^\/api\/listening-mistakes$/, mistakes),
    userRoute('GET', /^\/api\/listening-mistakes\/material$/, mistakeMaterial),
    userRoute('POST', /^\/api\/listening-dictations$/, saveDictation, { json: true }),
    defineRoute('PUT', /^\/api\/listening-rec-labels\/([^/]+)$/, uploadLabels),
  ]
}
