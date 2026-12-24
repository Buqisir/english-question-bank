// 今日听力和伴听连播的接口（听力题本后续规划 E 部分）：
//   GET  /api/listening-today?tz=          今天的三项：新材料、到期听写、重听；各自是否做完
//   POST /api/listening-today/dictation-cards   做完一句证据句听写后，把这句放进复习排程（单词复习的 FSRS，source=listening）
//   GET  /api/listening-replay/recent      伴听连播「做过的材料」：最近做过题的材料，新的在前
//   GET  /api/listening-replay/attempted   做过题的材料键（卷|段），题本连播用它只放做过的
// 都只读用户库里这个人的作答和离线标签快照；只有点开某一段时才读卷（复用「我的错题」的取段接口）。
import { defineRoute } from '../router/index.mjs'
import { prepareBodyCanonicalTargets } from '../paper-canonical/routeCanonicalTargets.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { assertStudyOwner } from '../auth/requestOwner.mjs'
import { createListeningNotebookProjection } from '../listening-notebook/projection.mjs'
import { requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { timeServerPhase } from '../serverTiming.mjs'
import { materialKey } from '../listening-rec/rank.mjs'
import { localDay, planToday } from './plan.mjs'
import { paperName } from '../../shared/paper-title/shortPaperTitle.mjs'
import { viewerFromContext } from '../vocabulary-notebook/runtime.mjs'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const QUESTION_ID_PATTERN = /^question:listening:\d{1,3}$/
const SENTENCE_ID_PATTERN = /^[A-Za-z0-9:_.-]{1,80}$/
const MAX_SENTENCE_TEXT = 2000
export const TODAY_DICTATIONS = 2
const RECENT_MAX = 60

function requestError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}
const invalid = message => requestError(400, 'LISTENING_TODAY_REQUEST_INVALID', message)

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
        try { input = await context.readJsonBody(request, { maxBytes: 4_000 }) }
        catch (error) {
          if (error.message !== 'Invalid JSON body') throw error
          throw invalid('请求正文不是有效的 JSON。')
        }
      }
      // BUB-554: papers named only by the body are validated in the worker first.
      if (inputTargets) await prepareBodyCanonicalTargets(context, bodyTargets(inputTargets, input))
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
  }, { canonicalTargets })
}

function bodyTargets(inputTargets, input) {
  try {
    return inputTargets(input) ?? []
  } catch {
    return []
  }
}

/** 这个人的全部听力作答（今日听力只看今天之前的；500 人规模每人至多几千行）。 */
function readHistory(context) {
  const db = context.openUserDatabase({ readOnly: true })
  try {
    const userId = context.resolveDataUserId(context)
    const rows = db.prepare(`SELECT paper_id, group_id, question_id, segment_id, choice_label, correct, attempted_at, source
      FROM listening_attempts WHERE user_id = ?`).all(userId)
    return { userId, history: rows.map(row => ({
      paperId: row.paper_id, groupId: row.group_id, questionId: row.question_id, segmentId: row.segment_id,
      choice: row.choice_label, correct: row.correct, attemptedAt: row.attempted_at, source: row.source,
    })) }
  } finally { db.close() }
}

/**
 * 这个账号现在读得到的卷。打了推荐标签的卷还要标签和当前发布版是同一版（刚重发、快照还没更新时不出）；
 * 没打标签的卷只看读不读得到（重听、连播按作答记的段打开，不用标签）。
 */
export function readableFor(snapshot, reader = requestPublicationReader()) {
  return paperId => {
    const row = reader?.resolveReadablePublication(paperId)
    if (!row) return false
    const labels = snapshot?.labels?.get(paperId)
    return !labels || row.source_asset_version === labels.sourceAssetVersion
  }
}

function dictationStep(context, userId, timeZone) {
  const review = context.wordReview
  if (!review) return null
  const viewer = viewerFromContext(context)
  const { reviewedToday = 0 } = review.summary(userId, { learner: 'self', timeZone, sources: 'listening', viewer })
  const left = Math.max(0, TODAY_DICTATIONS - reviewedToday)
  const cards = left ? review.queue(userId, { learner: 'self', timeZone, sources: 'listening', viewer }).cards.slice(0, left) : []
  // 今天一句都没到期、也没做过：这一项不出现（不凑数）。
  if (!cards.length && !reviewedToday) return null
  return {
    target: Math.min(TODAY_DICTATIONS, reviewedToday + cards.length),
    doneCount: Math.min(TODAY_DICTATIONS, reviewedToday),
    cards: cards.map(card => ({ id: card.id, sentence: card.sentence, anchor: card.source.anchor, label: card.source.label,
      isNew: card.isNew, next: card.next })),
  }
}

