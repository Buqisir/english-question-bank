// 草稿保存模块（BUB-628）：草稿卷工作台的「确认稿、没落定的改动、写入排队、换草稿」都归这里管，不依赖 React，Node 里就能跑检查。
//
// 眼前的卷子 = 没落定的改动（pending）依次套在确认稿上（applyEdits）。每种改动只写三件事，见 KINDS：
// 做了以后什么样（apply）、怎么发（send）、怎么从服务器的卷子上认出已存上（landed）。
// 没收到「成了」的回信时，先重新读卷对一遍再说成没成；读也读不到才进「待核实」。
//
// generation（第几次打开）：每打开一次草稿就换一个号，A → B → A 算三次。要换草稿时号先变，新的一份读回来才显示；
// 旧号发起的写照常落库、照常通知 App，但不再动界面。
import type { DraftPaper, DraftPaperItem, DraftPrintForm, QuestionGroupCard } from '../../domain/questionBank'
import { draftEditFingerprint } from '../../../../shared/draftEditFingerprint.mjs'
import { writeOutcome } from '../shared/writeOutcome.ts'

export type DraftEdit =
  | { kind: 'title'; value: string }
  | { kind: 'studentLabel'; value: string }
  | { kind: 'printForm'; value: DraftPrintForm }
  // key 是 groupId（内容块是 block:<id>），发出去那一刻才换成条目 id：移除又放回的题组会拿到新 id。
  | { kind: 'pageBreak'; key: string; value: boolean }
  // 整份卷想要的先后。还没发的后一次顶掉前一次（连按合成一笔）；没存上时后面排着的几次也跟着作废（见 chain）。
  | { kind: 'order'; keys: readonly string[] }
  | { kind: 'remove'; key: string }
  // orderIndex 从 1 数。item 只给眼前用：服务器回话前先画它，没有就等回话再出现。
  | { kind: 'restore'; key: string; orderIndex: number; pageBreakBefore: boolean; item?: DraftPaperItem }
  // 加进一组：orderIndex 从 1 数，null 是加在最后。
  | { kind: 'add'; key: string; orderIndex: number | null; item?: DraftPaperItem }
  // 同一个位置 key 换成 to。itemId 是换上来那一条的新 id，由这边定：没收到回信时重发也不会换两次。
  // fingerprint：撤销换篇时带那次换完的编辑指纹，卷子被改过就不撤；没给就用发的那一刻的。
  | { kind: 'replace'; key: string; to: string; itemId: string; questionGroup?: QuestionGroupCard | null; fingerprint?: string }

export type DraftTransport = {
  read: (id: string) => Promise<DraftPaper>
  update: (id: string, input: {
    title?: string; studentLabel?: string; printForm?: DraftPrintForm
    items?: Array<{ id: string; pageBreakBefore: boolean }>; expectedFingerprint?: string
  }) => Promise<DraftPaper>
  patchItem: (id: string, itemId: string, input: { pageBreakBefore: boolean }) => Promise<DraftPaper>
  removeItem: (id: string, itemId: string) => Promise<DraftPaper>
  restoreItem: (id: string, input: { groupId: string; orderIndex: number; pageBreakBefore: boolean }) => Promise<DraftPaper>
  addItem: (id: string, groupId: string, input: { insertIndex?: number }) => Promise<DraftPaper>
  replaceItem: (id: string, itemId: string, input: { targetGroupId: string; replacementItemId: string; expectedFingerprint: string }) => Promise<DraftPaper>
}

type EditOf<K extends DraftEdit['kind']> = Extract<DraftEdit, { kind: K }>
type EditRules<E> = {
  // 改的是题组表：落定前不发分页请求、不放开导出。
  layout: boolean
  apply: (draft: DraftPaper, edit: E) => DraftPaper
  // 返回 null：没东西可发（那一组已经不在卷里了），当作已经落定。
  send: (transport: DraftTransport, draft: DraftPaper, edit: E) => Promise<DraftPaper> | null
  landed: (draft: DraftPaper, edit: E) => boolean
}

