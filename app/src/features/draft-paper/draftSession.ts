// 草稿保存模块（BUB-628）：草稿卷工作台的「确认稿、写入排队、换草稿」都归这里管，不依赖 React，Node 里就能跑检查。
//
// 分五次搬：这是第 1 次，只收这三样，十种改动的旧写法仍在工作台，经 at().write / at().saveLayout / at().accept 从这里过，行为不变。
// 之后每搬一种改动，就把「做了以后什么样、怎么发、怎么从服务器的卷子上认出已存上」写进来。
//
// generation（第几次打开）：每打开一次草稿就换一个号，A → B → A 算三次。要换草稿时号先变，新的一份读回来才显示；
// 旧号发起的写照常落库、照常通知 App，但不再动界面。
import type { DraftPaper } from '../../domain/questionBank'

export type LayoutOwner = 'order' | 'edit'

export type DraftSessionState = {
  // 画面上这一份（换草稿时，新的读回来之前仍是旧的）和它是第几次打开。
  draft: DraftPaper | null
  generation: number
  // 改题组表的写入还有几笔没落定；为 0 才发分页请求、放开导出。
  layoutSaves: number
  // 写了什么服务器说不准、重新读也没读到：先核实，不再接新的写。
  uncertain: boolean
}

// 一次渲染能用的那几样：记住这次渲染看到的 generation 和当时的 App 回调，之后换了草稿或换了登录，旧闭包不会串过去。
export type DraftSessionView = {
  isCurrent: () => boolean
  // 排进写入总队列。轮到它时已经换了草稿就不发；会话结束（AbortError）不算出错。
  write: (id: string, run: () => Promise<void>) => Promise<void>
  // 改题组表的写：同一时间只接一笔 edit；order 只在没有别的在路上时接。没接就直接返回，不调 onIdle。
  // onIdle：这一笔落定、位置空出来以后立刻调（接着发排着的顺序）。
  saveLayout: (id: string, run: () => Promise<void>, owner: LayoutOwner, onIdle?: () => void) => Promise<void>
  // 收下服务器回的卷子。先通知 App（notify=false 时不通知）；已经换了草稿就到此为止，返回 false。
  accept: (next: DraftPaper, notify?: boolean) => boolean
}

export type DraftSessionHost = {
  // App 的写入总队列（找题页的加入也排在里面）；没给就用模块自己的队。
  runWrite?: (write: () => Promise<void>) => Promise<void>
  onDraftChanged?: (draft?: DraftPaper) => void
}

export type LoadHooks = {
  waitFirst?: () => Promise<unknown>
  // 读到一半发现已经换了草稿（isLive() 为假）就返回 null，结果丢掉。
  read: (isLive: () => boolean) => Promise<DraftPaper | null>
  // 下面几个都和状态变化在同一刻同步调，画面只重画一次。
  opened: (draft: DraftPaper) => void
  failed: (error: unknown) => void
}

export type SwitchHooks = {
  read: (id: string) => Promise<DraftPaper>
  opened: (draft: DraftPaper) => void
  failed: (error: unknown) => void
  // 留在原草稿，但原草稿有写入的结果要核实：读到了 / 还是读不到（retry 再核实一次）。
  verified: (draft: DraftPaper, error: unknown) => void
  unverified: (retry: () => void) => void
}

export class DraftSession {
  private state: DraftSessionState = { draft: null, generation: 0, layoutSaves: 0, uncertain: false }
  private listeners = new Set<() => void>()
  private live = 0
  private confirmedDraft: DraftPaper | null = null
  private owner: LayoutOwner | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private writes = new Map<string, Promise<unknown>>()
  private openedOnce = false
  // 从这份草稿换走时它还有写入没落定：换不过去要留下来，就得先核实它。
  private verifyOnStay: string | null = null

  getState = (): DraftSessionState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  // 正在用（或正要打开）的是第几次打开。换草稿那一刻就变，比 getState().generation 早。
  get generation(): number { return this.live }
  // 服务器确认过的卷子；换草稿期间是 null。
  get confirmed(): DraftPaper | null { return this.confirmedDraft }
  get layoutOwner(): LayoutOwner | null { return this.owner }
  get uncertain(): boolean { return this.state.uncertain }

  setUncertain(uncertain: boolean): void {
    this.update({ uncertain })
  }

  // 工作台卸载、或要读的草稿变了：旧闭包当场失效。
  invalidate(): void {
    this.live += 1
  }

