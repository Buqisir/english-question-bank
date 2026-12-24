/**
 * 整份保存的自动保存（BUB-630）：停手一会儿就存，一次只有一个请求在路上，说不准时先核对，网好了自己补上。
 * 不依赖 React，也不知道存到哪里；存、核对都由 store 给。
 *
 * 守住的规矩：
 * - 路上那一笔落定之前改的，不另发；落定后只发最新的一份。
 * - 「已保存」只在没有更新的内容等着时才说。
 * - 说不准（没收到回信、5xx）的那一笔，在核对清楚之前不发下一笔。不然会把自己存上的那一版当成别处改的。
 * - 被明确退回的不自动重试，等下一次改动；其余失败间隔逐渐拉长地重试，网好了、切回页面马上试。
 * - 离开（stop）不丢最后一笔：立刻发，发不出去就在后台接着试，直到存上、被退回或 cancel()。
 */
import { writeOutcome, type WriteOutcome } from './writeOutcome.ts'

/** ref：存在哪、第几版，由 store 定。还没建过是 null。 */
export interface AutosaveStore<Value, Ref> {
  /** 存一份。stale：拿到了位置，但那里不是刚发的内容（防重编号认出了上一次建的），要接着再存。 */
  save(value: Value, base: Ref | null): Promise<{ ref: Ref; stale?: boolean }>
  /**
   * 没收到回信后，看那边现在是什么样。saved：就是刚发的那份；unsaved：没存上，还是 base；changed：别处改过。
   * 不给就当没存上，直接重发（重发本来就安全时用）。
   */
  check?(sent: Value, base: Ref | null): Promise<{ kind: 'saved' | 'changed'; ref: Ref } | { kind: 'unsaved' }>
  /** 这个报错是不是「别处改过了」；是就给那边最新的 ref。 */
  conflict?(error: unknown): Ref | null
  outcome?(error: unknown): WriteOutcome
}

export type AutosaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error'

export type AutosaveState<Value, Ref> = {
  status: AutosaveStatus
  /** 那边存着的那一份；status 是 saved 时，屏幕上的就是它（同一个对象）。 */
  saved: { value: Value; ref: Ref } | null
  /** 拿到的位置。已经建了但内容还没存上时，比 saved 先有。 */
  ref: Ref | null
}

export type AutosaveOptions<Value, Ref> = {
  store: AutosaveStore<Value, Ref>
  delayMs: number
  initial?: { value: Value; ref: Ref } | null
  /** 别处改过，已改用这边的盖上去。 */
  onConflict?: () => void
  /** 网好了、切回页面时叫一声；返回取消函数。 */
  onWake?: (wake: () => void) => () => void
  timers?: { set(run: () => void, ms: number): unknown; clear(handle: unknown): void }
}

const RETRY_FIRST_MS = 2_000
const RETRY_MAX_MS = 60_000

export function onPageWake(wake: () => void): () => void {
  const visible = () => { if (document.visibilityState === 'visible') wake() }
  window.addEventListener('online', wake)
  document.addEventListener('visibilitychange', visible)
  return () => {
    window.removeEventListener('online', wake)
    document.removeEventListener('visibilitychange', visible)
  }
}

export type Autosave<Value, Ref> = ReturnType<typeof createAutosave<Value, Ref>>

