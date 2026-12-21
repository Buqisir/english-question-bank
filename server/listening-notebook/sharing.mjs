import { defineRoute, readJsonRouteBody } from '../router/index.mjs'
import { boundPublicationPaths, withPublicationReader } from '../paper-canonical/visibility.mjs'
import { sendListeningAudioFile } from '../paper-import/paperAssetStatic.mjs'
import { createListeningNotebookProjection, listeningNotebookRowTargets } from './projection.mjs'
import { audioUnavailable, createSharedClipCache, maxSharedPlaybackBytes, sharedClip } from './shareAudio.mjs'
import { listeningNotebookStore, notebookError, readSharedNotebook, shareUnavailable } from './store.mjs'

const publicPath = '/api/public/listening-notebooks'
const detailPattern = /^\/api\/public\/listening-notebooks\/([^/]+)$/
// 作答后才给答案（体检 S13，Owner 2026-12-09 定）：打开分享只给题和录音，交了一段的作答才下发这段的答案、原文和讲评。
const reviewPattern = /^\/api\/public\/listening-notebooks\/([^/]+)\/review$/
const audioPattern = /^\/api\/public\/listening-notebooks\/([^/]+)\/items\/([^/]+)\/audio\/([^/]+)$/
const maxInFlightAudio = 4
export const publicListeningNotebookRoutes = [
  { method: 'GET', pattern: detailPattern },
  { method: 'POST', pattern: reviewPattern },
  { method: 'GET', pattern: audioPattern },
  { method: 'HEAD', pattern: audioPattern },
]

function shareNotFound() {
  return notebookError(404, 'LISTENING_NOTEBOOK_SHARE_NOT_FOUND', '找不到可用的听力题本分享或音频。')
}

function readUserData(context, action) {
  const db = context.openUserDatabase({ readOnly: true })
  try { return action(db) }
  finally { db.close() }
}

function publicProjection(context, rows, unavailable) {
  const projection = createListeningNotebookProjection({
    ...context,
    loadCanonicalConsumption: input => context.loadCanonicalConsumption({ ...input, listeningPlaybackMaxBytes: maxSharedPlaybackBytes }),
  })
  const items = rows.map(row => projection.present(row))
  if (items.some(item => item.availability === 'unavailable')) throw unavailable()
  return { projection, items }
}

export async function createNotebookShare({ context, response, notebookId }) {
  const userId = context.resolveDataUserId(context)
  const rows = await withPublicationReader(null, context.openDatabase, response, () => {
    const { rows } = readUserData(context, db => listeningNotebookStore(db, userId).detail(notebookId))
    publicProjection(context, rows, shareUnavailable)
    return rows
  })
  const db = context.openUserDatabase()
  try { return { shareId: listeningNotebookStore(db, userId).createShare(notebookId, rows) } }
  finally { db.close() }
}

function readPublicNotebook(context, shareId) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(shareId)) throw shareNotFound()
  const shared = readUserData(context, db => readSharedNotebook(db, shareId))
  if (!shared) throw shareNotFound()
  const { projection, items } = publicProjection(context, shared.rows, shareNotFound)
  return { notebook: shared.notebook, items, projection }
}

function publicSentences(sentences, transcript, clip, questionNo) {
  if (!clip || !Array.isArray(sentences) || !sentences.length) return undefined
  const { startSeconds, endSeconds } = clip
  const previousEnds = [startSeconds, startSeconds]
  const passCount = sentences[0]?.passes?.length
  const secondPassStart = sentences[0]?.passes?.[1]?.start
  let previousOffset = 0
  const result = []
  for (const sentence of sentences) {
    const { id, speaker, en, zh, utf16Start, utf16End, passes, questionNumbers } = sentence || {}
    if (typeof id !== 'string' || typeof en !== 'string'
      || !Number.isSafeInteger(utf16Start) || !Number.isSafeInteger(utf16End)
      || utf16Start < previousOffset || utf16Start >= utf16End || utf16End > transcript.length
      || en !== transcript.slice(utf16Start, utf16End)
      || !Array.isArray(passes) || passes.length !== passCount
      || passes.length < 1 || passes.length > 2) return undefined
    const rebased = []
    for (const [index, pass] of passes.entries()) {
      const { start, end } = pass || {}
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < previousEnds[index]
        || end <= start || end > endSeconds || (index === 0 && end > secondPassStart)) return undefined
      const relativeStart = start - startSeconds
      const relativeEnd = end - startSeconds
      if (relativeStart >= relativeEnd) return undefined
      rebased.push({ start: relativeStart, end: relativeEnd })
      previousEnds[index] = end
    }
    previousOffset = utf16End
    result.push({
      id, en, utf16Start, utf16End, passes: rebased,
      ...(typeof speaker === 'string' && { speaker }),
      ...(typeof zh === 'string' && { zh }),
      ...(Array.isArray(questionNumbers) && questionNumbers.includes(questionNo) && { questionNumbers: [questionNo] }),
    })
  }
  return result
}