  // 这份草稿已经排进去的写都落定（成功失败都算）。
  async settled(id: string): Promise<void> {
    await this.writes.get(id)
  }

  at(generation: number, host: DraftSessionHost): DraftSessionView {
    const isCurrent = () => generation === this.live
    const write = (id: string, run: () => Promise<void>) => this.enqueue(id, async () => {
      if (isCurrent()) await run()
    }, host)
    return {
      isCurrent,
      write,
      saveLayout: async (id, run, owner, onIdle) => {
        if (!isCurrent() || this.uncertain) return
        if (this.owner === 'edit' || (owner === 'order' && this.owner)) return
        this.owner = owner
        this.update({ layoutSaves: this.state.layoutSaves + 1 })
        try {
          await write(id, async () => {
            if (!this.uncertain) await run()
          })
        } finally {
          if (isCurrent()) {
            // 排序在路上时可以再接一笔 edit，它会接过位置；那时排序先落定，不能把它的位置清掉。
            if (this.owner === owner) this.owner = null
            this.update({ layoutSaves: this.state.layoutSaves - 1 })
            if (!this.owner) onIdle?.()
          }
        }
      },
      accept: (next, notify = true) => {
        if (notify) host.onDraftChanged?.(next)
        if (!isCurrent()) return false
        this.confirmedDraft = next
        this.update({ draft: next })
        return true
      },
    }
  }

  // 按地址打开一份。第一次打开先等 App 排着的写；这份草稿自己还有写在路上也等它落定再读。
  async load(id: string | null | undefined, hooks: LoadHooks): Promise<void> {
    const generation = this.leave()
    const isLive = () => generation === this.live
    try {
      if (!this.openedOnce) {
        await hooks.waitFirst?.()
        if (!isLive()) return
      }
      if (id) {
        await this.writes.get(id)
        if (!isLive()) return
      }
      const next = await hooks.read(isLive)
      if (!next || !isLive()) return
      this.openedOnce = true
      this.show(generation, next)
      hooks.opened(next)
    } catch (error) {
      if (isLive()) hooks.failed(error)
    }
  }

  // 在工作台里换到另一份。换不过去就留在原来那份；原来那份有写入没落定时先核实，核实前不接新的写。
  async switchTo(id: string, hooks: SwitchHooks): Promise<void> {
    const previous = this.confirmedDraft ?? this.state.draft
    if (!previous) return
    const previousWrite = this.writes.get(previous.id)
    const mustVerify = this.uncertain || Boolean(previousWrite) || this.verifyOnStay === previous.id
    if (mustVerify) this.verifyOnStay = previous.id
    const generation = this.leave()
    const isLive = () => generation === this.live
    try {
      await this.writes.get(id)
      const next = await hooks.read(id)
      if (!isLive()) return
      this.show(generation, next)
      hooks.opened(next)
    } catch (error) {
      if (!isLive()) return
      this.update({ generation, uncertain: mustVerify })
      if (!mustVerify) this.confirmedDraft = previous
      hooks.failed(error)
      if (!mustVerify) return
      let verifying = false
      const verify = async () => {
        if (!isLive() || verifying) return
        verifying = true
        await previousWrite
        const latest = isLive() ? await hooks.read(previous.id).catch(() => null) : null
        verifying = false
        if (!isLive()) return
        if (!latest) {
          hooks.unverified(() => void verify())
          return
        }
        this.show(generation, latest)
        this.update({ uncertain: false })
        hooks.verified(latest, error)
      }
      await verify()
    }
  }

  private leave(): number {
    this.live += 1
    this.confirmedDraft = null
    this.owner = null
    this.update({ layoutSaves: 0, uncertain: false })
    return this.live
  }

  private show(generation: number, draft: DraftPaper): void {
    this.verifyOnStay = null
    this.confirmedDraft = draft
    this.update({ draft, generation })
  }

  private enqueue(id: string, write: () => Promise<void>, host: DraftSessionHost): Promise<void> {
    const next = host.runWrite ? host.runWrite(write) : this.queue.then(write)
    // 一笔没成功不堵住后面的；错误照样交给发起的人。
    const settled = next.catch(() => {})
    this.queue = settled
    this.writes.set(id, settled)
    void settled.then(() => {
      if (this.writes.get(id) === settled) this.writes.delete(id)
    })
    return next.catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
    })
  }

  private update(patch: Partial<DraftSessionState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }
}
