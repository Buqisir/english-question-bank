import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import {
  assertPaperMediaBudget, paperMediaBinding, paperMediaError, paperMediaLimits,
  paperMediaMime, paperMediaTail, selectedScreenFigures,
} from '../../shared/paper-browse/mediaTransport.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'

const figureTypes = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp']])
const preparationTimeoutMs = 10_000
const figureManifestPath = 'figures/manifest.json'
const figureManifestMaxBytes = 1024 * 1024

export function negotiatePaperOpenEncoding(header) {
  if (!header?.trim()) return 'identity'
  const values = new Map()
  for (const item of header.split(',')) {
    const [coding, ...parameters] = item.trim().toLowerCase().split(';')
    const q = parameters[0]?.trim().match(/^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/u)
    const weight = !parameters.length ? 1 : parameters.length === 1 && q ? Number(q[1]) : 0
    values.set(coding.trim(), Math.min(values.get(coding.trim()) ?? 1, weight))
  }
  const gzip = values.get('gzip') ?? values.get('*') ?? 0
  const identity = values.get('identity') ?? (values.get('*') === 0 ? 0 : 1)
  if (gzip > 0 && gzip >= identity) return 'gzip'
  return identity > 0 ? 'identity' : null
}

function canonicalAttachments(consumption) {
  const descriptors = []
  const { mediaArtifacts } = consumption
  if (!mediaArtifacts?.length) return { consumption, descriptors }
  const media = mediaArtifacts.map((entry, index) => {
    function detach(image, role) {
      const encoded = image?.encodedBytes
      if (encoded == null) return image
      if (typeof encoded !== 'string') throw paperMediaError('Invalid Canonical media encoding')
      const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
      const byteLength = encoded.length * 3 / 4 - padding
      if (!paperMediaMime.test(image.mimeType) || !/^sha256:[0-9a-f]{64}$/u.test(image.sha256)
        || typeof image.sourceArtifactRef?.artifactId !== 'string' || (image.byteLength !== undefined && image.byteLength !== byteLength)) {
        throw paperMediaError('Invalid Canonical media declaration')
      }
      const tail = paperMediaTail(encoded)
      descriptors.push({ encoded, slot: `canonical:${index}:${role}`, id: entry.mediaId,
        artifactId: image.sourceArtifactRef.artifactId, mimeType: image.mimeType, digest: image.sha256, byteLength,
        ...(tail ? { tail } : {}) })
      const { encodedBytes: _encoded, ...metadata } = image
      return metadata
    }
    const primary = detach(entry, 'primary')
    const variant = detach(entry.displayVariant, 'variant')
    return variant === entry.displayVariant ? primary : { ...primary, displayVariant: variant }
  })
  assertPaperMediaBudget(descriptors)
  return descriptors.length ? { consumption: { ...consumption, mediaArtifacts: media }, descriptors } : { consumption, descriptors }
}

function selectedFigures(payload, source) {
  const byFile = new Map()
  for (const index of selectedScreenFigures(payload.asset, payload.consumption, payload.figures,
    payload.legacyAnalysis['reading-choice-analysis-v1.json'])) {
    const figure = payload.figures[index]
    const file = figure.file
    const mimeType = typeof file === 'string' && figureTypes.get(path.extname(file).toLowerCase())
    if (!source || !mimeType || !/^[a-z0-9][a-z0-9._-]*$/iu.test(file) || file.includes('..')
      || typeof figure.figureId !== 'string' || !figure.figureId) throw paperMediaError('Unsafe paper figure declaration')
    const relative = `figures/${file}`
    const commitment = source.files?.get(relative)
    if (source.files && (!commitment || commitment.mediaType !== mimeType)) {
      throw paperMediaError('Review figure is outside the finalized revision')
    }
    const existing = byFile.get(relative)
    if (existing) existing.aliases.push(index)
    else byFile.set(relative, { slot: `figure:${index}`, id: figure.figureId, artifactId: file,
      mimeType, relative, commitment, aliases: [] })
  }
  return [...byFile.values()]
}

async function readBoundFile(root, relative, commitment, remainingBytes, limit, signal) {
  signal.throwIfAborted()
  const filename = path.join(root, relative)
  if (await realpath(filename) !== filename) throw paperMediaError('Paper figure path contains a symlink')
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await file.stat()
    const named = await lstat(filename)
    if (!before.isFile() || named.isSymbolicLink() || before.ino !== named.ino || before.dev !== named.dev) {
      throw paperMediaError('Paper figure is not a stable regular file')
    }
    if (commitment && before.size !== commitment.byteLength) throw paperMediaError('Paper figure size differs from the revision')
    if (!before.size || before.size > limit || before.size > remainingBytes) {
      throw paperMediaError('Paper figure exceeds the response budget', 413)
    }
    const bytes = Buffer.allocUnsafe(before.size)
    for (let offset = 0; offset < bytes.length;) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(bytes, offset, Math.min(64 * 1024, bytes.length - offset), offset)
      if (!bytesRead) throw paperMediaError('Paper figure was truncated')
      offset += bytesRead
    }
    const after = await file.stat()
    const finalName = await lstat(filename)
    if (before.size !== after.size || before.ctimeMs !== after.ctimeMs || before.mtimeMs !== after.mtimeMs
      || before.ino !== finalName.ino || before.dev !== finalName.dev || finalName.isSymbolicLink()
      || await realpath(filename) !== filename) throw paperMediaError('Paper figure changed while reading')
    const digest = sha256(bytes)
    if (commitment && commitment.sha256 !== digest) throw paperMediaError('Paper figure checksum differs from the revision')
    return { bytes, digest }
  } finally { await file.close() }
}