export function renumberItems(items: DraftPaperItem[]): DraftPaperItem[] {
  return items.map((item, index) => (item.orderIndex === index + 1 ? item : { ...item, orderIndex: index + 1 }))
}

// 把想要的先后套到一份题组表上：想要的里有的照想要的排；没有的（刚加进来、刚放回来的）留在它在表里的位置；
// 表里已经没有的（移出了）跳过。排着的时候夹了一次移除，连按的每一下也都算数。
export function orderItems(items: readonly DraftPaperItem[], keys: readonly string[]): DraftPaperItem[] {
  const byKey = new Map(items.map((item) => [item.groupId, item]))
  const wanted = keys.flatMap((key) => byKey.get(key) ?? [])
  const known = new Set(wanted.map((item) => item.groupId))
  const merged = [...wanted]
  items.forEach((item, index) => {
    if (!known.has(item.groupId)) merged.splice(Math.min(index, merged.length), 0, item)
  })
  return renumberItems(merged)
}
const inOrder = (items: readonly DraftPaperItem[], keys: readonly string[]) =>
  orderItems(items, keys).every((item, index) => item.groupId === items[index].groupId)

// 第 orderIndex 个位置（从 1 数）放进一组。已经在卷里就不动。
function insertItem(draft: DraftPaper, orderIndex: number, item: DraftPaperItem): DraftPaper {
  if (itemOf(draft, item.groupId)) return draft
  const at = Math.min(Math.max(orderIndex - 1, 0), draft.items.length)
  return { ...draft, items: renumberItems([...draft.items.slice(0, at), item, ...draft.items.slice(at)]) }
}

const itemOf = (draft: DraftPaper, key: string) => draft.items.find((item) => item.groupId === key)

