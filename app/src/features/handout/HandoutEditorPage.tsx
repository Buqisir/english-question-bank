// 讲义台（BUB-531 一期前半，实现单 BUB-535）。规划线程「规划最强的教辅编辑功能板块」的实现说明 impl-brief-v0。
//
// 外壳用草稿卷第二轮的共享组件：左边 SidePanel 放结构，纸上方 ObjectToolbar 操作带，右下角 ViewDock 缩放；
// 手机底部 BottomTabs 三栏（结构、纸面、设置），选中块后「改文字」进全屏专注编辑。
// 纸面本身由 HandoutEngine 直接画（见 handoutEngine.ts），React 不管纸里的 DOM；纸上面的拖柄、文本框手柄
// 在 HandoutOverlay 里。选字小条、斜杠菜单、拖柄、缩放手柄是第 2 步的四个候选共享组件（Owner 点头前不进 main）。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { EditorState, TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { keymap } from 'prosemirror-keymap'
import { baseKeymap, toggleMark } from 'prosemirror-commands'
import type { Node as PMNode } from 'prosemirror-model'
import 'prosemirror-view/style/prosemirror.css'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar.tsx'
import { ArrowDown, ArrowUp, Bold, BookOpen, ChevronDown, Document, List, Plus, RotateCcw, Settings, Trash, Underline } from '../../icons'
import { BottomTabs } from '../../shared-ui/BottomTabs.tsx'
import { Button } from '../../shared-ui/Button.tsx'
import { ChipToggle } from '../../shared-ui/Chip.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { SelectField, TextField } from '../../shared-ui/Field.tsx'
import { Toast } from '../../shared-ui/Toast.tsx'
import { Menu, type MenuEntry } from '../../shared-ui/Menu.tsx'
import { ObjectToolbar } from '../../shared-ui/ObjectToolbar.tsx'
import { SelectionBar } from '../../shared-ui/SelectionBar.tsx'
import { SidePanel } from '../../shared-ui/SidePanel.tsx'
import { SlashMenu } from '../../shared-ui/SlashMenu.tsx'
import { ViewDock } from '../../shared-ui/ViewDock.tsx'
import '../../shared-ui/selection.css'
import { HANDOUT_CSS, HANDOUT_PAGE, MM_TO_PX, handoutThemeVars } from '../../../../shared/handout/handoutStyles.mjs'
import {
  HANDOUT_COLORABLE, HANDOUT_COLOR_LEVELS, HANDOUT_HALFABLE, HANDOUT_LIMITS, HANDOUT_SPACE_LEVELS, HANDOUT_STYLE_LEVELS, HANDOUT_WIDTH_LEVELS,
  HANDOUT_WRITING_LINES, defaultHandoutRecipe, newHandoutBlockId, validateHandoutRecipe, type HandoutLevel, type HandoutMark, type HandoutRecipe, type HandoutResBlock,
} from '../../../../shared/handout/handoutRecipe.mjs'
import {
  HandoutConflictError, createHandoutDocument, fetchHandoutDocument, fetchHandoutTemplate, listHandoutTemplates, saveHandoutDocument, saveHandoutTemplate,
} from '../../services/handout.ts'
import { INSERT_ITEMS, KIND_NAMES, KIND_SHORT, TEXT_KINDS, filterInsertItems, type HandoutKind, type InsertKey } from './handoutCatalog.ts'
import {
  HandoutEngine, type HandoutEngineState, type HandoutSlash, type HandoutSlashKey, type HandoutTextSel,
} from './handoutEngine.ts'
import { HandoutOverlay } from './HandoutOverlay.tsx'
import { HandoutResourcePanel } from './HandoutResourcePanel.tsx'
import { usePublishedPapers } from './handoutPapers.ts'
import { freshSnap, lectureRecipe, paperShortName } from './handoutResources.ts'
import { handoutSchema } from './handoutSchema.ts'
import './handoutEditor.css'

const SAVE_DELAY_MS = 800
const PAGE_W = HANDOUT_PAGE.widthMm * MM_TO_PX
const PAGE_H = HANDOUT_PAGE.heightMm * MM_TO_PX
const PAGE_GAP = 24
const ZOOM_PRESETS = [
  { value: 'fit', label: '适合页宽' },
  { value: 'page', label: '整页' },
  { value: '1', label: '100%' },
]
const ZOOM_MIN = 0.3
const ZOOM_MAX = 2
type Zoom = 'fit' | 'page' | number

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict'

const MARK_BUTTONS: { mark: Exclude<HandoutMark, 'note'>; label: string; icon?: 'b' | 'u' }[] = [
  { mark: 'b', label: '加粗（⌘B）', icon: 'b' },
  { mark: 'u', label: '下划线（⌘U）', icon: 'u' },
  { mark: 'dot', label: '着重号' },
  { mark: 'hl', label: '高亮' },
  { mark: 'blank', label: '挖空' },
]

const FIELD_NAMES: Record<string, string> = { title: '标题', body: '内容', label: '例号', source: '出处', stem: '题面', analysis: '解析' }
function fieldName(key: string) {
  const cell = /^c(\d+)-(\d+)$/.exec(key)
  if (cell) return `第 ${Number(cell[1]) + 1} 行第 ${Number(cell[2]) + 1} 列`
  return FIELD_NAMES[key] ?? key
}

