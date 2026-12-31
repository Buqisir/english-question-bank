import { capturePaperBrowseDraftRead, paperBrowseOpenUrl,
  type PaperBrowseDraftClock, type PaperBrowseDraftRead, type PaperBrowseTarget } from '../../auth/paperBrowseBoot.ts'
import { authLeaseScope, type AuthLease } from '../../auth/session.ts'
import { ApiError } from '../../services/httpClient.ts'
import { loadPaperBrowseOpen } from './paperBrowseOpenClient.ts'

const debounceMs = 80
const readyTtlMs = 2000
const maxInflight = 2
const maxReady = 2
const maxEntryBytes = 8 * 1024 * 1024
const maxReadyBytes = 12 * 1024 * 1024

type Timer = ReturnType<typeof setTimeout>
type Open = Awaited<ReturnType<typeof loadPaperBrowseOpen>>
type Entry = {
  paperId: string
  controller: AbortController
  draftRead: PaperBrowseDraftRead
  result: Promise<Open>
  ready?: { expires: number; bytes: number; timer: Timer }
  releaseNavigation?: () => void
}
type Intent = { paperId: string; owners: Set<string>; timer: Timer }

export class PaperBrowsePrefetch {
  private lease: AuthLease | null = null
  private intents = new Map<string, Intent>()
  private waiting = new Map<string, Entry>()
  private claimed = new Set<Entry>()
  private clock: PaperBrowseDraftClock
  private load: typeof loadPaperBrowseOpen

  constructor(clock: PaperBrowseDraftClock, load = loadPaperBrowseOpen) {
    this.clock = clock
    this.load = load
  }

  setLease(lease: AuthLease | null) {
    const previous = this.lease
    if (previous?.generation === lease?.generation && authLeaseScope(previous) === authLeaseScope(lease)) return
    previous?.generation.removeEventListener('abort', this.clear)
    this.clear()
    this.lease = lease
    if (!lease?.generation.aborted) lease?.generation.addEventListener('abort', this.clear, { once: true })
  }

  private key(lease: AuthLease, url: string) {
    return JSON.stringify([lease.generationNumber, authLeaseScope(lease), url])
  }

  private eligible(lease: AuthLease | null): lease is AuthLease {
    return lease?.authMode === 'enforced' && !lease.generation.aborted && lease.user.accountKind !== 'import_agent'
      && this.clock.pendingWrites === 0
  }

  private sameRead(read: PaperBrowseDraftRead) {
    return read.clock === this.clock && read.revision === this.clock.revision.current
      && !read.hadPendingWrite && this.clock.pendingWrites === 0
  }

  intent(target: PaperBrowseTarget, owner: string, active: boolean) {
    const lease = this.lease
    if (!lease) return
    const url = paperBrowseOpenUrl(target)
    const key = this.key(lease, url)
    const pending = this.intents.get(key)
    if (!active) {
      pending?.owners.delete(owner)
      if (pending?.owners.size === 0) this.removeIntent(key, pending)
      return
    }
    if (!this.eligible(lease) || this.waiting.has(key)) return
    if (pending) {
      pending.owners.add(owner)
      return
    }
    const timer = setTimeout(() => {
      this.intents.delete(key)
      if (this.lease === lease && this.eligible(lease)) this.start(key, target, lease)
    }, debounceMs)
    this.intents.set(key, { paperId: target.paperId, owners: new Set([owner]), timer })
  }

  private removeIntent(key: string, intent: Intent) {
    clearTimeout(intent.timer)
    this.intents.delete(key)
  }

