import { createReadStream, existsSync, fstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { committedAssetPaths } from '../paper-canonical/visibility.mjs'
import { listeningAnalysisForReading } from '../../shared/listening-sentences/printedQuestionMarks.mjs'
import { analysisWithEdges } from '../listening-edges/rule.mjs'
import { writingAnalysisForReading } from '../../shared/writing/essayParagraphs.mjs'
import path from 'node:path'
import { clipWindowOf, mp3Clip } from './mp3Clip.mjs'

const SMALL_ASSET_BYTES = 1024 * 1024

export function resolveStaticPublicationPath(urlPath, reader, root) {
  let decoded
  try { decoded = decodeURIComponent(urlPath) } catch { return null }
  const match = /^\/paper-assets\/([a-z0-9][a-z0-9._-]*)\/(?:latest|versions\/(v[1-9]\d*))\/(.+)$/.exec(decoded)
  if (!match || match[3].split('/').some(part => !part || part === '.' || part === '..' || part.includes('\\'))) return null
  const row = reader.assetPublication(match[1], match[2])
  const paths = committedAssetPaths(root, match[1], row, !match[2])
  if (!paths) return null
  let baseDir = paths.baseDir
  if (baseDir === path.join(root, match[1], 'latest') && !existsSync(path.join(baseDir, match[3]))) {
    baseDir = path.join(root, match[1], 'versions', row.version_name)
  }
  const restricted = row.visibility === 'staff' || (!row.legacy && reader.resolveReadablePublication(match[1]).visibility === 'staff')
  return {
    legacy: row.legacy,
    version: row.version_name,
    urlPath: `/paper-assets/${path.relative(root, baseDir)}/${match[3].split('/').map(encodeURIComponent).join('/')}`,
    cacheControl: restricted ? 'private, no-store' : match[2] ? 'private, max-age=31536000, immutable' : 'private, no-cache',
  }
}

// Called only after the existing authenticated paper-assets gate.
// listeningEdges：听力讲评要「放出来的起止」（?sentences=5，BUB-669）时从这里取；别的地址照旧给存着的时间（离线标注脚本按它认句子）。
export function sendPaperAssetStatic(request, response, urlPath, paperAssetsDir, cacheControl, { listeningEdges = null } = {}) {
  const fail = (status, error) => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ error }))
  }
  let relativePath
  try { relativePath = decodeURIComponent(urlPath.replace(/^\/paper-assets\/?/, '')) }
  catch { return fail(400, 'Invalid paper asset path') }
  if (!relativePath || relativePath.includes('..') || relativePath.includes('\\') || path.isAbsolute(relativePath)) {
    return fail(400, 'Invalid paper asset path')
  }
  const assetRoot = /^([a-z0-9][a-z0-9._-]*\/(?:latest|versions\/v[1-9]\d*))\//.exec(relativePath)
  if (!assetRoot) return fail(404, 'Paper asset file not found')
  // Frozen products are approval-bound private blobs, never mutable static
  // files or the highest directory left behind by a failed publication.
  if (/(?:^|\/)products(?:\/|$)/.test(relativePath)) return fail(404, 'Paper asset file not found')
  const audio = /^[a-z0-9][a-z0-9._-]*\/(?:versions\/v[1-9]\d*|latest)\/listening\/playback\.mp3$/.test(relativePath)
  if (!audio && (/\.(?:mp3|wav|m4a)$/i.test(relativePath) || /(?:^|\/)(?:listening-audio|asr-v1|check-v1)/.test(relativePath))) {
    return fail(404, 'Paper asset file not found')
  }
  let filePath = path.resolve(paperAssetsDir, relativePath)
  if (!existsSync(filePath)) return fail(404, 'Paper asset file not found')
  const root = path.resolve(realpathSync(paperAssetsDir), assetRoot[1])
  filePath = realpathSync(filePath)
  const fileStat = filePath.startsWith(`${root}${path.sep}`) ? statSync(filePath) : null
  if (!fileStat?.isFile()) return fail(404, 'Paper asset file not found')
  if (!audio) {
    const ext = path.extname(filePath).toLowerCase()
    // Small files (JSON, the lectures rewritten for reading) are read whole;
    // larger ones stream so 13–20 MB files never sit on the event loop (BUB-481).
    const listening = relativePath.endsWith('/analyses/listening-analysis-v1.json')
    const fitted = listening && listeningEdges?.enabled && /[?&]sentences=5(?:&|$)/.test(request.url ?? '')
    const edges = fitted ? listeningEdges.edgesOf(root) : null
    const body = fileStat.size <= SMALL_ASSET_BYTES || listening
      ? analysisBytes(relativePath, readFileSync(filePath), root, edges) : null
    // Large files: size and bytes come from one open descriptor, so a `latest/` swap between
    // stat and open cannot make the body disagree with content-length.
    const fd = body || request.method === 'HEAD' ? null : openSync(filePath, 'r')
    const streamSize = fd === null ? fileStat.size : fstatSync(fd).size
    response.writeHead(200, {
      // 起止还没算好：先给存着的时间，不让浏览器记一年。
      ...(cacheControl && { 'cache-control': fitted && !edges ? 'private, no-store' : cacheControl }),
      'content-type': ext === '.json' ? 'application/json; charset=utf-8'
        : ext === '.docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'application/octet-stream',
      'content-length': String(body ? body.length : streamSize),
    })
    if (request.method === 'HEAD') {
      response.end()
      return
    }
    if (body) {
      response.end(body)
      return
    }
    const stream = createReadStream(null, { fd })
    stream.once('error', () => response.destroy())
    response.once('close', () => stream.destroy())
    stream.pipe(response)
    return
  }
  return sendListeningAudioFile(request, response, filePath, { cacheControl })
}

