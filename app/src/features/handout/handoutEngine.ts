// 讲义台纸面引擎（BUB-535 第 1 步）。React 只管外壳；纸面由这里直接画，改一个字只重量这一块、再摆一遍。
//
// 做法（小试 BUB-533 做法 1，加了实现说明里要补的几件事）：
// - 每块在不缩放的隐藏容器里用静态 HTML 量高度和每一行（shared/handout/handoutPaginate.mjs）；
// - 纯算术摆到页上；
// - 每个片段是一个截出块里一段的框（overflow:hidden）。文字块每个片段里是一个完整的 ProseMirror 视图，
//   同一块的几个视图共用一份文档，改字在哪个视图里改都一样；光标走出自己那一截时，焦点交给装着它的那一截。
// - 输入法候选期间不重排，候选结束再排（小试：在候选中重排会把半截拼音提交上去）。
// - 撤销重做是整份讲义的快照（块和文档都是不可变的，快照只存引用）；同一块里一秒内的连续输入、一次输入法输入并成一格。
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { keymap } from 'prosemirror-keymap'
import { baseKeymap, toggleMark } from 'prosemirror-commands'
import type { Node as PMNode } from 'prosemirror-model'
import { handoutBlockClass, handoutBlockHtml } from '../../../../shared/handout/handoutHtml.mjs'
import { measureHandoutBlock, paginateHandout, type HandoutFrag, type HandoutMeasured } from '../../../../shared/handout/handoutPaginate.mjs'
import { HANDOUT_BODY_HEIGHT_PX } from '../../../../shared/handout/handoutStyles.mjs'
import {
  HANDOUT_SCHEMA_VERSION, HANDOUT_TOOL, newHandoutBlockId,
  type HandoutBlock, type HandoutRecipe,
} from '../../../../shared/handout/handoutRecipe.mjs'
import { ensurePaperFonts, paperFontsReady, requiredPaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { blockDoc, fragmentToRuns, handoutSchema } from './handoutSchema'

export type EngineBlock = { readonly id: string; readonly doc: PMNode; readonly pageBreak?: boolean }

export type HandoutOutlineItem = { id: string; kind: 'h1' | 'h2' | 'text'; label: string; page: number; pageBreak: boolean }

export type HandoutEngineState = {
  outline: HandoutOutlineItem[]
  pageCount: number
  selectedId: string | null
  canUndo: boolean
  canRedo: boolean
  /** 每次改动加一；外壳用它决定要不要存。 */
  revision: number
}

type Focus = { id: string; pos: number } | null
type Snapshot = { blocks: EngineBlock[]; focus: Focus }
type HistoryEntry = Snapshot & { kind: string; at: number; blockId: string | null }

type FragView = {
  frag: HTMLDivElement
  block: HTMLDivElement
  view: EditorView | null
  data: HandoutFrag
}

const MERGE_MS = 1000
const HISTORY_LIMIT = 200

function blockKind(block: EngineBlock): 'h1' | 'h2' | 'text' {
  const node = block.doc.firstChild!
  if (node.type.name === 'heading') return node.attrs.level === 1 ? 'h1' : 'h2'
  return 'text'
}

export function engineBlockToRecipe(block: EngineBlock): HandoutBlock {
  const node = block.doc.firstChild!
  const text = fragmentToRuns(node.content)
  const pageBreak = block.pageBreak ? { pageBreak: true as const } : {}
  if (node.type.name === 'heading') return { id: block.id, type: 'heading', level: node.attrs.level === 1 ? 1 : 2, text, ...pageBreak }
  return { id: block.id, type: 'text', text, ...pageBreak }
}

export type HandoutEngineOptions = {
  /** 纸面：页都放在这里面。 */
  pages: HTMLElement
  /** 量高度的容器：不缩放、版心宽、看不见。 */
  measure: HTMLElement
  editable: boolean
  onState: (state: HandoutEngineState) => void
  /** 点了某一块（手机上用来选块）。 */
  onBlockTap?: (id: string) => void
}

export class HandoutEngine {
  private blocks: EngineBlock[] = []
  private readonly measureCache = new Map<string, { block: EngineBlock; el: HTMLDivElement; m: HandoutMeasured }>()
  private readonly fragViews = new Map<string, FragView[]>()
  private sheets: HTMLElement[] = []
  private frags: HandoutFrag[] = []
  private pageCount = 1
  private focus: Focus = null
  private selectedId: string | null = null
  private undoStack: HistoryEntry[] = []
  private redoStack: Snapshot[] = []
  private revision = 0
  private composingBlock: string | null = null
  private destroyed = false
  private title = ''
  private theme: HandoutRecipe['theme'] = 'mist'
  private page: HandoutRecipe['page'] = { folio: true, nameLine: true }
  private readonly opts: HandoutEngineOptions
  private readonly onCompositionEnd = () => {
    // ProseMirror 在 compositionend 之后才把最后一笔交给 dispatch，下一拍再排。
    window.setTimeout(() => {
      if (this.destroyed || !this.composingBlock) return
      this.composingBlock = null
      this.layout()
    }, 0)
  }

  constructor(opts: HandoutEngineOptions) {
    this.opts = opts
    opts.pages.addEventListener('compositionend', this.onCompositionEnd, true)
    opts.pages.addEventListener('mousedown', this.onPaperPointer, true)
  }

  destroy() {
    this.destroyed = true
    this.opts.pages.removeEventListener('compositionend', this.onCompositionEnd, true)
    this.opts.pages.removeEventListener('mousedown', this.onPaperPointer, true)
    for (const views of this.fragViews.values()) views.forEach(item => item.view?.destroy())
    this.fragViews.clear()
    this.opts.pages.replaceChildren()
    this.opts.measure.replaceChildren()
  }

  // ---------- 读写配方 ----------

  async load(recipe: HandoutRecipe, revision = 0) {
    this.revision = revision
    this.title = recipe.title
    this.theme = recipe.theme
    this.page = recipe.page
    this.blocks = recipe.blocks.map(block => ({ id: block.id, doc: blockDoc(block), ...(block.pageBreak ? { pageBreak: true } : {}) }))
    if (!this.blocks.length) this.blocks = [{ id: newHandoutBlockId(), doc: blockDoc({ id: 'x', type: 'text', text: [] }) }]
    this.undoStack = []
    this.redoStack = []
    await ensurePaperFonts(this.allText())
    if (this.destroyed) return
    this.measureCache.clear()
    this.layout()
  }

  recipe(): HandoutRecipe {
    return {
      schemaVersion: HANDOUT_SCHEMA_VERSION,
      tool: HANDOUT_TOOL,
      title: this.title,
      theme: this.theme,
      page: this.page,
      blocks: this.blocks.map(engineBlockToRecipe),
      floats: [],
    }
  }

  setTitle(title: string) {
    this.title = title
    this.bump()
    this.emit()
  }

  private allText() {
    return this.blocks.map(block => block.doc.textContent).join('\n')
  }

  // ---------- 排版 ----------

  private measureBlock(block: EngineBlock): HandoutMeasured {
    const cached = this.measureCache.get(block.id)
    if (cached && cached.block === block) return cached.m
    const host = cached?.el ?? document.createElement('div')
    host.innerHTML = handoutBlockHtml(engineBlockToRecipe(block))
    if (!cached) this.opts.measure.append(host)
    const el = host.firstElementChild as HTMLElement
    const textEl = el.querySelector('.hd-pm > *')
    const m = measureHandoutBlock(el, textEl)
    this.measureCache.set(block.id, { block, el: host, m })
    return m
  }

  /** 字体缺字时先补字体再排（新打的字可能落在还没下载的分片里）。 */
  private checkFonts(text: string) {
    const required = requiredPaperFonts(text)
    if (paperFontsReady(required)) return
    void ensurePaperFonts(text).then(() => {
      if (this.destroyed) return
      this.measureCache.clear()
      this.layout()
    }).catch(() => {})
  }

  layout() {
    if (this.destroyed) return
    const t0 = performance.now()
    const live = new Set(this.blocks.map(block => block.id))
    for (const [id, cached] of this.measureCache) {
      if (!live.has(id)) { cached.el.remove(); this.measureCache.delete(id) }
    }
    const items = this.blocks.map((block) => {
      const m = this.measureBlock(block)
      return { id: block.id, ...m, keepWithNext: blockKind(block) !== 'text', pageBreak: block.pageBreak }
    })
    const { frags, pageCount } = paginateHandout(items, HANDOUT_BODY_HEIGHT_PX)
    this.frags = frags
    this.pageCount = pageCount
    this.render()
    this.lastLayoutMs = performance.now() - t0
    this.emit()
  }

  lastLayoutMs = 0

  private sheet(index: number) {
    while (this.sheets.length <= index) {
      const sheet = document.createElement('section')
      sheet.className = 'hd-sheet'
      sheet.dataset.page = String(this.sheets.length + 1)
      const body = document.createElement('div')
      body.className = 'hd-sheet-body'
      sheet.append(body)
      const folio = document.createElement('div')
      folio.className = 'hd-folio'
      folio.setAttribute('aria-hidden', 'true')
      sheet.append(folio)
      this.opts.pages.append(sheet)
      this.sheets.push(sheet)
    }
    return this.sheets[index]
  }

  private render() {
    const activeView = this.activeView()
    const byBlock = new Map<string, HandoutFrag[]>()
    for (const frag of this.frags) {
      const list = byBlock.get(frag.id) ?? []
      list.push(frag)
      byBlock.set(frag.id, list)
    }
    for (let i = 0; i < this.pageCount; i += 1) this.sheet(i)
    while (this.sheets.length > this.pageCount) this.sheets.pop()!.remove()
    this.sheets.forEach((sheet, index) => {
      const folio = sheet.querySelector('.hd-folio') as HTMLElement
      folio.textContent = this.page.folio ? String(index + 1) : ''
      let name = sheet.querySelector('.hd-nameline') as HTMLElement | null
      if (index === 0 && this.page.nameLine) {
        if (!name) {
          name = document.createElement('div')
          name.className = 'hd-nameline'
          name.textContent = '班级 ________    姓名 ________'
          sheet.append(name)
        }
      } else name?.remove()
    })
    for (const [id, views] of this.fragViews) {
      if (!byBlock.has(id)) {
        views.forEach((item) => { item.view?.destroy(); item.frag.remove() })
        this.fragViews.delete(id)
      }
    }
    let refocus: { id: string; pos: number } | null = null
    for (const block of this.blocks) {
      const frags = byBlock.get(block.id) ?? []
      const views = this.fragViews.get(block.id) ?? []
      frags.forEach((frag, index) => {
        let item = views[index]
        if (!item) {
          item = this.createFrag(block)
          views[index] = item
        } else if (item.view && item.view.state.doc !== block.doc) {
          item.view.updateState(EditorState.create({ doc: block.doc, plugins: item.view.state.plugins, selection: this.clampSelection(item.view.state, block.doc) }))
        }
        item.data = frag
        const blockClass = handoutBlockClass(engineBlockToRecipe(block))
        if (item.block.className !== blockClass) item.block.className = blockClass
        const body = this.sheet(frag.page).firstElementChild as HTMLElement
        if (item.frag.parentNode !== body) {
          if (item.view && item.view === activeView) refocus = this.focus
          body.append(item.frag)
        }
        item.frag.style.top = `${frag.y}px`
        item.frag.style.height = `${frag.toY - frag.fromY}px`
        item.block.style.top = `${-frag.fromY}px`
        item.frag.dataset.selected = block.id === this.selectedId ? 'true' : 'false'
      })
      while (views.length > frags.length) {
        const gone = views.pop()!
        if (gone.view && gone.view === activeView) refocus = this.focus
        gone.view?.destroy()
        gone.frag.remove()
      }
      this.fragViews.set(block.id, views)
    }
    if (this.orderFrags(activeView)) refocus = refocus ?? this.focus
    if (refocus) this.focusAt(refocus.id, refocus.pos)
    else if (activeView) this.keepCaretVisible()
  }

  /** 每页里片段的 DOM 顺序跟着摆放顺序走（读屏、Tab 和块选都按 DOM 顺序）。挪过就返回 true，焦点可能丢了。 */
  private orderFrags(activeView: EditorView | null) {
    let moved = false
    let lostFocus = false
    const byPage = new Map<number, HTMLElement[]>()
    const seen = new Map<string, number>()
    for (const frag of this.frags) {
      const index = seen.get(frag.id) ?? 0
      seen.set(frag.id, index + 1)
      const item = this.fragViews.get(frag.id)?.[index]
      if (!item) continue
      const list = byPage.get(frag.page) ?? []
      list.push(item.frag)
      byPage.set(frag.page, list)
    }
    for (const [page, list] of byPage) {
      const body = this.sheet(page).firstElementChild as HTMLElement
      const current = Array.from(body.children)
      if (list.every((el, i) => current[i] === el)) continue
      moved = true
      list.forEach((el, i) => {
        if (body.children[i] === el) return
        if (activeView && el.contains(activeView.dom)) lostFocus = true
        body.insertBefore(el, body.children[i] ?? null)
      })
    }
    return moved && lostFocus
  }

  private clampSelection(state: EditorState, doc: PMNode) {
    const max = doc.content.size - 1
    const head = Math.max(1, Math.min(max, state.selection.head))
    return TextSelection.create(doc, head)
  }

  private createFrag(block: EngineBlock): FragView {
    const frag = document.createElement('div')
    frag.className = 'hd-frag eqb-selectable'
    frag.dataset.bid = block.id
    // 片段外层画选中框（不能截），里层 .hd-clip 截出这一截。
    const clip = document.createElement('div')
    clip.className = 'hd-clip'
    // 不支持 overflow: clip 的浏览器：被滚了就滚回去。
    clip.addEventListener('scroll', () => { clip.scrollTop = 0; clip.scrollLeft = 0 })
    const blockEl = document.createElement('div')
    blockEl.className = handoutBlockClass(engineBlockToRecipe(block))
    clip.append(blockEl)
    frag.append(clip)
    const id = block.id
    let view: EditorView | null = null
    view = new EditorView(blockEl, {
      state: EditorState.create({ doc: block.doc, plugins: this.plugins(id) }),
      attributes: { class: 'hd-pm', spellcheck: 'false' },
      editable: () => this.opts.editable,
      dispatchTransaction: tr => this.dispatch(id, view!, tr),
      handleDOMEvents: {
        focus: () => { this.select(id); return false },
      },
    })
    return { frag, block: blockEl, view, data: { id, page: 0, y: 0, fromY: 0, toY: 0 } }
  }

  // ---------- 编辑 ----------

  private plugins(id: string) {
    return [
      keymap({
        'Mod-z': () => this.undo(),
        'Mod-y': () => this.redo(),
        'Shift-Mod-z': () => this.redo(),
        'Mod-b': toggleMark(handoutSchema.marks.b),
        'Mod-u': toggleMark(handoutSchema.marks.u),
        Enter: (state) => this.splitAt(id, state),
        Backspace: (state) => this.joinBackward(id, state),
        Delete: (state) => this.joinForward(id, state),
        ArrowUp: (state, _dispatch, view) => this.crossBlock(id, state, view!, -1),
        ArrowDown: (state, _dispatch, view) => this.crossBlock(id, state, view!, 1),
      }),
      keymap(baseKeymap),
    ]
  }

  private indexOf(id: string) {
    return this.blocks.findIndex(block => block.id === id)
  }

  private viewsOf(id: string) {
    return (this.fragViews.get(id) ?? []).map(item => item.view).filter((view): view is EditorView => !!view)
  }

  private activeView(): EditorView | null {
    for (const views of this.fragViews.values()) {
      for (const item of views) if (item.view?.hasFocus()) return item.view
    }
    return null
  }

  private dispatch(id: string, view: EditorView, tr: Transaction) {
    if (this.destroyed) return
    const before = view.state
    const next = before.apply(tr)
    view.updateState(next)
    for (const other of this.viewsOf(id)) {
      if (other !== view && other.state.doc === before.doc) other.updateState(other.state.apply(tr))
    }
    this.focus = { id, pos: next.selection.head }
    if (!tr.docChanged) {
      this.keepCaretVisible()
      return
    }
    this.record('type', id)
    const index = this.indexOf(id)
    if (index < 0) return
    this.blocks = this.blocks.map((block, i) => (i === index ? { ...block, doc: next.doc } : block))
    this.bump()
    this.checkFonts(next.doc.textContent)
    if (view.composing) {
      this.composingBlock = id
      return
    }
    this.layout()
  }

  private record(kind: string, blockId: string | null) {
    const now = performance.now()
    const last = this.undoStack[this.undoStack.length - 1]
    const merge = kind === 'type' && last && last.kind === 'type' && last.blockId === blockId
      && (now - last.at < MERGE_MS || this.composingBlock === blockId)
    if (merge) {
      last.at = now
    } else {
      this.undoStack.push({ blocks: this.blocks, focus: this.focus, kind, at: now, blockId })
      if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift()
    }
    this.redoStack = []
  }

  undo = () => {
    const entry = this.undoStack.pop()
    if (!entry) return true
    this.redoStack.push({ blocks: this.blocks, focus: this.focus })
    this.restore(entry)
    return true
  }

  redo = () => {
    const entry = this.redoStack.pop()
    if (!entry) return true
    this.undoStack.push({ blocks: this.blocks, focus: this.focus, kind: 'redo', at: 0, blockId: null })
    this.restore(entry)
    return true
  }

  private restore(snapshot: Snapshot) {
    this.blocks = snapshot.blocks
    this.bump()
    this.layout()
    if (snapshot.focus && this.indexOf(snapshot.focus.id) >= 0) this.focusAt(snapshot.focus.id, snapshot.focus.pos)
  }

  private bump() {
    this.revision += 1
  }

  /** 回车：在光标处把这一块分成两块。标题末尾回车得到正文。 */
  private splitAt(id: string, state: EditorState) {
    const newId = this.splitBlock(id, state.doc, state.selection.from, state.selection.to)
    if (!newId) return false
    this.focusAt(newId, 1)
    return true
  }

  /** 把块分成两块（左边保留这块的编号），返回右边新块的编号。手机专注编辑也用它。 */
  splitBlock(id: string, doc: PMNode, from: number, to: number): string | null {
    const index = this.indexOf(id)
    if (index < 0) return null
    const node = doc.firstChild!
    const left = node.content.cut(0, from - 1)
    const right = node.content.cut(to - 1)
    const isHeading = node.type.name === 'heading'
    const rightNode = isHeading && right.size > 0 ? node.type.create(node.attrs, right) : handoutSchema.nodes.paragraph.create(null, right)
    const leftDoc = handoutSchema.nodes.doc.create(null, node.type.create(node.attrs, left))
    const rightBlock: EngineBlock = { id: newHandoutBlockId(), doc: handoutSchema.nodes.doc.create(null, rightNode) }
    this.record('split', id)
    const current = this.blocks[index]
    this.blocks = [...this.blocks.slice(0, index), { ...current, doc: leftDoc }, rightBlock, ...this.blocks.slice(index + 1)]
    this.bump()
    this.layout()
    return rightBlock.id
  }

  /** 在块开头按退格：并到上一块末尾（空块直接删掉）。 */
  private joinBackward(id: string, state: EditorState) {
    const sel = state.selection
    if (!sel.empty || sel.head > 1) return false
    const index = this.indexOf(id)
    if (index <= 0) return false
    const prev = this.blocks[index - 1]
    const current = this.blocks[index]
    const prevNode = prev.doc.firstChild!
    const joinAt = prevNode.content.size + 1
    const merged = handoutSchema.nodes.doc.create(null, prevNode.type.create(prevNode.attrs, prevNode.content.append(current.doc.firstChild!.content)))
    this.record('join', id)
    this.blocks = [...this.blocks.slice(0, index - 1), { ...prev, doc: merged }, ...this.blocks.slice(index + 1)]
    this.bump()
    this.layout()
    this.focusAt(prev.id, joinAt)
    return true
  }

  /** 在块末尾按 Delete：把下一块并上来。 */
  private joinForward(id: string, state: EditorState) {
    const sel = state.selection
    if (!sel.empty || sel.head < state.doc.content.size - 1) return false
    const index = this.indexOf(id)
    if (index < 0 || index >= this.blocks.length - 1) return false
    const current = this.blocks[index]
    const next = this.blocks[index + 1]
    const node = current.doc.firstChild!
    const merged = handoutSchema.nodes.doc.create(null, node.type.create(node.attrs, node.content.append(next.doc.firstChild!.content)))
    this.record('join', id)
    this.blocks = [...this.blocks.slice(0, index), { ...current, doc: merged }, ...this.blocks.slice(index + 2)]
    this.bump()
    this.layout()
    this.focusAt(id, sel.head)
    return true
  }

  /** 在块的第一行按上、最后一行按下：到上一块 / 下一块，横坐标不变。 */
  private crossBlock(id: string, state: EditorState, view: EditorView, dir: -1 | 1) {
    if (!view.endOfTextblock(dir < 0 ? 'up' : 'down')) return false
    const index = this.indexOf(id) + dir
    const target = this.blocks[index]
    if (!target) return false
    const views = this.fragViews.get(target.id) ?? []
    const item = dir < 0 ? views[views.length - 1] : views[0]
    if (!item?.view) return false
    const x = view.coordsAtPos(state.selection.head).left
    const rect = item.frag.getBoundingClientRect()
    const hit = item.view.posAtCoords({ left: x, top: dir < 0 ? rect.bottom - 6 : rect.top + 6 })
    const size = target.doc.content.size
    const pos = hit ? Math.max(1, Math.min(size - 1, hit.pos)) : (dir < 0 ? size - 1 : 1)
    this.focusAt(target.id, pos)
    return true
  }

  /** 光标放到某块的 pos，焦点给装着这个位置的那一截。 */
  focusAt(id: string, pos: number) {
    const views = this.fragViews.get(id) ?? []
    if (!views.length) return
    const doc = this.blocks[this.indexOf(id)]?.doc
    if (!doc) return
    const clamped = Math.max(1, Math.min(doc.content.size - 1, pos))
    for (const item of views) {
      if (!item.view) continue
      if (item.view.state.selection.head !== clamped || !item.view.state.selection.empty) {
        item.view.updateState(item.view.state.apply(item.view.state.tr.setSelection(TextSelection.create(item.view.state.doc, clamped))))
      }
    }
    this.focus = { id, pos: clamped }
    const target = this.fragContaining(views, clamped) ?? views[0]
    if (this.opts.editable) target.view?.focus()
    this.select(id)
    this.scrollIntoView(target, clamped)
  }

  private fragContaining(views: FragView[], pos: number) {
    for (const item of views) {
      if (!item.view) continue
      const coords = item.view.coordsAtPos(pos)
      const blockTop = item.block.getBoundingClientRect().top
      const scale = this.scaleOf(item)
      const y = ((coords.top + coords.bottom) / 2 - blockTop) / scale
      if (y >= item.data.fromY - 0.5 && y < item.data.toY + 0.5) return item
    }
    return null
  }

  private scaleOf(item: FragView) {
    const rect = item.frag.getBoundingClientRect()
    const height = item.data.toY - item.data.fromY
    return height > 0 && rect.height > 0 ? rect.height / height : 1
  }

  /** 光标走出了自己那一截（按方向键、或打字把这一行挤到下一页）：把焦点交给装着光标的那一截。 */
  private keepCaretVisible() {
    const view = this.activeView()
    if (!view || view.composing) return
    const id = this.focus?.id
    if (!id) return
    const views = this.fragViews.get(id) ?? []
    const current = views.find(item => item.view === view)
    const head = view.state.selection.head
    const target = this.fragContaining(views, head)
    if (!target || target === current || !target.view) return
    const sel = view.state.selection
    target.view.updateState(target.view.state.apply(target.view.state.tr.setSelection(TextSelection.create(target.view.state.doc, sel.anchor, sel.head))))
    target.view.focus()
    this.scrollIntoView(target, head)
  }

  private scrollIntoView(item: FragView, pos: number) {
    if (!item.view) return
    const coords = item.view.coordsAtPos(pos)
    // 上面让开操作带的带位（吸顶 56），下面让开缩放条。
    const top = 88
    const margin = 64
    if (coords.top < top || coords.bottom > window.innerHeight - margin) {
      window.scrollBy({ top: coords.top - window.innerHeight / 2 })
    }
  }

  // ---------- 选块 ----------

  private readonly onPaperPointer = (event: MouseEvent) => {
    const frag = (event.target as HTMLElement).closest?.('.hd-frag') as HTMLElement | null
    if (frag?.dataset.bid) {
      this.select(frag.dataset.bid)
      this.opts.onBlockTap?.(frag.dataset.bid)
    }
  }

  select(id: string | null) {
    if (this.selectedId === id) return
    this.selectedId = id
    for (const [blockId, views] of this.fragViews) {
      for (const item of views) item.frag.dataset.selected = blockId === id ? 'true' : 'false'
    }
    this.emit()
  }

  /** 结构栏点一项：滚到那一块，光标放到块末尾。 */
  reveal(id: string) {
    const views = this.fragViews.get(id) ?? []
    const first = views[0]
    if (!first) return
    first.frag.scrollIntoView({ block: 'center' })
    if (this.opts.editable) {
      const doc = this.blocks[this.indexOf(id)]?.doc
      if (doc) this.focusAt(id, doc.content.size - 1)
    } else this.select(id)
  }

  blockOf(id: string) {
    return this.blocks.find(block => block.id === id) ?? null
  }

  /** 手机上的专注编辑：整块换成新的文档（一次算一格撤销）。 */
  replaceBlockDoc(id: string, doc: PMNode) {
    const index = this.indexOf(id)
    if (index < 0 || this.blocks[index].doc === doc) return
    this.record('type', id)
    this.blocks = this.blocks.map((block, i) => (i === index ? { ...block, doc } : block))
    this.bump()
    this.checkFonts(doc.textContent)
    this.layout()
  }

  // ---------- 块操作（操作带） ----------

  moveBlock(id: string, dir: -1 | 1) {
    const index = this.indexOf(id)
    const to = index + dir
    if (index < 0 || to < 0 || to >= this.blocks.length) return
    this.record('move', id)
    const next = [...this.blocks]
    const [block] = next.splice(index, 1)
    next.splice(to, 0, block)
    this.blocks = next
    this.bump()
    this.layout()
    this.reveal(id)
  }

  removeBlock(id: string) {
    const index = this.indexOf(id)
    if (index < 0) return
    this.record('remove', id)
    const next = this.blocks.filter(block => block.id !== id)
    this.blocks = next.length ? next : [{ id: newHandoutBlockId(), doc: blockDoc({ id: 'x', type: 'text', text: [] }) }]
    this.selectedId = null
    this.bump()
    this.layout()
    const neighbour = this.blocks[Math.min(index, this.blocks.length - 1)]
    if (neighbour) this.select(neighbour.id)
  }

  /** 换成正文 / 小标题 / 大标题，字和记号不变。 */
  setKind(id: string, kind: 'h1' | 'h2' | 'text') {
    const index = this.indexOf(id)
    if (index < 0) return
    const block = this.blocks[index]
    if (blockKind(block) === kind) return
    const content = block.doc.firstChild!.content
    const node = kind === 'text'
      ? handoutSchema.nodes.paragraph.create(null, content)
      : handoutSchema.nodes.heading.create({ level: kind === 'h1' ? 1 : 2 }, content)
    this.record('kind', id)
    this.blocks = this.blocks.map((each, i) => (i === index ? { ...each, doc: handoutSchema.nodes.doc.create(null, node) } : each))
    this.bump()
    this.layout()
  }

  togglePageBreak(id: string) {
    const index = this.indexOf(id)
    if (index < 0) return
    this.record('break', id)
    this.blocks = this.blocks.map((each, i) => (i === index ? { id: each.id, doc: each.doc, ...(each.pageBreak ? {} : { pageBreak: true }) } : each))
    this.bump()
    this.layout()
  }

  // ---------- 状态 ----------

  private emit() {
    const pageOf = new Map<string, number>()
    for (const frag of this.frags) if (!pageOf.has(frag.id)) pageOf.set(frag.id, frag.page + 1)
    this.opts.onState({
      outline: this.blocks.map(block => ({
        id: block.id,
        kind: blockKind(block),
        label: block.doc.textContent.trim().slice(0, 40),
        page: pageOf.get(block.id) ?? 1,
        pageBreak: !!block.pageBreak,
      })),
      pageCount: this.pageCount,
      selectedId: this.selectedId,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      revision: this.revision,
    })
  }

  /** 测量和自查用：每页的块和最后一行字。 */
  debugPages() {
    return this.sheets.map((_sheet, index) => ({
      page: index + 1,
      blocks: this.frags.filter(frag => frag.page === index).map(frag => frag.id),
    }))
  }
}
