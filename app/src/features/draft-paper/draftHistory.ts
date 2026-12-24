// 草稿卷撤销重做（第二轮线程 3，BUB-467）。
//
// 只记「结构类」的改动：移动（按钮、拖动、Alt+↑↓）、按题型排、前置分页、移除、加题、换篇，
// 以及语法单空这类内容块的同类操作。改名、纸型、学生姓名不进栈（Fable 12-10 说明第三节）。
// 每次按下算一步；栈深 50；只在本会话内存里，换草稿卷清空；不建撤销表，反向操作走现有接口。
//
// 栈里不存条目 id，存「键」：题组用 groupId（同一份卷里一个题组只出现一次，服务器有唯一约束），
// 内容块用 `block:<blockId>`（和卷面 data-group-id 同值）。因为题组移除后再恢复会拿到新的条目 id，
// 而键不变；内容块是软删加同 id 恢复，键本来就不变。
//
// 栈只管「做过什么、反过来是什么」，不发请求：撤销 / 重做时工作台拿 undo()/redo() 返回的那一步，
// 按 inverse()/forward() 给出的意图去调现有的排序、移除、恢复、换篇接口（和老师亲手点一样走乐观更新和排队）。
// 失败时调用方用 restore() 把这一步放回原栈，保持栈和卷面一致。

export const DRAFT_HISTORY_LIMIT = 50

export type DraftKey = string

export type LayoutEntry = { key: DraftKey; pageBreakBefore: boolean }

export type DraftHistoryStep =
  // 顺序或前置分页变了（移动、拖动、按题型排、前置分页开关）：before / after 是整份卷的键序和分页。
  | { kind: 'layout'; label: string; before: LayoutEntry[]; after: LayoutEntry[] }
  // 移出一组 / 一块：orderIndex 从 1 数，是移出前的位置。
  | { kind: 'remove'; label: string; key: DraftKey; orderIndex: number; pageBreakBefore: boolean }
  // 加进一组 / 一块：orderIndex 是加进后的位置。
  | { kind: 'add'; label: string; key: DraftKey; orderIndex: number; pageBreakBefore: boolean }
  // 换篇：同一位置 from 换成 to。
  | { kind: 'replace'; label: string; fromKey: DraftKey; toKey: DraftKey }

// 要做的一件事（撤销是反向，重做是正向）。工作台按 kind 调接口。
export type DraftIntent =
  | { kind: 'layout'; to: LayoutEntry[]; expectFrom: LayoutEntry[] }
  | { kind: 'remove'; key: DraftKey }
  | { kind: 'restore'; key: DraftKey; orderIndex: number; pageBreakBefore: boolean }
  | { kind: 'replace'; fromKey: DraftKey; toKey: DraftKey }

export function blockKey(blockId: string): DraftKey {
  return `block:${blockId}`
}

export function isBlockKey(key: DraftKey): boolean {
  return key.startsWith('block:')
}

export function blockIdOf(key: DraftKey): string | null {
  return isBlockKey(key) ? key.slice('block:'.length) : null
}

export function layoutOf(items: ReadonlyArray<{ groupId: string; pageBreakBefore: boolean }>): LayoutEntry[] {
  return items.map(({ groupId, pageBreakBefore }) => ({ key: groupId, pageBreakBefore: Boolean(pageBreakBefore) }))
}

export function sameLayout(a: readonly LayoutEntry[], b: readonly LayoutEntry[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry.key === b[index].key && entry.pageBreakBefore === b[index].pageBreakBefore)
}

// 撤销这一步要做的事。
export function inverse(step: DraftHistoryStep): DraftIntent {
  switch (step.kind) {
    case 'layout': return { kind: 'layout', to: step.before, expectFrom: step.after }
    case 'remove': return { kind: 'restore', key: step.key, orderIndex: step.orderIndex, pageBreakBefore: step.pageBreakBefore }
    case 'add': return { kind: 'remove', key: step.key }
    case 'replace': return { kind: 'replace', fromKey: step.toKey, toKey: step.fromKey }
  }
}

// 重做这一步要做的事。
export function forward(step: DraftHistoryStep): DraftIntent {
  switch (step.kind) {
    case 'layout': return { kind: 'layout', to: step.after, expectFrom: step.before }
    case 'remove': return { kind: 'remove', key: step.key }
    case 'add': return { kind: 'restore', key: step.key, orderIndex: step.orderIndex, pageBreakBefore: step.pageBreakBefore }
    case 'replace': return { kind: 'replace', fromKey: step.fromKey, toKey: step.toKey }
  }
}

// 读屏和提示条用的话：「已撤销：下移 阅读 B」「已重做：移除 完形填空」。
export function announce(direction: 'undo' | 'redo', step: DraftHistoryStep): string {
  return `${direction === 'undo' ? '已撤销' : '已重做'}：${step.label}`
}

export type DraftHistoryState = { canUndo: boolean; canRedo: boolean; undoLabel: string | null; redoLabel: string | null }

