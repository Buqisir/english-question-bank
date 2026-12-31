import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import {
  assertPaperMediaBudget, paperMediaBinding, paperMediaError, paperMediaLimits,
  paperMediaMime, paperMediaTail,
} from '../../shared/paper-browse/mediaTransport.mjs'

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

export function preparePaperBrowseOpenBody(payload, signal) {
  const { consumption, descriptors } = canonicalAttachments(payload.consumption)
  if (!descriptors.length) return null
  const form = new FormData()
  const mediaAttachments = []
  for (const { encoded, ...descriptor } of descriptors) {
    signal?.throwIfAborted()
    form.append(descriptor.slot, new Blob([Buffer.from(encoded, 'base64')], { type: descriptor.mimeType }), 'image')
    mediaAttachments.push(descriptor)
  }
  const meta = JSON.stringify({ ...payload, consumption, mediaBinding: paperMediaBinding(payload), mediaAttachments })
  if (Buffer.byteLength(meta) > paperMediaLimits.metaBytes) throw paperMediaError('Paper media metadata exceeds the response budget', 413)
  form.set('meta', meta)
  return new Response(form)
}

export function setPaperOpenVary(response) {
  const vary = response.getHeader?.('vary')
  const values = (Array.isArray(vary) ? vary.join(',') : String(vary ?? '')).split(',').map(value => value.trim()).filter(Boolean)
  if (!values.some(value => value === '*' || value.toLowerCase() === 'accept-encoding')) values.push('Accept-Encoding')
  response.setHeader?.('Vary', values.join(', '))
}

export async function sendPaperBrowseOpen({ request, response, context }, payload) {
  const encoding = negotiatePaperOpenEncoding(request?.headers?.['accept-encoding'])
  if (!encoding) throw Object.assign(new Error('No acceptable paper response encoding'), { status: 406, code: 'PAPER_BROWSE_ENCODING_NOT_ACCEPTABLE' })
  const controller = new AbortController()
  const { signal } = controller
  const disconnect = () => controller.abort(new Error('Paper open client disconnected'))
  const close = () => { if (!response.writableEnded) disconnect() }
  const cleanup = () => {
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
    let body = preparePaperBrowseOpenBody(payload, signal)
    if (!body && encoding === 'identity') {
      signal.throwIfAborted()
      context.sendJson(response, 200, payload)
      return
    }
    body ??= new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json; charset=utf-8' } })
    signal.throwIfAborted()
    response.setHeader('Content-Type', body.headers.get('content-type'))
    if (encoding === 'gzip') response.setHeader('Content-Encoding', 'gzip')
    const stream = Readable.fromWeb(body.body)
    if (encoding === 'gzip') await pipeline(stream, createGzip(), response, { signal })
    else await pipeline(stream, response, { signal })
  } finally { cleanup() }
}