const text = value => typeof value === 'string' ? value : ''
const optionLabels = ['A', 'B', 'C']

function publicMaterial(material, question, clip) {
  if (!material) return null
  const { segmentId, transcript, translationZh, topic, summaryZh } = material
  const sentences = publicSentences(material.sentences, text(transcript), clip, question.questionNo)
  return {
    segmentId, questionIds: [question.questionId],
    transcript: text(transcript), translationZh: text(translationZh), summaryZh: text(summaryZh),
    topic: { theme: text(topic?.theme), themeGroup: text(topic?.themeGroup), subtopic: text(topic?.subtopic) },
    ...(sentences && { sentences }),
  }
}

function publicAnalysis(analysis) {
  if (!analysis) return null
  const { questionId, segmentId, officialAnswer, stemTranslationZh, optionTranslationsZh, evidence, reasonZh, distractors } = analysis
  return {
    questionId, segmentId, officialAnswer,
    stemTranslationZh: text(stemTranslationZh),
    optionTranslationsZh: Object.fromEntries(optionLabels.map(label => [label, text(optionTranslationsZh?.[label])])),
    evidence: { quote: text(evidence?.quote) },
    reasonZh: text(reasonZh),
    ...(Array.isArray(distractors) && { distractors: distractors.filter(entry => optionLabels.includes(entry?.label))
      .map(({ label, explanationZh }) => ({ label, explanationZh: text(explanationZh) })) }),
  }
}

/** 打开分享时的一题：题干、选项和录音，不含答案、原文、译文和讲评。 */
function publicItem(item, shareId, projection) {
  const { id, position, source, availability, publication, question, paperTitle } = item
  const { questionId, questionNo, stem, options } = question
  const base = {
    id, position, source, availability, publication, paperTitle, answersHidden: true,
    question: {
      questionId, questionNo, stem, officialAnswer: null, answer: null,
      options: options.map(({ optionId, label, text }) => ({ optionId, label, text })),
    },
  }
  if (availability === 'changed') return { ...base, currentPublication: item.currentPublication, notice: item.notice }
  const clip = sharedClip(item, projection.listeningAudio(source.paperId))
  return {
    ...base,
    audio: clip ? {
      url: `${publicPath}/${shareId}/items/${id}/audio/${clip.clipIdentity}`,
      segmentId: item.audio.segmentId, firstQuestionId: questionId, questionNumbers: [questionNo],
      startSeconds: 0, endSeconds: clip.endSeconds - clip.startSeconds,
    } : null,
    transcript: null, material: null, analysis: null,
  }
}

/** 交了作答之后这一题才给的部分。 */
function reviewedItem(item, projection) {
  const { id, availability, question } = item
  const answers = { id, question: { officialAnswer: question.officialAnswer, answer: question.answer } }
  if (availability === 'changed') return answers
  const clip = sharedClip(item, projection.listeningAudio(item.source.paperId))
  return {
    ...answers,
    transcript: typeof item.transcript === 'string' ? item.transcript : null,
    material: publicMaterial(item.material, question, clip),
    analysis: publicAnalysis(item.analysis),
  }
}

function reviewRejected() {
  return notebookError(400, 'LISTENING_NOTEBOOK_REVIEW_INVALID', '作答无法核对，请刷新后重试。')
}

/** 同一段材料（同卷同一段录音）的题一起核对；没有录音或原卷已更新的题一题一核。 */
function practiceUnitKey(item) {
  return item.availability === 'ready' && item.audio?.segmentId
    ? JSON.stringify([item.source.paperId, item.audio.segmentId]) : `item:${item.id}`
}

/** 读作答：只认这次分享里、同一段材料的题，至少选了一题。 */
function readReviewRequest(body, items) {
  const attempts = body?.items
  if (!Array.isArray(attempts) || !attempts.length || attempts.length > items.length) throw reviewRejected()
  const byId = new Map(items.map(item => [item.id, item]))
  const seen = new Set()
  let answered = 0
  const chosen = attempts.map(attempt => {
    const item = typeof attempt?.itemId === 'string' ? byId.get(attempt.itemId) : undefined
    if (!item || seen.has(item.id) || item.availability === 'unavailable') throw reviewRejected()
    seen.add(item.id)
    const { optionId } = attempt
    if (optionId !== null && !item.question.options.some(option => option.optionId === optionId)) throw reviewRejected()
    if (optionId !== null) answered++
    return item
  })
  if (!answered || new Set(chosen.map(practiceUnitKey)).size !== 1) throw reviewRejected()
  return chosen
}

