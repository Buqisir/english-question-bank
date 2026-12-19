// 讲义台（BUB-531 一期前半，实现单 BUB-535）。规划线程「规划最强的教辅编辑功能板块」的实现说明 impl-brief-v0。
//
// 外壳用草稿卷第二轮的共享组件：左边 SidePanel 放结构，纸上方 ObjectToolbar 操作带，右下角 ViewDock 缩放；
// 手机底部 BottomTabs 三栏（结构、纸面、设置），选中块后「改文字」进全屏专注编辑。
// 纸面本身由 HandoutEngine 直接画（见 handoutEngine.ts），React 不管纸里的 DOM；纸上面的拖柄、文本框手柄
// 在 HandoutOverlay 里。选字小条、斜杠菜单、拖柄、缩放手柄是第 2 步的四个候选共享组件（Owner 点头前不进 main）。
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { EditorState, TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { keymap } from 'prosemirror-keymap'
import { baseKeymap, toggleMark } from 'prosemirror-commands'
import type { Node as PMNode } from 'prosemirror-model'
import 'prosemirror-view/style/prosemirror.css'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar.tsx'
import { ArrowDown, ArrowUp, Bold, BookOpen, ChevronDown, Document, List, Plus, QuestionBank, RotateCcw, Settings, Shuffle, Trash } from '../../icons'
import { BottomTabs } from '../../shared-ui/BottomTabs.tsx'
import { Button } from '../../shared-ui/Button.tsx'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { ChipToggle } from '../../shared-ui/Chip.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { FoldSection } from '../../shared-ui/FoldSection.tsx'
import { SelectField, TextField } from '../../shared-ui/Field.tsx'
import { Toast } from '../../shared-ui/Toast.tsx'
import { Menu, type MenuEntry } from '../../shared-ui/Menu.tsx'
import { ObjectToolbar } from '../../shared-ui/ObjectToolbar.tsx'
import { SelectionBar } from '../../shared-ui/SelectionBar.tsx'
import { SidePanel } from '../../shared-ui/SidePanel.tsx'
import { SlashMenu } from '../../shared-ui/SlashMenu.tsx'
import { ViewDock } from '../../shared-ui/ViewDock.tsx'
import '../../shared-ui/selection.css'
import { HANDOUT_CSS, HANDOUT_PAGE, MM_TO_PX } from '../../../../shared/handout/handoutStyles.mjs'
import {
  HANDOUT_COLORABLE, HANDOUT_COLOR_LEVELS, HANDOUT_HALFABLE, HANDOUT_LIMITS, HANDOUT_PAGE_DEFAULTS, HANDOUT_PARTS, HANDOUT_SPACE_LEVELS, HANDOUT_STYLE_LEVELS, HANDOUT_WIDTH_LEVELS,
  HANDOUT_WRITING_LINES, createHandoutBlock, defaultHandoutRecipe, newHandoutBlockId, validateHandoutRecipe, type HandoutBlock, type HandoutExampleBlock, type HandoutLevel, type HandoutMark, type HandoutPartKey, type HandoutRecipe, type HandoutResBlock,
} from '../../../../shared/handout/handoutRecipe.mjs'
import {
  HandoutConflictError, createHandoutDocument, downloadHandoutPdf, fetchHandoutDocument, fetchHandoutTemplate, listHandoutTemplates, saveHandoutDocument, saveHandoutTemplate,
} from '../../services/handout.ts'
import { COMMON_INSERT_COUNT, INSERT_ITEMS, KIND_NAMES, KIND_SHORT, SITE_ITEMS, TEXT_KINDS, filterInsertItems, type HandoutKind, type InsertKey, type SiteKey } from './handoutCatalog.ts'
import {
  HandoutEngine, type HandoutEngineState, type HandoutSlash, type HandoutSlashKey, type HandoutTextSel,
} from './handoutEngine.ts'
import { HandoutOverlay } from './HandoutOverlay.tsx'
import { HandoutResourcePanel, type ExamplePick } from './HandoutResourcePanel.tsx'
import { byCoverage, coverageTag, useAnalysisCoverage, usePublishedPapers } from './handoutPapers.ts'
import { blankItemsOf, buildGroupBundle, exampleFromBlank, exampleFromQuestion, swapQuestionExample, type ExampleFill, type FreshMemo, freshSnap, swapExampleItem, lectureExtraBlocks, lectureRecipe, paperShortName, prefetchLecture, swapBlankBlock, swapGroupCandidates } from './handoutResources.ts'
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

// 选字小条只留四个：挖空、加粗、高亮、加注。下划线（⌘U）、着重号（⌘.）只走快捷键（第二批 B）。
const MARK_BUTTONS: { mark: Exclude<HandoutMark, 'note'>; label: string; icon?: 'b' }[] = [
  { mark: 'blank', label: '挖空' },
  { mark: 'b', label: '加粗（⌘B）', icon: 'b' },
  { mark: 'hl', label: '高亮' },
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

const RIGHT_PANEL_W = 296

const EMPTY_STATE: HandoutEngineState = { partPages: {},
  outline: [], pageCount: 1, theme: 'mist', page: { ...HANDOUT_PAGE_DEFAULTS }, selectedId: null, selectedIds: [], selected: null, selectedFloat: null, frags: [], floats: [], canUndo: false, canRedo: false, revision: 0,
}

/** 档位下拉：「样式：浅底 ⌄」，点开勾着当前那一档。 */
/** 颜色档位前面的小色点（深色，和构件标题字同色）。 */
const COLOR_DOTS: Record<string, string> = { mint: '#2C6E56', amber: '#8A5A12', coral: '#AD432C', slate: '#29424D', gray: '#3F4743' }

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
  const [textSel, setTextSel] = useState<HandoutTextSel | null>(null)
  const [noteOpen, setNoteOpen] = useState<HandoutTextSel | null>(null)
  const [noteDraft, setNoteDraft] = useState('')
  const [templates, setTemplates] = useState<{ id: string; title: string }[]>([])
  const [tplDialog, setTplDialog] = useState(false)
  const [tplName, setTplName] = useState('')
  const [tplBusy, setTplBusy] = useState(false)
  const [toast, setToast] = useState<{ message: string; token: number; kind: 'success' | 'error' } | null>(null)
  // 提示的号每次加一，同一句话再出现也会重新弹出。
  const say = (message: string, kind: 'success' | 'error') => setToast(prev => ({ message, kind, token: (prev?.token ?? 0) + 1 }))
  // 手机上提示让开底部的标签栏和操作条（规划验收 12-19）：量贴着视口底的那几条，写进共享的 --eqb-toast-clearance。
  useEffect(() => {
    if (!toast) return
    const root = document.documentElement
    // 提示显示期间每 200 ms 量一次：手机挑完题会切回纸面，操作条是在提示出来以后才出现的。
    const measure = () => {
      let reach = 0
      for (const bar of document.querySelectorAll<HTMLElement>('.eqb-bottom-tabs, .handout-band, .handout-mobile-actions')) {
        const box = bar.getBoundingClientRect()
        if (box.height > 0 && box.bottom > window.innerHeight - 100) reach = Math.max(reach, window.innerHeight - box.top)
      }
      const base = window.matchMedia('(max-width: 640px)').matches ? 16 : 24
      root.style.setProperty('--eqb-toast-clearance', `${Math.max(0, Math.ceil(reach + 12 - base))}px`)
    }
    measure()
    const timer = window.setInterval(measure, 200)
    return () => { window.clearInterval(timer); root.style.removeProperty('--eqb-toast-clearance') }
  }, [toast])
  // 右边一次只开一样：站内资源或讲义设置（和草稿卷的右栏一样）。
  const [rightPanel, setRightPanel] = useState<'res' | 'settings' | 'look' | null>(null)
  const settingsOpen = rightPanel === 'settings'
  // 「加」里点站内的题：右边站内资源先开那一栏。手机上「外观」在底部操作区里换出来。
  const [resTab, setResTab] = useState<SiteKey>('group')
  // 例题卡选题：右边（手机「资源」页）单空那一栏这时是给这张卡挑题。
  const [exampleTarget, setExampleTarget] = useState<string | null>(null)
  const [lookOpen, setLookOpen] = useState(false)
  const [insertAll, setInsertAll] = useState(false)
  const insertReopen = useRef(false)
  // 斜杠菜单选中一项（回车和点都走这里）：站内的题开右边资源栏，其余插构件。
  const slashPickRef = useRef<(id: string, key: string) => void>(() => {})
  const [exporting, setExporting] = useState(false)
  const [partBusy, setPartBusy] = useState<HandoutPartKey | null>(null)
  // 页脚的字边打边存会每个字记一格撤销：先放在草稿里，离开输入框或回车时才写进讲义。
  const [footerDraft, setFooterDraft] = useState('')
  const [footerSeen, setFooterSeen] = useState('')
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
        slashPickRef.current(open.id, items[Math.min(active, items.length - 1)].key)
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
        await engine.load(recipe, 0)
        if (cancelled) return
        savedRevision.current = 0
        setLoadState('ready')
        if (!documentId) onDocumentCreated(docRef.current.id)
      } catch (error) {
        if (cancelled) return
        const status = (error as { status?: number }).status
        if (status !== 404) console.error('[handout] open failed', error)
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
    // 适合页宽只看窗口（草稿卷「纸不动」）：宽屏让纸落在两侧钉住的栏（左 248、右 296）之间，开关栏都不用动纸；
    // 窗口窄到放不下时才用满中间那列，由栏盖住纸边。
    const between = columnWidth - 2 * (RIGHT_PANEL_W - 72 + 16)
    if (zoom === 'fit') return Math.min(narrow ? 1 : 1.25, (!narrow && window.innerWidth >= 1100 && between >= 640 ? between : room) / PAGE_W)
    if (zoom === 'page') return Math.max(ZOOM_MIN, Math.min(1, (window.innerHeight - 180) / PAGE_H))
    return zoom
  }, [zoom, columnWidth, narrow])
  // 钉住的两栏叠在纸两侧的留白里；盖到纸边时换成抽屉那档投影（和草稿卷一样，纸本身不动）。
  const [panelCover, setPanelCover] = useState({ left: false, right: false })
  useLayoutEffect(() => {
    const check = () => {
      const sheet = pagesRef.current?.querySelector('.hd-sheet')?.getBoundingClientRect()
      const left = document.querySelector('.handout-desk > .handout-outline-panel[data-mode="dock"]')?.getBoundingClientRect()
      const right = document.querySelector('.handout-desk > .handout-res-panel[data-mode="dock"]')?.getBoundingClientRect()
      const next = { left: Boolean(sheet && left && left.right > sheet.left + 0.5), right: Boolean(sheet && right && right.left < sheet.right - 0.5) }
      setPanelCover(prev => (prev.left === next.left && prev.right === next.right ? prev : next))
    }
    check()
    let frame = window.requestAnimationFrame(() => { frame = window.requestAnimationFrame(check) })
    window.addEventListener('resize', check)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', check)
    }
  }, [outlineOpen, rightPanel, scale, loadState])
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
      say(`已存为模板「${name}」`, 'success')
    } catch {
      say('模板没存上，请稍后再试', 'error')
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
      say('没能从模板新建，请稍后再试', 'error')
    }
  }
  // ---------- 站内资源 ----------
  // 打开讲义时把每个资源块的原题重新拼一遍快照，指纹不一样的就是原题改过了，块上出「换成新版」。
  useEffect(() => {
    if (loadState !== 'ready' || !engine) return
    let live = true
    void (async () => {
      const next = new Map<string, HandoutResBlock>()
      const memo: FreshMemo = new Map()
      for (const block of engine.resBlocks()) {
        const now = await freshSnap(block, memo)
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
    say('已换成原题现在的样子，按撤销可以换回来', 'success')
  }
  const insertRes = (blocks: HandoutResBlock[]) => {
    if (!engine) return
    engine.insertRes(blocks.map(block => ({ ...block, id: newHandoutBlockId() })), engineState.selectedId)
    say('已插入，答案汇到最后的答案页', 'success')
  }
  // 「换」：单句语法填空同考点换一批；题组换一篇同题型的（相似篇章接口的同题型候选），答案、解析、生词跟着换。
  const [swapBusy, setSwapBusy] = useState(false)
  const [swap, setSwap] = useState<{ id: string; loading: boolean; results: { groupId: string; title: string; sourceLabel: string }[]; seen: string[]; notice: string | null } | null>(null)
  const swapBlank = async (id: string) => {
    if (!engine) return
    const block = engine.resBlocks().find(item => item.id === id)
    if (!block) return
    setSwapBusy(true)
    try {
      // 不出这份讲义里已有的卷和题（同考点补练不能拿本卷凑，第二批验收 4）。
      const all = engine.resBlocks()
      const papers = all.map(item => item.ref.paperId).filter((paper): paper is string => !!paper)
      const ids = all.filter(item => item.kind === 'blank').flatMap(item => item.ref.ids)
      const next = await swapBlankBlock(block, { papers, ids })
      if (!next) { showError('这个考点没有别的题可换了'); return }
      engine.replaceBundle(id, [next])
      say('换好了，按撤销可以换回来', 'success')
    } catch {
      showError('没换成，请稍后再试')
    } finally {
      setSwapBusy(false)
    }
  }
  const loadSwap = async (id: string, more = false) => {
    const block = engine?.resBlocks().find(item => item.id === id)
    const groupId = block?.ref.ids[0]
    if (!groupId) return
    const seen = more && swap?.id === id ? [...swap.seen, ...swap.results.map(item => item.groupId)] : []
    setSwap({ id, loading: true, results: [], seen, notice: null })
    try {
      const { results, notice } = await swapGroupCandidates(groupId, seen)
      setSwap({ id, loading: false, results, seen, notice })
    } catch {
      setSwap({ id, loading: false, results: [], seen, notice: '没找到可换的篇章' })
    }
  }
  const pickSwap = async (id: string, groupId: string) => {
    if (!engine) return
    try {
      const { blocks } = await buildGroupBundle(groupId, engine.recipe().page.contents)
      engine.replaceBundle(id, blocks.map(block => ({ ...block, id: newHandoutBlockId() })))
      say('换好了，按撤销可以换回来', 'success')
    } catch {
      say('没换成，请稍后再试', 'error')
    }
  }
  const swapItems = (id: string): MenuEntry[] => {
    if (!swap || swap.id !== id || swap.loading) return [{ key: 'loading', label: '正在找同题型的篇章…', disabled: true }]
    if (!swap.results.length) return [{ key: 'none', label: swap.notice || '没找到可换的篇章', disabled: true }]
    return [
      ...swap.results.map(item => ({
        key: item.groupId, label: item.title, description: item.sourceLabel,
        onSelect: () => { void pickSwap(id, item.groupId) },
      })),
      { key: 'sep', separator: true as const },
      { key: 'more', label: '换一批', restoreFocus: false, onSelect: () => { void loadSwap(id, true) } },
    ]
  }
  // 加一道站内的题：按清单带上答案、解析、导读、生词；讲义还没有清单时，带进来的项成了它的清单。
  const insertGroup = async (groupId: string) => {
    if (!engine) return
    const contents = engine.recipe().page.contents
    const { blocks, has } = await buildGroupBundle(groupId, contents)
    const merged = contents
      ? { ...contents, has: [...new Set([...contents.has, ...has])] }
      : { has, off: HANDOUT_PARTS.filter(part => !part.on).map(part => part.key), answersAt: 'inline' as const }
    engine.insertRes(blocks.map(block => ({ ...block, id: newHandoutBlockId() })), engineState.selectedId, { contents: merged })
    say(has.length > 1 ? '已加入，答案、解析一起带上了' : '已加入', 'success')
  }
  const showError = (message: string) => say(message, 'error')
  const { papers } = usePublishedPapers()
  // 选卷处有解析的排前面，没解析的卷名后带短标（规划 12-19）。
  const coverage = useAnalysisCoverage(papers)
  const lecturePapers = useMemo(() => byCoverage(papers, coverage), [papers, coverage])
  // 对话框开着、选了哪份卷就先取那份的讲评内容和字体。
  const draftPick = draftPaper || lecturePapers[0]?.paperId || ''
  useEffect(() => { if (draftOpen && draftPick) prefetchLecture(draftPick) }, [draftOpen, draftPick])
  const makeLecture = async () => {
    const paper = papers.find(item => item.paperId === draftPick)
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
      ]}
    />
  )
  // ---------- 例题卡从题库选题（第一步：单句语法填空） ----------
  const exampleOf = (id: string) => engine?.recipe().blocks.find((block): block is HandoutExampleBlock => block.id === id && block.type === 'example') ?? null
  const fillExample = (id: string, fill: ExampleFill) => {
    const current = exampleOf(id)
    if (!engine || !current) return false
    engine.replaceBundle(id, [{ ...current, ...fill }])
    return true
  }
  const pickIntoExample = async (pick: ExamplePick) => {
    if (!exampleTarget) return
    const fill = pick.kind === 'blank' ? await exampleFromBlank(pick.item) : exampleFromQuestion(pick.paperId, pick.group, pick.item)
    if (fillExample(exampleTarget, fill)) {
      say('已放进例题卡，按撤销可以换回来', 'success')
      if (narrow) { setExampleTarget(null); setTab('paper') }
    }
    else showError('那张例题卡不在了')
  }
  const [exampleBusy, setExampleBusy] = useState(false)
  // 讲义里已有的题（单空块和例题卡里的），换题时不再出。
  const usedBlankIds = () => (engine?.recipe().blocks ?? []).flatMap(block => (block.type === 'res' && block.kind === 'blank') || (block.type === 'example' && block.ref?.kind === 'blank') ? block.ref!.ids : [])
  const swapExample = async (id: string) => {
    const ref = exampleOf(id)?.ref
    if (!ref) return
    setExampleBusy(true)
    try {
      let fill: ExampleFill | null = null
      if (ref.kind === 'blank') {
        const next = await swapExampleItem(ref, usedBlankIds())
        fill = next ? await exampleFromBlank(next) : null
      } else {
        const blocks = engine?.recipe().blocks ?? []
        const ids = blocks.flatMap(block => (block.type === 'example' && block.id !== id && block.ref?.kind === 'question' ? block.ref.ids : []))
        const groups = blocks.flatMap(block => (block.type === 'res' && block.kind === 'group' ? block.ref.ids : []))
        fill = await swapQuestionExample(ref, { ids, groups })
      }
      if (!fill) { showError(ref.kind === 'blank' ? '这个考点没有别的题可换了' : '没有同题型、同考查类型的别的题可换了'); return }
      if (fillExample(id, fill)) say('换好了，按撤销可以换回来', 'success')
    } catch {
      showError('没换成，请稍后再试')
    } finally {
      setExampleBusy(false)
    }
  }
  // 单句语法填空块「做成例题卡」：一块里几道就出几张卡（换掉这一块，能撤销）。
  const makeExamples = async (id: string) => {
    const block = engine?.resBlocks().find(item => item.id === id)
    if (!engine || !block) return
    try {
      const items = await blankItemsOf(block)
      if (!items) { showError('有的题取不到了，没做成'); return }
      const fills = await Promise.all(items.map(exampleFromBlank))
      const before = engine.recipe().blocks.findIndex(item => item.id === id)
      const numbered = engine.recipe().blocks.slice(0, before).filter(item => item.type === 'example').length
      const whole = engine.recipe().blocks.find(item => item.id === id)
      const keep = { ...(whole?.part ? { part: whole.part } : {}), ...(whole?.teacher ? { teacher: true } : {}) }
      const cards = fills.map((fill, index) => ({ ...(createHandoutBlock('example', { label: [{ t: `例 ${numbered + index + 1}` }] }) as HandoutExampleBlock), ...fill, ...keep }))
      engine.replaceBundle(id, cards)
      say(`做成了 ${cards.length} 张例题卡，按撤销可以换回来`, 'success')
    } catch {
      showError('没做成，请稍后再试')
    }
  }
  const resourcePanel = <HandoutResourcePanel key={`${resTab}-${exampleTarget ?? ''}`} initialTab={resTab} onInsert={insertRes} onInsertGroup={insertGroup} onError={showError}
    onPickExample={exampleTarget ? pickIntoExample : undefined} />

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

  const insertItems = (afterId: string | null, items = INSERT_ITEMS): MenuEntry[] => items.map(item => ({
    key: `insert-${item.key}`, label: item.label, description: item.hint, restoreFocus: false, onSelect: () => engine?.insert(item.key as InsertKey, afterId),
  }))
  // 站内的题：开右边站内资源的那一栏（手机开「资源」页）。
  const openSite = (tab: SiteKey, target: string | null = null) => {
    setExampleTarget(target)
    setResTab(tab)
    if (narrow) setTab('res')
    else setRightPanel('res')
  }
  const pickSlash = (id: string, key: string) => {
    const site = SITE_ITEMS.find(item => item.key === key)
    if (!site) { engine?.applySlash(id, key as InsertKey); return }
    // 站内的题：斜杠和打的字清掉（这一块还是空正文），右边开站内资源那一栏。
    engine?.applySlash(id, 'text')
    openSite(site.tab)
  }
  useEffect(() => { slashPickRef.current = pickSlash })
  const siteItems: MenuEntry[] = SITE_ITEMS.map(item => ({ key: item.key, label: item.label, description: item.hint, restoreFocus: false, onSelect: () => openSite(item.tab) }))
  // 「加」：站内的题在前，再是常用五样，其余收在「更多构件」里（点了菜单换成全部构件再开一次；共享菜单没有子菜单）。
  const addItems = (afterId: string | null): MenuEntry[] => (insertAll
    ? insertItems(afterId)
    : [
        ...siteItems,
        { key: 'sep-site', separator: true },
        ...insertItems(afterId, INSERT_ITEMS.slice(0, COMMON_INSERT_COUNT)),
        { key: 'sep-more', separator: true },
        {
          key: 'more-kinds', label: '更多构件', restoreFocus: false,
          onSelect: (_event, trigger) => {
            insertReopen.current = true
            setInsertAll(true)
            window.setTimeout(() => trigger?.click(), 0)
          },
        },
      ])
  const insertMenu = (afterId: string | null, text = '加') => (
    <Menu
      label="加一块"
      align="start"
      items={addItems(afterId)}
      renderTrigger={trigger => (
        <Button
          tone="subtle"
          size="sm"
          icon={<Plus size={14} aria-hidden="true" />}
          {...trigger}
          onClick={(event) => {
            if (!insertReopen.current) setInsertAll(false)
            insertReopen.current = false
            trigger.onClick(event)
          }}
        >{text}</Button>
      )}
    />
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
            <span className="handout-outline-main">
              <span className="handout-outline-label" data-hidden={item.hidden || undefined}>{item.label || '（空）'}</span>
              {item.teacher && <span className="handout-outline-tag">老师版</span>}
            </span>
            <span className="handout-outline-page">{item.hidden ? '–' : item.page}</span>
          </button>
        </li>
      ))}
    </ol>
  )

  const moreItems = (ids: string[]): MenuEntry[] => {
    const one = ids.length === 1 ? engineState.outline[outlineIndex.get(ids[0]) ?? -1] : null
    return [
      ...contentItems,
      ...(contentItems.length ? [{ key: 'sep-content', separator: true as const }] : []),
      ...(narrow ? [
        { key: 'up', label: '上移', disabled: firstIndex <= 0, onSelect: () => engine?.moveBlocks(ids, -1) },
        { key: 'down', label: '下移', disabled: lastIndex >= engineState.outline.length - 1, onSelect: () => engine?.moveBlocks(ids, 1) },
      ] : []),
      { key: 'copy', label: '复制', shortcut: narrow ? undefined : { label: '⌘D', aria: 'Control+D' }, onSelect: () => engine?.duplicateBlocks(ids) },
      ...(one ? [{ key: 'break', label: '从新一页开始', checked: one.pageBreak, onSelect: () => engine?.togglePageBreak(one.id) }] : []),
      ...(one ? [{ key: 'teacher', label: '只印在老师版', checked: one.teacher, onSelect: () => engine?.setAttr([one.id], 'teacher', !one.teacher) }] : []),
      ...(lookGroups.length ? [{ key: 'look', label: '外观…', restoreFocus: false, onSelect: () => { if (narrow) setLookOpen(true); else setRightPanel('look') } }] : []),
      ...(narrow && one ? [{ key: 'sep', separator: true as const }, ...insertItems(one.id).map(entry => ({ ...entry, label: `在后面插入${(entry as { label: string }).label}` }))] : []),
    ]
  }

  // ---------- 操作带：块名（文字块可换大标题/小标题/正文）、换、上移、下移、更多、删除 ----------
  // 内容有关的放「更多」第一层（列表、行数、栏数、表格行列、换成新版），样式/颜色/宽度/间距在「更多 › 外观…」。
  type LookGroup = { name: string; value: string; levels: readonly HandoutLevel[]; dots?: Record<string, string>; onPick: (key: string) => void }
  const one1 = selected && !multi && engine ? selected : null
  const setAttrOf = (key: string) => (value: string) => {
    if (one1) engine?.setAttr([one1.id], key, key === 'lines' || key === 'cols' ? Number(value) : value)
  }
  const lookGroups: LookGroup[] = (() => {
    if (!one1) return []
    const { kind, attrs } = one1
    const space = { name: '间距', value: String(attrs.space ?? 'normal'), levels: HANDOUT_SPACE_LEVELS, onPick: setAttrOf('space') }
    if (TEXT_KINDS.includes(kind)) return kind === 'h1' || kind === 'h2' ? [] : [space]
    if (kind === 'res') return []
    const styleKey = kind === 'kbox' || kind === 'caution' || kind === 'panel' ? kind : kind as 'example' | 'table' | 'writing'
    return [
      { name: '样式', value: String(attrs.style), levels: HANDOUT_STYLE_LEVELS[styleKey], onPick: setAttrOf('style') },
      ...(HANDOUT_COLORABLE.includes(kind) ? [{ name: '颜色', value: String(attrs.color ?? 'mint'), levels: HANDOUT_COLOR_LEVELS, dots: COLOR_DOTS, onPick: setAttrOf('color') }] : []),
      ...(HANDOUT_HALFABLE.includes(kind) ? [{ name: '宽度', value: String(attrs.width ?? 'full'), levels: HANDOUT_WIDTH_LEVELS, onPick: setAttrOf('width') }] : []),
      space,
    ]
  })()
  const checkedItems = (prefix: string, value: string, levels: readonly HandoutLevel[], onPick: (key: string) => void): MenuEntry[] =>
    levels.map(level => ({ key: `${prefix}-${level.key}`, label: level.label, checked: level.key === value, onSelect: () => onPick(level.key) }))
  // 原题后面跟着的那一串（答案、解析、导读、生词……，到下一道原题或没标清单项的块为止）。
  const bundleAfter = (id: string) => {
    const blocks = engine?.recipe().blocks ?? []
    const index = blocks.findIndex(block => block.id === id)
    const out: typeof blocks = []
    for (let i = index + 1; index >= 0 && i < blocks.length && blocks[i].part && blocks[i].part !== 'original'; i += 1) out.push(blocks[i])
    return out
  }
  const analysisAfter = (id: string) => bundleAfter(id).some(block => block.part === 'analysis')
  // 没解析的卷：老师自己写解析时，在原题（有答案就在答案）后面放一个空的解析框，只印老师版（规划 12-19）。
  const addAnalysisBox = (id: string) => {
    if (!engine) return
    const after = bundleAfter(id).filter(block => block.part === 'answers').at(-1)?.id ?? id
    const box = { ...createHandoutBlock('box', { variant: 'kbox', title: [{ t: '解析' }] }), style: 'line', color: 'mint', part: 'analysis', teacher: true } as HandoutBlock
    const contents = engine.recipe().page.contents
    const page = contents ? { contents: { ...contents, has: [...new Set([...contents.has, 'analysis' as const])], off: contents.off.filter(key => key !== 'analysis') } } : undefined
    engine.insertRes([box], after, page)
    // 菜单关掉时焦点会回到「更多」按钮，等它回去以后再把光标放进框的正文，加完直接能打字。
    window.setTimeout(() => engine.focusAt(box.id, 0, 'body'), 60)
    say('加好了，解析框只印老师版', 'success')
  }
  const contentItems: MenuEntry[] = (() => {
    if (!one1 || !engine) return []
    const { id, kind, attrs } = one1
    if (kind === 'text' || kind === 'bullet' || kind === 'number') {
      return checkedItems('list', kind === 'bullet' || kind === 'number' ? kind : 'none',
        [{ key: 'none', label: '不用列表' }, { key: 'bullet', label: '圆点列表' }, { key: 'number', label: '编号列表' }],
        value => engine.setKind(id, value === 'none' ? 'text' : value as HandoutKind))
    }
    if (kind === 'writing') return checkedItems('lines', String(attrs.lines ?? 5), HANDOUT_WRITING_LINES.map(n => ({ key: String(n), label: `${n} 行` })), setAttrOf('lines'))
    if (kind === 'table') {
      return [
        { key: 'addRow', label: '加一行', onSelect: () => engine.tableResize(id, 'addRow') },
        { key: 'addCol', label: '加一列', onSelect: () => engine.tableResize(id, 'addCol') },
        { key: 'removeRow', label: '删最后一行', disabled: Number(attrs.nrows) <= 1, onSelect: () => engine.tableResize(id, 'removeRow') },
        { key: 'removeCol', label: '删最后一列', disabled: Number(attrs.ncols) <= 1, onSelect: () => engine.tableResize(id, 'removeCol') },
      ]
    }
    if (kind === 'res') {
      return [
        ...(stale.has(id) ? [{ key: 'refresh', label: '换成新版', onSelect: () => refreshRes(id) }] : []),
        ...(attrs.kind === 'blank' ? [{ key: 'examples', label: '做成例题卡', onSelect: () => { void makeExamples(id) } }] : []),
        ...(attrs.kind === 'group' && !analysisAfter(id) ? [{ key: 'addAnalysis', label: '在后面加解析框', onSelect: () => addAnalysisBox(id) }] : []),
        ...(attrs.kind === 'words' ? checkedItems('cols', String(attrs.cols === 1 ? 1 : 2), [{ key: '1', label: '一栏' }, { key: '2', label: '两栏' }], setAttrOf('cols')) : []),
      ]
    }
    return []
  })()
  // 块名：文字块是个下拉，换大标题 / 小标题 / 正文。
  const bandNameControl = (() => {
    if (!one1 || !engine || !TEXT_KINDS.includes(one1.kind)) return null
    const { id, kind } = one1
    const current = kind === 'bullet' || kind === 'number' ? 'text' : kind
    return (
      <Menu
        label={`这一块是${KIND_NAMES[kind]}`}
        triggerText={KIND_NAMES[kind]}
        triggerIcon={<ChevronDown size={14} aria-hidden="true" />}
        triggerClassName="handout-level handout-band-name-menu"
        align="start"
        focusChecked
        items={(['h1', 'h2', 'text'] as const).map(each => ({ key: each, label: KIND_NAMES[each], checked: current === each, onSelect: () => engine.setKind(id, each) }))}
      />
    )
  })()
  // 真题块的「换」：单空同考点换一批；题组换同题型（讲评讲义的原题不出「换」）。
  const swapControl = (() => {
    // 例题卡：没选过题是「选题」（开站内资源单空那一栏），选过是「换」（同考点换一道）。
    if (one1 && one1.kind === 'example') {
      return one1.attrs.ref
        ? <Button tone="subtle" size="sm" icon={<Shuffle size={14} aria-hidden="true" />} busy={exampleBusy} onClick={() => void swapExample(one1.id)}>换</Button>
        : <Button tone="subtle" size="sm" icon={<QuestionBank size={14} aria-hidden="true" />} onClick={() => openSite('blank', one1.id)}>选题</Button>
    }
    if (!one1 || one1.kind !== 'res') return null
    const { id, attrs } = one1
    const lecture = !!engineState.page.contents?.paperId
    // 带图标：换的时候所以点只替图标，「换」字留着，不和旁边「更多」的三个点撞（第二批验收 6）。
    if (attrs.kind === 'blank') return <Button tone="subtle" size="sm" icon={<Shuffle size={14} aria-hidden="true" />} busy={swapBusy} onClick={() => void swapBlank(id)}>换</Button>
    if (attrs.kind !== 'group' || lecture) return null
    return (
      <Menu
        label="换一篇同题型的"
        align="start"
        gapClick={false}
        renderTrigger={trigger => (
          <Button tone="subtle" size="sm" {...trigger} onClick={(event) => { trigger.onClick(event); void loadSwap(id) }}>换</Button>
        )}
        items={swapItems(id)}
      />
    )
  })()
  const lookPanel = lookGroups.length ? (
    <div className="handout-settings">
      {lookGroups.map(group => (
        <Fragment key={group.name}>
          <p className="handout-settings-label">{group.name}</p>
          <div className="handout-kind-chips" role="group" aria-label={group.name}>
            {group.levels.map(level => (
              <ChipToggle key={level.key} pressed={group.value === level.key} onClick={() => group.onPick(level.key)}>
                {group.dots?.[level.key] && <span className="handout-color-dot" style={{ background: group.dots[level.key] }} aria-hidden="true" />}
                {level.label}
              </ChipToggle>
            ))}
          </div>
        </Fragment>
      ))}
    </div>
  ) : null

  const floatSel = engineState.selectedFloat ? engineState.floats.find(item => item.id === engineState.selectedFloat) ?? null : null
  const canEditText = selected && !multi && selected.kind !== 'writing' && selected.kind !== 'res'

  const blockActions = engine && (selectedIds.length || floatSel) ? (
    floatSel ? (
      <>
        {narrow && <Button tone="strong" size="sm" onClick={() => setFocusEdit(floatSel.id)}>改文字</Button>}
        <span className="handout-band-spacer" />
        <Menu label="更多" items={checkedItems('float', floatSel.style, [{ key: 'note', label: '便签' }, { key: 'plain', label: '无框' }], value => engine.setFloatStyle(floatSel.id, value as 'note' | 'plain'))} />
        <Button tone="subtle" size="sm" icon={<Trash size={16} aria-hidden="true" />} label="删除文本框" onClick={() => engine.removeFloat(floatSel.id)} />
      </>
    ) : (
      <>
        {narrow && canEditText && <Button tone="strong" size="sm" onClick={() => setFocusEdit(selected!.id)}>改文字</Button>}
        {swapControl}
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

  // 站内资源块按它是什么起名（原题、单句语法填空、本篇生词）。
  const RES_NAMES: Record<string, string> = { group: '原题', blank: '单句语法填空', words: '本篇生词', answers: '答案' }
  const bandName = floatSel ? '文本框' : multi ? `已选 ${selectedIds.length} 块` : selected
    ? (selected.kind === 'res' ? RES_NAMES[String(selected.attrs.kind)] ?? KIND_NAMES.res : KIND_NAMES[selected.kind]) : ''
  const band = (
    <ObjectToolbar label={bandName ? `${bandName}的工具` : '讲义概况'} placement="band" className="handout-band">
      {bandName ? (
        <>
          {bandNameControl ?? <span className="handout-band-name">{bandName}</span>}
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

  const look = engineState.page
  const setPage = (patch: Partial<HandoutRecipe['page']>) => engine?.setLook({ page: patch })
  if (footerSeen !== look.footerText) {
    // 讲义里的页脚变了（撤销、换讲义）：草稿跟着换。
    setFooterSeen(look.footerText)
    setFooterDraft(look.footerText)
  }
  const exportPdf = async () => {
    if (!engine || exporting) return
    setExporting(true)
    try {
      const { pageCount: printed } = await downloadHandoutPdf(engine.recipe())
      say(`PDF 已生成，共 ${printed} 页`, 'success')
    } catch {
      say('PDF 没生成出来，请稍后再试', 'error')
    } finally {
      setExporting(false)
    }
  }
  // 内容清单（讲评讲义才有）：开关只管显隐；默认关的两项第一次打开时现生成。
  const contents = look.contents
  const togglePart = async (part: HandoutPartKey, on: boolean) => {
    if (!engine || !contents) return
    if (on && contents.pending?.includes(part) && (part === 'translation' || part === 'drill') && contents.paperId) {
      setPartBusy(part)
      try {
        const inserts = await lectureExtraBlocks(part, contents.paperId, engine.recipe().blocks)
        engine.setPart(part, true, inserts)
      } catch {
        showError('没取到内容，请稍后再试')
      } finally {
        setPartBusy(null)
      }
      return
    }
    engine.setPart(part, on)
  }
  const contentsGroup = contents ? (
    <>
      <p className="handout-settings-label">内容</p>
      <div className="handout-settings-checks handout-contents">
        {HANDOUT_PARTS.map((part) => {
          const has = contents.has.includes(part.key)
          const on = has && !contents.off.includes(part.key)
          const pages = on ? engineState.partPages[part.key] : undefined
          return (
            <div key={part.key} className="handout-contents-row">
              <Checkbox checked={on} disabled={!has || partBusy === part.key} onChange={event => void togglePart(part.key, event.target.checked)}>
                {part.label}
              </Checkbox>
              {partBusy === part.key ? <span className="handout-contents-pages">正在生成…</span> : pages ? <span className="handout-contents-pages">约 {pages} 页</span> : null}
              {part.key === 'answers' && on && (
                <div className="handout-kind-chips handout-contents-level" role="group" aria-label="答案放在哪">
                  <ChipToggle pressed={contents.answersAt === 'inline'} onClick={() => setPage({ contents: { ...contents, answersAt: 'inline' } })}>跟在每题后面</ChipToggle>
                  <ChipToggle pressed={contents.answersAt === 'end'} onClick={() => setPage({ contents: { ...contents, answersAt: 'end' } })}>汇到文末</ChipToggle>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </>
  ) : null
  // 讲义设置四组：内容清单、老师版/学生版、版式（收起，标着当前主题）、导出。
  const THEME_NAMES = { mist: '雾薄荷', mono: '黑白复印', large: '大字版' } as const
  const pageSettings = (
    <div className="handout-settings">
      {contentsGroup}
      <p className="handout-settings-label">版本</p>
      <div className="handout-kind-chips" role="group" aria-label="版本">
        <ChipToggle pressed={look.edition === 'teacher'} onClick={() => setPage({ edition: 'teacher' })}>老师版</ChipToggle>
        <ChipToggle pressed={look.edition === 'student'} onClick={() => setPage({ edition: 'student' })}>学生版</ChipToggle>
      </div>
      {!contents && (
        <div className="handout-settings-checks">
          <Checkbox checked={look.answers} disabled={look.edition === 'student'} onChange={event => setPage({ answers: event.target.checked })}>文末答案页</Checkbox>
        </div>
      )}
      <FoldSection
        className="handout-settings-fold"
        summaryClassName="handout-settings-fold-summary"
        summary={<><span className="handout-settings-label">版式</span><span className="handout-settings-fold-value">{THEME_NAMES[engineState.theme as keyof typeof THEME_NAMES] ?? ''}</span><ChevronDown size={14} aria-hidden="true" /></>}
      >
        <div className="handout-settings">
          <p className="handout-settings-label">主题</p>
          <div className="handout-kind-chips" role="group" aria-label="主题">
            {(Object.entries(THEME_NAMES) as [keyof typeof THEME_NAMES, string][]).map(([key, label]) => (
              <ChipToggle key={key} pressed={engineState.theme === key} onClick={() => engine?.setLook({ theme: key })}>{label}</ChipToggle>
            ))}
          </div>
          <p className="handout-settings-label">标题字</p>
          <div className="handout-kind-chips" role="group" aria-label="标题字">
            <ChipToggle pressed={look.headFont === 'serif'} onClick={() => setPage({ headFont: 'serif' })}>宋体</ChipToggle>
            <ChipToggle pressed={look.headFont === 'sans'} onClick={() => setPage({ headFont: 'sans' })}>黑体</ChipToggle>
          </div>
          <p className="handout-settings-label">页面</p>
          <div className="handout-settings-checks">
            <Checkbox checked={look.folio} onChange={event => setPage({ folio: event.target.checked })}>页码</Checkbox>
            <Checkbox checked={look.nameLine} onChange={event => setPage({ nameLine: event.target.checked })}>班级姓名行</Checkbox>
            <Checkbox checked={look.header} onChange={event => setPage({ header: event.target.checked })}>页眉（讲义名）</Checkbox>
            <Checkbox checked={look.footer} onChange={event => setPage({ footer: event.target.checked })}>页脚</Checkbox>
            {look.footer && (
              <TextField label="页脚写什么" value={footerDraft} maxLength={HANDOUT_LIMITS.footerText} placeholder="例如：高二（3）班 · 第 5 周"
                onChange={event => setFooterDraft(event.target.value)} onBlur={() => setPage({ footerText: footerDraft.trim() })}
                onKeyDown={(event) => { if (event.key === 'Enter') setPage({ footerText: footerDraft.trim() }) }} />
            )}
          </div>
        </div>
      </FoldSection>
      <p className="handout-settings-label">导出</p>
      <Button tone="primary" size="sm" busy={exporting} onClick={() => void exportPdf()}>导出 PDF</Button>
    </div>
  )
  const settings = (
    <div className="handout-settings">
      {pageSettings}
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
              <Button key={mark} tone="subtle" size="sm" aria-pressed={on} icon={<Bold size={16} aria-hidden="true" />} label={label} onClick={() => engine.toggleMark(mark)} />
            ) : (
              <Button key={mark} tone="subtle" size="sm" aria-pressed={on} onClick={() => engine.toggleMark(mark)}>{label}</Button>
            )
          })}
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
      onPick={key => pickSlash(slash.id, key)}
    />
  ) : null

  const paperStyleTag = useMemo(() => <style>{HANDOUT_CSS}</style>, [])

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
            className={`handout-outline-panel${panelCover.left ? ' is-covering' : ''}`}
          >
            {outline}
            <div className="handout-outline-foot">{engine && insertMenu(engineState.selectedId)}</div>
          </SidePanel>
        )}
        <div className="handout-column" ref={columnRef}>
          {!narrow && (
            <div className="handout-band-row">
              {!outlineOpen && <Button tone="subtle" size="sm" icon={<List size={16} aria-hidden="true" />} label="打开结构" onClick={() => setOutlineOpen(true)} />}
              {band}
              {!rightPanel && (
                <>
                  <Button tone="subtle" size="sm" icon={<Settings size={16} aria-hidden="true" />} onClick={() => setRightPanel('settings')}>讲义设置</Button>
                </>
              )}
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
                <HandoutOverlay engine={engine} state={engineState} scale={scale} gap={PAGE_GAP} pagesRef={pagesRef} stale={stale} onRefresh={refreshRes} onPickExample={id => openSite('blank', id)} />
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
            open={rightPanel !== null && (rightPanel !== 'look' || !!lookPanel)}
            width={RIGHT_PANEL_W}
            title={settingsOpen ? '讲义设置' : rightPanel === 'look' ? `外观 · ${bandName}` : '站内资源'}
            onClose={() => { setExampleTarget(null); setRightPanel(null) }}
            closeLabel={settingsOpen ? '收起讲义设置' : rightPanel === 'look' ? '收起外观' : '收起站内资源'}
            stickyTop={12}
            className={`handout-res-panel${panelCover.right ? ' is-covering' : ''}`}
          >
            {settingsOpen ? <div className="handout-settings-pad">{pageSettings}</div>
              : rightPanel === 'look' ? <div className="handout-settings-pad">{lookPanel}</div> : resourcePanel}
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
            lookOpen && lookPanel ? (
              <div className="handout-mobile-actions handout-mobile-look" role="region" aria-label={`外观 · ${bandName}`}>
                {lookPanel}
                <Button tone="strong" size="sm" onClick={() => setLookOpen(false)}>好</Button>
              </div>
            ) : (
              <div className="handout-mobile-actions" role="toolbar" aria-label={`${bandName}的工具`}>
                {blockActions}
              </div>
            )
          )}
          <BottomTabs
            label="讲义台"
            className="handout-tabs"
            value={tab}
            onChange={(value) => { setExampleTarget(null); setTab(value as typeof tab) }}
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
        <SelectField label="卷子" value={draftPick} onChange={event => setDraftPaper(event.target.value)}
          options={lecturePapers.map((paper) => {
            const tag = coverageTag(coverage.get(paper.paperId))
            return { value: paper.paperId, label: `${paperShortName(paper.paperId, paper.title)}（${paper.groups.length} 组题）${tag ? `\u3000${tag}` : ''}` }
          })} />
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
      <div className="handout-focus-body hd-doc" data-hd-theme={engine.recipe().theme} ref={hostRef} />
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
      <div className="handout-focus-body handout-focus-fields hd-doc" data-hd-theme={engine.recipe().theme} ref={listRef}>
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
  { mark: 'blank', label: '挖空' }, { mark: 'b', label: '加粗' }, { mark: 'hl', label: '高亮' },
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