async function readFigures(root, files, signal) {
  const commitment = files?.get(figureManifestPath)
  if (files && !commitment) return []
  try {
    const { bytes } = await readBoundFile(root, figureManifestPath, commitment, figureManifestMaxBytes,
      figureManifestMaxBytes, signal)
    const manifest = JSON.parse(bytes)
    if (!Array.isArray(manifest?.figures)) throw paperMediaError('Paper figure manifest is invalid')
    return manifest.figures
  } catch (error) {
    if (!files && error.code === 'ENOENT') return []
    if (signal.aborted || error.status) throw error
    throw paperMediaError('Bound paper figure manifest could not be read')
  }
}

export function setPaperOpenVary(response) {
  const vary = response.getHeader?.('vary')
  const values = (Array.isArray(vary) ? vary.join(',') : String(vary ?? '')).split(',').map(value => value.trim()).filter(Boolean)
  if (!values.some(value => value === '*' || value.toLowerCase() === 'accept-encoding')) values.push('Accept-Encoding')
  response.setHeader?.('Vary', values.join(', '))
}

export async function sendPaperBrowseOpen({ request, response, context }, payload, figuresSource) {
  const encoding = negotiatePaperOpenEncoding(request?.headers?.['accept-encoding'])
  if (!encoding) throw Object.assign(new Error('No acceptable paper response encoding'), { status: 406, code: 'PAPER_BROWSE_ENCODING_NOT_ACCEPTABLE' })
  const controller = new AbortController()
  const { signal } = controller
  const disconnect = () => controller.abort(new Error('Paper open client disconnected'))
  const close = () => { if (!response.writableEnded) disconnect() }
  const timer = setTimeout(() => controller.abort(paperMediaError('Paper media preparation timed out')), preparationTimeoutMs)
  const cleanup = () => {
    clearTimeout(timer)
    request?.off?.('aborted', disconnect)
    response.off?.('close', close)
    response.off?.('finish', cleanup)
  }
  request?.once?.('aborted', disconnect)
  response.once?.('close', close)
  response.once?.('finish', cleanup)
  try {
    if (request?.aborted || response.destroyed) disconnect()
    signal.throwIfAborted()
    // Resolve the configured root independently of its version path; the
    // version and figures descendants may never be substituted with symlinks.
    const root = figuresSource ? path.join(await realpath(figuresSource.root), figuresSource.directory) : null
    if (figuresSource?.readManifest) payload = { ...payload, figures: await readFigures(root, figuresSource.files, signal) }
    const { consumption, descriptors } = canonicalAttachments(payload.consumption)
    const figures = selectedFigures(payload, figuresSource)
    if (descriptors.length + figures.length > paperMediaLimits.parts) throw paperMediaError('Too many paper media attachments', 413)
    if (!descriptors.length && !figures.length && encoding === 'identity') {
      signal.throwIfAborted()
      context.sendJson(response, 200, payload)
      return
    }
    let body
    if (descriptors.length || figures.length) {
      const form = new FormData()
      const mediaAttachments = []
      let usedBytes = descriptors.reduce((sum, descriptor) => sum + descriptor.byteLength, 0)
      for (const { encoded, ...descriptor } of descriptors) {
        signal.throwIfAborted()
        form.append(descriptor.slot, new Blob([Buffer.from(encoded, 'base64')], { type: descriptor.mimeType }), 'image')
        mediaAttachments.push(descriptor)
      }
      for (const { relative, commitment, ...descriptor } of figures) {
        let result
        try { result = await readBoundFile(root, relative, commitment,
          paperMediaLimits.mediaBytes - usedBytes, paperMediaLimits.partBytes, signal) }
        catch (error) {
          if (signal.aborted || error.status) throw error
          throw paperMediaError('Bound paper figure could not be read')
        }
        const { digest, bytes } = result
        const blob = new Blob([bytes], { type: descriptor.mimeType })
        usedBytes += blob.size
        form.append(descriptor.slot, blob, 'image')
        mediaAttachments.push({ ...descriptor, digest, byteLength: blob.size })
      }
      const meta = JSON.stringify({ ...payload, consumption, mediaBinding: paperMediaBinding(payload), mediaAttachments })
      if (Buffer.byteLength(meta) > paperMediaLimits.metaBytes) throw paperMediaError('Paper media metadata exceeds the response budget', 413)
      form.set('meta', meta)
      body = new Response(form)
    } else {
      body = new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json; charset=utf-8' } })
    }
    signal.throwIfAborted()
    clearTimeout(timer)
    response.setHeader('Content-Type', body.headers.get('content-type'))
    if (encoding === 'gzip') response.setHeader('Content-Encoding', 'gzip')
    const stream = Readable.fromWeb(body.body)
    if (encoding === 'gzip') await pipeline(stream, createGzip(), response, { signal })
    else await pipeline(stream, response, { signal })
  } finally { cleanup() }
}
