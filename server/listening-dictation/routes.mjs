// 听句填词听写单接口（BUB-483）。开关 QUESTION_BANK_LISTENING_DICTATION=on 才开，默认关（关着时一律 404）。
//
// 老师（登录的 owner / member）：
//   POST   /api/listening-dictations/preview     生成预览，不保存（含原文和答案，给老师看）
//   POST   /api/listening-dictations             生成并保存，给 6 位短码
//   GET    /api/listening-dictations             我的听写单
//   GET    /api/listening-dictations/:id         一份听写单全文（含原文和答案，课堂播放页「显示答案」时才取）
//   DELETE /api/listening-dictations/:id
//   GET    /api/listening-dictations/:id/play    课堂播放：只有句号、时间和音频地址
//   GET|HEAD /api/listening-dictations/:id/audio/:clip
// 学生（不登录，匿名读者只读得到公开卷）：
//   GET    /api/public/listening-dictations/:code          扫码播放：只有句号、时间和音频地址
//   GET|HEAD /api/public/listening-dictations/:code/audio/:clip
// 播放接口一律不给原文和答案；短码查不到、被删、来源未公开，都回同一个 404。
import { loginSourceAddress } from '../auth/loginThrottle.mjs'
import { defineRoute } from '../router/index.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { sendListeningAudioFile } from '../paper-import/paperAssetStatic.mjs'
import { createDictationAudioCache, DICTATION_AUDIO_ENCODING } from './audio.mjs'
import { boundAudioSources, defaultDictationTitle, generateDictation, readDictationInput, resolveDictationPlayback, dictationPublicReady } from './sources.mjs'
import { dictationError, dictationNotFound, listeningDictationStore, readDictationByCode } from '../user-data/listeningDictationStore.mjs'

const root = '/api/listening-dictations'
const publicRoot = '/api/public/listening-dictations'
const codePart = '([23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6})'
const idPart = '([0-9a-f-]{36})'
const clipPart = '([a-f0-9]{64})'
export const publicListeningDictationRoutes = [
  { method: 'GET', pattern: new RegExp(`^${publicRoot}/${codePart}$`) },
  { method: 'GET', pattern: new RegExp(`^${publicRoot}/${codePart}/audio/${clipPart}$`) },
  { method: 'HEAD', pattern: new RegExp(`^${publicRoot}/${codePart}/audio/${clipPart}$`) },
]

export function listeningDictationEnabled(env = process.env) {
  return env.QUESTION_BANK_LISTENING_DICTATION === 'on'
}

function publicNotFound() {
  return dictationError(404, 'LISTENING_DICTATION_NOT_FOUND', '找不到这份听写单，或它的听力还没有公开。')
}

/**
 * 播放页拿到的全部东西：句号、每句第一遍在音频里的起止、音频地址和编码。没有原文、没有答案。
 * 苹果设备起播提前量由前端按 codec 取 sentenceLeadSeconds（省流量音轨线程按音轨分支），服务器不写死。
 */
function playPayload({ title, sheet, resolved, plan, audioUrl }) {
  let timing = 0
  return {
    title,
    mode: sheet.mode,
    count: sheet.items.length,
    audio: { url: audioUrl, codec: DICTATION_AUDIO_ENCODING.codec, duration: plan.duration },
    items: resolved.items.map(({ no, available }) => available ? { no, available, ...plan.timings[timing++] } : { no, available }),
  }
}

/**
 * IP 限速（公开路由防撞短码）：每个地址每分钟最多 limit 次，超出回 429。
 * 只在内存里数，重启清零；够挡住在线枚举 8.9 亿个短码。
 */