  private start(key: string, target: PaperBrowseTarget, lease: AuthLease) {
    const inflight = [...this.waiting].filter(([, entry]) => !entry.ready)
    if (inflight.length >= maxInflight) this.discard(...inflight[0])
    const controller = new AbortController()
    const draftRead = capturePaperBrowseDraftRead(this.clock)
    const result = this.load(target, lease, controller.signal)
    const entry: Entry = { paperId: target.paperId, controller, draftRead, result }
    this.waiting.set(key, entry)
    void result.then(open => {
      if (this.waiting.get(key) !== entry) return
      if (controller.signal.aborted || !this.sameRead(draftRead) || open.byteLength > maxEntryBytes) {
        this.discard(key, entry)
        return
      }
      const ready = [...this.waiting].filter(([, row]) => row.ready)
      let bytes = ready.reduce((total, [, row]) => total + (row.ready?.bytes ?? 0), open.byteLength)
      while (ready.length >= maxReady || bytes > maxReadyBytes) {
        const [oldKey, old] = ready.shift()!
        bytes -= old.ready!.bytes
        this.discard(oldKey, old)
      }
      entry.ready = {
        bytes: open.byteLength,
        expires: performance.now() + readyTtlMs,
        timer: setTimeout(() => this.discard(key, entry), readyTtlMs),
      }
      // Ready eviction uses completion order, even when requests finished out of order.
      this.waiting.delete(key)
      this.waiting.set(key, entry)
    }, error => {
      if (controller.signal.aborted) return
      this.discard(key, entry)
      this.noteFailure(lease, target.paperId, error)
    })
  }

  claim(target: PaperBrowseTarget, lease: AuthLease, navigation: AbortSignal) {
    const active = this.lease
    if (navigation.aborted || !this.eligible(active) || active.generation !== lease.generation
      || authLeaseScope(active) !== authLeaseScope(lease)) return null
    const key = this.key(lease, paperBrowseOpenUrl(target))
    const entry = this.waiting.get(key)
    if (!entry) return null
    if (!this.sameRead(entry.draftRead) || (entry.ready && performance.now() >= entry.ready.expires)) {
      this.discard(key, entry)
      return null
    }
    this.waiting.delete(key)
    clearTimeout(entry.ready?.timer)
    this.claimed.add(entry)
    const cancel = () => this.discard(key, entry)
    navigation.addEventListener('abort', cancel, { once: true })
    entry.releaseNavigation = () => navigation.removeEventListener('abort', cancel)
    return {
      result: entry.result,
      draftRead: entry.draftRead,
      signal: entry.controller.signal,
      release: () => {
        this.claimed.delete(entry)
        entry.releaseNavigation?.()
      },
    }
  }

  leaveList(keepUrl: string | null) {
    for (const [key, intent] of this.intents) this.removeIntent(key, intent)
    const keep = keepUrl && this.lease && this.key(this.lease, keepUrl)
    for (const [key, entry] of this.waiting) if (key !== keep) this.discard(key, entry)
  }

  invalidateDraft = () => {
    this.leaveList(null)
  }

  invalidatePaper = (paperId: string) => {
    for (const [key, intent] of this.intents) if (intent.paperId === paperId) this.removeIntent(key, intent)
    for (const [key, entry] of this.waiting) if (entry.paperId === paperId) this.discard(key, entry)
    for (const entry of this.claimed) if (entry.paperId === paperId) this.discard(null, entry)
  }

  private matchesLease(lease: AuthLease) {
    return !lease.generation.aborted && this.lease?.generation === lease.generation
      && authLeaseScope(this.lease) === authLeaseScope(lease)
  }

  invalidateAccess(lease: AuthLease) {
    if (this.matchesLease(lease)) this.clear()
  }

  noteFailure(lease: AuthLease, paperId: string, error: unknown) {
    if (!(error instanceof ApiError)) return
    if (error.status === 401 || error.status === 403 || error.code === 'PAPER_BROWSE_SCOPE_MISMATCH') this.invalidateAccess(lease)
    else if (error.status === 404 && this.matchesLease(lease)) this.invalidatePaper(paperId)
  }

  private discard(key: string | null, entry: Entry) {
    if (key && this.waiting.get(key) === entry) this.waiting.delete(key)
    this.claimed.delete(entry)
    clearTimeout(entry.ready?.timer)
    entry.releaseNavigation?.()
    entry.controller.abort()
  }

  private clear = () => {
    this.leaveList(null)
    for (const entry of this.claimed) this.discard(null, entry)
  }
}