const KINDS: { [K in DraftEdit['kind']]: EditRules<EditOf<K>> } = {
  title: {
    layout: false,
    apply: (draft, { value }) => ({ ...draft, title: value }),
    send: (transport, draft, { value }) => transport.update(draft.id, { title: value }),
    // 服务器会去掉首尾空格。
    landed: (draft, { value }) => draft.title === value.trim(),
  },
  studentLabel: {
    layout: false,
    apply: (draft, { value }) => ({ ...draft, studentLabel: value || null }),
    send: (transport, draft, { value }) => transport.update(draft.id, { studentLabel: value }),
    landed: (draft, { value }) => (draft.studentLabel || '') === value.trim(),
  },
  printForm: {
    layout: false,
    apply: (draft, { value }) => ({ ...draft, printForm: value }),
    send: (transport, draft, { value }) => transport.update(draft.id, { printForm: value }),
    landed: (draft, { value }) => draft.printForm === value,
  },
  pageBreak: {
    layout: true,
    apply: (draft, { key, value }) => ({
      ...draft, items: draft.items.map((item) => (item.groupId === key ? { ...item, pageBreakBefore: value } : item)),
    }),
    send: (transport, draft, { key, value }) => {
      const item = itemOf(draft, key)
      return item ? transport.patchItem(draft.id, item.id, { pageBreakBefore: value }) : null
    },
    landed: (draft, { key, value }) => {
      const item = itemOf(draft, key)
      return Boolean(item) && Boolean(item!.pageBreakBefore) === value
    },
  },
  order: {
    layout: true,
    apply: (draft, { keys }) => ({ ...draft, items: orderItems(draft.items, keys) }),
    // 带上编辑指纹：卷子在别处改过，服务器回 409，不硬套。
    send: (transport, draft, { keys }) => (inOrder(draft.items, keys) ? null : transport.update(draft.id, {
      expectedFingerprint: draftEditFingerprint(draft),
      items: orderItems(draft.items, keys).map(({ id, pageBreakBefore }) => ({ id, pageBreakBefore })),
    })),
    landed: (draft, { keys }) => inOrder(draft.items, keys),
  },
  remove: {
    layout: true,
    apply: (draft, { key }) => ({ ...draft, items: renumberItems(draft.items.filter((item) => item.groupId !== key)) }),
    send: (transport, draft, { key }) => {
      const item = itemOf(draft, key)
      return item ? transport.removeItem(draft.id, item.id) : null
    },
    landed: (draft, { key }) => !itemOf(draft, key),
  },
  restore: {
    layout: true,
    apply: (draft, { orderIndex, pageBreakBefore, item }) => (item ? insertItem(draft, orderIndex, { ...item, pageBreakBefore }) : draft),
    send: (transport, draft, { key, orderIndex, pageBreakBefore }) => (itemOf(draft, key) ? null
      : transport.restoreItem(draft.id, { groupId: key, orderIndex, pageBreakBefore })),
    landed: (draft, { key }) => Boolean(itemOf(draft, key)),
  },
  add: {
    layout: true,
    apply: (draft, { orderIndex, item }) => (item ? insertItem(draft, orderIndex ?? draft.items.length + 1, item) : draft),
    send: (transport, draft, { key, orderIndex }) => (itemOf(draft, key) ? null
      : transport.addItem(draft.id, key, orderIndex === null ? {} : { insertIndex: Math.min(orderIndex - 1, draft.items.length) })),
    landed: (draft, { key }) => Boolean(itemOf(draft, key)),
  },
  replace: {
    layout: true,
    apply: (draft, { key, to, itemId, questionGroup }) => (itemOf(draft, to) ? draft : {
      ...draft,
      // 没给卡片就先留着原来那篇的：换上来的一定是同一种题型，名字照样对。
      items: draft.items.map((item) => (item.groupId === key ? { ...item, id: itemId, groupId: to, questionGroup: questionGroup ?? item.questionGroup } : item)),
    }),
    // 要换的那一组已经不在了（别处移出过）：照样发，让服务器回 404，不当作换成了。
    send: (transport, draft, edit) => (KINDS.replace.landed(draft, edit) ? null
      : transport.replaceItem(draft.id, itemOf(draft, edit.key)?.id ?? edit.key, {
        targetGroupId: edit.to, replacementItemId: edit.itemId, expectedFingerprint: edit.fingerprint ?? draftEditFingerprint(draft),
      })),
    landed: (draft, { key, to }) => Boolean(itemOf(draft, to)) && !itemOf(draft, key),
  },
}
const rulesOf = (edit: DraftEdit) => KINDS[edit.kind] as EditRules<DraftEdit>

// 老师眼前的卷子：没落定的改动依次套在确认稿上。没有改动时原样返回同一个对象。
export function applyEdits(draft: DraftPaper, edits: readonly DraftEdit[]): DraftPaper {
  return edits.reduce((current, edit) => rulesOf(edit).apply(current, edit), draft)
}

export type DraftEditResult =
  // previous：收下 draft 之前的确认稿（用来判断输入框里的字有没有被老师改过）。
  // error：发的时候出过错，重新读才知道结果已经是想要的样子。
  | { status: 'saved'; previous: DraftPaper; draft: DraftPaper; error?: unknown }
  // 确实没存上：眼前已经退回 draft。dropped：接着它做、跟着作废的几笔（见 chain），按先后。
  | { status: 'failed'; previous: DraftPaper; draft: DraftPaper; error: unknown; dropped: readonly DraftEdit[] }
  // 说不准，重新读也没读到：改动还留在眼前，调 verify() 再核实。
  | { status: 'unknown'; error: unknown }

export type DraftEditHooks = {
  // 轮到它发了。
  started?: () => void
  // 同一串的几笔一笔接一笔算出来的（一次撤销放回好几组）：前一笔没存上，后面还没发的一起作废。排序自己就是一串。
  chain?: object
  // 有结果了，和状态变化在同一刻同步调。「待核实」的核实以后还会再调一次。换了草稿就不调了。
  finished: (result: DraftEditResult) => void
  // 这一下按的没存上，已经从眼前退回：自己没成、跟着前一笔作废、或并进了没成的那一笔（后两种不会再有 finished）。
  // 一起退回的几下，后按的先叫，都在 finished 前面。
  withdrawn?: () => void
}

