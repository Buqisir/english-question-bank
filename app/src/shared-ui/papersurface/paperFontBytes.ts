export type PaperFontAsset = {
  family: string
  style: string
  weight: string
  path: string
  sha256: string
  unicodeRange?: string
}

const requests = new Map<string, Promise<ArrayBuffer>>()
const registered = new Set<string>()

export function isPaperFontRegistered(asset: PaperFontAsset) {
  return registered.has(asset.sha256)
}

export function markPaperFontRegistered(asset: PaperFontAsset) {
  registered.add(asset.sha256)
}

async function readVerifiedBytes(asset: PaperFontAsset, cache: RequestCache): Promise<ArrayBuffer | null> {
  const response = await fetch(asset.path, { cache })
  if (!response.ok) throw new Error('Paper font unavailable')
  const bytes = await response.arrayBuffer()
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  return digest === asset.sha256 ? bytes : null
}

export function fetchPaperFontBytes(asset: PaperFontAsset, onRequest?: () => void): Promise<ArrayBuffer> {
  const existing = requests.get(asset.sha256)
  if (existing) return existing
  onRequest?.()
  const pending = (async () => {
    // A damaged immutable cache entry can be repaired once from the origin.
    const bytes = await readVerifiedBytes(asset, 'force-cache') ?? await readVerifiedBytes(asset, 'reload')
    if (!bytes) throw new Error('Paper font integrity mismatch')
    return bytes
  })()
  requests.set(asset.sha256, pending)
  void pending.catch(() => releasePaperFontBytes(asset, pending))
  return pending
}

export function releasePaperFontBytes(asset: PaperFontAsset, pending: Promise<ArrayBuffer>) {
  if (requests.get(asset.sha256) === pending) requests.delete(asset.sha256)
}
