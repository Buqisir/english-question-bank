// 课件台（规格第 1 节第 3–8 条）：左边页面缩略图，中间清华编辑器，顶栏撤销、重做、答案、放映、导出。
// 本文件由 DeckPage 按需加载；编辑器代码块只在这里进来（窄屏和首页、题组详情页都不下载）。
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar.tsx'
import { Copy, Download, Eye, Plus, Presentation, RefreshCw, RotateCcw, Trash, ArrowUp, ArrowDown } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { ChipToggle } from '../../shared-ui/Chip.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { Menu } from '../../shared-ui/Menu.tsx'
import { Toast, type ToastKind } from '../../shared-ui/Toast.tsx'
import { DECK_PAGE_KIND_LABELS, createBlankPage, createTextPage, deckPageKindOptions, generatePagesOfKind, regenerateDeckPage } from '../../../../shared/deck/generate.mjs'
import { explainSteps, hiddenAtStep, newDeckPageId } from '../../../../shared/deck/recipe.mjs'
import type { DeckPage, DeckPageKind, DeckRecipeV1 } from '../../../../shared/deck/recipe.d.mts'
import type { DeckSource } from '../../../../shared/deck/source.d.mts'
import DeckEditorCanvas from './openmaic/DeckEditorCanvas.tsx'
import DeckSlideView from './openmaic/DeckSlideView.tsx'
import {
  DECK_EMPTY_SELECTION, applyDeckTransaction, canRedoDeck, canUndoDeck, createDeckPageHistory, currentDeckSlide,
  redoDeck, undoDeck, type DeckPageHistory,
} from './openmaic/history.ts'
import type { DeckEditorSelection, DeckEditorTransaction } from './openmaic/DeckEditorCanvas.tsx'
import { createDeckSaver, hasUnsavedDeck } from './deckAutosave.ts'
import { deckMeasure, deckQrImage, hiddenWhenAnswersShown, knownDeckQrImage } from './deckRecipe.ts'
import { exportAndDownloadDeck } from './deckExport.ts'
import { DeckSlideshow } from './DeckSlideshow.tsx'

// 缩略图：没改的页 slide 和答案 id 引用不变，memo 后打字时只重画正在改的那一页。
const DeckThumbView = memo(DeckSlideView)
import '../../shared-ui/selection.css'

type PageMeta = Omit<DeckPage, 'slide'>
type WorkPage = { key: string; meta: PageMeta; history: DeckPageHistory }

const TITLE_MAX = 60

let keySeed = 0
const nextKey = () => `p${++keySeed}`

function toWorkPage(page: DeckPage): WorkPage {
  const { slide, ...meta } = page
  return { key: nextKey(), meta, history: createDeckPageHistory(slide) }
}

function toDeckPage(page: WorkPage): DeckPage {
  return { ...page.meta, slide: currentDeckSlide(page.history) }
}

function isTyping(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return Boolean(element && (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName)))
}

type ToastState = { message: string; kind: ToastKind; undo?: () => void; token: number }
type Pending = { kind: 'regenerate'; key: string } | null

export type DeckWorkbenchProps = {
  source: DeckSource
  initialRecipe: DeckRecipeV1
  /** 刚生成的：马上存一份（盖掉上次的）。 */
  saveFresh: boolean
  storeKey: string
  shellNav: AppTopbarNav
  onBack: () => void
  /** 每次存到本机后把最新配方交回去：宽窄切换时窄屏预览、导出和重新挂载的课件台都用这一份。 */
  onSaved?: (recipe: DeckRecipeV1) => void
}