function useNarrow() {
  const query = '(max-width: 760px)'
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setNarrow(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return narrow
}

const EMPTY_STATE: HandoutEngineState = {
  outline: [], pageCount: 1, selectedId: null, selectedIds: [], selected: null, selectedFloat: null, frags: [], floats: [], canUndo: false, canRedo: false, revision: 0,
}

/** 档位下拉：「样式：浅底 ⌄」，点开勾着当前那一档。 */
/** 颜色档位前面的小色点（深色，和构件标题字同色）。 */
const COLOR_DOTS: Record<string, string> = { mint: '#2C6E56', amber: '#8A5A12', coral: '#AD432C', slate: '#29424D', gray: '#3F4743' }

function LevelMenu({ name, value, levels, onPick, dots }: { name: string; value: string | undefined; levels: readonly HandoutLevel[]; onPick: (key: string) => void; dots?: Record<string, string> }) {
  const current = levels.find(level => level.key === value) ?? levels[0]
  return (
    <Menu
      label={`${name}：${current.label}`}
      triggerText={`${name}：${current.label}`}
      triggerIcon={<ChevronDown size={14} aria-hidden="true" />}
      triggerClassName="handout-level"
      align="start"
      focusChecked
      items={levels.map(level => ({
        key: level.key,
        label: level.label,
        checked: level.key === current.key,
        icon: dots?.[level.key] ? <span className="handout-color-dot" style={{ background: dots[level.key] }} aria-hidden="true" /> : undefined,
        onSelect: () => onPick(level.key),
      }))}
    />
  )
}

export function HandoutEditorPage({ documentId, shellNav, onBack, onDocumentCreated, onOpenDocument }: {
  documentId: string | null
  shellNav: AppTopbarNav
  onBack: () => void
  onDocumentCreated: (id: string) => void
  /** 打开另一份讲义（从模板新建后跳过去）。 */
  onOpenDocument: (id: string) => void
}) {
  const narrow = useNarrow()
  const pagesRef = useRef<HTMLDivElement | null>(null)
  const measureRef = useRef<HTMLDivElement | null>(null)
  const columnRef = useRef<HTMLDivElement | null>(null)
  const engineRef = useRef<HandoutEngine | null>(null)
  const [engine, setEngine] = useState<HandoutEngine | null>(null)
  const [engineState, setEngineState] = useState<HandoutEngineState>(EMPTY_STATE)
  const [title, setTitle] = useState('')
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading')
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const docRef = useRef<{ id: string; revision: number } | null>(null)
  const savedRevision = useRef(0)
  const lastRecipe = useRef<HandoutRecipe | null>(null)
  const engineRevision = useRef(0)
  const saving = useRef<Promise<void> | null>(null)
  const [zoom, setZoom] = useState<Zoom>('fit')
  const [columnWidth, setColumnWidth] = useState(0)
  const [viewPage, setViewPage] = useState(1)
  const [outlineOpen, setOutlineOpen] = useState(true)
  const [tab, setTab] = useState<'outline' | 'paper' | 'res' | 'settings'>('paper')
  const [focusEdit, setFocusEdit] = useState<string | null>(null)
  const [theme, setTheme] = useState<HandoutRecipe['theme']>('mist')
  const [textSel, setTextSel] = useState<HandoutTextSel | null>(null)
  const [noteOpen, setNoteOpen] = useState<HandoutTextSel | null>(null)
  const [noteDraft, setNoteDraft] = useState('')
  const [templates, setTemplates] = useState<{ id: string; title: string }[]>([])
  const [tplDialog, setTplDialog] = useState(false)
  const [tplName, setTplName] = useState('')
  const [tplBusy, setTplBusy] = useState(false)
  const [toast, setToast] = useState<{ message: string; token: number; kind: 'success' | 'error' } | null>(null)
  const toastSeq = useRef(0)
  const [resOpen, setResOpen] = useState(false)
  const [fresh, setFresh] = useState<Map<string, HandoutResBlock>>(new Map())
  const [draftOpen, setDraftOpen] = useState(false)
  const [draftPaper, setDraftPaper] = useState('')
  const [draftBusy, setDraftBusy] = useState<string | null>(null)
  const [slash, setSlash] = useState<HandoutSlash | null>(null)
  const [slashActive, setSlashActive] = useState(0)
  const slashItems = useMemo(() => (slash ? filterInsertItems(slash.query) : []), [slash])
  const slashRef = useRef({ slash, slashItems, slashActive })
  useEffect(() => { slashRef.current = { slash, slashItems, slashActive } })

  // ---------- 引擎 ----------
  useLayoutEffect(() => {
    const pages = pagesRef.current
    const measure = measureRef.current
    if (!pages || !measure) return
    const engine = new HandoutEngine({
      pages, measure, editable: !narrow,
      onState: setEngineState,
      onBlockTap: () => {},
      onTextSel: setTextSel,
      onSlash: (next) => {
        setSlash(next)
        setSlashActive(0)
      },
      onSlashKey: (key: HandoutSlashKey) => {
        const { slash: open, slashItems: items, slashActive: active } = slashRef.current
        if (!open) return false
        if (key === 'escape') { setSlash(null); return true }
        if (!items.length) return false
        if (key === 'up') { setSlashActive((active + items.length - 1) % items.length); return true }
        if (key === 'down') { setSlashActive((active + 1) % items.length); return true }
        engineRef.current?.applySlash(open.id, items[Math.min(active, items.length - 1)].key)
        return true
      },
    })
    engineRef.current = engine
    setEngine(engine)
    return () => {
      engine.destroy()
      engineRef.current = null
    }
  }, [narrow])

  // ---------- 打开 / 新建 ----------
  const loadedFor = useRef<{ key: string | null; engine: HandoutEngine } | null>(null)
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    let cancelled = false
    const key = documentId ?? null
    const loaded = loadedFor.current
    if (loaded && loaded.engine === engine && (loaded.key === key || (key && docRef.current?.id === key))) return
    const open = async () => {
      try {
        if (loaded && docRef.current && lastRecipe.current && (loaded.key === key || docRef.current.id === key)) {
          // 换了宽窄（新引擎）：把内存里的配方交给新引擎，不重新取；改动计数接着走，自动保存不会漏。
          loadedFor.current = { key, engine }
          await engine.load(lastRecipe.current, engineRevision.current)
          return
        }
        setLoadState('loading')
        let recipe: HandoutRecipe
        if (documentId) {
          const document = await fetchHandoutDocument(documentId)
          const checked = validateHandoutRecipe(document.recipe)
          recipe = checked.recipe ?? defaultHandoutRecipe(document.title)
          docRef.current = { id: document.id, revision: document.revision }
        } else {
          recipe = defaultHandoutRecipe('未命名讲义')
          const created = await createHandoutDocument(recipe)
          docRef.current = { id: created.id, revision: created.revision }
        }
        if (cancelled) return
        loadedFor.current = { key: docRef.current.id, engine }
        lastRecipe.current = recipe
        setTitle(recipe.title)
        setTheme(recipe.theme)
        await engine.load(recipe, 0)
        if (cancelled) return
        savedRevision.current = 0
        setLoadState('ready')
        if (!documentId) onDocumentCreated(docRef.current.id)
      } catch (error) {
        if (cancelled) return
        const status = (error as { status?: number }).status
        setLoadState(status === 404 ? 'missing' : 'failed')
      }
    }
    void open()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, narrow])

  useEffect(() => { engineRevision.current = engineState.revision }, [engineState.revision])

  // ---------- 自动保存 ----------
  const save = useCallback(async () => {
    const engine = engineRef.current
    const doc = docRef.current
    if (!engine || !doc) return
    if (saving.current) await saving.current
    const revisionAtSave = engineRevision.current
    if (revisionAtSave === savedRevision.current) return
    const recipe = engine.recipe()
    lastRecipe.current = recipe
    setSaveState('saving')
    const run = (async () => {
      try {
        const saved = await saveHandoutDocument(doc.id, recipe, doc.revision)
        docRef.current = { id: saved.id, revision: saved.revision }
        savedRevision.current = revisionAtSave
        setSaveState(engineRevision.current === revisionAtSave ? 'saved' : 'dirty')
      } catch (error) {
        if (error instanceof HandoutConflictError) setSaveState('conflict')
        else setSaveState('error')
      }
    })()
    saving.current = run
    await run
    saving.current = null
  }, [])

  useEffect(() => {
    if (loadState !== 'ready' || engineState.revision === savedRevision.current) return
    setSaveState('dirty')
    lastRecipe.current = engineRef.current?.recipe() ?? lastRecipe.current
    const timer = window.setTimeout(() => { void save() }, SAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [engineState.revision, loadState, save])

  useEffect(() => {
    const flush = () => { if (engineRevision.current !== savedRevision.current) void save() }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [save])

  // ---------- 缩放 ----------
  useLayoutEffect(() => {
    const column = columnRef.current
    if (!column) return
    const update = () => setColumnWidth(column.clientWidth)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(column)
    return () => observer.disconnect()
  }, [])
  const scale = useMemo(() => {
    const room = Math.max(200, columnWidth - (narrow ? 16 : 48))
    if (zoom === 'fit') return Math.min(narrow ? 1 : 1.25, room / PAGE_W)
    if (zoom === 'page') return Math.max(ZOOM_MIN, Math.min(1, (window.innerHeight - 180) / PAGE_H))
    return zoom
  }, [zoom, columnWidth, narrow])
  const stepZoom = (dir: -1 | 1) => setZoom(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round((scale + dir * 0.1) * 10) / 10)))
  const pageCount = engineState.pageCount
  const stackHeight = pageCount * PAGE_H + (pageCount - 1) * PAGE_GAP

  useEffect(() => {
    const onScroll = () => {
      const pages = pagesRef.current
      if (!pages) return
      const sheets = Array.from(pages.querySelectorAll('.hd-sheet'))
      const middle = window.innerHeight / 2
      let current = 1
      sheets.forEach((sheet, index) => { if (sheet.getBoundingClientRect().top < middle) current = index + 1 })
      setViewPage(current)
      // 选字小条跟着选区挪；斜杠菜单收起。
      engineRef.current?.refreshSelection()
      setSlash(null)
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [pageCount])

  // ---------- 选中的块：键盘 ----------
  const selectedIds = engineState.selectedIds
  useEffect(() => {
    if (narrow || !engine) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (target.closest?.('.ProseMirror, input, textarea, [role="menu"], [role="dialog"], [role="listbox"]')) return
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) engine.redo()
        else engine.undo()
        return
      }
      if (!selectedIds.length) return
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); engine.removeBlocks(selectedIds) }
      else if (event.altKey && event.key === 'ArrowUp') { event.preventDefault(); engine.moveBlocks(selectedIds, -1) }
      else if (event.altKey && event.key === 'ArrowDown') { event.preventDefault(); engine.moveBlocks(selectedIds, 1) }
      else if (mod && event.key.toLowerCase() === 'd') { event.preventDefault(); engine.duplicateBlocks(selectedIds) }
      else if (event.key === 'Escape') engine.select(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [engine, narrow, selectedIds])

  // ---------- 模板 ----------
  useEffect(() => {
    if (loadState !== 'ready') return
    listHandoutTemplates().then(list => setTemplates(list)).catch(() => {})
  }, [loadState])
  const saveTemplate = async () => {
    const engine = engineRef.current
    const name = tplName.trim()
    if (!engine || !name) return
    setTplBusy(true)
    try {
      await saveHandoutTemplate(name.slice(0, HANDOUT_LIMITS.title), engine.recipe())
      setTemplates(await listHandoutTemplates().catch(() => templates))
      setTplDialog(false)
      setToast({ message: `已存为模板「${name}」`, token: ++toastSeq.current, kind: 'success' })
    } catch {
      setToast({ message: '模板没存上，请稍后再试', token: ++toastSeq.current, kind: 'error' })
    } finally {
      setTplBusy(false)
    }
  }
  const newFromTemplate = async (id: string) => {
    try {
      const recipe = await fetchHandoutTemplate(id)
      const checked = validateHandoutRecipe(recipe)
      if (!checked.recipe) throw new Error('bad template')
      // 新讲义：块和文本框都换新 id，标题用模板名。
      const fresh = {
        ...checked.recipe,
        blocks: checked.recipe.blocks.map(block => ({ ...block, id: newHandoutBlockId() })),
        floats: checked.recipe.floats.map(item => ({ ...item, id: newHandoutBlockId() })),
      }
      const created = await createHandoutDocument(fresh)
      onOpenDocument(created.id)
    } catch {
      setToast({ message: '没能从模板新建，请稍后再试', token: ++toastSeq.current, kind: 'error' })
    }
  }
  // ---------- 站内资源 ----------
  // 打开讲义时把每个资源块的原题重新拼一遍快照，指纹不一样的就是原题改过了，块上出「换成新版」。
  useEffect(() => {
    if (loadState !== 'ready' || !engine) return
    let live = true
    void (async () => {
      const next = new Map<string, HandoutResBlock>()
      for (const block of engine.resBlocks()) {
        const now = await freshSnap(block)
        if (now) next.set(block.id, now)
      }
      if (live) setFresh(next)
    })()
    return () => { live = false }
  }, [loadState, engine])
  // 指纹和刚拼的不一样就算过期：换成新版后指纹对上、撤销回去又对不上，按钮跟着出没。
  const stale = useMemo(() => {
    const ids = new Set<string>()
    if (!engine || engineState.revision < 0) return ids
    for (const block of engine.resBlocks()) {
      const now = fresh.get(block.id)
      if (now && now.ref.hash !== block.ref.hash) ids.add(block.id)
    }
    return ids
  }, [engine, fresh, engineState.revision])
  const refreshRes = (id: string) => {
    const now = fresh.get(id)
    if (!engine || !now) return
    engine.replaceRes(id, now.snap, { ...now.ref, at: new Date().toISOString() })
    setToast({ message: '已换成原题现在的样子，按撤销可以换回来', token: ++toastSeq.current, kind: 'success' })
  }
  const insertRes = (blocks: HandoutResBlock[]) => {
    if (!engine) return
    engine.insertRes(blocks.map(block => ({ ...block, id: newHandoutBlockId() })), engineState.selectedId)
    setToast({ message: '已插入，答案汇到最后的答案页', token: ++toastSeq.current, kind: 'success' })
  }
  const showError = (message: string) => setToast({ message, token: ++toastSeq.current, kind: 'error' })
  const { papers } = usePublishedPapers()
  const makeLecture = async () => {
    const paper = papers.find(item => item.paperId === (draftPaper || papers[0]?.paperId))
    if (!paper) return
    setDraftBusy('正在拼讲评初稿…')
    try {
      const recipe = await lectureRecipe(paper, (done, total) => setDraftBusy(`正在拼讲评初稿（${done}/${total}）…`))
      const created = await createHandoutDocument(recipe)
      setDraftOpen(false)
      onOpenDocument(created.id)
    } catch {
      showError('讲评初稿没做出来，请稍后再试')
    } finally {
      setDraftBusy(null)
    }
  }
  const draftMenu = (
    <Menu
      label="一键成稿"
      triggerText="一键成稿"
      triggerIcon={<ChevronDown size={14} aria-hidden="true" />}
      triggerClassName="handout-level"
      align="start"
      items={[
        { key: 'lecture', label: '讲评', description: '选一份卷：题目、答案解析、本卷生词', restoreFocus: false, onSelect: () => setDraftOpen(true) },
        { key: 'topic', label: '专题复习 · 稍后', description: '按考点从题库拼', disabled: true, onSelect: () => {} },
        { key: 'unit', label: '单元练习 · 稍后', description: '按教材单元拼', disabled: true, onSelect: () => {} },
        { key: 'weekly', label: '周测卷 · 稍后', description: '按一周学过的内容拼', disabled: true, onSelect: () => {} },
      ]}
    />
  )
  const resourcePanel = <HandoutResourcePanel onInsert={insertRes} onError={showError} />

  const templateMenu = (
    <Menu
      label="模板"
      triggerText="模板"
      triggerIcon={<ChevronDown size={14} aria-hidden="true" />}
      triggerClassName="handout-level"
      align="start"
      items={[
        { key: 'save', label: '存为我的模板…', restoreFocus: false, onSelect: () => { setTplName(`${title || '讲义'} 模板`); setTplDialog(true) } },
        ...(templates.length ? [{ key: 'sep', separator: true as const }] : []),
        ...templates.map(item => ({ key: `tpl-${item.id}`, label: `从「${item.title}」新建`, onSelect: () => { void newFromTemplate(item.id) } })),
      ]}
    />
  )

  // ---------- 外壳 ----------
  const selected = engineState.selected
  const multi = selectedIds.length > 1
  const outlineIndex = useMemo(() => new Map(engineState.outline.map((item, index) => [item.id, index])), [engineState.outline])
  const firstIndex = selectedIds.length ? Math.min(...selectedIds.map(id => outlineIndex.get(id) ?? 0)) : -1
  const lastIndex = selectedIds.length ? Math.max(...selectedIds.map(id => outlineIndex.get(id) ?? 0)) : -1
  const statusText = {
    idle: '已保存', dirty: '未保存', saving: '正在保存…', saved: '已保存', error: '没存上，稍后自动再试', conflict: '在别处改过了，请刷新',
  }[saveState]

  const onTitle = (next: string) => {
    setTitle(next)
    engineRef.current?.setTitle(next)
  }

  const undoRedo = (
    <div className="handout-history" role="group" aria-label="撤销重做">
      <Button tone="subtle" size="sm" icon={<RotateCcw size={16} aria-hidden="true" />} label="撤销（⌘Z）" disabled={!engineState.canUndo} onClick={() => engine?.undo()} />
      <Button tone="subtle" size="sm" icon={<RotateCcw size={16} aria-hidden="true" className="handout-redo-icon" />} label="重做（⇧⌘Z）" disabled={!engineState.canRedo} onClick={() => engine?.redo()} />
    </div>
  )

  const insertItems = (afterId: string | null): MenuEntry[] => INSERT_ITEMS.map(item => ({
    key: `insert-${item.key}`, label: item.label, description: item.hint, restoreFocus: false, onSelect: () => engine?.insert(item.key as InsertKey, afterId),
  }))
  const insertMenu = (afterId: string | null, text = '插入') => (
    <Menu label="插入一块" triggerText={text} triggerIcon={<Plus size={14} aria-hidden="true" />} align="start" items={insertItems(afterId)} />
  )

  const selectedSet = new Set(selectedIds)
  const outline = (
    <ol className="handout-outline" aria-label="讲义结构">
      {engineState.outline.map(item => (
        <li key={item.id}>
          <button
            type="button"
            className="handout-outline-row"
            data-kind={item.kind}
            data-text={TEXT_KINDS.includes(item.kind) && item.kind !== 'h1' && item.kind !== 'h2' ? '' : undefined}
            aria-current={selectedSet.has(item.id) || undefined}
            onClick={(event) => {
              if (event.shiftKey && !narrow) { engine?.extendTo(item.id); return }
              engine?.reveal(item.id)
              if (narrow) setTab('paper')
            }}
          >
            <span className="handout-outline-kind">{KIND_SHORT[item.kind]}</span>
            <span className="handout-outline-label">{item.label || '（空）'}</span>
            <span className="handout-outline-page">{item.page}</span>
          </button>
        </li>
      ))}
    </ol>
  )

  const moreItems = (ids: string[]): MenuEntry[] => {
    const one = ids.length === 1 ? engineState.outline[outlineIndex.get(ids[0]) ?? -1] : null
    return [
      ...(narrow ? [
        { key: 'up', label: '上移', disabled: firstIndex <= 0, onSelect: () => engine?.moveBlocks(ids, -1) },
        { key: 'down', label: '下移', disabled: lastIndex >= engineState.outline.length - 1, onSelect: () => engine?.moveBlocks(ids, 1) },
      ] : []),
      { key: 'copy', label: '复制', shortcut: narrow ? undefined : { label: '⌘D', aria: 'Control+D' }, onSelect: () => engine?.duplicateBlocks(ids) },
      ...(one ? [{ key: 'break', label: '从新一页开始', checked: one.pageBreak, onSelect: () => engine?.togglePageBreak(one.id) }] : []),
      ...(narrow && one ? [{ key: 'sep', separator: true as const }, ...insertItems(one.id).map(entry => ({ ...entry, label: `在后面插入${(entry as { label: string }).label}` }))] : []),
    ]
  }

  const kindControls = (() => {
    if (!selected || multi || !engine) return null
    const { id, kind, attrs } = selected
    const set = (key: string) => (value: string) => engine.setAttr([id], key, key === 'lines' ? Number(value) : value)
    if (TEXT_KINDS.includes(kind)) {
      return (
        <>
          <div className="handout-kind-chips" role="group" aria-label="这一块是">
            {(['h1', 'h2', 'text'] as const).map(each => (
              <ChipToggle key={each} pressed={kind === each || (each === 'text' && (kind === 'bullet' || kind === 'number'))} onClick={() => engine.setKind(id, each)}>{KIND_NAMES[each]}</ChipToggle>
            ))}
          </div>
          {kind !== 'h1' && kind !== 'h2' && (
            <>
              <LevelMenu name="列表" value={kind === 'bullet' || kind === 'number' ? kind : 'none'} levels={[{ key: 'none', label: '无' }, { key: 'bullet', label: '圆点' }, { key: 'number', label: '编号' }]} onPick={value => engine.setKind(id, value === 'none' ? 'text' : value as HandoutKind)} />
              {!narrow && <LevelMenu name="间距" value={String(attrs.space ?? 'normal')} levels={HANDOUT_SPACE_LEVELS} onPick={set('space')} />}
            </>
          )}
        </>
      )
    }
    if (kind === 'res') {
      return stale.has(id)
        ? <Button tone="strong" size="sm" onClick={() => refreshRes(id)}>换成新版</Button>
        : <span className="handout-band-summary">原题引用 · 和原题一致</span>
    }
    const styleKey = kind === 'kbox' || kind === 'caution' || kind === 'panel' ? kind : kind as 'example' | 'table' | 'writing'
    return (
      <>
        <LevelMenu name="样式" value={String(attrs.style)} levels={HANDOUT_STYLE_LEVELS[styleKey]} onPick={set('style')} />
        {HANDOUT_COLORABLE.includes(kind) && <LevelMenu name="颜色" value={String(attrs.color ?? 'mint')} levels={HANDOUT_COLOR_LEVELS} dots={COLOR_DOTS} onPick={set('color')} />}
        {HANDOUT_HALFABLE.includes(kind) && <LevelMenu name="宽度" value={String(attrs.width ?? 'full')} levels={HANDOUT_WIDTH_LEVELS} onPick={set('width')} />}
        {kind === 'writing' && <LevelMenu name="行数" value={String(attrs.lines ?? 5)} levels={HANDOUT_WRITING_LINES.map(n => ({ key: String(n), label: `${n} 行` }))} onPick={set('lines')} />}
        <LevelMenu name="间距" value={String(attrs.space ?? 'normal')} levels={HANDOUT_SPACE_LEVELS} onPick={set('space')} />
        {kind === 'table' && (
          <Menu
            label="行和列"
            triggerText="行列"
            triggerIcon={<ChevronDown size={14} aria-hidden="true" />}
            triggerClassName="handout-level"
            align="start"
            items={[
              { key: 'addRow', label: '加一行', onSelect: () => engine.tableResize(id, 'addRow') },
              { key: 'addCol', label: '加一列', onSelect: () => engine.tableResize(id, 'addCol') },
              { key: 'sep', separator: true },
              { key: 'removeRow', label: '删最后一行', disabled: Number(attrs.nrows) <= 1, onSelect: () => engine.tableResize(id, 'removeRow') },
              { key: 'removeCol', label: '删最后一列', disabled: Number(attrs.ncols) <= 1, onSelect: () => engine.tableResize(id, 'removeCol') },
            ]}
          />
        )}
      </>
    )
  })()

  const floatSel = engineState.selectedFloat ? engineState.floats.find(item => item.id === engineState.selectedFloat) ?? null : null
  const canEditText = selected && !multi && selected.kind !== 'writing' && selected.kind !== 'res'

  const blockActions = engine && (selectedIds.length || floatSel) ? (
    floatSel ? (
      <>
        {narrow && <Button tone="strong" size="sm" onClick={() => setFocusEdit(floatSel.id)}>改文字</Button>}
        <LevelMenu name="样式" value={floatSel.style} levels={[{ key: 'note', label: '便签' }, { key: 'plain', label: '无框' }]} onPick={value => engine.setFloatStyle(floatSel.id, value as 'note' | 'plain')} />
        <span className="handout-band-spacer" />
        <Button tone="subtle" size="sm" icon={<Trash size={16} aria-hidden="true" />} label="删除文本框" onClick={() => engine.removeFloat(floatSel.id)} />
      </>
    ) : (
      <>
        {narrow && canEditText && <Button tone="strong" size="sm" onClick={() => setFocusEdit(selected!.id)}>改文字</Button>}
        {kindControls}
        <span className="handout-band-spacer" />
        {!narrow && (
          <>
            <Button tone="subtle" size="sm" icon={<ArrowUp size={16} aria-hidden="true" />} label="上移（⌥↑）" disabled={firstIndex <= 0} onClick={() => engine.moveBlocks(selectedIds, -1)} />
            <Button tone="subtle" size="sm" icon={<ArrowDown size={16} aria-hidden="true" />} label="下移（⌥↓）" disabled={lastIndex >= engineState.outline.length - 1} onClick={() => engine.moveBlocks(selectedIds, 1)} />
          </>
        )}
        <Menu label="更多" items={moreItems(selectedIds)} />
        <Button tone="subtle" size="sm" icon={<Trash size={16} aria-hidden="true" />} label={multi ? `删除这 ${selectedIds.length} 块` : '删除这一块'} onClick={() => engine.removeBlocks(selectedIds)} />
      </>
    )
  ) : null

  const bandName = floatSel ? '文本框' : multi ? `已选 ${selectedIds.length} 块` : selected ? KIND_NAMES[selected.kind] : ''
  const band = (
    <ObjectToolbar label={bandName ? `${bandName}的工具` : '讲义概况'} placement="band" className="handout-band">
      {bandName ? (
        <>
          <span className="handout-band-name">{bandName}</span>
          {blockActions}
        </>
      ) : (
        <>
          <span className="handout-band-summary">{`${engineState.outline.length} 块 · ${pageCount} 页`}</span>
          {engine && insertMenu(null)}
          {draftMenu}
          {templateMenu}
        </>
      )}
    </ObjectToolbar>
  )

  const settings = (
    <div className="handout-settings">
      <p className="handout-settings-label">主题</p>
      <div className="handout-kind-chips" role="group" aria-label="主题">
        <ChipToggle pressed={theme === 'mist'} onClick={() => setTheme('mist')}>雾薄荷</ChipToggle>
        <ChipToggle pressed={false} disabled>黑白复印 · 稍后</ChipToggle>
        <ChipToggle pressed={false} disabled>大字版 · 稍后</ChipToggle>
      </div>
      <p className="handout-settings-label">一键成稿</p>
      {draftMenu}
      <p className="handout-settings-label">模板</p>
      {templateMenu}
    </div>
  )

  // ---------- 选字小条、斜杠菜单 ----------
  const barRect = noteOpen ?? textSel
  const openNote = () => {
    if (!textSel) return
    setNoteDraft(textSel.note)
    setNoteOpen(textSel)
  }
  const applyNote = (text: string) => {
    engine?.setNote(text)
    setNoteOpen(null)
  }
  const selectionBar = !narrow && barRect && engine ? (
    <SelectionBar rect={barRect} label="选中的字" avoidTop={(document.querySelector('.handout-band-row')?.getBoundingClientRect().bottom ?? 64) + 4}>
      {noteOpen ? (
        <>
          <input
            autoFocus
            aria-label="注的字"
            placeholder="注的字，如 v. 修建"
            maxLength={HANDOUT_LIMITS.note}
            value={noteDraft}
            onChange={event => setNoteDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); applyNote(noteDraft) }
              if (event.key === 'Escape') { event.preventDefault(); setNoteOpen(null) }
            }}
          />
          <Button tone="strong" size="sm" onClick={() => applyNote(noteDraft)}>好</Button>
          {noteOpen.note && <Button tone="subtle" size="sm" onClick={() => applyNote('')}>去掉注</Button>}
        </>
      ) : (
        <>
          {MARK_BUTTONS.map(({ mark, label, icon }) => {
            const on = barRect.marks.includes(mark)
            return icon ? (
              <Button key={mark} tone="subtle" size="sm" aria-pressed={on} icon={icon === 'b' ? <Bold size={16} aria-hidden="true" /> : <Underline size={16} aria-hidden="true" />} label={label} onClick={() => engine.toggleMark(mark)} />
            ) : (
              <Button key={mark} tone="subtle" size="sm" aria-pressed={on} onClick={() => engine.toggleMark(mark)}>{label}</Button>
            )
          })}
          <span className="eqb-selection-bar-sep" aria-hidden="true" />
          <Button tone="subtle" size="sm" aria-pressed={barRect.marks.includes('note')} onClick={openNote}>加注</Button>
        </>
      )}
    </SelectionBar>
  ) : null

  const slashMenu = !narrow && slash && engine ? (
    <SlashMenu
      anchor={slash}
      items={slashItems}
      active={Math.min(slashActive, Math.max(0, slashItems.length - 1))}
      label="插入"
      emptyText="没有这种块，按回车照常分段"
      onActive={setSlashActive}
      onPick={key => engine.applySlash(slash.id, key as InsertKey)}
    />
  ) : null

  const docStyle = useMemo(() => handoutThemeVars(theme), [theme])
  const paperStyleTag = useMemo(() => <style>{`${HANDOUT_CSS}\n.handout-page .hd-doc { ${docStyle} }`}</style>, [docStyle])

  return (
    <div className="handout-page" data-narrow={narrow || undefined}>
      {paperStyleTag}
      <AppTopbar
        {...shellNav}
        pageTitle={title || '讲义'}
        pageTitleEditable
        pageTitleMaxLength={HANDOUT_LIMITS.title}
        onPageTitleChange={onTitle}
        pageStatus={statusText ? <span className="handout-save-state" data-state={saveState}>{statusText}</span> : undefined}
        onBack={onBack}
        backLabel="返回个人空间"
        actionsSlot={undoRedo}
      />
      {loadState === 'missing' || loadState === 'failed' ? (
        <main className="handout-missing">
          <p>{loadState === 'missing' ? '没找到这份讲义，可能已被删除。' : '讲义没打开，请检查网络后刷新。'}</p>
          <Button tone="strong" onClick={onBack}>返回</Button>
        </main>
      ) : null}
      <main className="handout-desk" aria-busy={loadState === 'loading' || undefined} hidden={loadState === 'missing' || loadState === 'failed'}>
        {!narrow && (
          <SidePanel
            side="left"
            open={outlineOpen}
            title="结构"
            actions={<span className="handout-outline-count">{`${engineState.outline.length} 块 · ${pageCount} 页`}</span>}
            onClose={() => setOutlineOpen(false)}
            closeLabel="收起结构"
            stickyTop={12}
            className="handout-outline-panel"
          >
            {outline}
            <div className="handout-outline-foot">{engine && insertMenu(engineState.selectedId, '构件')}</div>
          </SidePanel>
        )}
        <div className="handout-column" ref={columnRef}>
          {!narrow && (
            <div className="handout-band-row">
              {!outlineOpen && <Button tone="subtle" size="sm" icon={<List size={16} aria-hidden="true" />} label="打开结构" onClick={() => setOutlineOpen(true)} />}
              {band}
              {!resOpen && <Button tone="subtle" size="sm" icon={<BookOpen size={16} aria-hidden="true" />} onClick={() => setResOpen(true)}>站内资源</Button>}
            </div>
          )}
          <div className="handout-stage" style={{ height: stackHeight * scale + 48 }}>
            {/* 撑出缩放后的宽度（放大到比纸栏宽时能横着滚）；纸本身绝对定位，不占版面。 */}
            <div style={{ width: PAGE_W * scale, height: 1 }} aria-hidden="true" />
            <div
              className="handout-scaler hd-doc"
              style={{ transform: `scale(${scale})`, width: PAGE_W, left: Math.max(0, (columnWidth - PAGE_W * scale) / 2) }}
            >
              <div className="handout-pages" ref={pagesRef} />
              {!narrow && engine && loadState === 'ready' && (
                <HandoutOverlay engine={engine} state={engineState} scale={scale} gap={PAGE_GAP} pagesRef={pagesRef} stale={stale} onRefresh={refreshRes} />
              )}
            </div>
          </div>
          {!narrow && (
            <div className="handout-dock">
              <ViewDock
                presets={ZOOM_PRESETS}
                preset={zoom === 'fit' || zoom === 'page' ? zoom : zoom === 1 ? '1' : null}
                onPreset={value => setZoom(value === '1' ? 1 : value as Zoom)}
                onStep={stepZoom}
                canZoomOut={scale > ZOOM_MIN + 0.001}
                canZoomIn={scale < ZOOM_MAX - 0.001}
                scale={scale}
                page={Math.min(viewPage, pageCount)}
                pageCount={pageCount}
              />
            </div>
          )}
        </div>
        {!narrow && (
          <SidePanel
            side="right"
            open={resOpen}
            title="站内资源"
            onClose={() => setResOpen(false)}
            closeLabel="收起站内资源"
            stickyTop={12}
            className="handout-res-panel"
          >
            {resourcePanel}
          </SidePanel>
        )}
        {/* 量高度的容器：不缩放、版心宽、看不见。 */}
        <div className="handout-measure hd-doc" aria-hidden="true">
          <div ref={measureRef} />
        </div>
      </main>
      {selectionBar}
      {slashMenu}
      {narrow && loadState === 'ready' && (
        <>
          {tab === 'outline' && (
            <div className="handout-mobile-panel" role="region" aria-label="结构">
              <p className="handout-mobile-panel-title">{`结构 · ${engineState.outline.length} 块 · ${pageCount} 页`}</p>
              {outline}
              <div className="handout-outline-foot">{engine && insertMenu(engineState.selectedId)}</div>
            </div>
          )}
          {tab === 'settings' && (
            <div className="handout-mobile-panel" role="region" aria-label="设置">{settings}</div>
          )}
          {tab === 'res' && (
            <div className="handout-mobile-panel" role="region" aria-label="站内资源">{resourcePanel}</div>
          )}
          {tab === 'paper' && bandName && (
            <div className="handout-mobile-actions" role="toolbar" aria-label={`${bandName}的工具`}>
              {blockActions}
            </div>
          )}
          <BottomTabs
            label="讲义台"
            className="handout-tabs"
            value={tab}
            onChange={value => setTab(value as typeof tab)}
            items={[
              { value: 'outline', label: '结构', icon: List },
              { value: 'paper', label: '纸面', icon: Document },
              { value: 'res', label: '资源', icon: BookOpen },
              { value: 'settings', label: '设置', icon: Settings },
            ]}
          />
        </>
      )}
      <Dialog
        open={tplDialog}
        onClose={() => setTplDialog(false)}
        title="存为我的模板"
        description="排版、构件和文字都存下来，以后从模板新建一份接着改。"
        size="sm"
        cancel={{ label: '取消' }}
        confirm={{ label: '存', type: 'submit', busy: tplBusy, disabled: !tplName.trim() }}
        onSubmit={(event) => { event.preventDefault(); void saveTemplate() }}
      >
        <TextField label="模板名" value={tplName} maxLength={HANDOUT_LIMITS.title} onChange={event => setTplName(event.target.value)} />
      </Dialog>
      <Dialog
        open={draftOpen}
        onClose={() => { if (!draftBusy) setDraftOpen(false) }}
        title="一键成稿 · 讲评"
        description="选一份卷，拼出题目、答案解析和本卷生词的初稿，存成一份新讲义，接着在纸上改。"
        size="sm"
        cancel={{ label: '取消' }}
        confirm={{ label: draftBusy ?? '做初稿', type: 'submit', busy: !!draftBusy, disabled: !papers.length }}
        onSubmit={(event) => { event.preventDefault(); void makeLecture() }}
      >
        <SelectField label="卷子" value={draftPaper || papers[0]?.paperId || ''} onChange={event => setDraftPaper(event.target.value)}
          options={papers.map(paper => ({ value: paper.paperId, label: `${paperShortName(paper.paperId, paper.title)}（${paper.groups.length} 组题）` }))} />
      </Dialog>
      {toast && <Toast message={toast.message} token={toast.token} kind={toast.kind} duration={4000} onClose={() => setToast(null)} />}
      {focusEdit && engine && (engine.blockOf(focusEdit)?.doc ? (
        <FocusEditor
          key={focusEdit}
          engine={engine}
          blockId={focusEdit}
          onSwitch={setFocusEdit}
          onClose={() => setFocusEdit(null)}
        />
      ) : (
        <FocusFields key={focusEdit} engine={engine} ownerId={focusEdit} onClose={() => setFocusEdit(null)} />
      ))}
    </div>
  )
}

