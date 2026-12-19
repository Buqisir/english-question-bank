// 讲义台纸面引擎（BUB-535）。React 只管外壳；纸面由这里直接画，改一个字只重量这一块、再摆一遍。
//
// 做法（小试 BUB-533 做法 1，加了实现说明里要补的几件事）：
// - 每块在不缩放的隐藏容器里用静态 HTML 量高度和每一行（shared/handout/handoutPaginate.mjs）；
// - 纯算术摆到页上；
// - 每个片段是一个截出块里一段的框（overflow: clip）。文字块每个片段里是一个完整的 ProseMirror 视图，
//   同一块的几个视图共用一份文档，改字在哪个视图里改都一样；光标走出自己那一截时，焦点交给装着它的那一截。
// - 知识框、易错提醒、色块面板（通栏）按行跨页，和正文同一套截法：上一截不画下边，下一截不重复标题；
//   其余构件（例题卡、表格……）整块不跨页。构件每个片段里每一栏（.hd-pm[data-field]）挂一个 ProseMirror 视图。
// - 文本框是浮动层，挂在页上，不参与分页。
// - 输入法候选期间不重排，候选结束再排（小试：在候选中重排会把半截拼音提交上去）。
// - 撤销重做是整份讲义的快照（块、栏、文本框都是不可变的，快照只存引用）；同一处一秒内的连续输入、一次输入法输入并成一格。
import { EditorState, Plugin, PluginKey, TextSelection, type Transaction } from 'prosemirror-state'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { keymap } from 'prosemirror-keymap'
import { baseKeymap, toggleMark } from 'prosemirror-commands'
import type { Node as PMNode } from 'prosemirror-model'
import { handoutBlockClass, handoutBlockHtml, handoutBlockInnerHtml, handoutFloatHtml, handoutSheetChromeHtml } from '../../../../shared/handout/handoutHtml.mjs'
import { measureHandoutBlock, paginateHandout, type HandoutFrag, type HandoutMeasured } from '../../../../shared/handout/handoutPaginate.mjs'
import { HANDOUT_BODY_HEIGHT_PX, HANDOUT_COL2_X_PX, HANDOUT_HALF_WIDTH_PX, HANDOUT_PAGE } from '../../../../shared/handout/handoutStyles.mjs'
import {
  HANDOUT_HALFABLE, HANDOUT_LIMITS, HANDOUT_PAGE_DEFAULTS, HANDOUT_SCHEMA_VERSION, HANDOUT_TOOL, createHandoutBlock, createHandoutFloat, handoutAnswerBlock, handoutAnswerPageOn, handoutBlockShown, handoutBlockFields, newHandoutBlockId,
  type HandoutBlock, type HandoutBlockType, type HandoutFloat, type HandoutMark, type HandoutPartKey, type HandoutRecipe, type HandoutResBlock,
} from '../../../../shared/handout/handoutRecipe.mjs'
import { ensurePaperFonts, paperFontsReady, requiredPaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { TEXT_KINDS, TEXT_PLACEHOLDER, fieldPlaceholder, type HandoutKind, type InsertKey } from './handoutCatalog'
import { blockDoc, docLine, docParas, emptyTextDoc, fragmentToRuns, handoutSchema, parasDoc } from './handoutSchema'

type Attrs = Readonly<Record<string, unknown>>

export type EngineBlock = {
  readonly id: string
  readonly type: HandoutBlockType
  /** 文字块（标题、正文）的文档。 */
  readonly doc?: PMNode
  /** 构件各栏的文档。 */
  readonly fields?: Readonly<Record<string, PMNode>>
  /** 其余设置：样式、颜色、宽度、间距、列表、行数、表格行列、从新一页开始…… */
  readonly attrs: Attrs
}

export type EngineFloat = { readonly id: string; readonly page: number; readonly x: number; readonly y: number; readonly w: number; readonly style: 'note' | 'plain'; readonly doc: PMNode }

export type HandoutOutlineItem = { id: string; kind: HandoutKind; label: string; page: number; pageBreak: boolean; teacher: boolean; hidden: boolean }
export type HandoutFragGeom = { id: string; page: number; y: number; h: number; col: 0 | 1 | null }
export type HandoutFloatGeom = { id: string; page: number; x: number; y: number; w: number; h: number; style: 'note' | 'plain' }
export type HandoutSelectedBlock = { id: string; kind: HandoutKind; type: HandoutBlockType; attrs: Attrs }

export type HandoutEngineState = {
  outline: HandoutOutlineItem[]
  pageCount: number
  /** 主题和页面设置（第 4 步），撤销能撤。 */
  theme: HandoutRecipe['theme']
  page: HandoutRecipe['page']
  /** 主选中块（最后点的那块）。 */
  selectedId: string | null
  /** Shift 选中的一串块（按文档顺序），单选时只有一块。 */
  selectedIds: string[]
  selected: HandoutSelectedBlock | null
  selectedFloat: string | null
  frags: HandoutFragGeom[]
  floats: HandoutFloatGeom[]
  canUndo: boolean
  canRedo: boolean
  /** 内容清单每项现在占多少页（这一项排出来的块高度合计 ÷ 版心高，取到半页）；关着的项没有。 */
  partPages: Partial<Record<HandoutPartKey, number>>
  /** 每次改动加一；外壳用它决定要不要存。 */
  revision: number
}

/** 选中了一段字：选字小条用。坐标是窗口坐标。 */
export type HandoutTextSel = { left: number; right: number; top: number; bottom: number; marks: HandoutMark[]; note: string }
/** 空段落打了斜杠：插入菜单用。 */
export type HandoutSlash = { id: string; query: string; left: number; top: number; bottom: number }
export type HandoutSlashKey = 'up' | 'down' | 'enter' | 'escape'

type Focus = { id: string; pos: number; field?: string } | null
type Look = { theme: HandoutRecipe['theme']; page: HandoutRecipe['page'] }
type Snapshot = { blocks: EngineBlock[]; floats: EngineFloat[]; focus: Focus; look: Look }
type HistoryEntry = Snapshot & { kind: string; at: number; key: string | null }
type Owner = { kind: 'block' | 'float'; id: string }

type FragView = {
  frag: HTMLDivElement
  block: HTMLDivElement
  /** 文字块的视图。 */
  view: EditorView | null
  /** 构件各栏的视图。 */
  fields: Map<string, EditorView>
  shape: string
  data: HandoutFrag
}

type FloatView = { el: HTMLDivElement; view: EditorView }

const MERGE_MS = 1000

/**
 * 一段跨页时每一截都装着整段字，只露出自己那几行。露不出来的字用 visibility: hidden 藏起来（版面不变），
 * 这样浏览器的「查找」（Ctrl+F）不会命中被裁掉的重复字（规划验收第 7 条）。
 */
/**
 * 占位字：栏是空的就灰着写一句提示（不进配方、不打印）。文字块只在有光标时提示。
 */
const placeholderPlugin = (text: () => string, onlyFocused: boolean) => new Plugin({
  props: {
    decorations: (state) => {
      const doc = state.doc
      const first = doc.firstChild
      if (doc.childCount !== 1 || !first || first.content.size > 0) return null
      const hint = text()
      if (!hint) return null
      return DecorationSet.create(doc, [Decoration.node(0, first.nodeSize, { class: onlyFocused ? 'hd-ph hd-ph--focus' : 'hd-ph', 'data-ph': hint })])
    },
  },
})

const offClipKey = new PluginKey<DecorationSet>('handout-offclip')
const offClipPlugin = () => new Plugin<DecorationSet>({
  key: offClipKey,
  state: {
    init: () => DecorationSet.empty,
    apply: (tr, old) => (tr.getMeta(offClipKey) as DecorationSet | undefined) ?? old.map(tr.mapping, tr.doc),
  },
  props: { decorations: state => offClipKey.getState(state) },
})
const HISTORY_LIMIT = 200
const ANSWER_BLOCK_ID = 'hd-answers'
const snapSerials = new WeakMap<object, number>()
let nextSnapSerial = 1
function snapSerial(snap: unknown) {
  if (!snap || typeof snap !== 'object') return 0
  let n = snapSerials.get(snap)
  if (!n) { n = nextSnapSerial++; snapSerials.set(snap, n) }
  return n
}
const SINGLE_LINE_FIELDS = new Set(['title', 'label', 'source'])
const FIELD_KEYS = new Set(['text', 'title', 'body', 'label', 'source', 'stem', 'analysis', 'rows', 'level', 'id', 'type'])

// ---------- 配方 ↔ 引擎块 ----------

export function blockFromRecipe(block: HandoutBlock): EngineBlock {
  const attrs: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(block)) if (!FIELD_KEYS.has(key) && value !== undefined) attrs[key] = value
  if (block.type === 'heading' || block.type === 'text') return { id: block.id, type: block.type, doc: blockDoc(block), attrs }
  if (block.type === 'table') {
    attrs.nrows = block.rows.length
    attrs.ncols = block.rows[0]?.length ?? 1
  }
  const fields: Record<string, PMNode> = {}
  for (const [key, paras] of handoutBlockFields(block)) fields[key] = parasDoc(paras)
  return { id: block.id, type: block.type, fields, attrs }
}

const recipeCache = new WeakMap<EngineBlock, HandoutBlock>()