function readAuthorizedClip(context, shareId, itemId, clipIdentity) {
  const { items, projection } = readPublicNotebook(context, shareId)
  const item = items.find(entry => entry.id === itemId)
  if (item?.availability !== 'ready') throw shareNotFound()
  const clip = sharedClip(item, projection.listeningAudio(item.source.paperId))
  if (!clip || clip.clipIdentity !== clipIdentity) throw shareNotFound()
  const { sealed } = boundPublicationPaths(context.paperAssetsDir, clip.source)
  return { ...clip, root: context.paperAssetsDir, baseDir: sealed.baseDir }
}

// BUB-554: a shared notebook opens each item's paper; declared so the worker validates them first.
function sharedNotebookTargets({ context, match }) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(match[1] || '')) return []
  return listeningNotebookRowTargets(readUserData(context, db => readSharedNotebook(db, match[1]))?.rows)
}

function publicRoute(method, pattern, action, admit) {
  return defineRoute(method, pattern, async ({ request, response, context, match }) => {
    if (response.destroyed || response.closed) return
    response.setHeader('cache-control', 'private, no-store')
    const read = callback => withPublicationReader(null, context.openDatabase, response, callback)
    let settle
    try {
      settle = admit?.(response)
      await action({ request, response, context, match, read })
    } catch (caught) {
      if (response.destroyed || response.closed) return
      if (response.headersSent) {
        if (!response.writableEnded) response.destroy()
        return
      }
      const error = caught.code === 'PUBLICATION_NOT_FOUND' ? shareNotFound() : caught
      if (!error.status) {
        if (error.errcode === 5 || error.code === 'SQLITE_BUSY') throw error
        context.sendJson(response, 500, { error: '暂时无法读取听力题本分享。' })
        return
      }
      context.sendJson(response, error.status, { error: error.message, code: error.code })
    } finally { settle?.() }
  }, { canonicalTargets: sharedNotebookTargets })
}

export function createPublicListeningNotebookRoutes() {
  const cache = createSharedClipCache()
  let inFlightAudio = 0
  function admitAudio(response) {
    if (inFlightAudio >= maxInFlightAudio) throw audioUnavailable()
    inFlightAudio++
    let settled = false
    let responseDone = false
    const onResponseDone = () => {
      if (responseDone) return
      responseDone = true
      response.off('finish', onResponseDone)
      response.off('close', onResponseDone)
      if (settled) inFlightAudio--
    }
    response.once('finish', onResponseDone)
    response.once('close', onResponseDone)
    return () => {
      // Keep disconnected requests in the budget until their encoding wait and checks settle.
      settled = true
      if (responseDone) inFlightAudio--
      else if (response.destroyed || response.closed) onResponseDone()
    }
  }
  const audio = async ({ request, response, context, match: [, shareId, itemId, clipIdentity], read }) => {
    const check = () => readAuthorizedClip(context, shareId, itemId, clipIdentity)
    const clip = await read(check)
    let bytes
    let failure
    try { bytes = await cache.get(clip) }
    catch (error) { failure = error }
    await read(check)
    if (failure) throw failure
    if (!response.destroyed && !response.closed) sendListeningAudioFile(request, response, null, { bytes, cacheControl: 'private, no-store' })
  }
  return [
    publicRoute('GET', detailPattern, async ({ response, context, match: [, shareId], read }) => {
      const result = await read(() => {
        const { notebook, items, projection } = readPublicNotebook(context, shareId)
        return { notebook, items: items.map(item => publicItem(item, shareId, projection)) }
      })
      context.sendJson(response, 200, result)
    }),
    publicRoute('POST', reviewPattern, async ({ request, response, context, match: [, shareId], read }) => {
      let body
      // 一本题本的作答远小于 64 KB；超出时连接会被断开，不再回 400。
      try { body = await readJsonRouteBody(request, { maxBytes: 64 * 1024, requireBody: true }) }
      catch { throw reviewRejected() }
      const result = await read(() => {
        const { items, projection } = readPublicNotebook(context, shareId)
        return { items: readReviewRequest(body, items).map(item => reviewedItem(item, projection)) }
      })
      context.sendJson(response, 200, result)
    }),
    publicRoute('GET', audioPattern, audio, admitAudio),
    publicRoute('HEAD', audioPattern, audio, admitAudio),
  ]
}
