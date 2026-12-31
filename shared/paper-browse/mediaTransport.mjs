import { isBase64String } from '../paper-canonical/base64.mjs'
import { sha256 } from '../paper-canonical/stable.mjs'

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
export const paperMediaLimits = Object.freeze({
  parts: 256, partBytes: 50 * 1024 * 1024, mediaBytes: 128 * 1024 * 1024, metaBytes: 16 * 1024 * 1024,
})
const deliveryBytes = paperMediaLimits.mediaBytes + paperMediaLimits.metaBytes + 256 * 1024
const mediaMime = /^image\/(?:png|jpeg|webp)$/u
const digestFormat = /^sha256:[0-9a-f]{64}$/u
const slotFormat = /^(?:canonical:(0|[1-9]\d*):(primary|variant))$/u

export function paperMediaError(message, status = 409) {
  return Object.assign(new Error(message), { status, code: status === 413 ? 'PAPER_BROWSE_MEDIA_TOO_LARGE' : 'PAPER_BROWSE_MEDIA_INVALID' })
}

export function paperMediaBinding(payload) {
  return [payload.paperId, payload.version, payload.reviewRevision, payload.sourceAssetVersion, payload.publicationDigest]
}

export function assertPaperMediaBudget(parts) {
  let total = 0
  if (parts.length > paperMediaLimits.parts) throw paperMediaError('Too many paper media attachments', 413)
  for (const { byteLength } of parts) {
    if (!Number.isSafeInteger(byteLength) || byteLength < 1) throw paperMediaError('Invalid paper media size')
    total += byteLength
    if (byteLength > paperMediaLimits.partBytes || total > paperMediaLimits.mediaBytes) {
      throw paperMediaError('Paper media exceeds the response budget', 413)
    }
  }
}

export function paperMediaTail(encoded) {
  if (!isBase64String(encoded) || !encoded.length) throw paperMediaError('Invalid paper media Base64')
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  const mask = padding === 2 ? 15 : padding === 1 ? 3 : 0
  return mask ? alphabet.indexOf(encoded.at(-padding - 1)) & mask : 0
}

function restorePaperMediaTail(encoded, tail) {
  if (tail === undefined) return encoded
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  const mask = padding === 2 ? 15 : padding === 1 ? 3 : 0
  if (!Number.isSafeInteger(tail) || tail < 1 || tail > mask) throw paperMediaError('Invalid paper media padding bits')
  const index = encoded.length - padding - 1
  return encoded.slice(0, index) + alphabet[alphabet.indexOf(encoded[index]) | tail] + encoded.slice(index + 1)
}

function encodeBase64(bytes) {
  const chunkBytes = 24 * 1024
  const chunks = []
  for (let i = 0; i < bytes.length; i += chunkBytes) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + chunkBytes))))
  }
  return chunks.join('')
}

function validatePayload(payload, target) {
  const { paperId, version, reviewRevision, sourceAssetVersion, publicationDigest, consumption, asset, figures } = payload ?? {}
  if (paperId !== target.paperId || reviewRevision !== (target.reviewRevision ?? null)
    || (target.version && version !== target.version) || consumption?.paperId !== paperId
    || payload.consumerId !== 'screen' || asset?.paper?.paperId !== paperId || !Array.isArray(asset.content?.blocks)
    || sourceAssetVersion !== (consumption.sourceAssetVersion ?? null) || !Array.isArray(figures)
    || !payload.legacyAnalysis || typeof payload.legacyAnalysis !== 'object' || Array.isArray(payload.legacyAnalysis)
    || (consumption.mediaArtifacts != null && !Array.isArray(consumption.mediaArtifacts))
    || (reviewRevision ? version !== null || publicationDigest !== null
      : !/^v[1-9]\d*$/u.test(version) || !Number.isSafeInteger(sourceAssetVersion) || sourceAssetVersion < 1
        || !digestFormat.test(publicationDigest) || publicationDigest !== consumption.publicationDigest
        || asset.paper.assetVersion !== sourceAssetVersion)
    || payload.assetBase !== (reviewRevision
      ? `/api/import-review-preview/revisions/${encodeURIComponent(reviewRevision)}/asset`
      : `/paper-assets/${paperId}/versions/${version}`)) throw paperMediaError('Paper open target does not match the response')
  for (const media of consumption.mediaArtifacts ?? []) {
    if (media?.encodedBytes != null || media?.displayVariant?.encodedBytes != null) {
      throw paperMediaError('Paper media must be carried in attachments')
    }
  }
}

