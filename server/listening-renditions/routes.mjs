// 听力省流量音轨上传：
//   PUT /api/listening-renditions/:paperId/:renditionId   请求体是 WebM 原始字节（Owner 或导题 Agent 账号）
// 绑定到「当前请求能看到的那一版卷子」的 playback：先软发布、再上传。服务器只校验，不转码。
// 导题账号平时看不到仅 Owner 可见的卷；只有这个上传按 Owner 的眼光找卷（BUB-667），读取和播放照旧看不到。
// 读取不走这里：音轨和 MP3 同目录，由 /paper-assets 静态路由按 playback sha 找侧库文件。
import { pathPaperTarget } from '../paper-canonical/routeCanonicalTargets.mjs'
import { LISTENING_RENDITIONS, renditionMaxBytes } from '../../shared/listening-renditions/format.mjs'
import { logEvent } from '../observability.mjs'
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'
import { validateRendition } from './store.mjs'

const UPLOAD_PATH = /^\/api\/listening-renditions\/([^/]+)\/([^/]+)$/
const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
// 最长按 3 小时算的硬上限，具体上限按这份录音的时长在校验里再算。
const UPLOAD_HARD_MAX_BYTES = renditionMaxBytes({ bitrate: 64_000 }, 3 * 3600)

function readRawBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(request.headers['content-length'])
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(Object.assign(new Error('音轨文件太大'), { status: 413 }))
      request.resume()
      return
    }
    const chunks = []
    let total = 0
    request.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(Object.assign(new Error('音轨文件太大'), { status: 413 }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))))
    request.on('error', reject)
  })
}

async function upload({ request, response, match, context }) {
  response.setHeader('cache-control', 'no-store')
  const session = context.session
  const allowed = (session?.role === 'owner' && session?.accountKind === 'human') || session?.accountKind === 'import_agent'
  if (context.authMode === 'enforced' && !allowed) {
    context.sendJson(response, 403, { error: 'forbidden' })
    return
  }
  const store = context.listeningRenditionStore
  if (!store) {
    context.sendJson(response, 503, { error: '省流量音轨存储未启用' })
    return
  }
  let paperId
  let renditionId
  try {
    paperId = decodeURIComponent(match[1])
    renditionId = decodeURIComponent(match[2])
  } catch {
    context.sendJson(response, 400, { error: '地址不对' })
    return
  }
  if (!PAPER_ID_PATTERN.test(paperId)) return context.sendJson(response, 400, { error: 'paperId 格式不对' })
  if (!Object.hasOwn(LISTENING_RENDITIONS, renditionId)) return context.sendJson(response, 400, { error: `不认识的音轨档 ${renditionId}` })
  let playback
  try {
    playback = context.loadCanonicalConsumption({ paperId, consumerId: 'screen' })?.listeningAudio
  } catch (error) {
    const status = error?.code === 'PUBLICATION_NOT_FOUND' ? 404 : 409
    context.sendJson(response, status, { error: status === 404 ? '卷子还没发布（先软发布再上传音轨）' : '卷子读不出来' })
    return
  }
  if (!playback) return context.sendJson(response, 409, { error: '这份卷子没有听力录音' })
  let bytes
  try {
    bytes = await readRawBody(request, UPLOAD_HARD_MAX_BYTES)
  } catch (error) {
    context.sendJson(response, error.status || 400, { error: error.message || '请求不对' })
    return
  }
  // 同一份录音已经有这档音轨就留着：versions/vN 地址带 immutable 缓存，换文件会让浏览器把新旧字节按 Range 拼在一起；
  // 学生听的音频也不该由导题账号随手换掉。真要换只有 Owner 加 ?replace=1。
  // 先校验这次的字节：坏文件不能因为服务器上已有音轨就报成功。
  try {
    validateRendition(bytes, playback, renditionId)
  } catch (error) {
    const status = error.status || (/^(?:Opus|AAC) 音轨无效/.test(error.message) ? 400 : 500)
    context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
    return
  }
  const existing = store.read(playback.sha256, renditionId)
  const replace = new URL(request.url || '/', 'http://x').searchParams.get('replace') === '1'
  if (existing && !(replace && session?.role === 'owner' && session?.accountKind === 'human')) {
    const { file: _file, ...meta } = existing
    context.sendJson(response, 200, { ok: true, paperId, unchanged: true, ...meta })
    return
  }
  try {
    const meta = store.write(playback, renditionId, bytes)
    context.sendJson(response, 200, { ok: true, paperId, ...meta })
  } catch (error) {
    const status = error.status || (/^(?:Opus|AAC) 音轨无效/.test(error.message) ? 400 : 500)
    context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
  }
}

