// 听力「再练同类」接口（Spec v2 第一刀）：
//   POST /api/listening-attempts             核对答案后记作答
//   GET  /api/listening-recommendations      按一道错题推 3 段同类材料（mode=new 只推没做过的，mode=seen 只在做过的里挑）
//   GET  /api/listening-recommendations/material  学生点「练这段 / 加入题本」时再取那一段的题和录音
//   GET  /api/listening-materials            手机上找题：按问法 + 长短 + 话题翻全库材料（finder.mjs）
//   GET  /api/listening-mistakes             我的错题（第二刀）：还没练会的题，按掉进的坑分组；另给练会了的（口径见 mistakeBook.mjs）
//   GET  /api/listening-mistakes/material    点开一道错题时取它那一段（不依赖推荐标签）
// 推荐列表只用离线快照 + 发布表查版本（毫秒级）；完整读卷每卷约 1 秒、同步，只在学生点开那一段时读一卷。
//   PUT  /api/listening-rec-labels/:paperId  上传一卷的陷阱和证据词组标签（v2 按内容指纹：导题账号或 Owner；v1 只限 Owner）
//   GET  /api/listening-rec-labels/:paperId  这一卷还缺标签的题（Owner 或导题账号，BUB-626）
// 底座 A（2026-12-10）：作答带 clientId / session，写入后同一事务按日志重算派生状态；读的接口只读状态表。
//   POST /api/listening-sessions             只记一次练习（伴听 replay 只听、今日听力进场）
//   GET  /api/listening-progress/units       材料进度：?notebookId= 或 ?keys=paperId|segmentId,…（≤50）
//   GET  /api/listening-skills               技能格（设问类型、陷阱、错因）
//   POST /api/listening-dictation-results    学生听写一句的结果（/api/listening-dictations 是老师的听写单）
//   GET  /api/listening-recommendations?stemType=…&mode=new  不带种子题，按设问类型练新题
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'
import { prepareBodyCanonicalTargets } from '../paper-canonical/routeCanonicalTargets.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { assertStudyOwner } from '../auth/requestOwner.mjs'
import { createListeningNotebookProjection } from '../listening-notebook/projection.mjs'
import { requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { STEM_TYPES, TRAP_HINTS, TRAP_TYPES } from '../../shared/listening-rec/taxonomy.mjs'
import { LISTENING_REC_LABELS_V2_SCHEMA } from '../../shared/listening-rec/recLabels.mjs'
import { SESSION_ENTRIES, recordAttemptBatch, recordDictation, recordSession } from './attempts.mjs'
import { attemptedMaterials, ensureFreshState, labelLookup, labelsVersionOf, notebookUnits, skillStates, unitStates, weaknessOf } from './state.mjs'
import { optionFingerprint, questionFingerprint } from '../../shared/content-fingerprint/fingerprint.mjs'
import { DICTATION_CAUSE_HINTS, DICTATION_CAUSES, DICTATION_WORD_KINDS, dictationCause } from '../../shared/listening-rec/dictation.mjs'
import { sharedGaokaoVocabulary } from '../paper-dictionary/gaokao.mjs'
import { MATERIAL_LENGTHS, findMaterials } from './finder.mjs'
import { mistakeBook } from './mistakeBook.mjs'
import { materialKey, rankByStemType, rankMaterials, seedOf } from './rank.mjs'
import { logEvent } from '../observability.mjs'
import { clamGrantFor, grantClam, grantStudyDay, keepsakeEligible, requestTimeZone } from '../my-space/keepsakes.mjs'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const QUESTION_ID_PATTERN = /^question:listening:\d{1,3}$/
const SEGMENT_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,127}$/
const MAX_ATTEMPTS = 20
const LABEL_UPLOAD_MAX_BYTES = 200_000
const RECOMMENDATIONS = 3
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const FINGERPRINT = /^[0-9a-f]{16}$/
const MAX_UNIT_KEYS = 50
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
    const { paperId, groupId, questionId, sourceAssetVersion, publicationDigest, choice, marked = false, clientId = null } = item || {}
    if (typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)
      || typeof groupId !== 'string' || !groupId || typeof questionId !== 'string' || !QUESTION_ID_PATTERN.test(questionId)
      || !Number.isSafeInteger(sourceAssetVersion) || sourceAssetVersion < 1
      || typeof publicationDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(publicationDigest)
      || !(choice === null || (typeof choice === 'string' && /^[A-D]$/.test(choice))) || typeof marked !== 'boolean'
      || !(clientId === null || (typeof clientId === 'string' && UUID.test(clientId)))) {
      throw invalid('作答缺少精确的试卷版本、题目或选项。')
    }
    return { paperId, groupId, questionId, sourceAssetVersion, publicationDigest, choice, marked, clientId }
  })
}