export function engineBlockToRecipe(block: EngineBlock): HandoutBlock {
  const cached = recipeCache.get(block)
  if (cached) return cached
  const { nrows, ncols, ...attrs } = block.attrs as Record<string, unknown>
  let out: HandoutBlock
  if (block.type === 'heading') {
    const node = block.doc!.firstChild!
    out = { id: block.id, type: 'heading', level: node.attrs.level === 1 ? 1 : 2, text: fragmentToRuns(node.content), ...(attrs.pageBreak ? { pageBreak: true } : {}), ...(attrs.teacher ? { teacher: true } : {}), ...(attrs.part ? { part: attrs.part as HandoutPartKey } : {}) }
  } else if (block.type === 'text') {
    out = { id: block.id, type: 'text', text: fragmentToRuns(block.doc!.firstChild!.content), ...attrs } as HandoutBlock
  } else {
    const f = block.fields ?? {}
    if (block.type === 'box') out = { id: block.id, type: 'box', ...attrs, title: docLine(f.title), body: docParas(f.body) } as HandoutBlock
    else if (block.type === 'example') out = { id: block.id, type: 'example', ...attrs, label: docLine(f.label), source: docLine(f.source), stem: docParas(f.stem), analysis: docParas(f.analysis) } as HandoutBlock
    else if (block.type === 'table') {
      const rows = Array.from({ length: Number(nrows) || 1 }, (_, r) => Array.from({ length: Number(ncols) || 1 }, (_, c) => (f[`c${r}-${c}`] ? docParas(f[`c${r}-${c}`]) : [[]])))
      out = { id: block.id, type: 'table', ...attrs, rows } as HandoutBlock
    } else out = { id: block.id, type: block.type, ...attrs } as HandoutBlock
  }
  recipeCache.set(block, out)
  return out
}

function floatFromRecipe(item: HandoutFloat): EngineFloat {
  return { id: item.id, page: item.page, x: item.x, y: item.y, w: item.w, style: item.style, doc: parasDoc(item.body) }
}

function floatToRecipe(item: EngineFloat): HandoutFloat {
  return { id: item.id, page: item.page, x: item.x, y: item.y, w: item.w, style: item.style, body: docParas(item.doc) }
}

export function blockKind(block: EngineBlock): HandoutKind {
  if (block.type === 'heading') return block.doc!.firstChild!.attrs.level === 1 ? 'h1' : 'h2'
  if (block.type === 'text') return block.attrs.list === 'bullet' ? 'bullet' : block.attrs.list === 'number' ? 'number' : 'text'
  if (block.type === 'box') return (block.attrs.variant as HandoutKind) ?? 'kbox'
  return block.type
}

// 打开时先等头几块的字体，最多等这么久就先排。
const FIRST_FONT_BLOCKS = 12
const FIRST_FONT_WAIT = 1500

function blockText(block: EngineBlock) {
  if (block.doc) return block.doc.textContent
  if (block.type === 'res') {
    const snap = block.attrs.snap as HandoutResBlock['snap'] | undefined
    return [snap?.title, snap?.source, ...(snap?.body ?? []).map(para => para.t)].map(runs => (runs ?? []).map(run => run.t).join('')).join('\n')
  }
  return Object.values(block.fields ?? {}).map(doc => doc.textContent).join('\n')
}

function blockLabel(block: EngineBlock) {
  if (block.doc) return block.doc.textContent.trim()
  const f = block.fields ?? {}
  if (block.type === 'example') return `${f.label?.textContent ?? ''} ${f.stem?.textContent ?? ''}`.trim()
  if (block.type === 'writing') return `${block.attrs.lines ?? 5} 行`
  if (block.type === 'res') return ((block.attrs.snap as HandoutResBlock['snap'] | undefined)?.title ?? []).map(run => run.t).join('')
  const first = f.title ?? f['c0-0']
  return (first?.textContent ?? '').trim() || blockText(block).trim()
}

const isText = (block: EngineBlock | undefined) => !!block && (block.type === 'heading' || block.type === 'text')

export type HandoutEngineOptions = {
  /** 纸面：页都放在这里面。 */
  pages: HTMLElement
  /** 量高度的容器：不缩放、版心宽、看不见。 */
  measure: HTMLElement
  editable: boolean
  onState: (state: HandoutEngineState) => void
  /** 点了某一块（手机上用来选块）。 */
  onBlockTap?: (id: string) => void
  onTextSel?: (sel: HandoutTextSel | null) => void
  onSlash?: (slash: HandoutSlash | null) => void
  /** 斜杠菜单开着时的方向键、回车、Esc：返回 true 表示外壳接了。 */
  onSlashKey?: (key: HandoutSlashKey) => boolean
}

export class HandoutEngine {
  private blocks: EngineBlock[] = []
  private floats: EngineFloat[] = []
  private readonly measureCache = new Map<string, { block: EngineBlock; n: number; el: HTMLDivElement; m: HandoutMeasured }>()
  private readonly fragViews = new Map<string, FragView[]>()
  private readonly floatViews = new Map<string, FloatView>()
  private sheets: HTMLElement[] = []
  private frags: HandoutFrag[] = []
  private pageCount = 1
  private focus: Focus = null
  private selectedIds: string[] = []
  private anchorId: string | null = null
  private primaryId: string | null = null
  private selectedFloat: string | null = null
  private undoStack: HistoryEntry[] = []
  private redoStack: Snapshot[] = []
  private revision = 0
  private composingKey: string | null = null
  private destroyed = false
  private title = ''
  private theme: HandoutRecipe['theme'] = 'mist'
  private page: HandoutRecipe['page'] = { ...HANDOUT_PAGE_DEFAULTS }
  private slash: HandoutSlash | null = null
  private selView: EditorView | null = null
  private shiftDragging = false
  private readonly opts: HandoutEngineOptions
  private readonly onCompositionEnd = () => {
    // ProseMirror 在 compositionend 之后才把最后一笔交给 dispatch，下一拍再排。
    window.setTimeout(() => {
      if (this.destroyed || !this.composingKey) return
      this.composingKey = null
      this.layout()
    }, 0)
  }

  constructor(opts: HandoutEngineOptions) {
    this.opts = opts
    opts.pages.addEventListener('compositionend', this.onCompositionEnd, true)
    opts.pages.addEventListener('mousedown', this.onPaperPointer, true)
    window.addEventListener('mousemove', this.onShiftDrag)
    window.addEventListener('mouseup', this.onShiftDragEnd)
  }

  destroy() {
    this.destroyed = true
    this.opts.pages.removeEventListener('compositionend', this.onCompositionEnd, true)
    this.opts.pages.removeEventListener('mousedown', this.onPaperPointer, true)
    window.removeEventListener('mousemove', this.onShiftDrag)
    window.removeEventListener('mouseup', this.onShiftDragEnd)
    for (const views of this.fragViews.values()) views.forEach(item => this.destroyFrag(item))
    this.fragViews.clear()
    for (const item of this.floatViews.values()) item.view.destroy()
    this.floatViews.clear()
    this.opts.pages.replaceChildren()
    this.opts.measure.replaceChildren()
  }

  // ---------- 读写配方 ----------

  async load(recipe: HandoutRecipe, revision = 0) {
    this.revision = revision
    this.title = recipe.title
    this.theme = recipe.theme
    this.page = { ...HANDOUT_PAGE_DEFAULTS, ...recipe.page }
    this.applyLook()
    this.blocks = recipe.blocks.map(blockFromRecipe)
    if (!this.blocks.length) this.blocks = [this.emptyText()]
    this.floats = (recipe.floats ?? []).map(floatFromRecipe)
    this.undoStack = []
    this.redoStack = []
    // 先保头几块要的字体（最多等 FIRST_FONT_WAIT），就排第一版；全部字体到了再量一次。
    // 网慢的全新浏览器一份讲评要下一百多个分片，整份等齐要 8–10 秒（BUB-535 冷启动）。
    const all = this.allText()
    const head = this.blocks.slice(0, FIRST_FONT_BLOCKS).map(blockText).join('\n')
    await Promise.race([ensurePaperFonts(head), new Promise(resolve => setTimeout(resolve, FIRST_FONT_WAIT))])
    if (this.destroyed) return
    this.measureCache.clear()
    this.layout()
    if (!paperFontsReady(requiredPaperFonts(all))) {
      void ensurePaperFonts(all).then(() => {
        if (this.destroyed) return
        this.measureCache.clear()
        this.layout()
      }).catch(() => {})
    }
  }

  recipe(): HandoutRecipe {
    return {
      schemaVersion: HANDOUT_SCHEMA_VERSION,
      tool: HANDOUT_TOOL,
      title: this.title,
      theme: this.theme,
      page: this.page,
      blocks: this.blocks.map(engineBlockToRecipe),
      floats: this.floats.map(floatToRecipe),
    }
  }

  setTitle(title: string) {
    this.title = title
    this.refreshChrome()
    this.bump()
    this.emit()
  }

  /** 页码、班级姓名行、页眉、页脚：和服务端 PDF 用同一个函数画。 */
  private refreshChrome() {
    this.sheets.forEach((sheet, index) => {
      const chrome = sheet.querySelector('.hd-chrome') as HTMLElement | null
      if (!chrome) return
      const html = handoutSheetChromeHtml(this.page, { index, title: this.title })
      if (chrome.innerHTML !== html) chrome.innerHTML = html
    })
  }

  private emptyText(): EngineBlock {
    return { id: newHandoutBlockId(), type: 'text', doc: emptyTextDoc('text'), attrs: {} }
  }

  private allText() {
    return [...this.blocks.map(blockText), ...this.floats.map(item => item.doc.textContent)].join('\n')
  }

  // ---------- 排版 ----------