export type DraftSessionState = {
  // 画面上这一份（换草稿时，新的读回来之前仍是旧的）和它是第几次打开。
  draft: DraftPaper | null
  generation: number
  // 改题组表的写入还有几笔没落定；为 0 才发分页请求、放开导出。
  layoutSaves: number
  // 这份草稿还没落定的改动，按先后。
  pending: readonly DraftEdit[]
  // 写了什么服务器说不准、重新读也没读到：先核实，不再接新的写。
  uncertain: boolean
}

// 一次渲染能用的那几样：记住这次渲染看到的 generation 和当时的 App 回调，之后换了草稿或换了登录，旧闭包不会串过去。
export type DraftSessionView = {
  isCurrent: () => boolean
  // 做一笔改动：眼前立刻生效，写入排队；正待核实时先压着，核实完再发。换走以后照样在后台存完并通知 App。
  // 已经换了草稿就不接，返回 false。
  submit: (edit: DraftEdit, hooks: DraftEditHooks) => boolean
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

type PendingEdit = {
  edit: DraftEdit
  hooks: DraftEditHooks
  // 合成一次发的前几下（连按移动），按先后。
  merged: DraftEditHooks[]
  host: DraftSessionHost
  // queued 排着或正在发；held 轮到它时正待核实，等核实完再发；unknown 就是要核实的那一笔。
  phase: 'queued' | 'held' | 'unknown'
  // 第几次排进总队列（压着以后会再排）。
  turn: number
  // 已经发出去了：后来的排序不能再并进它。
  sent: boolean
  error?: unknown
}

// 一次打开的草稿：确认稿和它没落定的改动。换走以后这份还在，直到改动都存完。
type OpenDraft = { id: string; generation: number; confirmed: DraftPaper; edits: PendingEdit[] }

const isSessionEnded = (error: unknown) => error instanceof DOMException && error.name === 'AbortError'

// 换上来、加进来、放回来的那一组没存上：后面针对它的改动没有对象了，一起作废。
// 不作废的话，移除会当成移出了，再撤销就把老师没要到的那一组真加进卷里。
function orphansOf({ edit }: PendingEdit, later: readonly PendingEdit[], confirmed: DraftPaper): Set<PendingEdit> {
  const orphans = new Set<PendingEdit>()
  const missing = new Set<string>()
  const lose = (key: string) => { if (!itemOf(confirmed, key)) missing.add(key) }
  if (edit.kind === 'replace') lose(edit.to)
  else if (edit.kind === 'add' || edit.kind === 'restore') lose(edit.key)
  for (const one of later) {
    const next = one.edit
    // 另外加进来、换进来的同一组不靠前面那一笔。
    if (next.kind === 'add') missing.delete(next.key)
    else if ('key' in next && missing.has(next.key)) {
      orphans.add(one)
      if (next.kind === 'replace') lose(next.to)
    } else if (next.kind === 'replace') missing.delete(next.to)
  }
  return orphans
}

export class DraftSession {
  private transport: DraftTransport
  private state: DraftSessionState = { draft: null, generation: 0, layoutSaves: 0, pending: [], uncertain: false }
  private listeners = new Set<() => void>()
  private live = 0
  private open: OpenDraft | null = null
  private verifying = false
  private queue: Promise<unknown> = Promise.resolve()
  private writes = new Map<string, Promise<unknown>>()
  private openedOnce = false
  // 从这份草稿换走时它还有写入没落定：换不过去要留下来，就得先核实它。
  private verifyOnStay: string | null = null

  constructor(transport: DraftTransport) {
    this.transport = transport
  }

  getState = (): DraftSessionState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  // 正在用（或正要打开）的是第几次打开。换草稿那一刻就变，比 getState().generation 早。
  get generation(): number { return this.live }
  // 服务器确认过的卷子；换草稿期间是 null。
  get confirmed(): DraftPaper | null { return this.open?.confirmed ?? null }
  // 还有改题组表的写没落定。
  get layoutBusy(): boolean { return this.state.layoutSaves > 0 }
  get uncertain(): boolean { return this.state.uncertain }

  // 老师眼前的卷子；换草稿期间是 null。
  get shown(): DraftPaper | null {
    return this.open && applyEdits(this.open.confirmed, this.open.edits.map(({ edit }) => edit))
  }

  // 再核实一次待核实的那一笔。读到了就有结果（finished 再调一次），后面压着的接着发；读不到就还是待核实。
  async verify(): Promise<void> {
    const open = this.open
    const entry = open?.edits.find(({ phase }) => phase === 'unknown')
    if (!open || !entry || this.verifying) return
    this.verifying = true
    const latest = await this.transport.read(open.id).catch(() => null)
    this.verifying = false
    if (!this.isLive(open)) return
    if (!latest) {
      entry.hooks.finished({ status: 'unknown', error: entry.error })
      return
    }
    const previous = open.confirmed
    this.adopt(open, entry, latest)
    this.update({ uncertain: false })
    this.finish(open, entry, previous, rulesOf(entry.edit).landed(latest, entry.edit), entry.error)
    this.release()
  }

  // 工作台卸载、或要读的草稿变了：旧闭包当场失效。
  invalidate(): void {
    this.live += 1
    this.finishInBackground()
  }

  // 这份草稿已经排进去的写都落定（成功失败都算）。
  async settled(id: string): Promise<void> {
    await this.writes.get(id)
  }

  at(generation: number, host: DraftSessionHost): DraftSessionView {
    const isCurrent = () => generation === this.live
    return {
      isCurrent,
      submit: (edit, hooks) => {
        const open = this.open
        if (!isCurrent() || !open) return false
        const tail = open.edits.at(-1)
        if (edit.kind === 'order' && tail?.edit.kind === 'order' && !tail.sent) {
          Object.assign(tail, { edit, hooks, host, merged: [...tail.merged, tail.hooks] })
          this.update({})
          return true
        }
        const entry: PendingEdit = { edit, hooks, merged: [], host, phase: 'held', turn: 0, sent: false }
        open.edits.push(entry)
        if (this.uncertain) this.update({})
        else this.dispatch(open, entry)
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
    const previous = this.confirmed ?? this.state.draft
    if (!previous) return
    const mustVerify = this.uncertain || this.writes.has(previous.id) || this.verifyOnStay === previous.id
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
      if (!mustVerify) this.open = { id: previous.id, generation, confirmed: previous, edits: [] }
      hooks.failed(error)
      if (!mustVerify) return
      let verifying = false
      const verify = async () => {
        if (!isLive() || verifying) return
        verifying = true
        await this.writes.get(previous.id)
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
    this.finishInBackground()
    this.open = null
    this.verifying = false
    this.update({ uncertain: false })
    return this.live
  }

  private show(generation: number, draft: DraftPaper): void {
    this.verifyOnStay = null
    this.open = { id: draft.id, generation, confirmed: draft, edits: [] }
    this.update({ draft, generation })
  }

  private isLive(open: OpenDraft): boolean {
    return open.generation === this.live
  }

  // 换走或关掉工作台：压着没发的改动不等核实了，接着在后台发完。
  private finishInBackground(): void {
    const open = this.open
    if (!open) return
    for (const entry of [...open.edits]) if (entry.phase === 'held') this.dispatch(open, entry)
  }

  // 核实完了：压着的按原来的先后接着发。
  private release(): void {
    for (const entry of [...this.open?.edits ?? []]) if (entry.phase === 'held') this.dispatch(this.open!, entry)
  }

  private dispatch(open: OpenDraft, entry: PendingEdit): void {
    entry.phase = 'queued'
    const turn = (entry.turn += 1)
    if (this.isLive(open)) this.update({})
    void this.enqueue(open.id, () => this.send(open, entry), entry.host).then(() => {
      // 会话结束，没轮到它或发到一半停了：不算出错，从眼前拿掉。
      if (entry.phase === 'queued' && entry.turn === turn && open.edits.includes(entry)) this.remove(open, entry)
    })
  }

  private async send(open: OpenDraft, entry: PendingEdit): Promise<void> {
    // 前一次排序没存上，这一次跟着作废了。
    if (!open.edits.includes(entry)) return
    if (this.isLive(open) && this.uncertain) {
      this.hold(open, entry, 'held')
      return
    }
    entry.sent = true
    if (this.isLive(open)) entry.hooks.started?.()
    const rules = rulesOf(entry.edit)
    const previous = open.confirmed
    try {
      const next = await rules.send(this.transport, previous, entry.edit)
      if (next) this.adopt(open, entry, next)
      this.finish(open, entry, previous, true)
    } catch (error) {
      if (isSessionEnded(error)) throw error
      const refused = writeOutcome(error) === 'refused'
      const status = (error as { status?: unknown } | null)?.status
      // 404 / 409：服务器没动，但它手上的卷子和我们的不一样了，重新读一份。其余拒绝不用读。
      const latest = refused && status !== 404 && status !== 409 ? null : await this.transport.read(open.id).catch(() => null)
      if (latest) this.adopt(open, entry, latest)
      if (latest ? rules.landed(latest, entry.edit) : false) this.finish(open, entry, previous, true, error)
      else if (latest || refused || !this.isLive(open)) this.finish(open, entry, previous, false, error)
      else {
        entry.error = error
        this.hold(open, entry, 'unknown')
        entry.hooks.finished({ status: 'unknown', error })
      }
    }
  }

  // 收下服务器的卷子并通知 App；画面在 finish 里和改动一起换，只重画一次。
  private adopt(open: OpenDraft, entry: PendingEdit, next: DraftPaper): void {
    open.confirmed = next
    entry.host.onDraftChanged?.(next)
  }

  private hold(open: OpenDraft, entry: PendingEdit, phase: 'held' | 'unknown'): void {
    entry.phase = phase
    this.update({ draft: open.confirmed, uncertain: this.uncertain || phase === 'unknown' })
  }

  private remove(open: OpenDraft, entry: PendingEdit): void {
    open.edits.splice(open.edits.indexOf(entry), 1)
    if (this.isLive(open)) this.update({ draft: open.confirmed })
  }

  private finish(open: OpenDraft, entry: PendingEdit, previous: DraftPaper, ok: boolean, error?: unknown): void {
    // 没存上：同一串里排在后面的一起作废。排序尤其不能拿旧的先后去硬套重新读到的卷子。
    const chainOf = ({ edit, hooks }: PendingEdit) => (edit.kind === 'order' ? 'order' : hooks.chain)
    const chain = chainOf(entry)
    const later = open.edits.slice(open.edits.indexOf(entry) + 1)
    const orphans = ok ? new Set() : orphansOf(entry, later, open.confirmed)
    const dropped = ok ? [] : later.filter((one) => (chain && chainOf(one) === chain) || orphans.has(one))
    for (const one of [...dropped, entry]) this.remove(open, one)
    if (!this.isLive(open)) return
    if (!ok) for (const one of [entry, ...dropped].reverse()) for (const hooks of [...one.merged, one.hooks].reverse()) hooks.withdrawn?.()
    entry.hooks.finished(ok
      ? { status: 'saved', previous, draft: open.confirmed, error }
      : { status: 'failed', previous, draft: open.confirmed, error, dropped: dropped.map(({ edit }) => edit) })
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
      if (!isSessionEnded(error)) throw error
    })
  }

  private update(patch: Partial<DraftSessionState>): void {
    const edits = this.open?.edits ?? []
    const { pending } = this.state
    const same = pending.length === edits.length && pending.every((edit, index) => edit === edits[index].edit)
    this.state = {
      ...this.state, ...patch,
      layoutSaves: edits.filter(({ edit, phase }) => phase === 'queued' && rulesOf(edit).layout).length,
      pending: same ? pending : edits.map(({ edit }) => edit),
    }
    for (const listener of this.listeners) listener()
  }
}
