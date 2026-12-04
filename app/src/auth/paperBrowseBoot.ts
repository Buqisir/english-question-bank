import { apiFetch } from '../services/httpClient.ts'
import { tracePaperOpen } from '../services/paperOpenTrace.ts'
import { currentAuthGeneration, fetchMe, trackAuthChanges, type AuthLease, type MeResponse } from './session.ts'

export type PaperBrowseTarget = {
  paperId: string
  version: string | null
  reviewRevision: string | null
}

export function readPaperBrowseTarget(params: URLSearchParams): PaperBrowseTarget | null {
  const paperId = params.get('paperId')
  const version = params.get('version')
  const reviewRevision = params.get('reviewRevision')
  if (params.get('view') !== 'paper-browse' || !paperId
    || !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(paperId)
    || ['view', 'paperId', 'version', 'reviewRevision'].some(key => params.getAll(key).length > 1)
    || (version !== null && !/^v[1-9]\d*$/.test(version))
    || (reviewRevision !== null && !/^rev-[a-f0-9-]{36}$/.test(reviewRevision))
    || (version && reviewRevision)) return null
  return { paperId, version, reviewRevision }
}

export function paperBrowseOpenUrl({ paperId, version, reviewRevision }: PaperBrowseTarget) {
  const params = new URLSearchParams({ paperId })
  if (version) params.set('version', version)
  if (reviewRevision) params.set('reviewRevision', reviewRevision)
  return '/api/paper-browse/open?' + params
}

export function requestPaperBrowseOpen(url: string, signal: AbortSignal, after?: readonly string[]) {
  if (after !== undefined) tracePaperOpen('request', { url, after })
  return apiFetch(url, { signal, credentials: 'same-origin', cache: 'no-store' })
}

export function createPaperBrowseDraftClock() {
  return { revision: { current: 0 }, pendingWrites: 0 }
}

export type PaperBrowseDraftClock = ReturnType<typeof createPaperBrowseDraftClock>
export function capturePaperBrowseDraftRead(clock: PaperBrowseDraftClock) {
  return { clock, revision: clock.revision.current, hadPendingWrite: clock.pendingWrites > 0 }
}

export type PaperBrowseDraftRead = ReturnType<typeof capturePaperBrowseDraftRead>

type Boot = {
  generation: AbortSignal
  url: string
  controller: AbortController
  me: Promise<MeResponse> | null
  response: Promise<Response>
  draftRead: ReturnType<typeof capturePaperBrowseDraftRead>
  consumers: number
}

let boot: Boot | null = null

export function discardPaperBrowseBoot() {
  const previous = boot
  boot = null
  if (previous) {
    previous.generation.removeEventListener('abort', discardPaperBrowseBoot)
    previous.controller.abort()
  }
}

export function startPaperBrowseBoot(target: PaperBrowseTarget) {
  trackAuthChanges()
  discardPaperBrowseBoot()
  const generation = currentAuthGeneration()
  const url = paperBrowseOpenUrl(target)
  const controller = new AbortController()
  const draftRead = capturePaperBrowseDraftRead(createPaperBrowseDraftClock())
  const me = fetchMe(generation)
  const response = requestPaperBrowseOpen(url, controller.signal)
  // Requests can settle before their importing consumers are mounted.
  void me.catch(() => {})
  void response.catch(() => {})
  boot = { generation, url, controller, me, response, draftRead, consumers: 0 }
  generation.addEventListener('abort', discardPaperBrowseBoot, { once: true })
}

export function peekPaperBrowseBootMe() {
  return boot?.me
}

export function finishPaperBrowseBootMe() {
  if (boot) boot.me = null
}

export function initialPaperBrowseDraftClock(target: PaperBrowseTarget | null) {
  return target && boot?.url === paperBrowseOpenUrl(target) ? boot.draftRead.clock : null
}

export function discardPaperBrowseBootOutside(target: PaperBrowseTarget | null) {
  if (boot && (!target || boot.url !== paperBrowseOpenUrl(target))) discardPaperBrowseBoot()
}

export function claimPaperBrowseBoot(target: PaperBrowseTarget, lease: AuthLease) {
  const slot = boot
  if (!slot || slot.generation !== lease.generation
    || slot.url !== paperBrowseOpenUrl(target)) return null
  slot.consumers += 1
  return {
    response: slot.response,
    draftRead: slot.draftRead,
    finish() {
      if (boot !== slot) return
      boot = null
      slot.generation.removeEventListener('abort', discardPaperBrowseBoot)
    },
    release() {
      slot.consumers -= 1
      // StrictMode synchronously acquires the same request again after cleanup.
      queueMicrotask(() => {
        if (boot === slot && slot.consumers === 0) discardPaperBrowseBoot()
      })
    },
  }
}