  private measureBlock(block: EngineBlock, n: number): HandoutMeasured {
    const cached = this.measureCache.get(block.id)
    if (cached && cached.block === block && cached.n === n) return cached.m
    const host = cached?.el ?? document.createElement('div')
    host.innerHTML = handoutBlockHtml(engineBlockToRecipe(block), { n })
    if (!cached) this.opts.measure.append(host)
    const el = host.firstElementChild as HTMLElement
    // 文字块、站内资源块、通栏的知识框类构件按行拆页（资源块、构件量整块里的每一行）；半宽构件和例题卡等整块不拆。
    const textEl = isText(block) ? el.querySelector('.hd-pm > *') : block.type === 'res' ? el.querySelector('.hd-res')
      : block.type === 'box' && block.attrs.width !== 'half' ? el.querySelector('.hd-box') : null
    const m = measureHandoutBlock(el, textEl, { textOnly: block.type === 'box' || block.type === 'res' })
    this.measureCache.set(block.id, { block, n, el: host, m })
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

  /** 编号列表的号：相邻的编号段落从 1 数起。 */
  private listNumbers() {
    const numbers = new Map<string, number>()
    let n = 0
    for (const block of this.blocks) {
      if (block.type === 'text' && block.attrs.list === 'number') numbers.set(block.id, (n += 1))
      else n = 0
    }
    return numbers
  }

  private isHalf(block: EngineBlock) {
    return block.attrs.width === 'half' && HANDOUT_HALFABLE.includes(blockKind(block))
  }

  layout() {
    if (this.destroyed) return
    const t0 = performance.now()
    const live = new Set([...this.blocks.map(block => block.id), ANSWER_BLOCK_ID])
    for (const [id, cached] of this.measureCache) {
      if (!live.has(id)) { cached.el.remove(); this.measureCache.delete(id) }
    }
    const numbers = this.listNumbers()
    this.answerBlock = this.deriveAnswers()
    const items = this.laidBlocks().map((block) => {
      const m = this.measureBlock(block, numbers.get(block.id) ?? 0)
      return { id: block.id, ...m, keepWithNext: block.type === 'heading', keepWithPrev: block.attrs.part === 'answers', pageBreak: !!block.attrs.pageBreak, half: this.isHalf(block), framed: block.type === 'box' || block.type === 'res' }
    })
    const { frags, pageCount } = paginateHandout(items, HANDOUT_BODY_HEIGHT_PX)
    this.frags = frags
    this.pageCount = Math.max(pageCount, 1)
    this.render(numbers)
    this.lastLayoutMs = performance.now() - t0
    this.emit()
  }

  lastLayoutMs = 0

  /** 答案页：站内资源块的答案汇成一块排在最后（不进配方、不能选）。内容没变就沿用同一个对象（量高度有缓存）。 */
  private answerBlock: EngineBlock | null = null
  private answerKey = ''
  private deriveAnswers(): EngineBlock | null {
    const made = handoutAnswerBlock({ blocks: this.blocks.filter(block => block.type === 'res').map(engineBlockToRecipe), page: this.page })
    if (!made) { this.answerKey = ''; return null }
    const key = JSON.stringify(made.snap.body)
    if (this.answerBlock && key === this.answerKey) return this.answerBlock
    this.answerKey = key
    return blockFromRecipe({ ...made, id: ANSWER_BLOCK_ID })
  }

  /** 这块排不排（学生版、内容清单），和服务端 PDF 同一判断。 */
  private listed(block: EngineBlock) {
    return handoutBlockShown({ part: block.attrs.part as HandoutPartKey | undefined }, this.page)
  }

  private shown(block: EngineBlock) {
    return handoutBlockShown({ teacher: !!block.attrs.teacher, part: block.attrs.part as HandoutPartKey | undefined, solo: !!block.attrs.solo }, this.page)
  }

  /** 学生版：「只印在老师版」的块不排；清单里关掉的项不排；答案页看 handoutAnswerPageOn。 */
  private laidBlocks() {
    const blocks = this.blocks.filter(block => this.shown(block))
    return this.answerBlock && handoutAnswerPageOn(this.page) ? [...blocks, this.answerBlock] : blocks
  }

  /** 主题、学生版、标题字挂在纸面容器上（屏幕纸面和量高度的容器同一套），CSS 按它换样子。 */
  private applyLook() {
    // 黑体标题：字体到了再量一遍（没到时量的是回退字）。
    if (this.page.headFont === 'sans' && !document.fonts.check('700 12pt "EQB Handout Sans"', '讲')) {
      void document.fonts.load('700 12pt "EQB Handout Sans"', '讲').then(() => {
        if (this.destroyed) return
        this.measureCache.clear()
        this.layout()
      }).catch(() => {})
    }
    for (const el of [this.opts.pages.closest('.hd-doc'), this.opts.measure.closest('.hd-doc')]) {
      if (!(el instanceof HTMLElement)) continue
      el.dataset.hdTheme = this.theme
      el.dataset.hdEdition = this.page.edition
      el.dataset.hdHead = this.page.headFont
    }
  }

  private lookKey() {
    return `${this.theme}|${this.page.edition}|${this.page.headFont}`
  }

  /** 换主题、改页面设置：记一格撤销；影响字形的（主题、学生版、标题字）要重新量。 */
  setLook(next: { theme?: HandoutRecipe['theme']; page?: Partial<HandoutRecipe['page']> }) {
    const theme = next.theme ?? this.theme
    const page = { ...this.page, ...next.page }
    if (theme === this.theme && JSON.stringify(page) === JSON.stringify(this.page)) return
    this.record('look', null)
    this.putLook({ theme, page })
  }

  private putLook(look: Look) {
    const before = this.lookKey()
    this.theme = look.theme
    this.page = look.page
    this.applyLook()
    if (this.lookKey() !== before) this.measureCache.clear()
    this.bump()
    this.layout()
  }

  private look(): Look {
    return { theme: this.theme, page: this.page }
  }

  private sheet(index: number) {
    while (this.sheets.length <= index) {
      const sheet = document.createElement('section')
      sheet.className = 'hd-sheet'
      sheet.dataset.page = String(this.sheets.length + 1)
      const body = document.createElement('div')
      body.className = 'hd-sheet-body'
      sheet.append(body)
      const chrome = document.createElement('div')
      chrome.className = 'hd-chrome'
      chrome.setAttribute('aria-hidden', 'true')
      sheet.append(chrome)
      const floats = document.createElement('div')
      floats.className = 'hd-floats'
      sheet.append(floats)
      this.opts.pages.append(sheet)
      this.sheets.push(sheet)
    }
    return this.sheets[index]
  }

  private render(numbers: Map<string, number>) {
    const activeView = this.activeView()
    const byBlock = new Map<string, HandoutFrag[]>()
    for (const frag of this.frags) {
      const list = byBlock.get(frag.id) ?? []
      list.push(frag)
      byBlock.set(frag.id, list)
    }
    for (let i = 0; i < this.pageCount; i += 1) this.sheet(i)
    let refocus: Focus = null
    while (this.sheets.length > this.pageCount) {
      const gone = this.sheets.pop()!
      // 页上的文本框先摘下来，下面会挂到还在的页上。
      gone.querySelectorAll('.hd-float').forEach((el) => {
        if (activeView && el.contains(activeView.dom)) refocus = this.focus
        el.remove()
      })
      gone.remove()
    }
    this.refreshChrome()
    for (const [id, views] of this.fragViews) {
      if (!byBlock.has(id)) {
        views.forEach(item => this.destroyFrag(item))
        this.fragViews.delete(id)
      }
    }
    const selected = new Set(this.selectedIds)
    for (const block of this.laidBlocks()) {
      const frags = byBlock.get(block.id) ?? []
      const views = this.fragViews.get(block.id) ?? []
      const recipe = engineBlockToRecipe(block)
      const blockClass = handoutBlockClass(recipe)
      frags.forEach((frag, index) => {
        let item: FragView | undefined = views[index]
        if (item && isText(block) !== !!item.view) {
          if (this.ownsView(item, activeView)) refocus = this.focus
          this.destroyFrag(item)
          item = undefined
        }
        if (!item) {
          item = this.createFrag(block)
          views[index] = item
        }
        if (item.view) {
          if (item.view.state.doc !== block.doc) {
            item.view.updateState(EditorState.create({ doc: block.doc!, plugins: item.view.state.plugins, selection: this.clampSelection(item.view.state, block.doc!) }))
          }
          if (item.block.className !== blockClass) item.block.className = blockClass
          const n = numbers.get(block.id)
          if (n) item.block.dataset.n = `${n}.`
          else delete item.block.dataset.n
        } else {
          const shape = this.shapeOf(block, blockClass)
          if (item.shape !== shape) {
            if (this.ownsView(item, activeView)) refocus = this.focus
            this.buildComponent(item, block, blockClass, shape)
          } else {
            for (const [key, view] of item.fields) {
              const doc = block.fields?.[key]
              if (doc && view.state.doc !== doc) view.updateState(EditorState.create({ doc, plugins: view.state.plugins, selection: this.clampSelection(view.state, doc) }))
            }
          }
        }
        item.data = frag
        const body = this.sheet(frag.page).firstElementChild as HTMLElement
        if (item.frag.parentNode !== body) {
          if (this.ownsView(item, activeView)) refocus = this.focus
          body.append(item.frag)
        }
        item.frag.style.top = `${frag.y}px`
        item.frag.style.height = `${frag.toY - frag.fromY}px`
        if (frag.col === undefined) {
          item.frag.style.left = ''
          item.frag.style.width = ''
          item.frag.style.right = ''
        } else {
          item.frag.style.left = `${frag.col === 1 ? HANDOUT_COL2_X_PX : 0}px`
          item.frag.style.width = `${HANDOUT_HALF_WIDTH_PX}px`
          item.frag.style.right = 'auto'
        }
        item.block.style.top = `${-frag.fromY}px`
        item.frag.dataset.selected = selected.has(block.id) ? 'true' : 'false'
      })
      while (views.length > frags.length) {
        const gone = views.pop()!
        if (this.ownsView(gone, activeView)) refocus = this.focus
        this.destroyFrag(gone)
      }
      this.fragViews.set(block.id, views)
    }
    if (this.renderFloats(activeView)) refocus = refocus ?? this.focus
    if (this.orderFrags(activeView)) refocus = refocus ?? this.focus
    this.hideOffClip()
    if (refocus) this.focusAt(refocus.id, refocus.pos, refocus.field)
    else if (activeView) this.keepCaretVisible()
  }

  /** 跨页的段落：每一截把自己露不出来的字藏起来（见 offClipPlugin）。 */
  private hideOffClip() {
    if (this.destroyed) return
    // 正在打字的那一截不藏：光标贴着藏字的边界时，输入法组字会把整段文字节点读错（实测会吞掉前面的字）。
    const active = this.activeView()
    if (active?.composing) return
    for (const views of this.fragViews.values()) {
      const texts = views.filter(item => item.view)
      texts.forEach((item, index) => {
        const view = item.view!
        let set = DecorationSet.empty
        if (texts.length > 1 && view !== active) {
          const size = view.state.doc.content.size
          const start = index === 0 ? 0 : this.posAtY(item, item.data.fromY)
          const end = index === texts.length - 1 ? size : this.posAtY(item, item.data.toY)
          const decos: Decoration[] = []
          if (start > 0) decos.push(Decoration.inline(0, start, { class: 'hd-offclip' }))
          if (end < size) decos.push(Decoration.inline(end, size, { class: 'hd-offclip' }))
          set = DecorationSet.create(view.state.doc, decos)
        }
        const old = offClipKey.getState(view.state)
        if (old === set || (old?.find().length === 0 && set.find().length === 0)) return
        view.updateState(view.state.apply(view.state.tr.setMeta(offClipKey, set).setMeta('addToHistory', false)))
      })
    }
  }

  /** 这一段里第一个行顶不在 y 以上的位置（y 是块内、未缩放的像素）。 */
  private posAtY(item: FragView, y: number) {
    const view = item.view!
    const blockTop = item.block.getBoundingClientRect().top
    const scale = this.scaleOf(item)
    let lo = 0
    let hi = view.state.doc.content.size
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      const top = (view.coordsAtPos(mid, 1).top - blockTop) / scale
      if (top >= y - 1) hi = mid
      else lo = mid + 1
    }
    return lo
  }

