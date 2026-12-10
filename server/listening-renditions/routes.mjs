// 听力省流量音轨上传：
//   PUT /api/listening-renditions/:paperId/:renditionId   请求体是 WebM 原始字节（Owner 或导题 Agent 账号）
// 绑定到「当前请求能看到的那一版卷子」的 playback：先软发布、再上传。服务器只校验，不转码。
// 读取不走这里：音轨和 MP3 同目录，由 /paper-assets 静态路由按 playback sha 找侧库文件。
import { LISTENING_RENDITIONS, renditionMaxBytes } from '../../shared/listening-renditions/format.mjs'
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'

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
  try {
    const meta = store.write(playback, renditionId, bytes)
    context.sendJson(response, 200, { ok: true, paperId, ...meta })
  } catch (error) {
    const status = error.status || (/^Opus 音轨无效/.test(error.message) ? 400 : 500)
    context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
  }
}

export function createListeningRenditionRoutes() {
  return [
    defineRoute('PUT', /^\/api\/listening-renditions\/([^/]+)\/([^/]+)$/, upload),
  ]
}