/**
 * 手机上的专注编辑：全屏一个编辑区，只改这一块。字号按真实大小放大到好打的程度，
 * 每次改动直接写回纸面（一次专注编辑里连续打字照常合并撤销）；回车把这一块分开，接着改下一块。
 */
function FocusEditor({ engine, blockId, onSwitch, onClose }: {
  engine: HandoutEngine
  blockId: string
  onSwitch: (id: string) => void
  onClose: () => void
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const box = useViewportBox()
  useLayoutEffect(() => {
    const host = hostRef.current
    const block = engine.blockOf(blockId)
    if (!host || !block?.doc) return
    let view: EditorView | null = null
    const enter = (state: EditorState) => {
      const newId = engine.splitBlock(blockId, state.doc, state.selection.from, state.selection.to)
      if (newId) onSwitch(newId)
      return true
    }
    view = new EditorView(host, {
      state: EditorState.create({
        doc: block.doc,
        plugins: [keymap({ Enter: enter, 'Mod-b': toggleMark(handoutSchema.marks.b), 'Mod-u': toggleMark(handoutSchema.marks.u) }), keymap(baseKeymap)],
      }),
      attributes: { class: 'hd-pm handout-focus-pm', spellcheck: 'false' },
      dispatchTransaction: (tr) => {
        if (!view) return
        const next = view.state.apply(tr)
        view.updateState(next)
        if (tr.docChanged && !view.composing) engine.replaceBlockDoc(blockId, next.doc)
      },
      handleDOMEvents: {
        compositionend: () => {
          window.setTimeout(() => { if (view) engine.replaceBlockDoc(blockId, view.state.doc) }, 0)
          return false
        },
      },
    })
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)))
    view.focus()
    viewRef.current = view
    return () => {
      viewRef.current = null
      if (view) engine.replaceBlockDoc(blockId, view.state.doc)
      view?.destroy()
      view = null
    }
  }, [engine, blockId, onSwitch])
  return (
    <div className="handout-focus" role="dialog" aria-modal="true" aria-label="改文字" style={box}>
      <div className="handout-focus-bar">
        <span className="handout-focus-title">改文字</span>
        <Button tone="strong" size="sm" onClick={onClose}>完成</Button>
      </div>
      <div className="handout-focus-body hd-doc" ref={hostRef} />
      <FocusFormatBar getView={() => viewRef.current} />
    </div>
  )
}

