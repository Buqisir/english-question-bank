// 讲义台（BUB-531 一期前半，实现单 BUB-535）。规划线程「规划最强的教辅编辑功能板块」的实现说明 impl-brief-v0。
//
// 外壳用草稿卷第二轮的共享组件：左边 SidePanel 放结构，纸上方 ObjectToolbar 操作带，右下角 ViewDock 缩放；
// 手机底部 BottomTabs 三栏（结构、纸面、设置），选中块后「改文字」进全屏专注编辑。
// 纸面本身由 HandoutEngine 直接画（见 handoutEngine.ts），React 不管纸里的 DOM。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { EditorState, TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { keymap } from 'prosemirror-keymap'
import { baseKeymap, toggleMark } from 'prosemirror-commands'
import 'prosemirror-view/style/prosemirror.css'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar.tsx'
import { ArrowDown, ArrowUp, Document, List, PageBreak, RotateCcw, Settings, Trash } from '../../icons'
import { BottomTabs } from '../../shared-ui/BottomTabs.tsx'
import { Button } from '../../shared-ui/Button.tsx'
import { ChipToggle } from '../../shared-ui/Chip.tsx'
import { Menu } from '../../shared-ui/Menu.tsx'
import { ObjectToolbar } from '../../shared-ui/ObjectToolbar.tsx'
import { SidePanel } from '../../shared-ui/SidePanel.tsx'
import { ViewDock } from '../../shared-ui/ViewDock.tsx'
import '../../shared-ui/selection.css'
import { HANDOUT_CSS, HANDOUT_PAGE, MM_TO_PX, handoutThemeVars } from '../../../../shared/handout/handoutStyles.mjs'
import { HANDOUT_LIMITS, defaultHandoutRecipe, validateHandoutRecipe, type HandoutRecipe } from '../../../../shared/handout/handoutRecipe.mjs'
import {
  HandoutConflictError, createHandoutDocument, fetchHandoutDocument, saveHandoutDocument,
} from '../../services/handout.ts'
import { HandoutEngine, type HandoutEngineState, type HandoutOutlineItem } from './handoutEngine.ts'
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

const KIND_NAMES: Record<HandoutOutlineItem['kind'], string> = { h1: '大标题', h2: '小标题', text: '正文' }

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict'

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

const EMPTY_STATE: HandoutEngineState = { outline: [], pageCount: 1, selectedId: null, canUndo: false, canRedo: false, revision: 0 }