export function createAutosave<Value, Ref>({
  store, delayMs, initial = null, onConflict, onWake = onPageWake,
  timers = { set: (run, ms) => setTimeout(run, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) },
}: AutosaveOptions<Value, Ref>) {
  let saved = initial
  let ref: Ref | null = initial?.ref ?? null
  let latest: { value: Value } | null = initial && { value: initial.value }
  /** 发出去了、还说不准存没存上的那一份。 */
  let uncertain: { value: Value; base: Ref | null } | null = null
  /** 关网页时另外发出去的那几份（assumeSent），不知道到没到。 */
  let alsoSent: Value[] = []
  /** 正在路上的那一份。 */
  let sending: { value: Value } | null = null
  let running: Promise<void> | null = null
  let failure: 'retry' | 'refused' | null = null
  /** 连着几轮没成；决定下一次隔多久。 */
  let failures = 0
  /** due：改动的等待时间已到（或要求立刻存），可以发。 */
  let due = false
  let timer: unknown = null
  let stopWake: (() => void) | null = null
  let started = false
  let cancelled = false
  const listeners = new Set<() => void>()

  /** 发出去了、可能正在盖掉那边的另一份。这时哪怕又改回了 saved 那一份，也还得再存一次。 */
  const outstanding = () => [sending, uncertain].some(each => each && each.value !== latest?.value) || alsoSent.some(value => value !== latest?.value)
  const unsaved = () => latest !== null && (saved === null || latest.value !== saved.value || outstanding())
  const compute = (): AutosaveState<Value, Ref> => ({
    status: running ? 'saving' : failure && unsaved() ? 'error' : unsaved() ? 'dirty' : saved ? 'saved' : 'idle', saved, ref,
  })
  let state = compute()
  const emit = () => {
    const next = compute()
    if (next.status === state.status && next.saved === state.saved && next.ref === state.ref) return
    state = next
    for (const listener of [...listeners]) listener()
  }
  const setTimer = (run: () => void, ms: number) => {
    timers.clear(timer)
    timer = timers.set(() => { timer = null; run() }, ms)
  }
  const clearTimer = () => { timers.clear(timer); timer = null }
  const landed = (value: Value, next: Ref) => { ref = next; saved = { value, ref: next }; failures = 0; alsoSent = [] }
  const left = () => unsaved() ? { value: latest!.value, ref, uncertain: (sending ?? uncertain)?.value ?? null } : null
  /** 那边不是原来的样子：先看是不是自己关网页时发的那一份，不是才算别处改过。 */
  async function changed(next: Ref, base: Ref | null): Promise<'missed' | null> {
    if (alsoSent.length && store.check) {
      uncertain = { value: alsoSent.pop()!, base }
      return step()
    }
    ref = next
    onConflict?.()
    return null
  }

  /** 发一笔，或核对说不准的那一笔。答 missed 表示发过、核对过、确实没存上。 */
  async function step(): Promise<'missed' | null> {
    if (uncertain) {
      const { value, base } = uncertain
      const found = await store.check!(value, base)
      uncertain = null
      if (found.kind === 'saved') landed(value, found.ref)
      else if (found.kind === 'changed') return changed(found.ref, base)
      return found.kind === 'unsaved' ? 'missed' : null
    }
    const value = latest!.value, base = ref
    sending = { value }
    try {
      const result = await store.save(value, base)
      if (result.stale) { ref = result.ref; alsoSent = [] }
      else landed(value, result.ref)
      return null
    } catch (error) {
      const other = store.conflict?.(error) ?? null
      if (other !== null) return await changed(other, base)
      if ((store.outcome ?? writeOutcome)(error) === 'refused') throw error
      if (!store.check) throw error
      uncertain = { value, base }
      return await step()
    } finally {
      sending = null
    }
  }

  async function run() {
    let sent = latest?.value
    let missed = 0
    try {
      // 等在路上的改动自己的时间没到（due 为假），就让它的计时去叫。
      while (!cancelled && (due || uncertain) && (unsaved() || uncertain)) {
        due = false
        sent = latest!.value
        // 确实没存上：头一回马上再发，还不行就隔一阵。
        if (await step() === 'missed' && ++missed > 1) { failure = 'retry'; break }
        // 冲突、旧内容、没存上：同一份还没存上，接着发。
        if (unsaved() && latest!.value === sent) due = true
        // 路上又改了：时间到了的由 due 接着发；没到的等计时。
      }
    } catch (error) {
      failure = (store.outcome ?? writeOutcome)(error) === 'refused' ? 'refused' : 'retry'
      // 被退回的是旧的那份，后面又改过：不算新的这份被退回。
      if (failure === 'refused' && latest!.value !== sent) failure = null
    }
  }

  function pump(): Promise<void> {
    if (running) return running
    if (cancelled || !(unsaved() || uncertain)) { release(); return Promise.resolve() }
    failure = null
    const current: Promise<void> = run().then(() => {
      running = null
      if (!cancelled && failure === 'retry') {
        failures += 1
        due = true
        setTimer(() => { void pump() }, Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** Math.min(failures - 1, 5)))
      } else if (!cancelled && !failure && due && unsaved()) {
        void pump()
      }
      emit()
      release()
    })
    running = current
    emit()
    return current
  }

  function wake() {
    if (failure !== 'retry' || running) return
    clearTimer()
    void pump()
  }
  /** 已经离开、又没有要补的了：不再听网络。 */
  function release() {
    if (started || running || (!cancelled && failure !== 'refused' && (unsaved() || uncertain))) return
    clearTimer()
    stopWake?.()
    stopWake = null
  }
  function flush(): Promise<void> {
    if (cancelled) return Promise.resolve()
    if (unsaved()) due = true
    clearTimer()
    const settle = async (): Promise<void> => {
      await pump()
      if (running) await settle()
    }
    return settle()
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    change(value: Value) {
      if (cancelled) return
      latest = { value }
      failure = null
      due = false
      setTimer(() => { due = true; void pump() }, delayMs)
      emit()
    },
    /** 马上存。存上、被退回或这一轮没成（后面自己重试）时落定，不抛错。 */
    flush,
    /** 开始用：听网络和页面切换。返回的函数是离开：立刻发最后一笔，没成就在后台接着试。 */
    start() {
      started = true
      stopWake ??= onWake(wake)
      return () => { started = false; void flush() }
    },
    /** 还没存上的：最新内容、位置、发出去还没回信的那份。都存上了是 null。 */
    unsaved: left,
    /** 关网页时最新内容已经另外发出去了，不等回信。网页要是又回来（后退缓存），先核对它到没到。 */
    assumeSent() {
      if (cancelled || !unsaved() || !store.check) return
      if (running || uncertain) { alsoSent.push(latest!.value); return }
      uncertain = { value: latest!.value, base: ref }
      failure = 'retry'
      due = true
      setTimer(() => { void pump() }, RETRY_FIRST_MS)
      emit()
    },
    /** 不再存。返回还没存上的（没有就是 null）；路上那一笔不等。 */
    cancel() {
      const rest = left()
      cancelled = true
      started = false
      release()
      return rest
    },
  }
}