/** 手机上改构件、文本框的字：每一栏一个编辑区，上面写着是哪一栏。 */
function FocusFields({ engine, ownerId, onClose }: { engine: HandoutEngine; ownerId: string; onClose: () => void }) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const activeRef = useRef<EditorView | null>(null)
  const box = useViewportBox()
  const fields = useMemo<[string, PMNode][]>(() => {
    const block = engine.blockOf(ownerId)
    if (block?.fields) return Object.entries(block.fields)
    const float = engine.floatOf(ownerId)
    return float ? [['body', float.doc]] : []
  }, [engine, ownerId])
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const views: EditorView[] = []
    list.querySelectorAll<HTMLElement>('[data-focus-field]').forEach((host, index) => {
      const [key, doc] = fields[index]
      const view: EditorView = new EditorView(host, {
        state: EditorState.create({ doc, plugins: [keymap({ 'Mod-b': toggleMark(handoutSchema.marks.b), 'Mod-u': toggleMark(handoutSchema.marks.u) }), keymap(baseKeymap)] }),
        attributes: { class: 'hd-pm handout-focus-pm', spellcheck: 'false' },
        dispatchTransaction: (tr) => {
          const next = view.state.apply(tr)
          view.updateState(next)
          if (tr.docChanged && !view.composing) engine.replaceField(ownerId, key, next.doc)
        },
        handleDOMEvents: {
          focus: () => { activeRef.current = view; return false },
          compositionend: () => {
            window.setTimeout(() => engine.replaceField(ownerId, key, view.state.doc), 0)
            return false
          },
        },
      })
      views.push(view)
    })
    const first = views[0]
    if (first) {
      first.dispatch(first.state.tr.setSelection(TextSelection.atEnd(first.state.doc)))
      first.focus()
      activeRef.current = first
    }
    return () => {
      activeRef.current = null
      views.forEach(view => view.destroy())
    }
  }, [engine, ownerId, fields])
  return (
    <div className="handout-focus" role="dialog" aria-modal="true" aria-label="改文字" style={box}>
      <div className="handout-focus-bar">
        <span className="handout-focus-title">改文字</span>
        <Button tone="strong" size="sm" onClick={onClose}>完成</Button>
      </div>
      <div className="handout-focus-body handout-focus-fields hd-doc" ref={listRef}>
        {fields.map(([key]) => (
          <div key={key} className="handout-focus-field">
            <p className="handout-focus-field-name">{fieldName(key)}</p>
            <div data-focus-field={key} />
          </div>
        ))}
      </div>
      <FocusFormatBar getView={() => activeRef.current} />
    </div>
  )
}