export function buildToday(context, { timeZone, now = new Date() } = {}) {
  const { dayKey, dayStart, timeZone: zone } = localDay(now, timeZone)
  const { userId, history } = timeServerPhase('today_history', () => readHistory(context))
  const snapshot = context.listeningRecLabelStore?.getSnapshot() ?? { materials: [], labels: new Map() }
  const plan = timeServerPhase('today_plan', () => planToday({ snapshot, history, dayStart, dayKey, userKey: userId, readable: readableFor(snapshot) }))
  const dictation = timeServerPhase('today_dictation', () => dictationStep(context, userId, zone))
  const items = [
    plan.fresh && { kind: 'fresh', ...plan.fresh },
    dictation && { kind: 'dictation', ...dictation, done: dictation.doneCount >= dictation.target },
    plan.replay && { kind: 'replay', ...plan.replay },
  ].filter(Boolean)
  return {
    dayKey,
    weakest: plan.weakest && { id: plan.weakest.id, label: plan.weakest.label },
    items,
    total: items.length,
    remaining: items.filter(item => !item.done).length,
    // 最近一次听力作答：个人空间「今天」按最近动过排各模块时用。
    lastAt: history.reduce((last, row) => (row.attemptedAt > last ? row.attemptedAt : last), '') || null,
  }
}

/**
 * 个人空间「今天」一栏的听力那一行：只数数（线程「做个人空间新首页」的 today.rows，每个模块最多一行）。
 * 换掉它的 server/my-space/overview.mjs listeningTodayRow；at 用来和别的模块排序。
 */
export function todayListeningSummary(context, { timeZone, now = new Date() } = {}) {
  const today = buildToday(context, { timeZone, now })
  // 一项都排不出来（没有快照、也没有到期听写）：给 undefined，个人空间退回它原来的听力行。
  if (!today.total) return undefined
  // 做完了就不占「今天」一行（不打卡、不催）。
  if (!today.remaining) return null
  return { module: 'listening', kind: 'due', source: 'listening-today', remaining: today.remaining, total: today.total, at: today.lastAt }
}

const plainText = text => String(text ?? '').replace(/\s+/g, ' ').trim()

/** 听写的是哪一句：断网补发时卷子可能已经重新发布，同一个句子编号换成了别的话，所以给了原文就要原文对得上。 */
function dictatedSentence(sentences, id, text) {
  const byId = sentences.find(item => item.id === id)
  if (text === null || (byId && plainText(byId.en) === plainText(text))) return byId
  return sentences.find(item => plainText(item.en) === plainText(text))
}