export default function DeckWorkbench({ source, initialRecipe, saveFresh, storeKey, shellNav, onBack, onSaved }: DeckWorkbenchProps) {
  const [title, setTitle] = useState(initialRecipe.title)
  const [pages, setPages] = useState<WorkPage[]>(() => initialRecipe.pages.map(toWorkPage))
  const [currentKey, setCurrentKey] = useState(() => pages[0]?.key ?? '')
  const [selection, setSelection] = useState<DeckEditorSelection>(DECK_EMPTY_SELECTION)
  const [showAnswers, setShowAnswers] = useState(false)
  const [explaining, setExplaining] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [pending, setPending] = useState<Pending>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const [presentFrom, setPresentFrom] = useState<number | null>(null)
  const [exporting, setExporting] = useState(false)
  const railRef = useRef<HTMLOListElement | null>(null)
  const toastSeed = useRef(0)

  const currentIndex = Math.max(0, pages.findIndex(page => page.key === currentKey))
  const current = pages[currentIndex]

  const say = useCallback((message: string, kind: ToastKind = 'info', undo?: () => void) => {
    toastSeed.current += 1
    setToast({ message, kind, undo, token: toastSeed.current })
  }, [])

  const recipe = useMemo<DeckRecipeV1>(() => ({
    schemaVersion: 1,
    tool: 'deck',
    title,
    source: initialRecipe.source,
    pages: pages.map(toDeckPage),
  }), [title, pages, initialRecipe.source])

  // 本机自动保存：停手 0.6 秒存一次；离开页面时把最后一版存掉。超限、写不进去各说一次，存上之前不重复。
  // 刚生成的、上一次没写进去的，一打开就当没存过，马上去存。
  const [onDisk] = useState(() => saveFresh || hasUnsavedDeck(storeKey) ? null : recipe)
  const [saver] = useState(() => createDeckSaver(storeKey, onDisk))
  const handed = useRef(onDisk)
  const lastProblem = useRef<string | null>(null)
  const onSavedRef = useRef(onSaved)
  useEffect(() => { onSavedRef.current = onSaved }, [onSaved])
  useEffect(() => {
    if (handed.current === recipe) return
    handed.current = recipe
    saver.autosave.change(recipe)
  }, [recipe, saver])
  useEffect(() => saver.open({
    onSaved: saved => onSavedRef.current?.(saved),
    onProblem(message) {
      if (message && lastProblem.current !== message) say(message, 'error')
      lastProblem.current = message
    },
  }), [saver, say])

  const selectPage = useCallback((key: string) => {
    setCurrentKey(key)
    setSelection(DECK_EMPTY_SELECTION)
  }, [])

  const updateCurrent = useCallback((change: (history: DeckPageHistory) => DeckPageHistory) => {
    setPages(all => all.map(page => page.key === currentKey ? { ...page, history: change(page.history) } : page))
  }, [currentKey])

  const onTransaction = useCallback((transaction: DeckEditorTransaction) => {
    updateCurrent(history => applyDeckTransaction(history, transaction))
  }, [updateCurrent])
  const undo = useCallback(() => { setSelection(DECK_EMPTY_SELECTION); updateCurrent(undoDeck) }, [updateCurrent])
  const redo = useCallback(() => { setSelection(DECK_EMPTY_SELECTION); updateCurrent(redoDeck) }, [updateCurrent])

  // Ctrl/⌘+Z 撤销，Shift+Ctrl/⌘+Z 或 Ctrl+Y 重做；正在打字时不拦（规格第 4 节第 5 条）。
  const modalOpen = addOpen || pending !== null || presentFrom !== null
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (modalOpen || !(event.metaKey || event.ctrlKey) || event.altKey || isTyping(event.target)) return
      const key = event.key.toLowerCase()
      if (key === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo() }
      else if (key === 'y' && event.ctrlKey && !event.metaKey) { event.preventDefault(); redo() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [modalOpen, undo, redo])

  const insertAfterCurrent = useCallback((added: DeckPage[]) => {
    if (!added.length) return
    const work = added.map(toWorkPage)
    setPages(all => {
      const at = all.findIndex(page => page.key === currentKey)
      return [...all.slice(0, at + 1), ...work, ...all.slice(at + 1)]
    })
    selectPage(work[0].key)
  }, [currentKey, selectPage])

  const addKind = async (kind: DeckPageKind) => {
    setAddOpen(false)
    if (kind === 'text') insertAfterCurrent([createTextPage()])
    else if (kind === 'blank') insertAfterCurrent([createBlankPage()])
    else {
      const qrImage = kind === 'qr' ? await deckQrImage(source) : null
      insertAfterCurrent(generatePagesOfKind(source, kind, { measure: deckMeasure(), qrImage }))
    }
  }

  const move = (delta: -1 | 1) => setPages(all => {
    const from = all.findIndex(page => page.key === currentKey)
    const to = from + delta
    if (from < 0 || to < 0 || to >= all.length) return all
    const next = all.slice()
    const [page] = next.splice(from, 1)
    next.splice(to, 0, page)
    return next
  })

  const duplicate = () => {
    if (!current) return
    const id = newDeckPageId()
    const slide = currentDeckSlide(current.history)
    insertAfterCurrent([{ ...current.meta, id, slide: { ...slide, id } }])
  }

  const removePage = (key: string) => {
    const at = pages.findIndex(page => page.key === key)
    if (at < 0 || pages.length < 2) return
    const removed = pages[at]
    setPages(all => all.filter(page => page.key !== key))
    selectPage(pages[at + 1]?.key ?? pages[at - 1].key)
    say(`已删除第 ${at + 1} 页`, 'undo', () => {
      setPages(all => [...all.slice(0, at), removed, ...all.slice(at)])
      selectPage(removed.key)
    })
  }

  const regenerate = async (key: string) => {
    const at = pages.findIndex(page => page.key === key)
    if (at < 0) return
    const before = pages[at]
    const qrImage = before.meta.kind === 'qr' ? await deckQrImage(source) : null
    const fresh = regenerateDeckPage(source, toDeckPage(before), { measure: deckMeasure(), qrImage })
    if (!fresh) { say('这一页在题库里已经没有对应的内容', 'error'); return }
    const after = { ...toWorkPage(fresh), key: before.key }
    setPages(all => all.map(page => page.key === key ? after : page))
    setSelection(DECK_EMPTY_SELECTION)
    say(`已重新生成第 ${at + 1} 页`, 'undo', () => {
      setPages(all => all.map(page => page.key === key ? before : page))
      setSelection(DECK_EMPTY_SELECTION)
    })
  }

  const runExport = async () => {
    setExporting(true)
    try {
      const result = await exportAndDownloadDeck(recipe)
      say(result.shownAnswers > 0 ? `已导出，有 ${result.shownAnswers} 处答案改为直接显示` : `已导出 ${result.fileName}`, result.shownAnswers > 0 ? 'info' : 'success')
    } catch {
      say('没导出成功，再试一次', 'error')
    } finally {
      setExporting(false)
    }
  }

  // 缩略图栏：上下键选页，Delete / Backspace 直接删页（可撤销，和草稿卷删题一样）。
  const onRailKeyDown = (event: ReactKeyboardEvent<HTMLOListElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = pages[currentIndex + (event.key === 'ArrowDown' ? 1 : -1)]
      if (!next) return
      selectPage(next.key)
      railRef.current?.querySelector<HTMLButtonElement>(`[data-page-key="${next.key}"]`)?.focus()
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && pages.length > 1 && current) {
      event.preventDefault()
      const next = pages[currentIndex + 1] ?? pages[currentIndex - 1]
      removePage(current.key)
      if (next) requestAnimationFrame(() => railRef.current?.querySelector<HTMLButtonElement>(`[data-page-key="${next.key}"]`)?.focus())
    }
  }

  // 选中的缩略图滚到看得见的地方。
  useEffect(() => {
    railRef.current?.querySelector(`[data-page-key="${currentKey}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [currentKey])

  const addOptions = useMemo(() => deckPageKindOptions(source, { measure: deckMeasure(), qrImage: knownDeckQrImage(source) }), [source])
  const hiddenOf = (page: WorkPage) => showAnswers ? hiddenWhenAnswersShown(toDeckPage(page)) : page.meta.answerElementIds
  const slide = current ? currentDeckSlide(current.history) : null
  // 每题一页的四张讲解卡占同一个地方：显示答案时挑一项，画布停在放映讲到这一项的样子，这张卡和它的箭头就能改。
  const explains = current && showAnswers ? explainSteps(toDeckPage(current)) : []
  const explained = explains.find(item => item.label === explaining) ?? explains.at(-1)
  const hiddenOnStage = current && explained ? hiddenAtStep(toDeckPage(current), explained.step) : current && hiddenOf(current)
  const pendingIndex = pending ? pages.findIndex(page => page.key === pending.key) : -1

  const actions = (
    <div className="deck-actions">
      <Button size="sm" tone="quiet" icon={<RotateCcw size={16} />} label="撤销" title="撤销（Ctrl+Z）"
        disabled={!current || !canUndoDeck(current.history)} onClick={undo} data-deck-action="undo" />
      <Button size="sm" tone="quiet" icon={<RotateCcw size={16} className="deck-icon-mirror" />} label="重做" title="重做（Ctrl+Shift+Z）"
        disabled={!current || !canRedoDeck(current.history)} onClick={redo} data-deck-action="redo" />
      <Button size="sm" tone="quiet" icon={<Eye size={16} variant={showAnswers ? 'fill' : 'line'} />} selected={showAnswers} aria-pressed={showAnswers}
        onClick={() => setShowAnswers(on => !on)} data-deck-action="answers">
        {showAnswers ? '藏起答案' : '显示答案'}
      </Button>
      <Button size="sm" tone="strong" icon={<Presentation size={16} />} onClick={() => setPresentFrom(currentIndex)} data-deck-action="present">
        放映
      </Button>
      <Button size="sm" tone="primary" icon={<Download size={16} />} busy={exporting} onClick={() => void runExport()} data-deck-action="export">
        导出 PPT
      </Button>
    </div>
  )

  return (
    <div className="app-shell deck-page deck-workbench-shell">
      <AppTopbar
        {...shellNav}
        variant="sub"
        pageTitle={title}
        pageTitleEditable
        pageTitleMaxLength={TITLE_MAX}
        onPageTitleChange={next => setTitle(next.trim().slice(0, TITLE_MAX) || title)}
        onBack={onBack}
        backLabel="返回这组题"
        actionsSlot={actions}
      />
      <main className="deck-workbench">
        <h1 className="visually-hidden">{title}</h1>
        <nav className="deck-rail" aria-label="页面">
          <ol ref={railRef} className="deck-rail-list" onKeyDown={onRailKeyDown}>
            {pages.map((page, index) => (
              <li key={page.key}>
                <button
                  type="button"
                  className="deck-thumb eqb-selectable"
                  data-page-key={page.key}
                  data-selected={page.key === currentKey ? 'true' : undefined}
                  aria-current={page.key === currentKey ? 'true' : undefined}
                  aria-label={`第 ${index + 1} 页 · ${DECK_PAGE_KIND_LABELS[page.meta.kind]}`}
                  tabIndex={page.key === currentKey ? 0 : -1}
                  onClick={() => selectPage(page.key)}
                >
                  <span className="deck-thumb-no" aria-hidden="true">{index + 1}</span>
                  <span className="deck-thumb-frame" aria-hidden="true">
                    <DeckThumbView slide={currentDeckSlide(page.history)} hiddenElementIds={hiddenOf(page)} />
                  </span>
                </button>
              </li>
            ))}
          </ol>
          <div className="deck-rail-tools">
            <Button size="sm" tone="strong" icon={<Plus size={16} />} onClick={() => setAddOpen(true)} aria-haspopup="dialog" data-deck-action="add">
              加一页
            </Button>
            <div className="deck-rail-page-tools" role="group" aria-label="这一页">
              <Button size="sm" tone="subtle" icon={<ArrowUp size={16} />} label="上移" disabled={currentIndex === 0} onClick={() => move(-1)} />
              <Button size="sm" tone="subtle" icon={<ArrowDown size={16} />} label="下移" disabled={currentIndex >= pages.length - 1} onClick={() => move(1)} />
              <Button size="sm" tone="subtle" icon={<Copy size={16} />} label="复制这一页" onClick={duplicate} data-deck-action="duplicate" />
              <Menu
                label="这一页的更多操作"
                align="start"
                triggerSize="sm"
                items={[
                  {
                    key: 'regenerate', label: '重新生成这一页', icon: <RefreshCw size={16} aria-hidden="true" />,
                    disabled: !current?.meta.origin,
                    onSelect: () => current && setPending({ kind: 'regenerate', key: current.key }),
                  },
                  {
                    key: 'delete', label: '删除这一页', icon: <Trash size={16} aria-hidden="true" />, tone: 'danger',
                    disabled: pages.length < 2,
                    onSelect: () => current && removePage(current.key),
                  },
                ]}
              />
            </div>
          </div>
        </nav>
        <section className="deck-stage" aria-label="编辑这一页">
          {explained && (
            <div className="deck-stage-explains" role="group" aria-label="看哪一项的讲解">
              {explains.map(item => (
                <ChipToggle key={item.label} pressed={item === explained} data-deck-explain={item.label}
                  onClick={() => { setExplaining(item.label); setSelection(DECK_EMPTY_SELECTION) }}>
                  讲 {item.label}
                </ChipToggle>
              ))}
            </div>
          )}
          {current && slide && (
            <DeckEditorCanvas
              key={current.key}
              className="deck-stage-canvas"
              slide={slide}
              selection={selection}
              onSelectionChange={setSelection}
              onTransaction={onTransaction}
              hiddenElementIds={hiddenOnStage}
            />
          )}
        </section>
      </main>

      <Dialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        size="md"
        title="加一页"
        closeOnBackdrop
        bodyClassName="deck-add-body"
      >
        <ul className="deck-add-list">
          {addOptions.map(option => (
            <li key={option.kind}>
              <button type="button" className="deck-add-item" onClick={() => void addKind(option.kind)} data-deck-add={option.kind}>
                <span>{option.label}</span>
                <span className="deck-add-count">{option.pageCount} 页</span>
              </button>
            </li>
          ))}
          {(['text', 'blank'] as const).map(kind => (
            <li key={kind}>
              <button type="button" className="deck-add-item" onClick={() => void addKind(kind)} data-deck-add={kind}>
                <span>{DECK_PAGE_KIND_LABELS[kind]}</span>
              </button>
            </li>
          ))}
        </ul>
      </Dialog>

      <Dialog
        open={pending !== null}
        onClose={() => setPending(null)}
        tone="alert"
        size="sm"
        title={`把第 ${pendingIndex + 1} 页恢复成刚生成的样子？`}
        description="这一页上改过的地方会还原"
        cancel={{ label: '取消', onClick: () => setPending(null) }}
        confirm={{
          label: '重新生成',
          onClick: () => {
            if (pending) void regenerate(pending.key)
            setPending(null)
          },
        }}
      />

      {presentFrom !== null && (
        <DeckSlideshow pages={recipe.pages} startIndex={presentFrom} onClose={index => { setPresentFrom(null); const page = pages[index]; if (page) selectPage(page.key) }} />
      )}

      <Toast
        message={toast?.message ?? null}
        token={toast?.token}
        kind={toast?.kind}
        duration={toast?.kind === 'error' ? 6000 : 5000}
        action={toast?.undo ? { label: '撤销', onClick: () => { toast.undo?.(); setToast(null) } } : undefined}
        onClose={() => setToast(null)}
      />
    </div>
  )
}