/** 专注编辑框跟着可见区域走：手机键盘弹出时框变矮，底部的格式键正好贴在键盘上方。 */
function useViewportBox() {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const update = () => setBox({ top: vv.offsetTop, height: vv.height })
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [])
  return box ? { top: box.top, height: box.height, bottom: 'auto' } : undefined
}

const FOCUS_MARKS: { mark: Exclude<HandoutMark, 'note'>; label: string }[] = [
  { mark: 'b', label: '加粗' }, { mark: 'dot', label: '着重号' }, { mark: 'hl', label: '高亮' }, { mark: 'blank', label: '挖空' },
]

/** 手机专注编辑底部一排固定的格式键（规划验收：挖空是讲义的核心动作，手机上也要有）。按键不抢编辑区焦点。 */
function FocusFormatBar({ getView }: { getView: () => EditorView | null }) {
  const [note, setNote] = useState<string | null>(null)
  const keep = (event: { preventDefault: () => void }) => event.preventDefault()
  const toggle = (mark: Exclude<HandoutMark, 'note'>) => {
    const view = getView()
    if (!view) return
    toggleMark(handoutSchema.marks[mark])(view.state, view.dispatch)
    view.focus()
  }
  const openNote = () => {
    const view = getView()
    if (!view || view.state.selection.empty) return
    const { from, to } = view.state.selection
    let current = ''
    view.state.doc.nodesBetween(from, to, (node) => {
      const mark = node.marks.find(each => each.type.name === 'note')
      if (mark && !current) current = String(mark.attrs.n ?? '')
    })
    setNote(current)
  }
  const applyNote = (text: string) => {
    const view = getView()
    setNote(null)
    if (!view) return
    const { from, to } = view.state.selection
    if (from === to) return
    const value = text.trim().slice(0, HANDOUT_LIMITS.note)
    let tr = view.state.tr.removeMark(from, to, handoutSchema.marks.note)
    if (value) tr = tr.addMark(from, to, handoutSchema.marks.note.create({ n: value }))
    view.dispatch(tr)
    view.focus()
  }
  return (
    <div className="handout-focus-format" role="toolbar" aria-label="给选中的字加格式">
      {note !== null ? (
        <>
          <input
            autoFocus
            aria-label="注的字"
            placeholder="注的字，如 v. 修建"
            maxLength={HANDOUT_LIMITS.note}
            value={note}
            onChange={event => setNote(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyNote(note) } }}
          />
          <Button tone="strong" size="sm" onPointerDown={keep} onClick={() => applyNote(note)}>好</Button>
          <Button tone="subtle" size="sm" onPointerDown={keep} onClick={() => { setNote(null); getView()?.focus() }}>取消</Button>
        </>
      ) : (
        <>
          {FOCUS_MARKS.map(({ mark, label }) => (
            <Button key={mark} tone="subtle" size="sm" onPointerDown={keep} onMouseDown={keep} onClick={() => toggle(mark)}>{label}</Button>
          ))}
          <Button tone="subtle" size="sm" onPointerDown={keep} onMouseDown={keep} onClick={openNote}>加注</Button>
        </>
      )}
    </div>
  )
}