// 读出时整理两种讲评，存着的文件不动，其他文件原样：听力讲评把印刷折行拆开的句子合回一句（BUB-478）、
// 去掉原文里印着的题号（BUB-638）；写作讲评把原卷范文的整段接回来（BUB-667）。
function analysisBytes(relativePath, bytes, root, edges = null) {
  const forReading = relativePath.endsWith('/analyses/listening-analysis-v1.json') ? value => analysisWithEdges(listeningAnalysisForReading(value), edges)
    : relativePath.endsWith('/analyses/writing-analysis-v1.json')
      ? analysis => writingAnalysisForReading(analysis, () => readJsonFile(path.join(root, 'source-references-v1.json'))) : null
  const analysis = forReading && parseJson(bytes)
  if (!analysis) return bytes
  const read = forReading(analysis)
  return read === analysis ? bytes : Buffer.from(JSON.stringify(read))
}

function parseJson(bytes) {
  try { return JSON.parse(bytes) } catch { return null }
}

function readJsonFile(file) {
  try { return JSON.parse(readFileSync(file)) } catch { return null }
}

// Callers establish authorization and resolve the immutable file first.
export function sendListeningAudioFile(request, response, filePath, {
  cacheControl = 'private, max-age=31536000, immutable',
  bytes = null,
} = {}) {
  const source = bytes
    ? { byteLength: bytes.length, open: (start, end) => bytes.subarray(start, end + 1) }
    : { byteLength: statSync(filePath).size, open: (start, end) => createReadStream(filePath, { start, end }) }
  return sendListeningAudio(request, response, source, { cacheControl })
}

// B1: one Range/HEAD implementation for every playback source. `source.open`
// returns a Buffer, a readable, or a promise of either, for bytes start..end;
// HEAD and 416 never open the source. Returns a promise only for async sources.
export function sendListeningAudio(request, response, source, {
  cacheControl = 'private, max-age=31536000, immutable',
  contentType = 'audio/mpeg',
} = {}) {
  // BUB-669: `?clip=start,end` answers with that sentence's frames only. The caller has
  // already passed the same visibility gate as for the whole recording.
  const clip = contentType === 'audio/mpeg' ? clipWindowOf(request.url) : null
  if (clip) return sendListeningClip(request, response, source, clip, { cacheControl, contentType })
  return sendAudioBytes(request, response, source, { cacheControl, contentType })
}

async function sendListeningClip(request, response, source, clip, headers) {
  const bytes = clip === 'invalid' ? null : await mp3Clip(source, clip)
  if (response.destroyed || response.closed) return
  if (!bytes) {
    response.writeHead(clip === 'invalid' ? 400 : 422, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' })
    response.end(JSON.stringify({ error: 'Listening clip unavailable' }))
    return
  }
  return sendAudioBytes(request, response, { byteLength: bytes.length, open: (start, end) => bytes.subarray(start, end + 1) }, headers)
}

function sendAudioBytes(request, response, source, { cacheControl, contentType }) {
  const size = source.byteLength
  let start = 0
  let end = size - 1
  const range = request.headers.range
  if (range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (match && (match[1] || match[2])) {
      if (match[1]) {
        start = Number(match[1])
        end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
      } else {
        const suffix = Number(match[2])
        start = suffix > 0 ? Math.max(size - suffix, 0) : size
      }
    } else start = size
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) {
      response.writeHead(416, { 'content-range': `bytes */${size}`, 'accept-ranges': 'bytes' })
      response.end()
      return
    }
  }
  const headers = {
    'content-type': contentType,
    'content-length': end - start + 1,
    'accept-ranges': 'bytes',
    'cache-control': cacheControl,
    'x-content-type-options': 'nosniff',
    ...(range === undefined ? {} : { 'content-range': `bytes ${start}-${end}/${size}` }),
  }
  if (request.method === 'HEAD') {
    response.writeHead(range === undefined ? 200 : 206, headers)
    return response.end()
  }
  // Open (and, the first time, verify) before the status line, so a missing or
  // corrupt blob still fails as an error response instead of a truncated 200.
  // Sync sources (file path, Buffer) deliver synchronously, as before.
  const deliver = (body) => {
    if (response.destroyed || response.closed) {
      if (!Buffer.isBuffer(body)) body.destroy?.()
      return
    }
    response.writeHead(range === undefined ? 200 : 206, headers)
    if (Buffer.isBuffer(body)) return response.end(body)
    body.on('error', () => response.destroy())
    response.on('close', () => body.destroy?.())
    body.pipe(response)
  }
  const opened = source.open(start, end)
  return typeof opened?.then === 'function' ? opened.then(deliver) : deliver(opened)
}