function countBody(response, count, limit = Infinity) {
  if (!response.body) return response
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      count.byteLength += chunk.byteLength
      if (count.byteLength > limit) throw paperMediaError('Paper media body exceeds its budget', 413)
      controller.enqueue(chunk)
    },
  }))
  return new Response(body, { headers: { 'content-type': response.headers.get('content-type') } })
}

export async function decodePaperBrowseOpen(response, target, signal) {
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  const count = { byteLength: 0 }
  if (type === 'application/json') {
    const payload = await countBody(response, count).json()
    validatePayload(payload, target)
    if (Object.hasOwn(payload, 'mediaAttachments') || Object.hasOwn(payload, 'mediaBinding')) {
      throw paperMediaError('Missing paper media attachments')
    }
    return { payload, byteLength: count.byteLength }
  }
  if (type !== 'multipart/form-data') throw paperMediaError('Unsupported paper media response')
  signal?.throwIfAborted()
  if (!response.body) throw paperMediaError('Missing paper media body')
  const parts = new Map()
  for (const [key, part] of await countBody(response, count, deliveryBytes).formData()) {
    if (parts.has(key) || (key !== 'meta' && !slotFormat.test(key)) || parts.size > paperMediaLimits.parts) {
      throw paperMediaError('Duplicate or invalid paper media part')
    }
    parts.set(key, part)
  }
  const meta = parts.get('meta')
  if (typeof meta !== 'string' || new TextEncoder().encode(meta).byteLength > paperMediaLimits.metaBytes) {
    throw paperMediaError('Invalid paper media metadata')
  }
  parts.delete('meta')
  const { mediaBinding, mediaAttachments, ...payload } = JSON.parse(meta)
  validatePayload(payload, target)
  const expectedBinding = paperMediaBinding(payload)
  if (!Array.isArray(mediaBinding) || mediaBinding.length !== expectedBinding.length
    || !expectedBinding.every((value, index) => value === mediaBinding[index])
    || !Array.isArray(mediaAttachments) || !mediaAttachments.length || mediaAttachments.length !== parts.size) {
    throw paperMediaError('Paper media binding or attachment count differs')
  }
  assertPaperMediaBudget(mediaAttachments)
  const seen = new Set()
  for (const descriptor of mediaAttachments) {
    signal?.throwIfAborted()
    const { slot, byteLength, mimeType, digest, id, artifactId, tail, aliases } = descriptor
    const match = typeof slot === 'string' && slotFormat.exec(slot)
    const part = parts.get(slot)
    if (!match || seen.has(slot) || !(part instanceof Blob) || part.size !== byteLength || part.type !== mimeType
      || !mediaMime.test(mimeType) || !digestFormat.test(digest)) throw paperMediaError('Invalid paper media attachment')
    seen.add(slot)
    const media = payload.consumption.mediaArtifacts?.[Number(match[1])]
    const image = match[2] === 'primary' ? media : media?.displayVariant
    if (!image || media.mediaId !== id || image.sourceArtifactRef?.artifactId !== artifactId
      || image.sha256 !== digest || image.mimeType !== mimeType || Object.hasOwn(image, 'encodedBytes')
      || aliases !== undefined || (image.byteLength !== undefined && image.byteLength !== byteLength)) {
      throw paperMediaError('Canonical media attachment has a different slot identity')
    }
    const bytes = new Uint8Array(await part.arrayBuffer())
    if (sha256(bytes) !== digest) throw paperMediaError('Canonical media attachment checksum differs')
    image.encodedBytes = restorePaperMediaTail(encodeBase64(bytes), tail)
  }
  return { payload, byteLength: count.byteLength }
}

export { mediaMime as paperMediaMime }