export function HandoutEditorPage({ documentId, shellNav, onBack, onDocumentCreated }: {
  documentId: string | null
  shellNav: AppTopbarNav
  onBack: () => void
  onDocumentCreated: (id: string) => void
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
  const [tab, setTab] = useState<'outline' | 'paper' | 'settings'>('paper')
  const [focusEdit, setFocusEdit] = useState<string | null>(null)
  const [theme, setTheme] = useState<HandoutRecipe['theme']>('mist')

  // ---------- 引擎 ----------
  useLayoutEffect(() => {
    const pages = pagesRef.current
    const measure = measureRef.current
    if (!pages || !measure) return
    const engine = new HandoutEngine({
      pages, measure, editable: !narrow,
      onState: setEngineState,
      onBlockTap: () => {},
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
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [pageCount])

  // ---------- 外壳 ----------
  const selected = engineState.outline.find(item => item.id === engineState.selectedId) ?? null
  const selectedIndex = selected ? engineState.outline.indexOf(selected) : -1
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

  const outline = (
    <ol className="handout-outline" aria-label="讲义结构">
      {engineState.outline.map(item => (
        <li key={item.id}>
          <button
            type="button"
            className="handout-outline-row"
            data-kind={item.kind}
            aria-current={item.id === engineState.selectedId || undefined}
            onClick={() => {
              engine?.reveal(item.id)
              if (narrow) setTab('paper')
            }}
          >
            <span className="handout-outline-kind">{KIND_NAMES[item.kind]}</span>
            <span className="handout-outline-label">{item.label || '（空）'}</span>
            <span className="handout-outline-page">{item.page}</span>
          </button>
        </li>
      ))}
    </ol>
  )

  const blockActions = selected && engine ? (
    <>
      <div className="handout-kind-chips" role="group" aria-label="这一块是">
        {(['h1', 'h2', 'text'] as const).map(kind => (
          <ChipToggle key={kind} pressed={selected.kind === kind} onClick={() => engine.setKind(selected.id, kind)}>{KIND_NAMES[kind]}</ChipToggle>
        ))}
      </div>
      <span className="handout-band-gap" />
      {narrow ? (
        <>
          <Button tone="strong" size="sm" onClick={() => setFocusEdit(selected.id)}>改文字</Button>
          <span className="handout-band-spacer" />
          <Menu
            label="更多"
            items={[
              { key: 'up', label: '上移', disabled: selectedIndex <= 0, onSelect: () => engine.moveBlock(selected.id, -1) },
              { key: 'down', label: '下移', disabled: selectedIndex >= engineState.outline.length - 1, onSelect: () => engine.moveBlock(selected.id, 1) },
              { key: 'break', label: '从新一页开始', checked: selected.pageBreak, onSelect: () => engine.togglePageBreak(selected.id) },
            ]}
          />
        </>
      ) : (
        <>
          <Button tone="subtle" size="sm" icon={<ArrowUp size={16} aria-hidden="true" />} label="上移" disabled={selectedIndex <= 0} onClick={() => engine.moveBlock(selected.id, -1)} />
          <Button tone="subtle" size="sm" icon={<ArrowDown size={16} aria-hidden="true" />} label="下移" disabled={selectedIndex >= engineState.outline.length - 1} onClick={() => engine.moveBlock(selected.id, 1)} />
          <Button tone="subtle" size="sm" icon={<PageBreak size={16} aria-hidden="true" />} label={selected.pageBreak ? '不再从新一页开始' : '从新一页开始'} aria-pressed={selected.pageBreak} onClick={() => engine.togglePageBreak(selected.id)} />
        </>
      )}
      <Button tone="subtle" size="sm" icon={<Trash size={16} aria-hidden="true" />} label="删除这一块" onClick={() => engine.removeBlock(selected.id)} />
    </>
  ) : null

  const band = (
    <ObjectToolbar label={selected ? `${KIND_NAMES[selected.kind]}的工具` : '讲义概况'} placement="band" className="handout-band">
      {selected ? (
        <>
          <span className="handout-band-name">{KIND_NAMES[selected.kind]}</span>
          {blockActions}
        </>
      ) : (
        <span className="handout-band-summary">{`${engineState.outline.length} 块 · ${pageCount} 页`}</span>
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
      <p className="handout-settings-note">页面设置、学生版 / 老师版、导出 PDF 在第 4 步做。</p>
    </div>
  )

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
          </SidePanel>
        )}
        <div className="handout-column" ref={columnRef}>
          {!narrow && (
            <div className="handout-band-row">
              {!outlineOpen && <Button tone="subtle" size="sm" icon={<List size={16} aria-hidden="true" />} label="打开结构" onClick={() => setOutlineOpen(true)} />}
              {band}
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
        {/* 量高度的容器：不缩放、版心宽、看不见。 */}
        <div className="handout-measure hd-doc" aria-hidden="true">
          <div ref={measureRef} />
        </div>
      </main>
      {narrow && loadState === 'ready' && (
        <>
          {tab === 'outline' && (
            <div className="handout-mobile-panel" role="region" aria-label="结构">
              <p className="handout-mobile-panel-title">{`结构 · ${engineState.outline.length} 块 · ${pageCount} 页`}</p>
              {outline}
            </div>
          )}
          {tab === 'settings' && (
            <div className="handout-mobile-panel" role="region" aria-label="设置">{settings}</div>
          )}
          {tab === 'paper' && selected && (
            <div className="handout-mobile-actions" role="toolbar" aria-label={`${KIND_NAMES[selected.kind]}的工具`}>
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
              { value: 'settings', label: '设置', icon: Settings },
            ]}
          />
        </>
      )}
      {focusEdit && engine && (
        <FocusEditor
          key={focusEdit}
          engine={engine}
          blockId={focusEdit}
          onSwitch={setFocusEdit}
          onClose={() => setFocusEdit(null)}
        />
      )}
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
  useLayoutEffect(() => {
    const host = hostRef.current
    const block = engine.blockOf(blockId)
    if (!host || !block) return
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
    return () => {
      if (view) engine.replaceBlockDoc(blockId, view.state.doc)
      view?.destroy()
      view = null
    }
  }, [engine, blockId, onSwitch])
  return (
    <div className="handout-focus" role="dialog" aria-modal="true" aria-label="改文字">
      <div className="handout-focus-bar">
        <span className="handout-focus-title">改文字</span>
        <Button tone="strong" size="sm" onClick={onClose}>完成</Button>
      </div>
      <div className="handout-focus-body hd-doc" ref={hostRef} />
    </div>
  )
}