export class DraftHistory {
  private undoStack: DraftHistoryStep[] = []
  private redoStack: DraftHistoryStep[] = []
  private listeners = new Set<() => void>()
  private snapshot: DraftHistoryState = { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null }

  private readonly limit: number

  constructor(limit = DRAFT_HISTORY_LIMIT) {
    this.limit = limit
  }

  // 老师亲手做的一步：进撤销栈，重做栈清空。
  record(step: DraftHistoryStep): void {
    this.undoStack.push(step)
    if (this.undoStack.length > this.limit) this.undoStack.splice(0, this.undoStack.length - this.limit)
    this.redoStack = []
    this.emit()
  }

  // 取出要撤销的那一步（已移到重做栈）。没有就 null。
  undo(): DraftHistoryStep | null {
    const step = this.undoStack.pop() ?? null
    if (step) { this.redoStack.push(step); this.emit() }
    return step
  }

  redo(): DraftHistoryStep | null {
    const step = this.redoStack.pop() ?? null
    if (step) { this.undoStack.push(step); this.emit() }
    return step
  }

  // 撤销 / 重做没做成（没发出去，或没存上）：这一步回到原来那个栈顶，卷面和栈仍然对得上。
  // 中间又做过别的，这一步已经清掉了，就不放回来。
  restore(direction: 'undo' | 'redo', step: DraftHistoryStep): void {
    const from = direction === 'undo' ? this.redoStack : this.undoStack
    const to = direction === 'undo' ? this.undoStack : this.redoStack
    const index = from.lastIndexOf(step)
    if (index < 0) return
    from.splice(index, 1)
    to.push(step)
    this.emit()
  }

  // 按下时记了、后来没存上的那一步：哪个栈里都拿掉。
  drop(step: DraftHistoryStep): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      const index = stack.lastIndexOf(step)
      if (index >= 0) stack.splice(index, 1)
    }
    this.emit()
  }

  // 点了提示条上的「撤销」（一次放回好几组）：这几组对应的移除步从撤销栈挪到重做栈，栈和卷面保持一致。
  // 从栈顶往下找，后移出的先挪（重做时先移出先移出的那组，和原来的先后一样）。
  // 返回挪过去的几步。
  takeRemovals(keys: readonly DraftKey[]): DraftHistoryStep[] {
    const wanted = new Set(keys)
    const moved: DraftHistoryStep[] = []
    for (let index = this.undoStack.length - 1; index >= 0 && wanted.size > 0; index -= 1) {
      const step = this.undoStack[index]
      if (step.kind !== 'remove' || !wanted.has(step.key)) continue
      wanted.delete(step.key)
      this.undoStack.splice(index, 1)
      this.redoStack.push(step)
      moved.push(step)
    }
    if (moved.length) this.emit()
    return moved
  }

  // 栈顶连续几步都是移除（提示条「已移除 N 组 · 撤销」一次放回的那几步）。
  topRemovals(): number {
    let count = 0
    for (let index = this.undoStack.length - 1; index >= 0 && this.undoStack[index].kind === 'remove'; index -= 1) count += 1
    return count
  }

  peekUndo(): DraftHistoryStep | null {
    return this.undoStack.at(-1) ?? null
  }

  // 换草稿卷、卷子被别处改了（409）、写入结果待核实：清空，不让撤销踩到对不上的卷面。
  clear(): void {
    if (!this.undoStack.length && !this.redoStack.length) return
    this.undoStack = []
    this.redoStack = []
    this.emit()
  }

  // 箭头函数：可以直接交给 React 的 useSyncExternalStore。
  getState = (): DraftHistoryState => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit() {
    const undoTop = this.undoStack.at(-1)
    const redoTop = this.redoStack.at(-1)
    this.snapshot = {
      canUndo: Boolean(undoTop),
      canRedo: Boolean(redoTop),
      undoLabel: undoTop?.label ?? null,
      redoLabel: redoTop?.label ?? null,
    }
    for (const listener of this.listeners) listener()
  }
}

// 按题型排：照新高考卷的大题顺序（听力、阅读、七选五、完形、语法填空、写作、读后续写，其他放最后），
// 同题型里保持现在的先后。内容块按它的考查类型给名次（单句语法填空跟在语法填空后面）。前置分页随组走。
export const GROUP_TYPE_ORDER: readonly string[] = [
  'listening',
  'reading',
  'seven_choices',
  'cloze',
  'grammar_cloze',
  'block:grammar-single-blank',
  'writing',
  'continuation',
]

// groupType 是题组的 GroupType；内容块传 `block:<kind>`。认不出的（other 等）排最后。
export function typeRank(groupType: string | null | undefined): number {
  const index = groupType ? GROUP_TYPE_ORDER.indexOf(groupType) : -1
  return index < 0 ? GROUP_TYPE_ORDER.length : index
}

// 稳定排序：名次相同保持原先后。
export function sortByTypeOrder<T>(entries: readonly T[], rankOf: (entry: T) => number): T[] {
  return entries
    .map((entry, index) => ({ entry, index, rank: rankOf(entry) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ entry }) => entry)
}
