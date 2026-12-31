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

export type PaperSheetItem = { sourcePaperId: string; groupId: string }

const SAFE_PAPER_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/
const SAFE_GROUP_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,191}$/u

/** BUB-325 trial only: ?sheet=paperId~groupId,paperId~groupId names the draft groups, in draft order. */
export function readPaperSheetItems(params: URLSearchParams): PaperSheetItem[] | null {
  const raw = params.get('sheet')
  if (!raw || params.getAll('sheet').length > 1) return null
  const items = raw.split(',').map(entry => {
    const [sourcePaperId = '', groupId = '', ...rest] = entry.split('~')
    return rest.length ? null : { sourcePaperId, groupId }
  })
  return items.every(item => item && SAFE_PAPER_ID.test(item.sourcePaperId) && SAFE_GROUP_ID.test(item.groupId))
    ? items as PaperSheetItem[] : null
}

/** Each source paper's Group ids, in draft order; one slice request per paper. */
export function paperSheetGroupsByPaper(items: ReadonlyArray<PaperSheetItem>) {
  const groupsByPaper = new Map<string, string[]>()
  for (const { sourcePaperId, groupId } of items) {
    const groupIds = groupsByPaper.get(sourcePaperId) ?? []
    if (!groupIds.includes(groupId)) groupIds.push(groupId)
    groupsByPaper.set(sourcePaperId, groupIds)
  }
  return groupsByPaper
}

export function paperSliceUrl(paperId: string, groupIds: ReadonlyArray<string>) {
  const params = new URLSearchParams({ paperId })
  for (const groupId of groupIds) params.append('groupId', groupId)
  return '/api/paper-browse/slice?' + params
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
  /** The paper page's open URL; on a draft sheet, the page target's open URL (the sheet keeps its boot while it stays). */
  url: string
  /** 'sheet' (BUB-325): the requests are the draft's slices, keyed by URL. */
  kind: 'open' | 'sheet'
  controller: AbortController
  me: Promise<MeResponse> | null
  responses: ReadonlyMap<string, Promise<Response>>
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

function startBoot(kind: Boot['kind'], url: string, requestUrls: ReadonlyArray<string>) {
  trackAuthChanges()
  discardPaperBrowseBoot()
  const generation = currentAuthGeneration()
  const controller = new AbortController()
  const draftRead = capturePaperBrowseDraftRead(createPaperBrowseDraftClock())
  const me = fetchMe(generation)
  const responses = new Map(requestUrls.map(requestUrl => [requestUrl, requestPaperBrowseOpen(requestUrl, controller.signal)]))
  // Requests can settle before their importing consumers are mounted.
  void me.catch(() => {})
  for (const response of responses.values()) void response.catch(() => {})
  boot = { generation, url, kind, controller, me, responses, draftRead, consumers: 0 }
  generation.addEventListener('abort', discardPaperBrowseBoot, { once: true })
}

export function startPaperBrowseBoot(target: PaperBrowseTarget) {
  const url = paperBrowseOpenUrl(target)
  startBoot('open', url, [url])
}

/**
 * BUB-325: a draft sheet's slices start with the page, as the paper page's
 * open does, instead of after the session check. The page claims them once
 * its lease is confirmed (claimPaperSheetBoot).
 */
export function startPaperSheetBoot(target: PaperBrowseTarget, items: ReadonlyArray<PaperSheetItem>) {
  const urls = [...paperSheetGroupsByPaper(items)].map(([paperId, groupIds]) => paperSliceUrl(paperId, groupIds))
  startBoot('sheet', paperBrowseOpenUrl(target), urls)
}

export function peekPaperBrowseBootMe() {
  return boot?.me
}

export function finishPaperBrowseBootMe() {
  if (boot) boot.me = null
}

export function initialPaperBrowseDraftClock(target: PaperBrowseTarget | null) {
  return target && boot?.kind === 'open' && boot.url === paperBrowseOpenUrl(target) ? boot.draftRead.clock : null
}

export function discardPaperBrowseBootOutside(target: PaperBrowseTarget | null) {
  if (boot && (!target || boot.url !== paperBrowseOpenUrl(target))) discardPaperBrowseBoot()
}

function claimSlot(slot: Boot) {
  slot.consumers += 1
  return {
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

/** The startup slices of exactly these URLs, if they were started under this lease's generation. */
export function claimPaperSheetBoot(urls: ReadonlyArray<string>, lease: AuthLease) {
  const slot = boot
  if (!slot || slot.kind !== 'sheet' || slot.generation !== lease.generation
    || slot.responses.size !== urls.length || urls.some(url => !slot.responses.has(url))) return null
  return { responses: slot.responses, ...claimSlot(slot) }
}

export function claimPaperBrowseBoot(target: PaperBrowseTarget, lease: AuthLease) {
  const slot = boot
  const url = paperBrowseOpenUrl(target)
  if (!slot || slot.kind !== 'open' || slot.generation !== lease.generation
    || slot.url !== url) return null
  return { response: slot.responses.get(url)!, draftRead: slot.draftRead, ...claimSlot(slot) }
}