const isTime = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))

/** 练习的元数据（客户端生成 id）。只认这些字段，别的丢掉。 */
function sessionInput(input, { required = false } = {}) {
  if (input == null && !required) return null
  const { id, entry, paperId, segmentId = null, notebookId = null, startedAt = null, checkedAt = null, plays = null,
    unlimited = null, revealed = null, device = null } = input || {}
  const count = value => value === null || (Number.isSafeInteger(value) && value >= 0 && value <= 999)
  const flag = value => value === null || typeof value === 'boolean'
  if (typeof id !== 'string' || !UUID.test(id) || !SESSION_ENTRIES.includes(entry)
    || typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)
    || !(segmentId === null || (typeof segmentId === 'string' && SEGMENT_ID_PATTERN.test(segmentId)))
    || !(notebookId === null || (typeof notebookId === 'string' && notebookId.length <= 64))
    || !(startedAt === null || isTime(startedAt)) || !(checkedAt === null || isTime(checkedAt))
    || !count(plays) || !flag(unlimited) || !flag(revealed) || !(device === null || ['narrow', 'wide'].includes(device))) {
    throw invalid('练习信息不对。')
  }
  return { id, entry, paperId, unitId: segmentId, notebookId, startedAt, checkedAt, plays, unlimited, revealed, device }
}

/** 推荐标签快照、它的版本和按题查标签的函数：写入和读取用同一份，派生状态才对得上。 */
function labelsOf(context) {
  const snapshot = context.listeningRecLabelStore?.getSnapshot() ?? null
  return { snapshot, labelOf: labelLookup(snapshot), labelsVersion: labelsVersionOf(snapshot) }
}

/** 只读打开用户库；这个人的派生状态过期（规则或标签变了）时先重算一次。 */
function withFreshState(context, snapshot, action) {
  return withUserDb(context, true, (db, userId) => {
    ensureFreshState(db, userId, snapshot, () => context.openUserDatabase({ readOnly: false }))
    return action(db, userId)
  })
}

function signedIn(context) {
  return context.session?.accountKind === 'human' && ['owner', 'member'].includes(context.session.role)
}