async function addDictationCard({ context, input }) {
  const { paperId, questionId, sentenceId, sentenceText = null } = input || {}
  if (typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)
    || typeof questionId !== 'string' || !QUESTION_ID_PATTERN.test(questionId)
    || typeof sentenceId !== 'string' || !SENTENCE_ID_PATTERN.test(sentenceId)
    || !(sentenceText === null || (typeof sentenceText === 'string' && sentenceText.length <= MAX_SENTENCE_TEXT))) throw invalid('缺少听写的句子。')
  if (!context.wordReview) return { added: 0, available: false }
  // 听写只在核对过的题上做：题组按这个人做这道题时记下的取，前端不用另传。
  const db = context.openUserDatabase({ readOnly: true })
  let groupId
  try {
    groupId = db.prepare(`SELECT group_id FROM listening_attempts WHERE user_id = ? AND paper_id = ? AND question_id = ?
      ORDER BY attempted_at DESC LIMIT 1`).get(context.resolveDataUserId(context), paperId, questionId)?.group_id
  } finally { db.close() }
  if (!groupId) throw requestError(404, 'LISTENING_TODAY_SENTENCE_UNAVAILABLE', '这句暂时放不进复习。')
  const entry = createListeningNotebookProjection(context).presentCurrent({ paperId, groupId, questionId })
  const sentence = dictatedSentence(entry?.material?.sentences ?? [], sentenceId, sentenceText)
  const pass = sentence?.passes?.[0]
  if (!entry?.audio || !sentence || !(pass?.end > pass?.start)) {
    throw requestError(404, 'LISTENING_TODAY_SENTENCE_UNAVAILABLE', '这句暂时放不进复习。')
  }
  const text = String(sentence.en).replace(/^\s*[A-Z]{1,2}\s*[:：]\s*/, '').trim()
  const headword = text.split(/\s+/).slice(0, 4).join(' ')
  const { added } = context.wordReview.addCards(context.resolveDataUserId(context), { learner: 'self', cards: [{
    sourceKind: 'listening', cardKind: 'dictation',
    sourceId: `${paperId}:${entry.audio.segmentId}:${sentence.id}`,
    // 句子指纹的共享模块由「把听力推荐标签接进导题」线程建，上 main 后换成它；先用卷、段、句定位。
    lexicalKey: `${paperId}:${entry.audio.segmentId}:${sentence.id}`,
    headword, sentenceText: text, targetStart: 0, targetEnd: text.length,
    anchor: { paperId, groupId, questionId, segmentId: entry.audio.segmentId, sentenceId: sentence.id, startSec: pass.start, endSec: pass.end },
    sourceLabel: `${paperName(paperId, entry.paperTitle)} · 第 ${entry.question.questionNo} 题`,
  }] })
  return { added, available: true }
}

function recent({ context, url }) {
  const limit = Math.min(RECENT_MAX, Math.max(1, Number(url.searchParams.get('limit')) || 30))
  const { history } = readHistory(context)
  const snapshot = context.listeningRecLabelStore?.getSnapshot()
  const titles = new Map((snapshot?.materials ?? []).map(material => [materialKey(material.paperId, material.segmentId), material]))
  const readable = readableFor(snapshot)
  const materials = new Map()
  // 只放核对过的作答（有对错，或自己记的错题），没核对的不算做过。
  for (const row of history) {
    if (row.correct === null && row.source !== 'marked') continue
    const key = materialKey(row.paperId, row.segmentId)
    const seen = materials.get(key)
    if (!seen) materials.set(key, { ...row, lastAt: row.attemptedAt, questionIds: new Set([row.questionId]) })
    else {
      seen.questionIds.add(row.questionId)
      if (row.attemptedAt > seen.lastAt) seen.lastAt = row.attemptedAt
    }
  }
  // 撤下或读不到的卷不进连播。
  const items = [...materials.entries()].filter(([, row]) => readable(row.paperId)).sort((a, b) => (a[1].lastAt < b[1].lastAt ? 1 : -1)).slice(0, limit)
    .map(([key, row]) => {
      const material = titles.get(key)
      const numbers = (material?.questionIds ?? [...row.questionIds]).map(id => Number(id.split(':').at(-1))).sort((a, b) => a - b)
      return {
        paperId: row.paperId, segmentId: row.segmentId, groupId: row.groupId, questionId: row.questionId,
        paperTitle: material?.paperTitle ?? null, questionNumbers: numbers,
        topic: material?.topic ?? null, lastAt: row.lastAt,
      }
    })
  return { items }
}

function attempted({ context }) {
  const { history } = readHistory(context)
  return { keys: [...new Set(history.filter(row => row.correct !== null || row.source === 'marked')
    .map(row => materialKey(row.paperId, row.segmentId)))] }
}

export function createListeningTodayRoutes() {
  return [
    userRoute('GET', /^\/api\/listening-today$/, ({ context, url }) => buildToday(context, { timeZone: url.searchParams.get('tz') || undefined })),
    userRoute('POST', /^\/api\/listening-today\/dictation-cards$/, addDictationCard, { json: true, inputTargets: input => typeof input?.paperId === 'string' && PAPER_ID_PATTERN.test(input.paperId) ? [{ paperId: input.paperId, consumerId: 'screen' }] : [] }),
    userRoute('GET', /^\/api\/listening-replay\/recent$/, recent),
    userRoute('GET', /^\/api\/listening-replay\/attempted$/, attempted),
  ]
}