  private shapeOf(block: EngineBlock, blockClass: string) {
    // 资源块的快照换了（换成新版、答案页变了）要重画：按快照对象认。
    const snap = block.type === 'res' ? snapSerial(block.attrs.snap) : ''
    return `${blockClass}|${block.attrs.nrows ?? ''}x${block.attrs.ncols ?? ''}|${block.attrs.lines ?? ''}|${block.attrs.cols ?? ''}|${snap}`
  }

  private ownsView(item: FragView, view: EditorView | null) {
    if (!view) return false
    if (item.view === view) return true
    for (const field of item.fields.values()) if (field === view) return true
    return false
  }

  private destroyFrag(item: FragView) {
    item.view?.destroy()
    for (const view of item.fields.values()) view.destroy()
    item.fields.clear()
    item.frag.remove()
  }

  /** 每页里片段的 DOM 顺序跟着摆放顺序走（读屏、Tab 和块选都按 DOM 顺序）。挪过并且焦点在挪动的片段里就返回 true。 */
  private orderFrags(activeView: EditorView | null) {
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
      list.forEach((el, i) => {
        if (body.children[i] === el) return
        if (activeView && el.contains(activeView.dom)) lostFocus = true
        body.insertBefore(el, body.children[i] ?? null)
      })
    }
    return lostFocus
  }

  private clampSelection(state: EditorState, doc: PMNode) {
    const head = Math.max(0, Math.min(doc.content.size, state.selection.head))
    return TextSelection.near(doc.resolve(head))
  }

  private createFrag(block: EngineBlock): FragView {
    const frag = document.createElement('div')
    if (block.id === ANSWER_BLOCK_ID) {
      // 答案页是自动生成的：不能选、不能拖。
      frag.className = 'hd-frag hd-frag--derived'
    } else {
      frag.className = 'hd-frag eqb-selectable'
      frag.dataset.bid = block.id
    }
    // 片段外层画选中框（不能截），里层 .hd-clip 截出这一截。
    const clip = document.createElement('div')
    clip.className = 'hd-clip'
    // 不支持 overflow: clip 的浏览器：被滚了就滚回去。
    clip.addEventListener('scroll', () => { clip.scrollTop = 0; clip.scrollLeft = 0 })
    const blockEl = document.createElement('div')
    blockEl.className = handoutBlockClass(engineBlockToRecipe(block))
    clip.append(blockEl)
    frag.append(clip)
    const item: FragView = { frag, block: blockEl, view: null, fields: new Map(), shape: '', data: { id: block.id, page: 0, y: 0, fromY: 0, toY: 0 } }
    if (isText(block)) {
      const id = block.id
      const view: EditorView = new EditorView(blockEl, {
        state: EditorState.create({ doc: block.doc!, plugins: this.textPlugins(id) }),
        attributes: { class: 'hd-pm', spellcheck: 'false' },
        editable: () => this.opts.editable,
        dispatchTransaction: tr => this.dispatchText(id, view, tr),
        handleDOMEvents: {
          focus: () => { this.selectBlock(id, false); window.setTimeout(() => this.hideOffClip(), 0); return false },
          blur: () => { this.afterBlur(); window.setTimeout(() => this.hideOffClip(), 0); return false },
        },
      })
      item.view = view
    }
    return item
  }

  /** 构件：外框按静态 HTML 画，每一栏挂一个编辑器。 */
  private buildComponent(item: FragView, block: EngineBlock, blockClass: string, shape: string) {
    for (const view of item.fields.values()) view.destroy()
    item.fields.clear()
    item.block.className = blockClass
    item.block.innerHTML = handoutBlockInnerHtml(engineBlockToRecipe(block))
    item.block.querySelectorAll<HTMLElement>('[data-field]').forEach((el) => {
      const key = el.dataset.field!
      const doc = block.fields?.[key]
      if (!doc) return
      item.fields.set(key, this.mountField({ kind: 'block', id: block.id }, key, el, doc))
    })
    item.shape = shape
  }

  private mountField(owner: Owner, key: string, el: HTMLElement, doc: PMNode) {
    const view: EditorView = new EditorView({ mount: el }, {
      state: EditorState.create({ doc, plugins: this.fieldPlugins(owner, key) }),
      attributes: { class: el.className, spellcheck: 'false' },
      editable: () => this.opts.editable,
      dispatchTransaction: tr => this.dispatchField(owner, key, view, tr),
      handleDOMEvents: {
        focus: () => {
          if (owner.kind === 'block') this.selectBlock(owner.id, false)
          else this.selectFloat(owner.id)
          return false
        },
        blur: () => { this.afterBlur(); return false },
      },
    })
    return view
  }

  // ---------- 文本框 ----------

  /** 画文本框。焦点所在的文本框被挪了页就返回 true。 */
  private renderFloats(activeView: EditorView | null) {
    let lost = false
    const live = new Set(this.floats.map(item => item.id))
    for (const [id, item] of this.floatViews) {
      if (!live.has(id)) { item.view.destroy(); item.el.remove(); this.floatViews.delete(id) }
    }
    for (const float of this.floats) {
      let item = this.floatViews.get(float.id)
      if (!item) {
        const host = document.createElement('div')
        host.innerHTML = handoutFloatHtml(floatToRecipe(float))
        const el = host.firstElementChild as HTMLDivElement
        const field = el.querySelector<HTMLElement>('[data-field]')!
        item = { el, view: this.mountField({ kind: 'float', id: float.id }, 'body', field, float.doc) }
        this.floatViews.set(float.id, item)
      } else if (item.view.state.doc !== float.doc) {
        item.view.updateState(EditorState.create({ doc: float.doc, plugins: item.view.state.plugins, selection: this.clampSelection(item.view.state, float.doc) }))
      }
      item.el.className = `hd-float hd-float--${float.style}`
      item.el.style.left = `${float.x}mm`
      item.el.style.top = `${float.y}mm`
      item.el.style.width = `${float.w}mm`
      item.el.dataset.selected = float.id === this.selectedFloat ? 'true' : 'false'
      const layer = this.sheet(Math.min(float.page, this.pageCount - 1)).querySelector('.hd-floats') as HTMLElement
      if (item.el.parentNode !== layer) {
        if (activeView === item.view) lost = true
        layer.append(item.el)
      }
    }
    return lost
  }

  private floatIndex(id: string) {
    return this.floats.findIndex(item => item.id === id)
  }

  addFloat(page: number) {
    if (this.floats.length >= HANDOUT_LIMITS.floats) return null
    const item = floatFromRecipe(createHandoutFloat(Math.max(0, Math.min(this.pageCount - 1, page))))
    this.record('float', null)
    this.floats = [...this.floats, item]
    this.bump()
    this.layout()
    this.selectFloat(item.id)
    const view = this.floatViews.get(item.id)?.view
    if (view && this.opts.editable) this.focusAt(item.id, 1, 'body')
    return item.id
  }

  /** 拖文本框、调宽：拖的时候只挪画面（commit false），松手时记一格撤销。坐标单位毫米，相对纸的左上角。 */
  setFloatGeom(id: string, geom: { page: number; x: number; y: number; w: number }, commit: boolean) {
    const index = this.floatIndex(id)
    if (index < 0) return
    const item = this.floatViews.get(id)
    const page = Math.max(0, Math.min(this.pageCount - 1, geom.page))
    const w = Math.round(Math.max(20, Math.min(170, geom.w)) * 10) / 10
    // 不让文本框跑出纸外。
    const x = Math.max(4, Math.min(HANDOUT_PAGE.widthMm - 4 - w, geom.x))
    const y = Math.max(0, Math.min(HANDOUT_PAGE.heightMm - 12, geom.y))
    const next = { page, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, w }
    if (!commit) {
      if (!item) return
      item.el.style.left = `${next.x}mm`
      item.el.style.top = `${next.y}mm`
      item.el.style.width = `${next.w}mm`
      const layer = this.sheet(page).querySelector('.hd-floats') as HTMLElement
      if (item.el.parentNode !== layer) layer.append(item.el)
      this.emit()
      return
    }
    const current = this.floats[index]
    if (current.page === next.page && current.x === next.x && current.y === next.y && current.w === next.w) return
    this.record('float-move', null)
    this.floats = this.floats.map((each, i) => (i === index ? { ...each, ...next } : each))
    this.bump()
    this.layout()
  }

  setFloatStyle(id: string, style: 'note' | 'plain') {
    const index = this.floatIndex(id)
    if (index < 0 || this.floats[index].style === style) return
    this.record('float-style', null)
    this.floats = this.floats.map((each, i) => (i === index ? { ...each, style } : each))
    this.bump()
    this.layout()
  }

  removeFloat(id: string) {
    if (this.floatIndex(id) < 0) return
    this.record('float-remove', null)
    this.floats = this.floats.filter(item => item.id !== id)
    this.selectedFloat = null
    this.bump()
    this.layout()
  }

  floatOf(id: string) {
    return this.floats.find(item => item.id === id) ?? null
  }

  // ---------- 编辑 ----------

  private textPlugins(id: string) {
    const slashKey = (key: HandoutSlashKey) => this.slash?.id === id && (this.opts.onSlashKey?.(key) ?? false)
    return [
      keymap({
        'Mod-z': () => this.undo(),
        'Mod-y': () => this.redo(),
        'Shift-Mod-z': () => this.redo(),
        'Mod-b': toggleMark(handoutSchema.marks.b),
        'Mod-u': toggleMark(handoutSchema.marks.u),
        // 着重号只走快捷键（选字小条只留挖空、加粗、高亮、加注）。
        'Mod-.': toggleMark(handoutSchema.marks.dot),
        Escape: () => {
          if (!this.slash) return false
          slashKey('escape')
          this.setSlash(null)
          return true
        },
        Enter: state => slashKey('enter') || this.splitAt(id, state),
        Backspace: state => this.joinBackward(id, state),
        Delete: state => this.joinForward(id, state),
        ArrowUp: (state, _dispatch, view) => slashKey('up') || this.crossBlock(id, state, view!, -1),
        ArrowDown: (state, _dispatch, view) => slashKey('down') || this.crossBlock(id, state, view!, 1),
      }),
      keymap(baseKeymap),
      offClipPlugin(),
      placeholderPlugin(() => {
        const block = this.blocks[this.indexOf(id)]
        return block ? TEXT_PLACEHOLDER[blockKind(block)] ?? '' : ''
      }, true),
    ]
  }

  private fieldPlugins(owner: Owner, key: string) {
    return [
      keymap({
        'Mod-z': () => this.undo(),
        'Mod-y': () => this.redo(),
        'Shift-Mod-z': () => this.redo(),
        'Mod-b': toggleMark(handoutSchema.marks.b),
        'Mod-u': toggleMark(handoutSchema.marks.u),
        // 着重号只走快捷键（选字小条只留挖空、加粗、高亮、加注）。
        'Mod-.': toggleMark(handoutSchema.marks.dot),
        // 标题、例号、出处只有一行：回车不分段，跳到下一栏。
        ...(SINGLE_LINE_FIELDS.has(key) ? { Enter: () => { this.moveField(owner, key, 1); return true } } : {}),
        Tab: () => { this.moveField(owner, key, 1); return true },
        'Shift-Tab': () => { this.moveField(owner, key, -1); return true },
        ArrowDown: (_state, _dispatch, view) => !!view?.endOfTextblock('down') && view.state.selection.$head.after(1) === view.state.doc.content.size && this.moveField(owner, key, 1),
        ArrowUp: (_state, _dispatch, view) => !!view?.endOfTextblock('up') && view.state.selection.$head.before(1) === 0 && this.moveField(owner, key, -1),
        Escape: (_state, _dispatch, view) => {
          view?.dom.blur()
          if (owner.kind === 'block') this.selectBlock(owner.id, true)
          return true
        },
      }),
      keymap(baseKeymap),
      placeholderPlugin(() => {
        if (owner.kind === 'float') return '写一句提示'
        const block = this.blocks[this.indexOf(owner.id)]
        // 讲评里「在后面加解析框」加出来的空框：占位写「写解析」，不用知识框通用的那句。
        if (block?.attrs.part === 'analysis' && key === 'body') return '写解析'
        return block ? fieldPlaceholder(blockKind(block), key) : ''
      }, false),
    ]
  }

  /** 构件里换一栏（Tab、上下键走到头、单行栏回车）。 */
  private moveField(owner: Owner, key: string, dir: -1 | 1) {
    if (owner.kind !== 'block') return false
    const fields = this.fragViews.get(owner.id)?.[0]?.fields
    if (!fields) return false
    const keys = Array.from(fields.keys())
    const next = keys[keys.indexOf(key) + dir]
    const view = next ? fields.get(next) : undefined
    if (!next || !view) return false
    this.focusAt(owner.id, dir > 0 ? 1 : view.state.doc.content.size - 1, next)
    return true
  }

  private indexOf(id: string) {
    return this.blocks.findIndex(block => block.id === id)
  }

  private viewsOf(id: string) {
    return (this.fragViews.get(id) ?? []).map(item => item.view).filter((view): view is EditorView => !!view)
  }

  private activeView(): EditorView | null {
    for (const views of this.fragViews.values()) {
      for (const item of views) {
        if (item.view?.hasFocus()) return item.view
        for (const view of item.fields.values()) if (view.hasFocus()) return view
      }
    }
    for (const item of this.floatViews.values()) if (item.view.hasFocus()) return item.view
    return null
  }

  private dispatchText(id: string, view: EditorView, tr: Transaction) {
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
      this.reportSelection(view)
      if (this.slash && (!next.selection.empty || next.selection.head !== next.doc.content.size - 1)) this.setSlash(null)
      return
    }
    this.record('type', id)
    const index = this.indexOf(id)
    if (index < 0) return
    this.blocks = this.blocks.map((block, i) => (i === index ? { ...block, doc: next.doc } : block))
    this.bump()
    this.checkFonts(next.doc.textContent)
    if (view.composing) {
      this.composingKey = id
      return
    }
    this.layout()
    this.reportSelection(this.activeView())
    this.checkSlash(id)
  }

  private dispatchField(owner: Owner, key: string, view: EditorView, tr: Transaction) {
    if (this.destroyed) return
    const next = view.state.apply(tr)
    view.updateState(next)
    this.focus = { id: owner.id, pos: next.selection.head, field: key }
    if (!tr.docChanged) {
      this.reportSelection(view)
      return
    }
    const historyKey = `${owner.id}:${key}`
    this.record('type', historyKey)
    if (owner.kind === 'block') {
      const index = this.indexOf(owner.id)
      if (index < 0) return
      this.blocks = this.blocks.map((block, i) => (i === index ? { ...block, fields: { ...block.fields, [key]: next.doc } } : block))
    } else {
      const index = this.floatIndex(owner.id)
      if (index < 0) return
      this.floats = this.floats.map((item, i) => (i === index ? { ...item, doc: next.doc } : item))
    }
    this.bump()
    this.checkFonts(next.doc.textContent)
    if (view.composing) {
      this.composingKey = historyKey
      return
    }
    if (owner.kind === 'block') this.layout()
    else this.emit()
    this.reportSelection(view)
  }

  private afterBlur() {
    window.setTimeout(() => {
      if (this.destroyed || this.activeView()) return
      // selView 留着：焦点去了选字小条里的「加注」输入框，回来还要用这段选区。
      this.opts.onTextSel?.(null)
      this.setSlash(null)
    }, 0)
  }

  /** 纸滚动了：选字小条跟着选区挪（不收起，键盘选字时会顺带滚纸）。 */
  refreshSelection() {
    const view = this.activeView()
    if (view) this.reportSelection(view)
  }

  /** 选中了一段字就告诉外壳（选字小条），没选中就收起。 */
  private reportSelection(view: EditorView | null) {
    if (!view || view.composing) return
    const sel = view.state.selection
    if (sel.empty || !view.hasFocus()) {
      this.selView = null
      this.opts.onTextSel?.(null)
      return
    }
    const a = view.coordsAtPos(sel.from)
    const b = view.coordsAtPos(sel.to)
    const marks: HandoutMark[] = []
    let note = ''
    for (const name of ['b', 'u', 'dot', 'hl', 'blank', 'note'] as const) {
      if (view.state.doc.rangeHasMark(sel.from, sel.to, handoutSchema.marks[name])) marks.push(name)
    }
    if (marks.includes('note')) {
      view.state.doc.nodesBetween(sel.from, sel.to, (node) => {
        const mark = node.marks.find(each => each.type.name === 'note')
        if (mark && !note) note = String(mark.attrs.n ?? '')
      })
    }
    this.selView = view
    this.opts.onTextSel?.({
      left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom), marks, note,
    })
  }

  /** 选字小条：给选中的字加上 / 去掉一种记号。 */
  toggleMark(name: Exclude<HandoutMark, 'note'>) {
    const view = this.selView
    if (!view) return
    toggleMark(handoutSchema.marks[name])(view.state, view.dispatch)
    view.focus()
  }

  /** 加注：给选中的字加一句小注；空字就是去掉注。 */
  setNote(text: string) {
    const view = this.selView
    if (!view) return
    const { from, to } = view.state.selection
    if (from === to) return
    const note = text.trim().slice(0, HANDOUT_LIMITS.note)
    let tr = view.state.tr.removeMark(from, to, handoutSchema.marks.note)
    if (note) tr = tr.addMark(from, to, handoutSchema.marks.note.create({ n: note }))
    view.dispatch(tr)
    view.focus()
  }

  private checkSlash(id: string) {
    const block = this.blocks[this.indexOf(id)]
    const view = this.activeView()
    if (!block || block.type !== 'text' || !view || !block.doc) { this.setSlash(null); return }
    const text = block.doc.textContent
    const sel = view.state.selection
    if (!text.startsWith('/') || [...text].length > 12 || !sel.empty || sel.head !== block.doc.content.size - 1) { this.setSlash(null); return }
    const at = view.coordsAtPos(sel.head)
    this.setSlash({ id, query: text.slice(1), left: at.left, top: at.top, bottom: at.bottom })
  }

  private setSlash(slash: HandoutSlash | null) {
    if (!slash && !this.slash) return
    this.slash = slash
    this.opts.onSlash?.(slash)
  }

  private record(kind: string, key: string | null) {
    const now = performance.now()
    const last = this.undoStack[this.undoStack.length - 1]
    const merge = kind === 'type' && last && last.kind === 'type' && last.key === key
      && (now - last.at < MERGE_MS || this.composingKey === key)
    if (merge) {
      last.at = now
    } else {
      this.undoStack.push({ blocks: this.blocks, floats: this.floats, focus: this.focus, look: this.look(), kind, at: now, key })
      if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift()
    }
    this.redoStack = []
  }

  undo = () => {
    const entry = this.undoStack.pop()
    if (!entry) return true
    this.redoStack.push({ blocks: this.blocks, floats: this.floats, focus: this.focus, look: this.look() })
    this.restore(entry)
    return true
  }

  redo = () => {
    const entry = this.redoStack.pop()
    if (!entry) return true
    this.undoStack.push({ blocks: this.blocks, floats: this.floats, focus: this.focus, look: this.look(), kind: 'redo', at: 0, key: null })
    this.restore(entry)
    return true
  }

  private restore(snapshot: Snapshot) {
    this.blocks = snapshot.blocks
    this.floats = snapshot.floats
    if (snapshot.look.theme !== this.theme || snapshot.look.page !== this.page) {
      const before = this.lookKey()
      this.theme = snapshot.look.theme
      this.page = snapshot.look.page
      this.applyLook()
      if (this.lookKey() !== before) this.measureCache.clear()
    }
    this.selectedIds = this.selectedIds.filter(id => this.indexOf(id) >= 0)
    if (this.primaryId && this.indexOf(this.primaryId) < 0) this.primaryId = this.selectedIds[0] ?? null
    if (this.selectedFloat && this.floatIndex(this.selectedFloat) < 0) this.selectedFloat = null
    this.bump()
    this.layout()
    const focus = snapshot.focus
    if (focus && (this.indexOf(focus.id) >= 0 || this.floatIndex(focus.id) >= 0)) this.focusAt(focus.id, focus.pos, focus.field)
  }

  private bump() {
    this.revision += 1
  }

  /** 回车：在光标处把这一块分成两块。标题末尾回车得到正文；空的列表项回车变回正文。 */
  private splitAt(id: string, state: EditorState) {
    const block = this.blocks[this.indexOf(id)]
    if (block?.type === 'text' && block.attrs.list && state.doc.textContent === '') {
      this.setAttr([id], 'list', 'none')
      this.focusAt(id, 1)
      return true
    }
    const newId = this.splitBlock(id, state.doc, state.selection.from, state.selection.to)
    if (!newId) return false
    this.focusAt(newId, 1)
    return true
  }

  /** 把块分成两块（左边保留这块的编号），返回右边新块的编号。手机专注编辑也用它。 */
  splitBlock(id: string, doc: PMNode, from: number, to: number): string | null {
    const index = this.indexOf(id)
    if (index < 0) return null
    const current = this.blocks[index]
    const node = doc.firstChild!
    const left = node.content.cut(0, from - 1)
    const right = node.content.cut(to - 1)
    const isHeading = node.type.name === 'heading'
    const rightNode = isHeading && right.size > 0 ? node.type.create(node.attrs, right) : handoutSchema.nodes.paragraph.create(null, right)
    const leftDoc = handoutSchema.nodes.doc.create(null, node.type.create(node.attrs, left))
    // 列表项回车接着是列表项。
    const rightAttrs = current.type === 'text' && current.attrs.list ? { list: current.attrs.list } : {}
    const rightBlock: EngineBlock = { id: newHandoutBlockId(), type: rightNode.type.name === 'heading' ? 'heading' : 'text', doc: handoutSchema.nodes.doc.create(null, rightNode), attrs: rightAttrs }
    this.record('split', id)
    this.blocks = [...this.blocks.slice(0, index), { ...current, doc: leftDoc }, rightBlock, ...this.blocks.slice(index + 1)]
    this.bump()
    this.layout()
    return rightBlock.id
  }

  /** 在块开头按退格：列表项先变回正文；否则并到上一块末尾。上一块是构件时，空块删掉，有字不动。 */
  private joinBackward(id: string, state: EditorState) {
    const sel = state.selection
    if (!sel.empty || sel.head > 1) return false
    const index = this.indexOf(id)
    const current = this.blocks[index]
    if (current?.type === 'text' && current.attrs.list) {
      this.setAttr([id], 'list', 'none')
      this.focusAt(id, 1)
      return true
    }
    if (index <= 0) return false
    const prev = this.blocks[index - 1]
    if (!isText(prev)) {
      if (current.doc!.textContent === '') {
        this.record('remove', id)
        this.blocks = this.blocks.filter(block => block.id !== id)
        this.bump()
        this.layout()
        this.selectBlock(prev.id, true)
      }
      return true
    }
    const prevNode = prev.doc!.firstChild!
    const joinAt = prevNode.content.size + 1
    const merged = handoutSchema.nodes.doc.create(null, prevNode.type.create(prevNode.attrs, prevNode.content.append(current.doc!.firstChild!.content)))
    this.record('join', id)
    this.blocks = [...this.blocks.slice(0, index - 1), { ...prev, doc: merged }, ...this.blocks.slice(index + 1)]
    this.bump()
    this.layout()
    this.focusAt(prev.id, joinAt)
    return true
  }

  /** 在块末尾按 Delete：把下一块并上来（下一块是构件就不动）。 */
  private joinForward(id: string, state: EditorState) {
    const sel = state.selection
    if (!sel.empty || sel.head < state.doc.content.size - 1) return false
    const index = this.indexOf(id)
    if (index < 0 || index >= this.blocks.length - 1) return false
    const current = this.blocks[index]
    const next = this.blocks[index + 1]
    if (!isText(next)) return true
    const node = current.doc!.firstChild!
    const merged = handoutSchema.nodes.doc.create(null, node.type.create(node.attrs, node.content.append(next.doc!.firstChild!.content)))
    this.record('join', id)
    this.blocks = [...this.blocks.slice(0, index), { ...current, doc: merged }, ...this.blocks.slice(index + 2)]
    this.bump()
    this.layout()
    this.focusAt(id, sel.head)
    return true
  }

  /** 在块的第一行按上、最后一行按下：到上一块 / 下一块，横坐标不变。构件就进它的第一栏或最后一栏。 */
  private crossBlock(id: string, state: EditorState, view: EditorView, dir: -1 | 1) {
    if (!view.endOfTextblock(dir < 0 ? 'up' : 'down')) return false
    const index = this.indexOf(id) + dir
    const target = this.blocks[index]
    if (!target) return false
    const views = this.fragViews.get(target.id) ?? []
    if (!isText(target)) {
      const fields = Array.from(views[0]?.fields.entries() ?? [])
      const pick = dir < 0 ? fields[fields.length - 1] : fields[0]
      if (!pick) return false
      this.focusAt(target.id, dir < 0 ? pick[1].state.doc.content.size : 1, pick[0])
      return true
    }
    const item = dir < 0 ? views[views.length - 1] : views[0]
    if (!item?.view) return false
    const x = view.coordsAtPos(state.selection.head).left
    const rect = item.frag.getBoundingClientRect()
    const hit = item.view.posAtCoords({ left: x, top: dir < 0 ? rect.bottom - 6 : rect.top + 6 })
    const size = target.doc!.content.size
    const pos = hit ? Math.max(1, Math.min(size - 1, hit.pos)) : (dir < 0 ? size - 1 : 1)
    this.focusAt(target.id, pos)
    return true
  }

  /** 光标放到某块（或某一栏、某个文本框）的 pos，焦点给装着这个位置的那一截。 */
  focusAt(id: string, pos: number, field?: string) {

    if (field) {
      const isFloat = this.floatViews.has(id)
      const view = isFloat ? this.floatViews.get(id)!.view : this.fragViews.get(id)?.[0]?.fields.get(field)
      if (!view) return
      const clamped = Math.max(0, Math.min(view.state.doc.content.size, pos))
      view.updateState(view.state.apply(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(clamped)))))
      this.focus = { id, pos: clamped, field }
      if (this.opts.editable) view.focus()
      if (isFloat) this.selectFloat(id)
      else this.selectBlock(id, false)
      return
    }
    const views = this.fragViews.get(id) ?? []
    if (!views.length || !views[0].view) return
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
    this.selectBlock(id, false)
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
    if (!id || this.focus?.field) return
    const views = this.fragViews.get(id) ?? []
    const current = views.find(item => item.view === view)
    if (!current) return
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
    const target = event.target as HTMLElement
    const float = target.closest?.('.hd-float') as HTMLElement | null
    if (float?.dataset.fid) {
      // 点在文本框的边上（不在字里）：只选中，不让浏览器从这里拉出跨块的选区。
      if (!target.closest('.ProseMirror')) event.preventDefault()
      this.selectFloat(float.dataset.fid)
      return
    }
    const frag = target.closest?.('.hd-frag') as HTMLElement | null
    const id = frag?.dataset.bid
    if (!id) {
      if (target.closest?.('.hd-sheet')) this.selectBlock(null, false)
      return
    }
    if (event.shiftKey && this.anchorId && this.indexOf(this.anchorId) >= 0) {
      // Shift 点 / 拖：整块选中，不进编辑。
      event.preventDefault()
      event.stopPropagation()
      this.activeView()?.dom.blur()
      this.selectRange(id)
      this.shiftDragging = true
      return
    }
    // 点构件里不能改字的地方（外框、解析标签、书写区）：只选块。
    const inEditable = !!target.closest?.('.ProseMirror')
    this.selectBlock(id, !inEditable)
    this.opts.onBlockTap?.(id)
  }

  private readonly onShiftDrag = (event: MouseEvent) => {
    if (!this.shiftDragging) return
    if (!(event.buttons & 1)) { this.shiftDragging = false; return }
    const el = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null
    const id = (el?.closest?.('.hd-frag') as HTMLElement | null)?.dataset.bid
    if (id) this.selectRange(id)
  }

  private readonly onShiftDragEnd = () => { this.shiftDragging = false }

  /** 选一块（id 为 null 就是都不选）。blurText：选块时把编辑焦点也拿掉（点了外框、按了 Esc）。 */
  selectBlock(id: string | null, blurText: boolean) {
    if (blurText) this.activeView()?.dom.blur()
    const same = this.selectedIds.length === (id ? 1 : 0) && (!id || this.selectedIds[0] === id) && !this.selectedFloat
    this.selectedFloat = null
    this.selectedIds = id ? [id] : []
    this.anchorId = id
    this.primaryId = id
    if (same) return
    this.paintSelection()
    this.emit()
  }

  /** 选一块（结构栏、外壳用）。 */
  select(id: string | null) {
    this.selectBlock(id, false)
  }

  /** 结构栏 Shift 点：从上次点的那块选到这一块。 */
  extendTo(id: string) {
    if (!this.anchorId || this.indexOf(this.anchorId) < 0) { this.select(id); return }
    this.activeView()?.dom.blur()
    this.selectRange(id)
  }

  private selectRange(id: string) {
    const a = this.indexOf(this.anchorId!)
    const b = this.indexOf(id)
    if (a < 0 || b < 0) return
    const [from, to] = a <= b ? [a, b] : [b, a]
    const ids = this.blocks.slice(from, to + 1).map(block => block.id)
    if (ids.join() === this.selectedIds.join()) return
    this.selectedIds = ids
    this.primaryId = id
    this.selectedFloat = null
    this.paintSelection()
    this.emit()
  }

  selectFloat(id: string) {
    if (this.selectedFloat === id) return
    this.selectedFloat = id
    this.selectedIds = []
    this.primaryId = null
    this.paintSelection()
    this.emit()
  }

  private paintSelection() {
    const selected = new Set(this.selectedIds)
    for (const [blockId, views] of this.fragViews) {
      for (const item of views) item.frag.dataset.selected = selected.has(blockId) ? 'true' : 'false'
    }
    for (const [id, item] of this.floatViews) item.el.dataset.selected = id === this.selectedFloat ? 'true' : 'false'
  }

  /** 结构栏点一项：滚到那一块；文字块光标放到块末尾，构件只选中。 */
  reveal(id: string) {
    const views = this.fragViews.get(id) ?? []
    const first = views[0]
    if (!first) return
    first.frag.scrollIntoView({ block: 'center' })
    const block = this.blocks[this.indexOf(id)]
    if (this.opts.editable && isText(block)) this.focusAt(id, block.doc!.content.size - 1)
    else this.selectBlock(id, true)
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

  /** 手机上的专注编辑：换构件的一栏或文本框的字。 */
  replaceField(id: string, key: string, doc: PMNode) {
    const index = this.indexOf(id)
    const floatIndex = this.floatIndex(id)
    if (index >= 0) {
      if (this.blocks[index].fields?.[key] === doc) return
      this.record('type', `${id}:${key}`)
      this.blocks = this.blocks.map((block, i) => (i === index ? { ...block, fields: { ...block.fields, [key]: doc } } : block))
    } else if (floatIndex >= 0) {
      if (this.floats[floatIndex].doc === doc) return
      this.record('type', `${id}:${key}`)
      this.floats = this.floats.map((item, i) => (i === floatIndex ? { ...item, doc } : item))
    } else return
    this.bump()
    this.checkFonts(doc.textContent)
    this.layout()
  }

  // ---------- 块操作（操作带、斜杠菜单、拖动） ----------

  private ordered(ids: string[]) {
    const set = new Set(ids)
    return this.blocks.map((block, index) => ({ block, index })).filter(entry => set.has(entry.block.id))
  }

  /** 一串块整体上移 / 下移一格。 */
  moveBlocks(ids: string[], dir: -1 | 1) {
    const picked = this.ordered(ids)
    if (!picked.length) return
    const first = picked[0].index
    const last = picked[picked.length - 1].index
    if ((dir < 0 && first === 0) || (dir > 0 && last === this.blocks.length - 1)) return
    this.moveBlocksTo(ids, dir < 0 ? first - 1 : last + 2)
  }

  /** 把一串块挪到第 index 块前面（index 按挪动前的顺序数；等于块数就是放到最后）。拖柄松手用它。 */
  moveBlocksTo(ids: string[], index: number) {
    const picked = this.ordered(ids)
    if (!picked.length) return
    const set = new Set(picked.map(entry => entry.block.id))
    const rest = this.blocks.filter(block => !set.has(block.id))
    const before = picked.filter(entry => entry.index < index).length
    const at = Math.max(0, Math.min(rest.length, index - before))
    const next = [...rest.slice(0, at), ...picked.map(entry => entry.block), ...rest.slice(at)]
    if (next.every((block, i) => block === this.blocks[i])) return
    this.record('move', null)
    this.blocks = next
    this.bump()
    this.layout()
    const firstFrag = this.fragViews.get(picked[0].block.id)?.[0]
    firstFrag?.frag.scrollIntoView({ block: 'nearest' })
  }

  /** 一块上移下移。 */
  moveBlock(id: string, dir: -1 | 1) {
    this.moveBlocks([id], dir)
  }

  duplicateBlocks(ids: string[]) {
    const picked = this.ordered(ids)
    if (!picked.length) return
    const copies = picked.map(entry => ({ ...entry.block, id: newHandoutBlockId() }))
    const at = picked[picked.length - 1].index + 1
    this.record('copy', null)
    this.blocks = [...this.blocks.slice(0, at), ...copies, ...this.blocks.slice(at)]
    this.selectedIds = copies.map(block => block.id)
    this.anchorId = copies[0].id
    this.primaryId = copies[copies.length - 1].id
    this.bump()
    this.layout()
  }

  removeBlocks(ids: string[]) {
    const picked = this.ordered(ids)
    if (!picked.length) return
    const set = new Set(picked.map(entry => entry.block.id))
    this.record('remove', null)
    const next = this.blocks.filter(block => !set.has(block.id))
    this.blocks = next.length ? next : [this.emptyText()]
    this.bump()
    const neighbour = this.blocks[Math.min(picked[0].index, this.blocks.length - 1)]
    this.selectedIds = []
    this.primaryId = null
    this.layout()
    if (neighbour) this.selectBlock(neighbour.id, true)
  }

  removeBlock(id: string) {
    this.removeBlocks([id])
  }

  /** 换档位：样式、颜色、宽度、间距、列表、书写区行数、从新一页开始。 */
  setAttr(ids: string[], key: string, value: unknown) {
    const set = new Set(ids)
    const clear = value === undefined || value === null || (key === 'list' && value === 'none') || ((key === 'pageBreak' || key === 'teacher') && !value)
    let changed = false
    const next = this.blocks.map((block) => {
      if (!set.has(block.id)) return block
      const textNormal = key === 'space' && value === 'normal' && block.type === 'text'
      if (clear || textNormal) {
        if (!(key in block.attrs)) return block
        const rest = { ...block.attrs } as Record<string, unknown>
        delete rest[key]
        changed = true
        return { ...block, attrs: rest }
      }
      if (block.attrs[key] === value) return block
      changed = true
      return { ...block, attrs: { ...block.attrs, [key]: value } }
    })
    if (!changed) return
    this.record(`attr:${key}`, null)
    this.blocks = next
    this.bump()
    this.layout()
  }

  togglePageBreak(id: string) {
    const block = this.blocks[this.indexOf(id)]
    if (block) this.setAttr([id], 'pageBreak', !block.attrs.pageBreak)
  }

  /** 文字块换成大标题 / 小标题 / 正文 / 列表，字和记号不变。 */
  setKind(id: string, kind: HandoutKind) {
    const index = this.indexOf(id)
    const block = this.blocks[index]
    if (!block || !isText(block) || !TEXT_KINDS.includes(kind) || blockKind(block) === kind) return
    this.record('kind', id)
    this.blocks = this.blocks.map((each, i) => (i === index ? this.withKind(each, kind) : each))
    this.bump()
    this.layout()
  }

  private withKind(block: EngineBlock, kind: HandoutKind): EngineBlock {
    const content = block.doc!.firstChild!.content
    const pageBreak = { ...(block.attrs.pageBreak ? { pageBreak: true } : {}), ...(block.attrs.teacher ? { teacher: true } : {}), ...(block.attrs.part ? { part: block.attrs.part as HandoutPartKey } : {}), ...(block.attrs.solo ? { solo: true } : {}) }
    if (kind === 'h1' || kind === 'h2') {
      return { id: block.id, type: 'heading', doc: handoutSchema.nodes.doc.create(null, handoutSchema.nodes.heading.create({ level: kind === 'h1' ? 1 : 2 }, content)), attrs: pageBreak }
    }
    const list = kind === 'bullet' || kind === 'number' ? { list: kind } : {}
    const space = block.type === 'text' && block.attrs.space ? { space: block.attrs.space } : {}
    return { id: block.id, type: 'text', doc: handoutSchema.nodes.doc.create(null, handoutSchema.nodes.paragraph.create(null, content)), attrs: { ...pageBreak, ...space, ...list } }
  }

  /** 表格加减行列（加在最后、删最后一行 / 列）。 */
  tableResize(id: string, what: 'addRow' | 'addCol' | 'removeRow' | 'removeCol') {
    const index = this.indexOf(id)
    const block = this.blocks[index]
    if (!block || block.type !== 'table') return
    let rows = Number(block.attrs.nrows) || 1
    let cols = Number(block.attrs.ncols) || 1
    if (what === 'addRow') rows += 1
    if (what === 'addCol') cols += 1
    if (what === 'removeRow') rows -= 1
    if (what === 'removeCol') cols -= 1
    if (rows < 1 || cols < 1 || rows > HANDOUT_LIMITS.tableRows || cols > HANDOUT_LIMITS.tableCols) return
    const fields: Record<string, PMNode> = {}
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) fields[`c${r}-${c}`] = block.fields?.[`c${r}-${c}`] ?? parasDoc([[]])
    }
    this.record('table', id)
    this.blocks = this.blocks.map((each, i) => (i === index ? { ...each, fields, attrs: { ...each.attrs, nrows: rows, ncols: cols } } : each))
    this.bump()
    this.layout()
  }

  private created(key: InsertKey, at = this.blocks.length): EngineBlock[] {
    if (key === 'pair') {
      return [
        blockFromRecipe(createHandoutBlock('box', { variant: 'kbox', width: 'half' })),
        blockFromRecipe(createHandoutBlock('box', { variant: 'panel', width: 'half' })),
      ]
    }
    if (key === 'float') return []
    if (TEXT_KINDS.includes(key as HandoutKind)) return [this.withKind(this.emptyText(), key)]
    if (key === 'kbox' || key === 'caution' || key === 'panel') return [blockFromRecipe(createHandoutBlock('box', { variant: key }))]
    // 新例题卡按前面已有几张接着编号（例 1、例 2……），老师可以改。
    if (key === 'example') return [blockFromRecipe(createHandoutBlock('example', { label: [{ t: `例 ${this.blocks.slice(0, at).filter(each => each.type === 'example').length + 1}` }] }))]
    return [blockFromRecipe(createHandoutBlock(key as HandoutBlockType))]
  }

  /** 放好以后把光标放进新块：文字块放开头，构件放第一栏的末尾。 */
  private focusNew(block: EngineBlock) {
    if (isText(block)) { this.focusAt(block.id, 1); return }
    const first = this.fragViews.get(block.id)?.[0]
    // 光标放进第一栏空着的（易错提醒的标题「易错」是现成的，就进正文）。
    const entries = first ? Array.from(first.fields.entries()) : []
    const entry = entries.find(([, view]) => view.state.doc.textContent === '') ?? entries[0]
    if (entry && this.opts.editable) this.focusAt(block.id, 1, entry[0])
    else this.selectBlock(block.id, true)
  }

  /** 斜杠菜单选了一项：打着斜杠的这个空段落换成选的块（文本框就在这一页加一个，段落清空）。 */
  applySlash(id: string, key: InsertKey) {
    const index = this.indexOf(id)
    if (index < 0) return
    this.setSlash(null)
    const page = this.frags.find(frag => frag.id === id)?.page ?? 0
    if (key === 'float') {
      this.record('slash', id)
      this.blocks = this.blocks.map((each, i) => (i === index ? { ...each, doc: emptyTextDoc('text') } : each))
      this.bump()
      this.layout()
      this.addFloat(page)
      return
    }
    const made = this.created(key, index)
    if (TEXT_KINDS.includes(key as HandoutKind)) made[0] = { ...made[0], id }
    this.record('slash', id)
    this.blocks = [...this.blocks.slice(0, index), ...made, ...this.blocks.slice(index + 1)]
    this.bump()
    this.layout()
    this.focusNew(made[0])
  }

  /** 「+ 构件」菜单：插在选中块后面（没选就放最后）。 */
  insert(key: InsertKey, afterId: string | null) {
    const found = afterId ? this.indexOf(afterId) : -1
    let index = found >= 0 ? found : this.blocks.length - 1
    // 插在并排的左块后面会把一对拆开：挪到右块后面。
    const next = this.blocks[index + 1]
    if (next && this.frags.find(frag => frag.id === this.blocks[index].id)?.col === 0 && this.frags.find(frag => frag.id === next.id)?.col === 1) index += 1
    if (key === 'float') {
      const page = this.frags.find(frag => frag.id === afterId)?.page ?? 0
      this.addFloat(page)
      return
    }
    const made = this.created(key, index + 1)
    this.record('insert', null)
    this.blocks = [...this.blocks.slice(0, index + 1), ...made, ...this.blocks.slice(index + 1)]
    this.bump()
    this.layout()
    const first = this.fragViews.get(made[0].id)?.[0]
    first?.frag.scrollIntoView({ block: 'nearest' })
    this.focusNew(made[0])
  }

  // ---------- 站内资源 ----------

  /**
   * 插入站内资源块（一次可以几块，比如一键成稿、加题带一串）：放在 afterId 后面，没有就放最后。
   * page：同一格撤销里一起改的页面设置（带一串时补内容清单）。
   */
  insertRes(blocks: HandoutBlock[], afterId: string | null, page?: Partial<HandoutRecipe['page']>) {
    if (!blocks.length) return
    const found = afterId ? this.indexOf(afterId) : -1
    let index = found >= 0 ? found : this.blocks.length - 1
    const next = this.blocks[index + 1]
    if (next && this.frags.find(frag => frag.id === this.blocks[index].id)?.col === 0 && this.frags.find(frag => frag.id === next.id)?.col === 1) index += 1
    const made = blocks.map(block => blockFromRecipe({ ...block, id: block.id || newHandoutBlockId() }))
    this.record('insert', null)
    this.blocks = [...this.blocks.slice(0, index + 1), ...made, ...this.blocks.slice(index + 1)]
    if (page) this.page = { ...this.page, ...page }
    this.selectedIds = [made[0].id]
    this.anchorId = made[0].id
    this.primaryId = made[0].id
    this.bump()
    this.layout()
    this.fragViews.get(made[0].id)?.[0]?.frag.scrollIntoView({ block: 'nearest' })
  }

  /**
   * 「换」：把 id 这块连同它后面带着的那一串（有 part、不是下一道原题的块）换成新的一串，一格撤销换回来。
   * 返回换下去的块数。
   */
  replaceBundle(id: string, blocks: HandoutBlock[]) {
    const index = this.indexOf(id)
    if (index < 0 || !blocks.length) return 0
    let end = index + 1
    if (this.blocks[index].attrs.part === 'original') {
      while (end < this.blocks.length && this.blocks[end].attrs.part && this.blocks[end].attrs.part !== 'original') end += 1
    }
    const made = blocks.map(block => blockFromRecipe({ ...block, id: block.id || newHandoutBlockId() }))
    this.record('res', null)
    this.blocks = [...this.blocks.slice(0, index), ...made, ...this.blocks.slice(end)]
    this.selectedIds = [made[0].id]
    this.anchorId = made[0].id
    this.primaryId = made[0].id
    this.bump()
    this.layout()
    return end - index
  }

  /** 「换成新版」：整块快照换成原题现在的样子（能撤销）。 */
  replaceRes(id: string, snap: HandoutResBlock['snap'], ref: HandoutResBlock['ref']) {
    const index = this.indexOf(id)
    const block = this.blocks[index]
    if (!block || block.type !== 'res') return
    this.record('res', null)
    this.blocks = this.blocks.map((item, i) => (i === index ? { ...item, attrs: { ...item.attrs, snap, ref } } : item))
    this.bump()
    this.layout()
  }

  private partPages() {
    const partOf = new Map<string, HandoutPartKey>()
    for (const block of this.blocks) if (block.attrs.part) partOf.set(block.id, block.attrs.part as HandoutPartKey)
    const height: Partial<Record<HandoutPartKey, number>> = {}
    for (const frag of this.frags) {
      const part = partOf.get(frag.id)
      if (part) height[part] = (height[part] ?? 0) + (frag.toY - frag.fromY)
    }
    const out: Partial<Record<HandoutPartKey, number>> = {}
    for (const [part, h] of Object.entries(height) as [HandoutPartKey, number][]) out[part] = Math.max(0.5, Math.round((h / HANDOUT_BODY_HEIGHT_PX) * 2) / 2)
    return out
  }

  /**
   * 内容清单开一项、关一项（记一格撤销，和页面设置同一格）。
   * 默认关、还没生成过的项第一次打开时连同生成出来的块一起放进去：inserts 是「放在哪块后面、放哪些块」。
   */
  setPart(part: HandoutPartKey, on: boolean, inserts: { afterId: string | null; blocks: HandoutBlock[] }[] = []) {
    const contents = this.page.contents
    if (!contents) return
    const off = on ? contents.off.filter(key => key !== part) : [...new Set([...contents.off, part])]
    const pending = (contents.pending ?? []).filter(key => !(on && key === part))
    this.record('look', null)
    if (inserts.length) {
      let blocks = this.blocks
      for (const { afterId, blocks: add } of inserts) {
        const made = add.map(block => blockFromRecipe({ ...block, id: block.id || newHandoutBlockId() }))
        const index = afterId ? blocks.findIndex(block => block.id === afterId) : blocks.length - 1
        const at = index >= 0 ? index + 1 : blocks.length
        blocks = [...blocks.slice(0, at), ...made, ...blocks.slice(at)]
      }
      this.blocks = blocks
    }
    const next = { ...contents, off }
    if (pending.length) next.pending = pending
    else delete next.pending
    this.page = { ...this.page, contents: next }
    this.bump()
    this.layout()
  }

  /** 讲义里的站内资源块（查原题有没有新版用）。 */
  resBlocks(): HandoutResBlock[] {
    return this.blocks.filter(block => block.type === 'res').map(block => engineBlockToRecipe(block) as HandoutResBlock)
  }

  // ---------- 状态 ----------

  private emit() {
    const pageOf = new Map<string, number>()
    for (const frag of this.frags) if (!pageOf.has(frag.id)) pageOf.set(frag.id, frag.page + 1)
    const primary = this.primaryId ? this.blocks[this.indexOf(this.primaryId)] : undefined
    this.opts.onState({
      // 被内容清单收起（或这一版不印的答案行）的块不列；只印老师版的照列，学生版里标成不印。
      outline: this.blocks.filter(block => this.listed(block)).map(block => ({
        id: block.id,
        kind: blockKind(block),
        label: blockLabel(block).slice(0, 40),
        page: pageOf.get(block.id) ?? 1,
        pageBreak: !!block.attrs.pageBreak,
        teacher: !!block.attrs.teacher,
        hidden: !this.shown(block),
      })),
      pageCount: this.pageCount,
      partPages: this.partPages(),
      theme: this.theme,
      page: this.page,
      selectedId: primary ? primary.id : null,
      selectedIds: this.selectedIds,
      selected: primary ? { id: primary.id, kind: blockKind(primary), type: primary.type, attrs: primary.attrs } : null,
      selectedFloat: this.selectedFloat,
      frags: this.frags.filter(frag => frag.id !== ANSWER_BLOCK_ID).map(frag => ({ id: frag.id, page: frag.page, y: frag.y, h: frag.toY - frag.fromY, col: frag.col ?? null })),
      floats: this.floats.map((item) => {
        const el = this.floatViews.get(item.id)?.el
        const sheet = el?.closest('.hd-sheet') as HTMLElement | null
        const page = sheet ? Number(sheet.dataset.page) - 1 : Math.min(item.page, this.pageCount - 1)
        return { id: item.id, page, x: el?.offsetLeft ?? 0, y: el?.offsetTop ?? 0, w: el?.offsetWidth ?? 0, h: el?.offsetHeight ?? 0, style: item.style }
      }),
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      revision: this.revision,
    })
  }

  /** 测量和自查用：每页的块。 */
  debugPages() {
    return this.sheets.map((_sheet, index) => ({
      page: index + 1,
      blocks: this.frags.filter(frag => frag.page === index).map(frag => frag.id),
    }))
  }
}