function userRoute(method, pattern, handle, { json = false, canonicalTargets = null, inputTargets = null } = {}) {
  return defineRoute(method, pattern, async ({ request, response, context, url }) => {
    response.setHeader('cache-control', 'private, no-store')
    if (!signedIn(context)) {
      context.sendJson(response, 401, { error: 'not_authenticated' })
      return
    }
    try {
      if (method !== 'GET') {
        assertSameOrigin(request, { publicOrigin: context.paperTranslation?.config?.publicOrigin })
        assertStudyOwner(request, context)
      }
      let input
      if (json) {
        assertJsonContentType(request)
        try { input = await context.readJsonBody(request, { maxBytes: 50_000 }) }
        catch (error) {
          if (error.message !== 'Invalid JSON body') throw error
          throw invalid('请求正文不是有效的 JSON。')
        }
      }
      // BUB-554: papers named only by the body are validated in the worker first.
      if (inputTargets) await prepareBodyCanonicalTargets(context, bodyTargets(inputTargets, input))
      context.sendJson(response, 200, await handle({ request, context, input, url }))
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

function bodyTargets(inputTargets, input) {
  try {
    return inputTargets(input) ?? []
  } catch {
    return []
  }
}

function withUserDb(context, readOnly, action) {
  const db = context.openUserDatabase({ readOnly })
  try { return action(db, context.resolveDataUserId(context)) } finally { db.close() }
}

/** 一道题的作答配上现在这一版的题面和答案。自己记的错题选的其实是正确答案时只回 correct。 */
function resolveAttempt(projection, item) {
  const { choice: sentChoice, marked, clientId, ...requested } = item
  const { question, audio, material, source, choice, paperTitle } = projection.attemptSelection(requested, sentChoice)
  const chosen = choice ? question.options.find(option => option.label === choice) : null
  if (choice && !chosen) throw invalid('所选选项不属于这道题。')
  const segmentId = audio?.segmentId ?? material?.segmentId
  if (!segmentId) throw requestError(409, 'LISTENING_REC_SEGMENT_UNAVAILABLE', '这道题找不到对应的录音段。')
  const { answer, stem, options, questionNo } = question
  // 自己记的错题（考完在整卷页记）：选的其实是正确答案就不记，告诉学生是哪几道；选「忘了」也算错题。
  if (marked && choice && choice === answer) return { correct: true }
  return {
    attempt: {
      ...source, segmentId, choice, marked, clientId, correct: marked ? false : choice && answer ? choice === answer : null,
      // 指纹由服务器按当前发布版本的题面算，不信客户端。
      contentFp: questionFingerprint({ family: 'listening', stem, options }),
      choiceFp: chosen ? optionFingerprint(chosen.text) : null,
    },
    detail: { paperTitle, questionNo },
  }
}

function saveAttempts({ request, context, input }) {
  const items = attemptItems(input)
  const session = sessionInput(input?.session)
  if (input?.occurredAt !== undefined && !isTime(input.occurredAt)) throw invalid('作答时间不对。')
  const projection = createListeningNotebookProjection(context)
  const attempts = []
  const details = []
  const answeredCorrectly = []
  const skipped = []
  let refusal = null
  for (const item of items) {
    try {
      const { correct, attempt, detail } = resolveAttempt(projection, item)
      if (correct) answeredCorrectly.push(item.questionId)
      else {
        attempts.push(attempt)
        details.push(detail)
      }
    } catch (error) {
      // 核对后记的作答：题改过或没了只跳过这一道，同一批别的照记。自己记错题时学生在等结果，照旧整批退回，让 TA 刷新。
      if (!error.status || error.status >= 500 || item.marked) throw error
      refusal ??= error
      skipped.push(item.questionId)
      console.warn(`[listening-attempts] skipped ${item.paperId} ${item.questionId}: ${error.code}`)
    }
  }
  if (skipped.length === items.length) throw refusal
  if (session && attempts.some(item => item.paperId !== session.paperId)) throw invalid('一次练习只能是同一套卷。')
  const { labelOf, labelsVersion } = labelsOf(context)
  const { recorded, duplicates } = attempts.length
    ? withUserDb(context, false, (db, userId) => recordAttemptBatch(db, userId, attempts, {
      occurredAt: input?.occurredAt, session, labelOf, labelsVersion,
      now: new Date().toISOString(),
    }))
    : { recorded: 0, duplicates: 0 }
  // 小海湾：在更早的某一天做错过、今天在网站上做对了，递一只敲开的蛤（每题一辈子一只，一天最多一只）。
  // 在作答记下之后另开一次库，发放失败不影响作答。
  if (recorded && keepsakeEligible(context)) {
    const timeZone = requestTimeZone(request)
    const now = new Date()
    try {
      withUserDb(context, false, (db, userId) => {
        const candidates = attempts.map((attempt, index) => ({
          ...attempt,
          paperTitle: details[index].paperTitle,
          label: details[index].questionNo ? `听力第 ${details[index].questionNo} 题` : '',
        }))
        const grant = clamGrantFor(db, userId, candidates, { now, timeZone })
        if (grant) grantClam(db, userId, grant, { now, timeZone })
      })
    } catch (error) {
      console.warn(`[keepsakes] clam skipped: ${error?.message ?? error}`)
    }
    // 小海湾花田：今天做过听力题。
    grantStudyDay(context, request, context.resolveDataUserId(context), 'listen')
  }
  return { recorded, duplicates, answeredCorrectly, ...(skipped.length ? { skipped } : {}) }
}

/** 和 shared/listening-rec/dictation.mjs 切出来的词对得上：1,500、3.50、p.m 都是一个词。 */
export const DICTATION_WORD = /^[\p{L}\p{N}][\p{L}\p{N}'’‘ʼ.,-]{0,39}$/u
const MAX_DICTATION_WORDS = 120

function dictationInput(input) {
  const { id = null, paperId, questionId, sourceAssetVersion, mode, asked, correct, missed, unknown = [],
    clientId = null, sessionId = null, contentFp = null, occurredAt = null } = input || {}
  const count = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_DICTATION_WORDS
  if ((id !== null && (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)))
    || typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)
    || typeof questionId !== 'string' || !QUESTION_ID_PATTERN.test(questionId)
    || !Number.isSafeInteger(sourceAssetVersion) || sourceAssetVersion < 1
    || !['sentence', 'blanks'].includes(mode) || !count(asked) || !count(correct) || correct > asked
    || !Array.isArray(missed) || missed.length > MAX_DICTATION_WORDS || !Array.isArray(unknown) || unknown.length > MAX_DICTATION_WORDS
    || missed.some(item => typeof item?.word !== 'string' || !DICTATION_WORD.test(item.word) || !Object.hasOwn(DICTATION_WORD_KINDS, item.kind))
    || unknown.some(word => typeof word !== 'string' || !missed.some(item => item.word === word))
    || !(clientId === null || (typeof clientId === 'string' && UUID.test(clientId)))
    || !(sessionId === null || (typeof sessionId === 'string' && UUID.test(sessionId)))
    || !(contentFp === null || (typeof contentFp === 'string' && FINGERPRINT.test(contentFp)))
    || !(occurredAt === null || isTime(occurredAt))) {
    throw invalid('听写结果缺少题目、版本或词。')
  }
  return { id, paperId, questionId, sourceAssetVersion, mode, asked, correct,
    missed: missed.map(({ word, kind }) => ({ word, kind })), unknown: [...new Set(unknown)], clientId, sessionId, contentFp, occurredAt }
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
  const { labelOf, labelsVersion } = labelsOf(context)
  const id = withUserDb(context, false, (db, userId) => {
    // 对照后点「不认识」用同一个 clientId 再存一次，改的是同一条。先前那次有没有传到、断没断过网都一样。
    const saved = dictation.clientId ? db.prepare('SELECT id, source_asset_version AS sourceAssetVersion FROM listening_dictations WHERE user_id = ? AND client_id = ?')
      .get(userId, dictation.clientId) : null
    // 错题上的错因只认和作答同一版的听写：断网补发时那次作答可能记在重新发布后的版本上，跟着它走。
    const checked = !saved && dictation.sessionId ? db.prepare(`SELECT source_asset_version AS sourceAssetVersion FROM listening_attempts INDEXED BY idx_listening_attempts_question
      WHERE user_id = ? AND family = 'listening' AND paper_id = ? AND question_id = ? AND session_id = ? LIMIT 1`)
      .get(userId, dictation.paperId, dictation.questionId, dictation.sessionId) : null
    return recordDictation(db, userId, { ...dictation, ...checked, ...saved, cause }, new Date().toISOString(), { labelOf, labelsVersion })
  })
  return { id, cause: { id: cause, label: DICTATION_CAUSES[cause], hint: DICTATION_CAUSE_HINTS[cause] } }
}

/** 这道错题选的错项掉进了哪类坑：派生状态里按题目指纹 + 所选项文字指纹算好的（卷子重发、选项换序都还对得上）。 */
function trapOf(item) {
  return item.trap && Object.hasOwn(TRAP_TYPES, item.trap) ? item.trap : null
}

function materialView(material, reasons) {
  return {
    paperId: material.paperId, segmentId: material.segmentId, paperTitle: material.paperTitle,
    questionNumbers: material.questionIds.map(id => Number(id.split(':').at(-1))),
    topic: material.topic, reasons,
  }
}

/** 这个账号读得到、且标签和当前发布版本是同一版的卷才算（卷子刚重发、快照缓存还没过期时不推）。 */
function readablePapers(snapshot) {
  const reader = requestPublicationReader()
  const known = new Map()
  return id => {
    if (!known.has(id)) {
      const row = reader?.resolveReadablePublication(id)
      known.set(id, Boolean(row && row.source_asset_version === snapshot.labels.get(id)?.sourceAssetVersion))
    }
    return known.get(id)
  }
}

/** 不带种子题：按设问类型练新题（最弱陷阱加分、话题和卷子打散）。 */
function recommendationsByStem({ context, stemType, mode }) {
  const { snapshot } = labelsOf(context)
  if (!snapshot) return { available: false, mode, seed: null, materials: [] }
  const readable = readablePapers(snapshot)
  const { attempted, trapWeakness, userId } = withFreshState(context, snapshot, (db, id) => ({
    attempted: attemptedMaterials(db, id), trapWeakness: weaknessOf(db, id, 'trap'), userId: id,
  }))
  const materials = []
  for (const candidate of rankByStemType(snapshot, stemType, { mode, attempted, trapWeakness, limit: RECOMMENDATIONS, salt: userId })) {
    if (!readable(candidate.material.paperId)) continue
    materials.push(materialView(candidate.material, candidate.reasons))
    if (materials.length === RECOMMENDATIONS) break
  }
  return { available: true, mode, seed: { stemType: { id: stemType, label: STEM_TYPES[stemType] }, trap: null }, trapMisses: 0, materials }
}

function recommendations({ request, context, url }) {
  const paperId = url.searchParams.get('paperId') ?? ''
  const questionId = url.searchParams.get('questionId') ?? ''
  const choice = url.searchParams.get('choice') || null
  const mode = url.searchParams.get('mode') ?? 'new'
  const focus = url.searchParams.get('focus') ?? 'similar'
  const stemType = url.searchParams.get('stemType')
  if (stemType !== null && !paperId && !questionId) {
    if (!Object.hasOwn(STEM_TYPES, stemType) || !['new', 'seen'].includes(mode)) throw invalid('设问类型或参数不对。')
    return recommendationsByStem({ context, stemType, mode })
  }
  if (!PAPER_ID_PATTERN.test(paperId) || !QUESTION_ID_PATTERN.test(questionId)
    || (choice !== null && !/^[A-D]$/.test(choice)) || !['new', 'seen'].includes(mode) || !['similar', 'trap'].includes(focus)) {
    throw invalid('缺少种子题或参数不对。')
  }
  const { snapshot } = labelsOf(context)
  const seed = snapshot && seedOf(snapshot, { paperId, questionId, choice })
  if (!seed) return { available: false, mode, seed: null, materials: [] }
  const readable = readablePapers(snapshot)
  if (!readable(paperId)) return { available: false, mode, seed: null, materials: [] }
  const { attempted, mistakes, weakness } = withFreshState(context, snapshot, (db, userId) => ({
    attempted: attemptedMaterials(db, userId),
    mistakes: seed.trap ? mistakeBook(db, userId, { timeZone: requestTimeZone(request), labelOf: labelLookup(snapshot) }).open : [], weakness: weaknessOf(db, userId, 'stem'),
  }))
  // 同一类坑现在还错着几道（这一道 + 别的题；这一道的作答可能还在路上，不从库里数它）：到 2 道起，核对页温和提示一次。
  const trapMisses = seed.trap ? 1 + mistakes.filter(item => !(item.paperId === paperId && item.questionId === questionId)
    && trapOf(item) === seed.trap).length : 0
  const engine = listeningTopicEngine(context.listeningTopicEngine)
  const options = { mode, attempted, limit: RECOMMENDATIONS, sameTrapOnly: focus === 'trap', weakness }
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
  const materials = shown.map(candidate => materialView(candidate.material, candidate.reasons))
  return {
    available: true,
    mode,
    seed: {
      stemType: { id: seed.stemType, label: STEM_TYPES[seed.stemType] },
      trap: seed.trap ? { id: seed.trap, label: TRAP_TYPES[seed.trap] } : null,
    },
    trapMisses,
    materials,
  }
}

const MAX_MISTAKES = 300
const MAX_MASTERED = 50

function mistakes({ request, context }) {
  const { snapshot, labelOf } = labelsOf(context)
  const { open, mastered } = withUserDb(context, true, (db, userId) => mistakeBook(db, userId, { timeZone: requestTimeZone(request), labelOf }))
  const titles = new Map((snapshot?.materials ?? []).map(material => [material.paperId, material.paperTitle]))
  const present = ({ dictation, stemType, trap: _trap, ...rest }) => ({
    ...rest,
    cause: dictation ? { id: dictation.cause, label: DICTATION_CAUSES[dictation.cause], hint: DICTATION_CAUSE_HINTS[dictation.cause] } : null,
    paperTitle: titles.get(rest.paperId) ?? null,
    questionNo: Number(rest.questionId.split(':').at(-1)),
    stemType: stemType ? { id: stemType, label: STEM_TYPES[stemType] } : null,
  })
  const groups = new Map()
  for (const item of open.slice(0, MAX_MISTAKES)) {
    const trap = trapOf(item)
    const key = trap ?? 'unlabelled'
    if (!groups.has(key)) {
      groups.set(key, {
        trap: trap ? { id: trap, label: TRAP_TYPES[trap], hint: TRAP_HINTS[trap] } : null,
        items: [],
      })
    }
    groups.get(key).items.push(present(item))
  }
  // 最常掉的坑排前面；「其他」和没标的放最后。
  const rank = group => (!group.trap ? 2 : group.trap.id === 'other' ? 1 : 0)
  return {
    total: open.length,
    groups: [...groups.values()].sort((a, b) => rank(a) - rank(b) || b.items.length - a.items.length),
    mastered: mastered.slice(0, MAX_MASTERED).map(present),
    masteredTotal: mastered.length,
  }
}

const MAX_FOUND = 40

/** 手机上找题。notebooks：已经收了这一段全部题的题本，页面写「已在「周练」」。 */
function materials({ context, url }) {
  const query = name => url.searchParams.get(name)
  const stemType = query('stemType') ?? ''
  const length = query('length')
  const theme = query('theme')
  const after = query('after')
  const limit = Number(query('limit') ?? 20)
  if (!Object.hasOwn(STEM_TYPES, stemType) || (length !== null && !MATERIAL_LENGTHS.includes(length))
    || (theme !== null && (!theme || theme.length > 40)) || (after !== null && !/^[0-9a-f]{8}~.{3,260}$/.test(after))
    || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_FOUND || ![null, '1'].includes(query('seen'))) throw invalid('找题的条件不对。')
  const { snapshot } = labelsOf(context)
  if (!snapshot) return { available: false, total: 0, otherTotal: 0, next: null, facets: { lengths: {}, themes: [] }, materials: [] }
  return withFreshState(context, snapshot, (db, userId) => {
    const found = findMaterials(snapshot, { stemType, length, theme, after, limit, seen: query('seen') === '1',
      attempted: attemptedMaterials(db, userId), readable: readablePapers(snapshot), salt: userId })
    const paperIds = [...new Set(found.materials.map(material => material.paperId))]
    const held = new Map()
    const names = new Map()
    if (paperIds.length) {
      for (const row of db.prepare(`SELECT n.id, n.name, i.paper_id, i.question_id FROM listening_notebooks n
        JOIN listening_notebook_items i ON i.notebook_id = n.id AND i.removed_at IS NULL
        WHERE n.user_id = ? AND i.paper_id IN (${paperIds.map(() => '?').join(', ')}) ORDER BY n.updated_at DESC, n.id`).all(userId, ...paperIds)) {
        names.set(row.id, row.name)
        const key = `${row.paper_id}|${row.question_id}`
        held.set(key, (held.get(key) ?? new Set()).add(row.id))
      }
    }
    return { available: true, ...found, materials: found.materials.map(material => ({
      ...materialView(material, []), length: material.length,
      notebooks: [...names].filter(([id]) => material.questionIds.every(questionId => held.get(`${material.paperId}|${questionId}`)?.has(id)))
        .map(([id, name]) => ({ id, name })),
    })) }
  })
}

function saveSession({ context, input }) {
  const session = sessionInput(input, { required: true })
  if (!session.unitId) throw invalid('练习缺少材料段。')
  const { labelsVersion } = labelsOf(context)
  const recorded = withUserDb(context, false, (db, userId) => recordSession(db, userId, session, { labelsVersion }))
  return { recorded }
}

/** 材料进度。?notebookId= 取这本题本里每题所在的段（notebookUnits）；或 ?keys=paperId|segmentId,…。 */
function unitProgress({ context, url }) {
  const notebookId = url.searchParams.get('notebookId')
  const keys = url.searchParams.get('keys')
  const { snapshot } = labelsOf(context)
  if (notebookId !== null) {
    if (!notebookId || notebookId.length > 64) throw invalid('题本编号不对。')
    return withFreshState(context, snapshot, (db, userId) => {
      const owned = db.prepare('SELECT 1 FROM listening_notebooks WHERE id = ? AND user_id = ?').get(notebookId, userId)
      if (!owned) throw requestError(404, 'LISTENING_NOTEBOOK_NOT_FOUND', '题本不存在。')
      const { items, units } = notebookUnits(db, userId, snapshot, { notebookId })
      return {
        units: Object.fromEntries(units),
        items: Object.fromEntries(items.filter(item => units.has(item.unit)).map(item => [item.id, item.unit])),
      }
    })
  }
  const parsed = String(keys ?? '').split(',').filter(Boolean).map(key => {
    const [paperId, unitId, extra] = key.split('|')
    if (extra !== undefined || !PAPER_ID_PATTERN.test(paperId ?? '') || !SEGMENT_ID_PATTERN.test(unitId ?? '')) throw invalid('材料键不对。')
    return { paperId, unitId }
  })
  if (!parsed.length || parsed.length > MAX_UNIT_KEYS) throw invalid(`一次查 1 到 ${MAX_UNIT_KEYS} 段材料。`)
  return withFreshState(context, snapshot, (db, userId) => ({ units: Object.fromEntries(unitStates(db, userId, parsed)) }))
}

function skills({ context }) {
  const { snapshot } = labelsOf(context)
  return withFreshState(context, snapshot, (db, userId) => skillStates(db, userId))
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

// GET：一卷当前听力题里哪些还没有标签（导题完工单用，BUB-626），不给标签内容。
function readLabels({ response, match, context }) {
  const session = context.session
  if (context.authMode === 'enforced' && session?.role !== 'owner' && session?.accountKind !== 'import_agent') {
    context.sendJson(response, 403, { error: 'forbidden' })
    return
  }
  if (!context.listeningRecLabelStore) {
    context.sendJson(response, 503, { error: '听力推荐标签存储未启用' })
    return
  }
  try {
    context.sendJson(response, 200, context.listeningRecLabelStore.readPaperLabels(decodeURIComponent(match[1])))
  } catch (error) {
    const status = error instanceof URIError ? 400 : error.status || 500
    context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
  }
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

// BUB-554: the material and attempt routes present questions from their papers'
// current publications (createListeningNotebookProjection); a cold one would be
// validated on the main thread. Declared here so the worker validates it first.
function queryPaperTarget({ context, url }) {
  if (!signedIn(context)) return []
  const paperId = url.searchParams.get('paperId') ?? ''
  return PAPER_ID_PATTERN.test(paperId) ? [{ paperId, consumerId: 'screen' }] : []
}

function itemPaperTargets(input) {
  return (Array.isArray(input?.items) ? input.items.slice(0, MAX_ATTEMPTS) : [])
    .filter(item => typeof item?.paperId === 'string' && PAPER_ID_PATTERN.test(item.paperId))
    .flatMap(({ paperId, sourceAssetVersion, publicationDigest }) => {
      const target = { paperId, consumerId: 'screen' }
      if (!Number.isSafeInteger(sourceAssetVersion) || typeof publicationDigest !== 'string') return [target]
      // 作答时那一版已经不是现在这一版：对题目要读它，也先在 worker 里备好。
      const reader = requestPublicationReader()
      const version = reader?.resolveReadableBinding(paperId, sourceAssetVersion, publicationDigest)?.version_name
      return version && version !== reader.resolveReadablePublication(paperId)?.version_name ? [target, { ...target, version }] : [target]
    })
}

export function createListeningRecRoutes() {
  return [
    userRoute('POST', /^\/api\/listening-attempts$/, saveAttempts, { json: true, inputTargets: itemPaperTargets }),
    userRoute('GET', /^\/api\/listening-recommendations$/, recommendations),
    userRoute('GET', /^\/api\/listening-recommendations\/material$/, recommendedMaterial, { canonicalTargets: queryPaperTarget }),
    userRoute('GET', /^\/api\/listening-materials$/, materials),
    userRoute('GET', /^\/api\/listening-mistakes$/, mistakes),
    userRoute('GET', /^\/api\/listening-progress\/units$/, unitProgress),
    userRoute('GET', /^\/api\/listening-skills$/, skills),
    userRoute('POST', /^\/api\/listening-sessions$/, saveSession, { json: true }),
    userRoute('GET', /^\/api\/listening-mistakes\/material$/, mistakeMaterial, { canonicalTargets: queryPaperTarget }),
    userRoute('POST', /^\/api\/listening-dictation-results$/, saveDictation, { json: true }),
    defineRoute('GET', /^\/api\/listening-rec-labels\/([^/]+)$/, readLabels),
    defineRoute('PUT', /^\/api\/listening-rec-labels\/([^/]+)$/, uploadLabels),
  ]
}