export function createIpLimiter({ limit = 60, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hits = new Map()
  return function allow(request) {
    // 和登录限速同一取法：Caddy 写的 X-Forwarded-For 最右一跳，IPv6 按 /64 归桶。
    const key = loginSourceAddress(request) ?? 'local'
    const at = now()
    const entry = hits.get(key)
    if (!entry || at - entry.since >= windowMs) {
      hits.set(key, { since: at, count: 1 })
      if (hits.size > 10_000) for (const [other, value] of hits) if (at - value.since >= windowMs) hits.delete(other)
      return true
    }
    entry.count += 1
    return entry.count <= limit
  }
}

function sendError(context, response, error) {
  if (response.destroyed || response.closed) return
  if (response.headersSent) {
    if (!response.writableEnded) response.destroy()
    return
  }
  if (error.code === 'TRANSLATION_CSRF') {
    context.sendJson(response, 403, { error: '请求须来自题库页面。', code: 'same_origin_required' })
    return
  }
  if (error.code === 'PUBLICATION_NOT_FOUND') error = dictationError(404, 'LISTENING_DICTATION_SOURCE_UNAVAILABLE', '找不到可读取的听力材料。')
  if (!error.status) throw error
  context.sendJson(response, error.status, { error: error.message, code: error.code })
}

export function createListeningDictationRoutes({ enabled = listeningDictationEnabled(), cacheDir = null, audioCache = null } = {}) {
  const cache = audioCache ?? createDictationAudioCache({ cacheDir })
  // 限速只数「打开」那一条（每人一次）；音频（Range 分段、HEAD）一个人要好几条，另给宽的额度，
  // 一个班走学校同一个出口地址同时扫码也不被挡（审查 12-11）。
  const allowOpen = createIpLimiter()
  const allowAudio = createIpLimiter({ limit: 1200 })

  function teacherRoute(method, pattern, handle, { json = false, status = 200 } = {}) {
    return defineRoute(method, pattern, async ({ request, response, context, match }) => {
      response.setHeader('cache-control', 'private, no-store')
      if (!enabled) {
        context.sendJson(response, 404, { error: 'Not found' })
        return
      }
      if (context.session?.accountKind !== 'human' || !['owner', 'member'].includes(context.session.role)) {
        context.sendJson(response, 401, { error: 'not_authenticated' })
        return
      }
      try {
        if (!['GET', 'HEAD'].includes(method)) assertSameOrigin(request, { publicOrigin: context.paperTranslation?.config?.publicOrigin })
        let input
        if (json) {
          assertJsonContentType(request)
          try { input = await context.readJsonBody(request, { maxBytes: 64_000 }) }
          catch (error) {
            if (error.message !== 'Invalid JSON body') throw error
            throw dictationError(400, 'LISTENING_DICTATION_REQUEST_INVALID', '请求正文不是有效的 JSON。')
          }
        }
        const userId = context.resolveDataUserId(context)
        const withStore = (action, { write = false } = {}) => {
          const db = context.openUserDatabase({ readOnly: !write })
          try { return action(listeningDictationStore(db, userId)) }
          finally { db.close() }
        }
        const result = await handle({ request, response, context, input, match, withStore })
        if (result !== undefined) context.sendJson(response, status, result)
      } catch (error) {
        sendError(context, response, error)
      }
    })
  }

  function publicRoute(method, pattern, handle, allowPublic = allowOpen) {
    return defineRoute(method, pattern, async ({ request, response, context, match }) => {
      response.setHeader('cache-control', 'private, no-store')
      try {
        if (!enabled) throw publicNotFound()
        if (!allowPublic(request)) throw dictationError(429, 'LISTENING_DICTATION_RATE_LIMITED', '打开得太频繁了，请稍后再试。')
        const db = context.openUserDatabase({ readOnly: true })
        let found
        try { found = readDictationByCode(db, match[1]) }
        finally { db.close() }
        if (!found) throw publicNotFound()
        await prepareSources(context, sheetPaperIds(found.sheet))
        let resolved
        try { resolved = resolveDictationPlayback(context, found.sheet, { publicOnly: true }) }
        catch (error) {
          // 来源未公开、原卷下架或句子对不上：对外都是同一个 404，不透露是哪种。
          if (error.status === 404 || error.status === 409) throw publicNotFound()
          throw error
        }
        const result = await handle({ request, response, context, match, found, resolved })
        if (result !== undefined) context.sendJson(response, 200, result)
      } catch (error) {
        // 对外所有「找不到」都是同一个回答（含来源在剪音频时刚好下架的竞态）。
        sendError(context, response, error?.status === 404 || error?.code === 'PUBLICATION_NOT_FOUND' ? publicNotFound() : error)
      }
    })
  }

  // 2026-12-15：听写预览在主线程同步冷校验来源卷，生产卡 2.6 s（CPU 2.3 s）。同草稿卷（BUB-495），
  // 先在 worker 里把冷的来源卷校验好再生成；预校验失败不挡请求，后面的同步读照旧兜底。
  async function prepareSources(context, paperIds) {
    const ids = [...new Set(paperIds.filter(Boolean))]
    if (!context.prepareCanonicalPapers || !ids.length) return
    try { await context.prepareCanonicalPapers(ids, 'screen') } catch { /* 同步读兜底 */ }
  }
  const sheetPaperIds = sheet => (sheet?.items ?? []).map(item => item?.ref?.paperId)
  const inputPaperIds = normalized => normalized.sources.map(source => source.paperId)

  const audioJob = (context, resolved) => () => ({ plan: resolved.plan, sources: boundAudioSources(context, resolved.sources) })
  /** 每句起止要按吸过停顿的剪口给（第一次打开时读一下原录音的波形，之后走缓存）。 */
  const refinedPlan = (context, resolved) => cache.plan(resolved.clipIdentity, audioJob(context, resolved))

  // 句子的起止在后台算好的那一刻音频会换一条（BUB-669）；这时已经打开的页面手里还是旧地址，照旧给它那一条。
  function resolvedForClip(context, sheet, clip, options, resolved = resolveDictationPlayback(context, sheet, options)) {
    if (clip === resolved.clipIdentity || !context.listeningEdges) return resolved
    // 末句的止点后来又放到词念完（BUB-740）：只换了逐句起止、段止点还是存着的那一条也认。
    const before = [{ ...context.listeningEdges, playedAudio: (_baseDir, audio) => audio }, null]
    for (const listeningEdges of before) {
      const earlier = resolveDictationPlayback({ ...context, listeningEdges }, sheet, options)
      if (clip === earlier.clipIdentity) return earlier
    }
    return resolved
  }

  async function sendClip({ request, response, context, resolved, clip }) {
    if (clip !== resolved.clipIdentity) throw dictationError(404, 'LISTENING_DICTATION_NOT_FOUND', '音频已更新，请刷新页面。')
    const bytes = await cache.get(resolved.clipIdentity, audioJob(context, resolved))
    if (!response.destroyed && !response.closed) sendListeningAudioFile(request, response, null, { bytes, cacheControl: 'private, no-store' })
  }

  const teacherAudio = async ({ request, response, context, match: [, id, clip], withStore }) => {
    const { sheet } = withStore(store => store.get(id))
    await prepareSources(context, sheetPaperIds(sheet))
    const resolved = resolvedForClip(context, sheet, clip)
    await sendClip({ request, response, context, resolved, clip })
  }
  const publicAudio = async ({ request, response, context, match: [, , clip], found, resolved }) => {
    await sendClip({ request, response, context, clip, resolved: resolvedForClip(context, found.sheet, clip, { publicOnly: true }, resolved) })
  }

  return [
    teacherRoute('POST', new RegExp(`^${root}/preview$`), async ({ context, input }) => {
      const normalized = readDictationInput(input)
      await prepareSources(context, inputPaperIds(normalized))
      return generateDictation(context, normalized)
    }, { json: true }),
    teacherRoute('POST', new RegExp(`^${root}$`), async ({ context, input, withStore }) => {
      const normalized = readDictationInput(input)
      await prepareSources(context, inputPaperIds(normalized))
      const { sheet, publicReady } = generateDictation(context, normalized)
      if (!sheet.items.length) throw dictationError(400, 'LISTENING_DICTATION_EMPTY', '这几段在这个档位里挖不出空，换个档位试试。')
      const title = normalized.title || defaultDictationTitle(sheet)
      const dictation = withStore(store => store.create({ title, input: normalized, sheet }), { write: true })
      return { dictation: { ...dictation, publicReady } }
    }, { json: true, status: 201 }),
    teacherRoute('GET', new RegExp(`^${root}$`), ({ withStore }) => ({ dictations: withStore(store => store.list()) })),
    teacherRoute('GET', new RegExp(`^${root}/${idPart}$`), async ({ context, match: [, id], withStore }) => {
      const dictation = withStore(store => store.get(id))
      await prepareSources(context, sheetPaperIds(dictation.sheet))
      return { dictation: { ...dictation, publicReady: dictationPublicReady(context, dictation.sheet) } }
    }),
    teacherRoute('DELETE', new RegExp(`^${root}/${idPart}$`), ({ match: [, id], withStore }) => {
      withStore(store => store.delete(id), { write: true })
      return { deleted: true }
    }),
    teacherRoute('GET', new RegExp(`^${root}/${idPart}/play$`), async ({ context, match: [, id], withStore }) => {
      const { title, sheet } = withStore(store => store.get(id))
      await prepareSources(context, sheetPaperIds(sheet))
      const resolved = resolveDictationPlayback(context, sheet)
      const plan = await refinedPlan(context, resolved)
      return playPayload({ title, sheet, resolved, plan, audioUrl: `${root}/${id}/audio/${resolved.clipIdentity}` })
    }),
    teacherRoute('GET', new RegExp(`^${root}/${idPart}/audio/${clipPart}$`), teacherAudio),
    teacherRoute('HEAD', new RegExp(`^${root}/${idPart}/audio/${clipPart}$`), teacherAudio),
    publicRoute('GET', publicListeningDictationRoutes[0].pattern, async ({ context, match: [, code], found, resolved }) => {
      const plan = await refinedPlan(context, resolved)
      return playPayload({ title: found.title, sheet: found.sheet, resolved, plan, audioUrl: `${publicRoot}/${code}/audio/${resolved.clipIdentity}` })
    }),
    publicRoute('GET', publicListeningDictationRoutes[1].pattern, publicAudio, allowAudio),
    publicRoute('HEAD', publicListeningDictationRoutes[2].pattern, publicAudio, allowAudio),
  ]
}

export { dictationNotFound }