// 播放器 Opus 放不了、退回 MP3 时记一条（每个浏览器会话最多一次，前端记了就不再报）。
// 上线后据此看哪些机型在退。只记音轨档、媒体错误码和截断的 UA，不记用户和卷子。
// 防刷日志：请求体最多 2 KB、只认两个固定字段；每个账号每分钟最多记 3 条，全站每分钟最多 30 条。
// 超了照样回 204（不回 429，免得前端重试或触发限流告警），只是不记。
export const FALLBACK_LOG_LIMITS = Object.freeze({ windowMs: 60_000, perActor: 3, total: 30 })

function createFallbackLimiter({ now = Date.now, limits = FALLBACK_LOG_LIMITS } = {}) {
  let windowStart = 0
  let total = 0
  const perActor = new Map()
  return function allow(actor) {
    const at = now()
    if (at - windowStart >= limits.windowMs) {
      windowStart = at
      total = 0
      perActor.clear()
    }
    const used = perActor.get(actor) || 0
    if (total >= limits.total || used >= limits.perActor) return false
    total += 1
    perActor.set(actor, used + 1)
    return true
  }
}

function fallbackReporter({ now, log }) {
  const allow = createFallbackLimiter({ now })
  return async function reportFallback({ request, response, context }) {
    let body
    try {
      body = await context.readJsonBody(request, { maxBytes: 2_000 })
    } catch {
      body = {}
    }
    const actor = context.session?.userId || context.session?.username || 'anonymous'
    if (allow(String(actor))) {
      const rendition = Object.hasOwn(LISTENING_RENDITIONS, body?.rendition) ? body.rendition : 'unknown'
      const mediaError = Number.isSafeInteger(body?.mediaError) && body.mediaError >= 0 && body.mediaError <= 9 ? body.mediaError : null
      log('listening-rendition-fallback', {
        rendition, mediaError, userAgent: String(request.headers['user-agent'] || '').slice(0, 200),
      })
    }
    response.writeHead(204, { 'cache-control': 'no-store' })
    response.end()
  }
}

/** 这个请求是不是导题账号在传音轨：是的话 api.mjs 按 Owner 可见的范围找卷。 */
export function isAgentRenditionUpload(method, pathname, session) {
  return method === 'PUT' && session?.accountKind === 'import_agent' && UPLOAD_PATH.test(pathname)
}

// BUB-554: the upload opens the paper's Screen consumption for its playback; declared
// so a cold paper is validated in the worker first. Only callers the upload admits.
function uploadTargets(input) {
  const session = input.context?.session
  const allowed = (session?.role === 'owner' && session?.accountKind === 'human') || session?.accountKind === 'import_agent'
  if (input.context?.authMode === 'enforced' && !allowed) return []
  return pathPaperTarget(input)
}

export function createListeningRenditionRoutes({ now = Date.now, log = logEvent } = {}) {
  return [
    defineRoute('PUT', UPLOAD_PATH, upload, { canonicalTargets: uploadTargets }),
    defineRoute('POST', /^\/api\/listening-renditions\/fallback$/, fallbackReporter({ now, log })),
  ]
}
