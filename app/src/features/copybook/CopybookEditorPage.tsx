// 字帖编辑器（1 期 A）。Paper in the middle, materials on the left, the
// selected block's layout on the right (prototype approved 2026-12-10, plan
// doc 「老师衡水体字帖编辑器与老师工具箱规划」). On a phone the paper takes the
// screen and both panels live in one docked bottom sheet.
//
// The recipe is the only state that matters: layoutCopybook turns it into
// pages, the shared HTML renderer draws them, and the same recipe goes to the
// server for the PDF.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar.tsx'
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronUp, Printer, Trash } from '../../icons'
import { shortPaperName } from '../../concierge/paperShortName.ts'
import { sortByPaperOrder } from '../../domain/groupDisplayName.ts'
import { Button } from '../../shared-ui/Button.tsx'
import { ChipToggle } from '../../shared-ui/Chip.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { DockedSheet, type DockedSheetSnap } from '../../shared-ui/DockedSheet.tsx'
import { Menu } from '../../shared-ui/Menu.tsx'
import { TextAreaField, TextField } from '../../shared-ui/Field.tsx'
import { OptionSelectField, type ChoiceOption } from '../../shared-ui/OptionField.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Toast } from '../../shared-ui/Toast.tsx'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader.ts'
import { fetchQuestionGroups } from '../../services/questionGroups.ts'
import { listVocabularyStudents, type VocabularyStudentDto } from '../../services/vocabulary.ts'
import type { QuestionGroupCard } from '../../domain/questionBank.ts'
import {
  COPYBOOK_DAY_NAMES, COPYBOOK_LIMITS, copybookSentences, copybookWords, createCopybookBlock, defaultCopybookRecipe, validateCopybookRecipe,
  type CopybookBlock, type CopybookRecipe,
} from '../../../../shared/copybook/copybookRecipe.mjs'
import { blockDays, blockLineCount, bookletSides, layoutCopybook } from '../../../../shared/copybook/copybookLayout.mjs'
import { connectiveBlanks, everyNthBlanks, remapBlanks } from '../../../../shared/copybook/copybookCloze.mjs'
import { COPYBOOK_FONTS } from '../../../../shared/copybook/copybookFonts.mjs'
import {
  WorkshopConflictError, createCopybookDocument, downloadCopybookPdf, fetchCopybookDocument, saveCopybookDocument,
} from '../../services/copybook.ts'
import { newIntent } from '../../services/createOnce.ts'
import { alignIndexes, wordCores } from '../../../../shared/copybook/copybookBankText.mjs'
import {
  blockFieldsFromPreset, fetchPaperMaterials, freshPresetFor, primaryMaterials,
  type CopybookMaterial, type CopybookMaterialPreset,
} from './copybookBankMaterials.ts'
import { CopybookPaper } from './CopybookPaper.tsx'
import './copybookEditor.css'

const LAYOUT_NAMES: Record<CopybookBlock['layout'], string> = {
  trace: '描红', copy: '临摹', write: '抄写', recall: '默写', cloze: '挖空', sentences: '逐句', fade: '渐隐',
}
const SAVE_DELAY_MS = 800

type Option<T extends string> = readonly [T, string]
// 基础 four stay as phase 1 showed them; the phase 2 layouts sit in their own row.
const BASIC_LAYOUTS: Option<CopybookBlock['layout']>[] = [['trace', '描红'], ['copy', '临摹'], ['write', '抄写'], ['recall', '默写']]
const ADVANCED_LAYOUTS: Option<CopybookBlock['layout']>[] = [['cloze', '挖空'], ['sentences', '逐句'], ['fade', '渐隐']]
const LAYOUT_OPTIONS = [...BASIC_LAYOUTS, ...ADVANCED_LAYOUTS]
const HINT_OPTIONS: Option<CopybookBlock['hint']>[] = [['none', '不提示'], ['first', '首字母']]
const STEP_OPTIONS: Option<CopybookBlock['steps']>[] = [['model', '范字 · 空行'], ['modelTrace', '范字 · 描 · 空行']]
type TimerValue = 'off' | 'record' | '10' | '15' | '20' | '30'
const TIMER_OPTIONS: ChoiceOption<TimerValue>[] = [
  { value: 'off', label: '不限时' }, { value: 'record', label: '只记用时' }, { value: '10', label: '10 分钟' },
  { value: '15', label: '15 分钟' }, { value: '20', label: '20 分钟' }, { value: '30', label: '30 分钟' },
]
const WEEK_OPTIONS: ChoiceOption<'sheet' | 'week'>[] = [{ value: 'sheet', label: '一张' }, { value: 'week', label: '一周练字册' }]
const FOLD_OPTIONS: ChoiceOption<CopybookRecipe['paper']['fold']>[] = [{ value: 'none', label: 'A4 单页' }, { value: 'a3', label: 'A3 对折小册' }]
const ANSWER_OPTIONS: ChoiceOption<'on' | 'off'>[] = [{ value: 'on', label: '最后印一页' }, { value: 'off', label: '不印' }]
const DAY_OPTIONS: ChoiceOption<string>[] = COPYBOOK_DAY_NAMES.map((name, index) => ({ value: String(index + 1), label: name }))
const RULE_OPTIONS: Option<CopybookBlock['rule']>[] = [['four', '四线格'], ['single', '单横线']]
const SIZE_OPTIONS: Option<CopybookBlock['size']>[] = [['exam', '考场'], ['standard', '标准'], ['large', '大字']]
const INK_OPTIONS: Option<CopybookBlock['ink']>[] = [['grey', '灰'], ['red', '浅红']]
const SHEET_OPTIONS: Option<CopybookBlock['sheet']>[] = [['guangdong', '广东式'], ['national', '全国式']]
const FONT_OPTIONS = Object.values(COPYBOOK_FONTS).map(font => [font.key, font.label] as const)

function ChipGroup<T extends string>({ label, options, value, onChange }: {
  label: string
  options: readonly Option<T>[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <div className="copybook-option" role="group" aria-label={label}>
      <p className="copybook-option-label">{label}</p>
      <div className="copybook-chips">
        {options.map(([key, name]) => (
          <ChipToggle key={key} pressed={value === key} onClick={() => onChange(key)}>{name}</ChipToggle>
        ))}
      </div>
    </div>
  )
}

function blockLabel(block: CopybookBlock) {
  const source = block.source.kind === 'bank' ? block.source.label || '题库' : '自己输入'
  return `${source} · ${LAYOUT_NAMES[block.layout]}`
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

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error'

/** 「⋯ 做成字帖」 opens the editor with where it came from: a paper, and maybe one group of it. */
export type CopybookSourcePreset = { paperId: string; groupId: string | null }

/** At most this many papers are read to check a saved copybook's sources (one slice each). */
const SOURCE_CHECK_PAPERS = 6

type StaleBlock = { blockId: string; fields: Partial<CopybookBlock> }

/**
 * 换成新版时，块上按词序号存的标记（挖空 blanks、答案位 answerWords、逐句 picks，配方 v2 的字段）
 * 跟着文字走：按词对齐迁到新文字，对不上的清掉。新素材自带答案位时用新的。
 * 选句序号要和版式线程的 copybookSentences 同一切法；这里还没有它，文字一变就清掉选句（计入 dropped）。
 */
function migrateBlockMarks(block: CopybookBlock, fields: Partial<CopybookBlock>) {
  const marks = block as CopybookBlock & { blanks?: number[] | null; answerWords?: number[] | null; picks?: number[] | null; variant?: string | null }
  const next: Record<string, number[] | string | null> = {}
  let dropped = 0
  if (typeof fields.text !== 'string' || fields.text === block.text) return { fields: next, dropped }
  const before = wordCores(block.text)
  const after = wordCores(fields.text)
  for (const key of ['blanks', 'answerWords'] as const) {
    if (key === 'answerWords' && 'answerWords' in fields) continue
    const old = marks[key]
    if (!Array.isArray(old) || !old.length) continue
    const result = alignIndexes(before, after, old)
    next[key] = result.indexes
    if (key === 'blanks') {
      dropped += result.dropped
      // A/B 卷是按规则挖的空；挖空丢了就不再是那一套，标记清掉。
      if (result.dropped && marks.variant) next.variant = null
    }
  }
  if (Array.isArray(marks.picks) && marks.picks.length) {
    // 版式线程约定：picks 清成 null（= 全部句子）。变基到 v2 后改成按 copybookSentences 对齐迁移。
    dropped += marks.picks.length
    next.picks = null
  }
  return { fields: next as Partial<CopybookBlock>, dropped }
}

export type CopybookEditorPageProps = {
  documentId: string | null
  /** From a group or paper page; used once, for a new copybook only. */
  sourcePreset?: CopybookSourcePreset | null
  /** The preset has been used: the address should drop it. */
  onSourcePresetUsed?: () => void
  shellNav: AppTopbarNav
  onBack: () => void
  /** A new document got its id: the address should carry it from now on. */
  onDocumentCreated: (documentId: string) => void
}

export function CopybookEditorPage({ documentId, sourcePreset = null, onSourcePresetUsed, shellNav, onBack, onDocumentCreated }: CopybookEditorPageProps) {
  // A preset only starts a new copybook; an open saved one ignores it.
  const preset = documentId ? null : sourcePreset
  const [recipe, setRecipe] = useState<CopybookRecipe>(() => defaultCopybookRecipe())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'missing' | 'failed'>(documentId ? 'loading' : 'ready')
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [toast, setToast] = useState<{ message: string; kind: 'success' | 'info' | 'error'; token: number } | null>(null)
  const [printing, setPrinting] = useState(false)
  const [sheetSnap, setSheetSnap] = useState<DockedSheetSnap>(preset && !preset.groupId ? 'half' : 'peek')
  const [sheetPanel, setSheetPanel] = useState<'style' | 'source'>(preset ? 'source' : 'style')
  // 面板收着时两个入口都不算开着（BUB-642）。
  const openSheetPanel = sheetSnap === 'peek' ? null : sheetPanel
  const narrow = useNarrow()
  const savedDoc = useRef<{ id: string; revision: number } | null>(null)
  const latest = useRef(recipe)
  /** The recipe the server holds for savedDoc, so print can tell whether the screen is saved. */
  const savedRecipe = useRef<CopybookRecipe | null>(null)
  const nextBlockNumber = useRef(1)
  const say = useCallback((message: string, kind: 'success' | 'info' | 'error' = 'info') => {
    setToast({ message, kind, token: Date.now() })
  }, [])

  // Open a saved copybook.
  useEffect(() => {
    if (!documentId || savedDoc.current?.id === documentId) return
    let cancelled = false
    fetchCopybookDocument(documentId).then((document) => {
      if (cancelled) return
      const { recipe: loaded } = validateCopybookRecipe(document.recipe)
      savedDoc.current = { id: document.id, revision: document.revision }
      nextBlockNumber.current = loaded.blocks.length + 1
      latest.current = loaded
      savedRecipe.current = loaded
      setRecipe(loaded)
      setSelectedId(loaded.blocks[0]?.id ?? null)
      setLoadState('ready')
      setSaveState('saved')
    }).catch((error: unknown) => {
      if (cancelled) return
      const status = (error as { status?: number } | null)?.status
      setLoadState(status === 404 ? 'missing' : 'failed')
    })
    return () => { cancelled = true }
  }, [documentId])

  // 原文已更新: a saved copybook made from the question bank reads each of its
  // papers once (one slice for the groups it uses, at most SOURCE_CHECK_PAPERS
  // papers) and compares each block's body fingerprint with the paper as it is
  // now. Blocks whose paper was repaired can be swapped to the new text in one
  // click; their layout stays. Nothing is checked for new copybooks.
  const [stale, setStale] = useState<StaleBlock[]>([])
  const checkedDocument = useRef<string | null>(null)
  useEffect(() => {
    if (loadState !== 'ready' || !savedDoc.current || checkedDocument.current === savedDoc.current.id || !savedRecipe.current) return
    checkedDocument.current = savedDoc.current.id
    const byPaper = new Map<string, CopybookBlock[]>()
    for (const block of savedRecipe.current.blocks) {
      const source = block.source
      if (source.kind !== 'bank' || !source.paperId || !source.groupId || !source.anchor || !source.fingerprint) continue
      byPaper.set(source.paperId, [...(byPaper.get(source.paperId) ?? []), block])
    }
    if (!byPaper.size) return
    const controller = new AbortController()
    void Promise.all([...byPaper.entries()].slice(0, SOURCE_CHECK_PAPERS).map(async ([paperId, blocks]) => {
      const groupIds = [...new Set(blocks.map(block => (block.source.kind === 'bank' ? block.source.groupId : null)).filter((id): id is string => Boolean(id)))]
      const result = await fetchPaperMaterials(paperId, groupIds, controller.signal).catch(() => null)
      if (!result) return []
      return blocks.flatMap((block): StaleBlock[] => {
        if (block.source.kind !== 'bank') return []
        const fresh = freshPresetFor(result.materials, block.source.groupId as string, block.source.anchor as string)
        if (!fresh || !fresh.preset.fingerprint || fresh.preset.fingerprint === block.source.fingerprint) return []
        const name = block.source.label.split(' · ')[0] || ''
        const { text, starter, source, answerWords } = blockFieldsFromPreset(fresh.item, fresh.preset, { paperId, name, paperVersion: result.paperVersion }) as Partial<CopybookBlock> & { answerWords?: number[] }
        return [{ blockId: block.id, fields: { text, starter, source: source && { ...source, label: block.source.label }, ...(answerWords && { answerWords }) } as Partial<CopybookBlock> }]
      })
    })).then((lists) => { if (!controller.signal.aborted) setStale(lists.flat()) })
    // Aborted before it finished (StrictMode's double effect): let the next run check again.
    return () => { controller.abort(); checkedDocument.current = null }
  }, [loadState])

  // The paper's serif (printed text, Chinese prompts) uses the site's paper fonts.
  useEffect(() => { void ensurePaperFonts(recipe).catch(() => undefined) }, [recipe])

  const layout = useMemo(() => layoutCopybook(recipe, { preview: true }), [recipe])
  // The answer page shows after the copybook's own pages, as it prints.
  const previewLayout = useMemo(() => ({ ...layout, pages: [...layout.pages, ...layout.answerPages] }), [layout])

  // Save shortly after each change: create on the first change, then PUT
  // with the revision we last saw. One request at a time: a change made while
  // a save is in flight waits and goes out right after it, so a slow first
  // POST never creates a second document and two PUTs never share a
  // revision. A conflict keeps the teacher's version and says so.
  const pendingSave = useRef<number | null>(null)
  const saving = useRef(false)
  const queuedSave = useRef<CopybookRecipe | null>(null)
  // 这次编辑新建字帖用的标记：首存没收到回信时，下一次存还是同一份，不多建。
  const [createIntent] = useState(newIntent)
  const saveNow = useCallback(async function run(current: CopybookRecipe): Promise<void> {
    if (saving.current) { queuedSave.current = current; return }
    saving.current = true
    setSaveState('saving')
    try {
      if (!savedDoc.current) {
        const { document: created, replayed } = await createCopybookDocument(current, createIntent)
        savedDoc.current = { id: created.id, revision: created.revision }
        onDocumentCreated(created.id)
        // 拿回的是上一次建好的那份（那次的回信丢了），里面可能还是旧内容：接着把现在的存上去。
        if (replayed) { queuedSave.current ??= current; return }
      } else {
        const saved = await saveCopybookDocument(savedDoc.current.id, current, savedDoc.current.revision)
        savedDoc.current = { id: saved.id, revision: saved.revision }
      }
      savedRecipe.current = current
      // 已保存 only when nothing newer is waiting (queued, or still in its delay).
      if (!queuedSave.current && !pendingSave.current && latest.current === current) setSaveState('saved')
    } catch (error) {
      if (error instanceof WorkshopConflictError) {
        savedDoc.current = { id: error.document.id, revision: error.document.revision }
        say('另一处的修改已被这里覆盖', 'info')
        queuedSave.current ??= current
      } else {
        setSaveState('error')
      }
    } finally {
      saving.current = false
      const next = queuedSave.current
      queuedSave.current = null
      if (next) void run(next)
    }
  }, [createIntent, onDocumentCreated, say])

  // While a saved copybook is still loading, nothing edits: an edit would start a new one.
  const change = useCallback((next: (current: CopybookRecipe) => CopybookRecipe) => {
    if (loadState !== 'ready') return
    const updated = next(latest.current)
    if (updated === latest.current) return
    latest.current = updated
    setRecipe(updated)
    setSaveState('dirty')
    if (pendingSave.current) window.clearTimeout(pendingSave.current)
    pendingSave.current = window.setTimeout(() => { pendingSave.current = null; void saveNow(updated) }, SAVE_DELAY_MS)
  }, [saveNow, loadState])
  useEffect(() => () => { if (pendingSave.current) window.clearTimeout(pendingSave.current) }, [])

  const selected = recipe.blocks.find(block => block.id === selectedId) ?? null
  const patchBlock = (id: string, fields: Partial<CopybookBlock>) =>
    change(current => ({
      ...current,
      blocks: current.blocks.map((block) => {
        if (block.id !== id) return block
        // Edited text: blanks follow their words; sentence picks start over.
        if (fields.text !== undefined && fields.text !== block.text) {
          return { ...block, ...fields, blanks: remapBlanks(block.text, fields.text, block.blanks), answerWords: [], picks: null }
        }
        return { ...block, ...fields }
      }),
    }))
  const toggleBlank = (id: string, index: number) => {
    const block = latest.current.blocks.find(each => each.id === id)
    if (!block) return
    const blanks = block.blanks.includes(index) ? block.blanks.filter(each => each !== index) : [...block.blanks, index].sort((a, b) => a - b)
    patchBlock(id, { blanks })
  }
  const moveBlock = (id: string, delta: -1 | 1) => change((current) => {
    const blocks = current.blocks.slice()
    const at = blocks.findIndex(block => block.id === id)
    const to = at + delta
    if (at < 0 || to < 0 || to >= blocks.length) return current
    ;[blocks[at], blocks[to]] = [blocks[to], blocks[at]]
    return { ...current, blocks }
  })
  const removeBlock = (id: string) => {
    const at = recipe.blocks.findIndex(block => block.id === id)
    change(current => ({ ...current, blocks: current.blocks.filter(block => block.id !== id) }))
    const rest = recipe.blocks.filter(block => block.id !== id)
    setSelectedId(rest[Math.min(at, rest.length - 1)]?.id ?? null)
  }
  /** title: names a still-untitled, still-empty copybook after what it starts from (「太原二模 · 完形填空」). */
  const addBlocks = (presets: Array<Partial<CopybookBlock>>, title?: string) => {
    if (recipe.blocks.length + presets.length > COPYBOOK_LIMITS.blocks) {
      say(`一张字帖最多 ${COPYBOOK_LIMITS.blocks} 段`, 'error')
      return
    }
    // 一周练字册: each added material is the next day's (up to 周日).
    const days = blockDays(recipe)
    const day = recipe.paper.week ? Math.min(COPYBOOK_DAY_NAMES.length, (days.at(-1) ?? 0) + 1) : null
    const blocks = presets.map((preset) => {
      let id = `b${nextBlockNumber.current++}`
      while (recipe.blocks.some(block => block.id === id)) id = `b${nextBlockNumber.current++}`
      return createCopybookBlock(id, day ? { ...preset, day } : preset)
    })
    change(current => ({
      ...current,
      title: title && !current.blocks.length && current.title === defaultCopybookRecipe().title
        ? Array.from(title).slice(0, COPYBOOK_LIMITS.title).join('') : current.title,
      blocks: [...current.blocks, ...blocks],
    }))
    setSelectedId(blocks[0].id)
    if (narrow) setSheetPanel('style')
  }

  // 每人一张 lists the teacher's own students (生词本 roster), not the
  // account's built-in default student.
  const [roster, setRoster] = useState<VocabularyStudentDto[]>([])
  const [rosterOpen, setRosterOpen] = useState(false)
  useEffect(() => {
    let cancelled = false
    listVocabularyStudents()
      .then((students) => { if (!cancelled) setRoster(students.filter(student => !student.isDefault)) })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [])

  const print = async (studentIds?: string[]) => {
    if (!recipe.blocks.length) {
      say('纸上还没有内容，先从素材加一段', 'info')
      return false
    }
    if (layout.errors.length) {
      say('有内容超出上限，删短一些再打印', 'error')
      return false
    }
    setPrinting(true)
    try {
      const result = await downloadCopybookPdf({ documentId: savedRecipe.current === latest.current ? savedDoc.current?.id : null, recipe: latest.current, studentIds })
      if (result.skipped > 0) say(`有 ${result.skipped} 位学生已不在名单里，没有印`, 'info')
      return true
    } catch {
      say('PDF 没有生成出来，请稍后再试', 'error')
      return false
    } finally {
      setPrinting(false)
    }
  }
  // Narrow: icon only (the name stays for screen readers), so it fits the back/title row.
  const printFace = narrow ? { label: '打印 / 存为 PDF' } as const : { children: '打印 / 存为 PDF' } as const
  const printButton = roster.length > 0 ? (
    <Menu
      label="打印 / 存为 PDF"
      items={[
        { key: 'one', label: '打印一份', onSelect: () => { void print() } },
        { key: 'each', label: '每人一张…', onSelect: () => setRosterOpen(true) },
      ]}
      renderTrigger={trigger => (
        <Button {...trigger} {...printFace} tone="solid" icon={<Printer size={16} aria-hidden="true" />} busy={printing} />
      )}
    />
  ) : (
    <Button {...printFace} tone="solid" icon={<Printer size={16} aria-hidden="true" />} busy={printing} onClick={() => void print()} />
  )

  const statusText = saveState === 'saving' ? '保存中' : saveState === 'saved' ? '已保存' : saveState === 'error' ? '没保存上' : saveState === 'dirty' ? '有改动' : ''

  const stylePanel = (
    <BlockStylePanel
      block={selected}
      recipe={recipe}
      narrow={narrow}
      onToggleBlank={index => selected && toggleBlank(selected.id, index)}
      onPatch={fields => selected && patchBlock(selected.id, fields)}
      onPaper={fields => change(current => ({ ...current, paper: { ...current.paper, ...fields } }))}
    />
  )
  // Nothing can be added before a saved copybook has loaded: it would start a new one.
  const sourcePanel = loadState === 'ready'
    ? <SourcePanel onAdd={addBlocks} say={say} preset={preset} onPresetUsed={() => onSourcePresetUsed?.()} />
    : null
  const staleNow = stale.filter(entry => recipe.blocks.some(block => block.id === entry.blockId))
  const refreshStale = () => {
    const byId = new Map(staleNow.map(entry => [entry.blockId, entry.fields]))
    let dropped = 0
    change(current => ({
      ...current,
      blocks: current.blocks.map((block) => {
        const fields = byId.get(block.id)
        if (!fields) return block
        const moved = migrateBlockMarks(block, fields)
        dropped += moved.dropped
        return { ...block, ...fields, ...moved.fields }
      }),
    }))
    setStale([])
    say(dropped
      ? `已换成题库里的新版（${byId.size} 段）；有 ${dropped} 处挖空或选句没法跟到新文字上，已清掉`
      : `已换成题库里的新版（${byId.size} 段）`, dropped ? 'info' : 'success')
  }

  return (
    <div className="copybook-page">
      <AppTopbar
        {...shellNav}
        pageTitle={recipe.title}
        pageTitleEditable
        pageTitleMaxLength={COPYBOOK_LIMITS.title}
        onPageTitleChange={title => change(current => ({ ...current, title }))}
        pageStatus={statusText ? <span className="copybook-save-state" data-state={saveState}>{statusText}</span> : undefined}
        onBack={onBack}
        actionsSlot={printButton}
      />
      {loadState === 'missing' || loadState === 'failed' ? (
        <main className="copybook-missing">
          <p>{loadState === 'missing' ? '没找到这份字帖，可能已被删除。' : '字帖没打开，请检查网络后刷新。'}</p>
          <Button tone="strong" onClick={onBack}>返回</Button>
        </main>
      ) : (
        <main className="copybook-desk" aria-busy={loadState === 'loading' || undefined}>
          {!narrow && <aside className="copybook-rail copybook-rail-source" aria-label="素材">{sourcePanel}</aside>}
          <div className="copybook-paper-column">
            {staleNow.length > 0 && (
              <Notice kind="info" className="copybook-stale" action={{ label: '换成新版', onClick: refreshStale }}>
                {`${staleNow.length} 段的原文在题库里改过了（卷子返修后）`}
              </Notice>
            )}
            {recipe.blocks.length === 0 && loadState === 'ready' && (
              <p className="copybook-empty">{narrow ? '点下面「＋ 素材」，加一段英文到纸上。' : '从左边选素材，或者自己输入一段英文。'}</p>
            )}
            <CopybookPaper
              layout={previewLayout}
              selectedId={selectedId}
              describeBlock={(id) => {
                const block = recipe.blocks.find(each => each.id === id)
                return block ? blockLabel(block) : ''
              }}
              onSelect={(id) => {
                setSelectedId(id)
                if (narrow) setSheetPanel('style')
              }}
              onMove={moveBlock}
              onRemove={removeBlock}
              showToolbar={!narrow}
              onToggleWord={!narrow && selected?.layout === 'cloze' ? index => toggleBlank(selected.id, index) : undefined}
            />
            {layout.errors.length > 0 && <p className="copybook-layout-error" role="alert">这张字帖有内容超出上限，打印前请删短一些。</p>}
            <p className="copybook-page-count">
              A4 · 共 {layout.pageCount} 页
              {layout.answerPages.length > 0 && ` + 答案 ${layout.answerPages.length} 页`}
              {recipe.paper.fold === 'a3' && ` · 打印成 ${bookletSides(layout.pageCount).total / 4} 张 A3 双面`}
            </p>
          </div>
          {!narrow && <aside className="copybook-rail copybook-rail-style" aria-label="版式">{stylePanel}</aside>}
        </main>
      )}
      {narrow && (loadState === 'ready' || loadState === 'loading') && (
        <DockedSheet
          label={sheetPanel === 'style' ? '版式' : '素材'}
          snap={sheetSnap}
          onSnapChange={setSheetSnap}
          hints={{ peek: '', half: '', full: '' }}
          peek={(
            <div className="copybook-sheet-peek">
              {selected && sheetSnap === 'peek' && (
                <div className="copybook-sheet-selected">
                  <div className="copybook-chips" role="group" aria-label="版式">
                    {LAYOUT_OPTIONS.map(([key, name]) => (
                      <ChipToggle key={key} pressed={selected.layout === key} onClick={() => patchBlock(selected.id, { layout: key })}>{name}</ChipToggle>
                    ))}
                  </div>
                  <BlockActions
                    blockId={selected.id}
                    position={recipe.blocks.indexOf(selected)}
                    count={recipe.blocks.length}
                    onMove={moveBlock}
                    onRemove={removeBlock}
                  />
                </div>
              )}
              <div className="copybook-sheet-switch">
                <Button tone={openSheetPanel === 'source' ? 'strong' : 'quiet'} aria-pressed={openSheetPanel === 'source'} onClick={() => { setSheetPanel('source'); setSheetSnap('half') }}>＋ 素材</Button>
                <Button tone={openSheetPanel === 'style' ? 'strong' : 'quiet'} aria-pressed={openSheetPanel === 'style'} onClick={() => { setSheetPanel('style'); setSheetSnap('half') }}>更多版式</Button>
              </div>
            </div>
          )}
        >
          <div className="copybook-sheet-body">{sheetPanel === 'style' ? stylePanel : sourcePanel}</div>
        </DockedSheet>
      )}
      <RosterDialog
        open={rosterOpen}
        students={roster}
        busy={printing}
        onClose={() => setRosterOpen(false)}
        onPrint={async (ids) => { if (await print(ids)) setRosterOpen(false) }}
      />
      <Toast
        className="copybook-toast"
        message={toast?.message ?? null}
        token={toast?.token}
        kind={toast?.kind ?? 'info'}
        duration={toast?.kind === 'error' ? 6000 : 3000}
        onClose={() => setToast(null)}
      />
    </div>
  )
}

function BlockActions({ blockId, position, count, onMove, onRemove }: {
  blockId: string
  position: number
  count: number
  onMove: (id: string, delta: -1 | 1) => void
  onRemove: (id: string) => void
}) {
  return (
    <div className="copybook-block-actions" role="group" aria-label={`第 ${position + 1} 段`}>
      <Button tone="subtle" icon={<ArrowUp size={16} aria-hidden="true" />} label="上移" disabled={position <= 0} onClick={() => onMove(blockId, -1)} />
      <Button tone="subtle" icon={<ArrowDown size={16} aria-hidden="true" />} label="下移" disabled={position >= count - 1} onClick={() => onMove(blockId, 1)} />
      <Button tone="danger" icon={<Trash size={16} aria-hidden="true" />} label="删除这一段" onClick={() => onRemove(blockId)} />
    </div>
  )
}

function RosterDialog({ open, students, busy, onClose, onPrint }: {
  open: boolean
  students: VocabularyStudentDto[]
  busy: boolean
  onClose: () => void
  onPrint: (studentIds: string[]) => void
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const [wasOpen, setWasOpen] = useState(open)
  // Each opening starts with everyone picked (up to the limit).
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setPicked(new Set(students.slice(0, COPYBOOK_LIMITS.roster).map(student => student.id)))
  }
  const over = picked.size > COPYBOOK_LIMITS.roster
  const allPicked = students.length > 0 && students.every(student => picked.has(student.id))
  const toggle = (id: string) => setPicked((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="每人一张"
      busy={busy}
      cancel={{ label: '取消' }}
      confirm={{
        label: picked.size ? `印 ${picked.size} 张` : '印',
        disabled: picked.size === 0 || over,
        busy,
        onClick: () => onPrint([...picked]),
      }}
    >
      <div className="copybook-roster">
        <div className="copybook-roster-head">
          <p className="copybook-roster-count" aria-live="polite">已选 {picked.size} / 共 {students.length}</p>
          <Button
            tone="quiet"
            size="sm"
            onClick={() => setPicked(allPicked ? new Set() : new Set(students.map(student => student.id)))}
          >{allPicked ? '全不选' : '全选'}</Button>
        </div>
        <div className="copybook-chips copybook-roster-chips" role="group" aria-label="学生">
          {students.map(student => {
            const on = picked.has(student.id)
            return (
              <ChipToggle key={student.id} pressed={on} onClick={() => toggle(student.id)}>
                {on && <Check size={14} aria-hidden="true" />}{student.displayName}
              </ChipToggle>
            )
          })}
        </div>
        {over && <p className="copybook-layout-error" role="alert">一次最多 {COPYBOOK_LIMITS.roster} 人，已选 {picked.size} 人，请分两次印。</p>}
      </div>
    </Dialog>
  )
}

function BlockStylePanel({ block, recipe, narrow, onPatch, onPaper, onToggleBlank }: {
  block: CopybookBlock | null
  recipe: CopybookRecipe
  narrow: boolean
  onPatch: (fields: Partial<CopybookBlock>) => void
  onPaper: (fields: Partial<CopybookRecipe['paper']>) => void
  onToggleBlank: (index: number) => void
}) {
  const hand = block && ['trace', 'copy', 'write', 'cloze', 'sentences', 'fade'].includes(block.layout)
  const traceInk = block && (block.layout === 'trace' || block.layout === 'fade' || (block.layout === 'sentences' && block.steps === 'modelTrace'))
  const days = blockDays(recipe)
  const timerValue = (!recipe.paper.timer ? 'off' : recipe.paper.timer.minutes ? String(recipe.paper.timer.minutes) : 'record') as TimerValue
  const hasCloze = recipe.blocks.some(each => each.layout === 'cloze')
  const lines = block && (block.layout === 'write' || block.layout === 'recall') ? blockLineCount(block) : null
  return (
    <div className="copybook-panel">
      <h2 className="copybook-panel-title">这一段</h2>
      {!block && <p className="copybook-panel-note">点纸上的一段来改版式。</p>}
      {block && (
        <>
          <ChipGroup label="版式" options={BASIC_LAYOUTS} value={block.layout} onChange={layout => onPatch({ layout })} />
          <ChipGroup label="进阶" options={ADVANCED_LAYOUTS} value={block.layout} onChange={layout => onPatch({ layout })} />
          {block.layout === 'cloze' && <ClozeOptions block={block} narrow={narrow} onPatch={onPatch} onToggleBlank={onToggleBlank} />}
          {block.layout === 'sentences' && <ChipGroup label="每句" options={STEP_OPTIONS} value={block.steps} onChange={steps => onPatch({ steps })} />}
          {(block.layout === 'sentences' || block.layout === 'fade') && <SentencePicker block={block} onPatch={onPatch} />}
          {block.layout === 'recall' ? (
            <ChipGroup label="答题卡行距" options={SHEET_OPTIONS} value={block.sheet} onChange={sheet => onPatch({ sheet })} />
          ) : hand && (
            <>
              <ChipGroup label="线格" options={RULE_OPTIONS} value={block.rule} onChange={rule => onPatch({ rule })} />
              <ChipGroup label="字号" options={SIZE_OPTIONS} value={block.size} onChange={size => onPatch({ size })} />
            </>
          )}
          {traceInk && <ChipGroup label="描红色" options={INK_OPTIONS} value={block.ink} onChange={ink => onPatch({ ink })} />}
          {recipe.paper.week && (
            <OptionSelectField
              label="放在哪天"
              layout="inline"
              options={DAY_OPTIONS}
              value={String(days[recipe.blocks.indexOf(block)] ?? 1)}
              onChange={day => onPatch({ day: Number(day) })}
            />
          )}
          {lines !== null && (
            <div className="copybook-option" role="group" aria-label="横线行数">
              <p className="copybook-option-label">横线行数</p>
              <div className="copybook-stepper">
                <Button tone="subtle" label="少一行" icon={<span aria-hidden="true">−</span>} disabled={lines <= COPYBOOK_LIMITS.minLines} onClick={() => onPatch({ lines: Math.max(COPYBOOK_LIMITS.minLines, lines - 1) })} />
                <output aria-live="polite">{lines} 行</output>
                <Button tone="subtle" label="多一行" icon={<span aria-hidden="true">＋</span>} disabled={lines >= COPYBOOK_LIMITS.maxLines} onClick={() => onPatch({ lines: Math.min(COPYBOOK_LIMITS.maxLines, lines + 1) })} />
              </div>
            </div>
          )}
          {block.layout === 'recall' && (
            <TextField label="题目要求" value={block.prompt} maxLength={COPYBOOK_LIMITS.prompt} onChange={event => onPatch({ prompt: event.target.value })} />
          )}
          {block.layout !== 'recall' && (
            <TextAreaField label="文字" rows={4} value={block.text} maxLength={COPYBOOK_LIMITS.blockText} onChange={event => onPatch({ text: event.target.value })} />
          )}
        </>
      )}
      <hr className="copybook-divider" />
      <ChipGroup label="整张 · 字体" options={FONT_OPTIONS} value={recipe.paper.font} onChange={font => onPaper({ font })} />
      <div className="copybook-paper-options">
        <OptionSelectField
          label="限时"
          layout="inline"
          options={TIMER_OPTIONS}
          value={timerValue}
          onChange={value => onPaper({ timer: value === 'off' ? null : { minutes: value === 'record' ? null : Number(value) } })}
        />
        <OptionSelectField
          label="装订"
          layout="inline"
          options={WEEK_OPTIONS}
          value={recipe.paper.week ? 'week' : 'sheet'}
          onChange={value => onPaper({ week: value === 'week' })}
        />
        <OptionSelectField label="打印" layout="inline" options={FOLD_OPTIONS} value={recipe.paper.fold} onChange={fold => onPaper({ fold })} />
        {hasCloze && (
          <OptionSelectField
            label="答案"
            layout="inline"
            options={ANSWER_OPTIONS}
            value={recipe.paper.answerKey ? 'on' : 'off'}
            onChange={value => onPaper({ answerKey: value === 'on' })}
          />
        )}
      </div>
      {recipe.paper.fold === 'a3' && <p className="copybook-panel-note">A3 横向双面打印，选「短边翻转」，整叠对折就是小册。</p>}
    </div>
  )
}

// 挖空: one-click rules, then the teacher's own picks — on the paper on a
// computer, as word chips here on a phone.
function ClozeOptions({ block, narrow, onPatch, onToggleBlank }: {
  block: CopybookBlock
  narrow: boolean
  onPatch: (fields: Partial<CopybookBlock>) => void
  onToggleBlank: (index: number) => void
}) {
  const words = useMemo(() => copybookWords(block.text), [block.text])
  const blanks = new Set(block.blanks)
  return (
    <>
      <div className="copybook-option" role="group" aria-label="挖哪些词">
        <p className="copybook-option-label">挖哪些词 · 已挖 {block.blanks.length} 个</p>
        <div className="copybook-chips">
          {block.answerWords.length > 0 && <Button size="sm" tone="quiet" onClick={() => onPatch({ blanks: block.answerWords, variant: null })}>挖答案位</Button>}
          <Button size="sm" tone="quiet" onClick={() => onPatch({ blanks: connectiveBlanks(block.text), variant: null })}>挖连接词</Button>
          <Button size="sm" tone="quiet" onClick={() => onPatch({ blanks: everyNthBlanks(block.text, 5, 'A'), variant: 'A' })}>每 5 词挖 1 · A 卷</Button>
          <Button size="sm" tone="quiet" onClick={() => onPatch({ blanks: everyNthBlanks(block.text, 5, 'B'), variant: 'B' })}>B 卷</Button>
          <Button size="sm" tone="quiet" disabled={!block.blanks.length} onClick={() => onPatch({ blanks: [], variant: null })}>清空</Button>
        </div>
        {!narrow && <p className="copybook-panel-note">也可以直接在纸上点词，挖掉或补回。</p>}
      </div>
      {narrow && words.length > 0 && (
        <div className="copybook-option" role="group" aria-label="点词挖空">
          <p className="copybook-option-label">点词挖空</p>
          <div className="copybook-chips copybook-word-chips">
            {words.map(word => (
              <ChipToggle key={word.index} pressed={blanks.has(word.index)} onClick={() => onToggleBlank(word.index)}>{word.core}</ChipToggle>
            ))}
          </div>
        </div>
      )}
      <ChipGroup label="空里提示" options={HINT_OPTIONS} value={block.hint} onChange={hint => onPatch({ hint })} />
    </>
  )
}

// 好句逐句练 / 渐隐: which sentences; none picked means every sentence.
function SentencePicker({ block, onPatch }: { block: CopybookBlock; onPatch: (fields: Partial<CopybookBlock>) => void }) {
  const sentences = useMemo(() => copybookSentences(block.text), [block.text])
  const picked = new Set(block.picks ?? [])
  const toggle = (index: number) => {
    const next = picked.has(index) ? [...picked].filter(each => each !== index) : [...picked, index]
    onPatch({ picks: next.length ? next.sort((a, b) => a - b) : null })
  }
  if (sentences.length < 2) return null
  return (
    <div className="copybook-option" role="group" aria-label="练哪几句">
      <p className="copybook-option-label">练哪几句 · {picked.size ? `已选 ${picked.size} / ${sentences.length}` : `全部 ${sentences.length} 句`}</p>
      <div className="copybook-chips copybook-sentence-chips">
        {sentences.map((sentence, index) => (
          <ChipToggle key={index} pressed={picked.has(index)} onClick={() => toggle(index)}>{`${index + 1}. ${sentence}`}</ChipToggle>
        ))}
      </div>
    </div>
  )
}

type PaperChoice = { paperId: string; name: string; groups: QuestionGroupCard[] }

/** Materials follow the paper: listening, reading A–D, 七选五, 完形, 语法填空, writing. */
const inPaperOrder = (groups: QuestionGroupCard[]) => sortByPaperOrder(groups, group => ({ groupType: group.groupType, title: group.title }))

type SourcePanelProps = {
  onAdd: (presets: Array<Partial<CopybookBlock>>, title?: string) => void
  say: (message: string, kind?: 'success' | 'info' | 'error') => void
  preset: CopybookSourcePreset | null
  onPresetUsed: () => void
}

function SourcePanel({ onAdd, say, preset, onPresetUsed }: SourcePanelProps) {
  const [tab, setTab] = useState<'bank' | 'input'>('bank')
  const [draft, setDraft] = useState('')
  return (
    <div className="copybook-panel">
      <h2 className="copybook-panel-title">素材</h2>
      <div className="copybook-chips" role="group" aria-label="素材来源">
        <ChipToggle pressed={tab === 'bank'} onClick={() => setTab('bank')}>题库</ChipToggle>
        <ChipToggle pressed={tab === 'input'} onClick={() => setTab('input')}>自己输入</ChipToggle>
      </div>
      {tab === 'bank' ? <BankSource onAdd={onAdd} say={say} preset={preset} onPresetUsed={onPresetUsed} /> : (
        <div className="copybook-input">
          <TextAreaField label="英文句子或段落" rows={6} value={draft} maxLength={COPYBOOK_LIMITS.blockText} onChange={event => setDraft(event.target.value)} />
          <Button
            tone="primary"
            onClick={() => {
              if (!draft.trim()) { say('先输入一段英文'); return }
              onAdd([{ text: draft, layout: 'trace' }])
              setDraft('')
            }}
          >加到纸上</Button>
        </div>
      )}
    </div>
  )
}

function BankSource({ onAdd, say, preset, onPresetUsed }: SourcePanelProps) {
  const [cards, setCards] = useState<QuestionGroupCard[] | null>(null)
  const [query, setQuery] = useState('')
  const [paper, setPaper] = useState<PaperChoice | null>(null)
  const [loaded, setMaterials] = useState<{ paperId: string; paperVersion: number | null; items: CopybookMaterial[] } | null>(null)
  const materials = loaded && loaded.paperId === paper?.paperId ? loaded : null
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    fetchQuestionGroups().then((result) => { if (!cancelled) setCards(result) }).catch(() => { if (!cancelled) setError('题库暂时打不开') })
    return () => { cancelled = true }
  }, [])

  // 「⋯ 做成字帖」: pick the paper it came from once the list is in (state
  // adjusted while rendering, not in an effect); from a group page, then put
  // that group's main material on the paper. Each step runs once: the
  // address drops the preset afterwards, the picked paper stays.
  const [presetStep, setPresetStep] = useState<'pick' | 'missing' | 'picked' | 'add'>('pick')
  if (presetStep === 'pick' && preset && cards) {
    const groups = cards.filter(card => card.canonicalPaperId === preset.paperId)
    if (!groups.length || !groups[0].paperName.trim()) {
      setPresetStep('missing')
    } else {
      setError('')
      setPaper({ paperId: preset.paperId, name: groups[0].paperName.trim(), groups: inPaperOrder(groups) })
      setPresetStep(preset.groupId && groups.some(group => group.id === preset.groupId) ? 'add' : 'picked')
    }
  }
  const presetGroupId = useRef(preset?.groupId ?? null)
  const presetDone = useRef(false)
  // The parent passes a new callback each render; read it through a ref so
  // the material fetch below never restarts because of it.
  const onPresetUsedRef = useRef(onPresetUsed)
  useEffect(() => { onPresetUsedRef.current = onPresetUsed }, [onPresetUsed])
  const finishPreset = useCallback((message?: string, kind?: 'success' | 'info' | 'error') => {
    if (presetDone.current) return
    presetDone.current = true
    if (message) say(message, kind)
    onPresetUsedRef.current()
  }, [say])

  // One paper per pick: read that paper's groups once, never others.
  useEffect(() => {
    if (!paper) return
    const controller = new AbortController()
    fetchPaperMaterials(paper.paperId, paper.groups.map(group => group.id), controller.signal)
      .then(result => setMaterials({ paperId: paper.paperId, paperVersion: result.paperVersion, items: result.materials }))
      .catch(() => {
        if (controller.signal.aborted) return
        setError('这套卷暂时读不出来')
        finishPreset()
      })
    return () => controller.abort()
    // finishPreset is stable (say is a stable callback); one read per picked paper.
  }, [paper, finishPreset])

  const add = useCallback((items: CopybookMaterial[], current: { paperId: string; paperVersion: number | null }, name: string) => {
    onAdd(items.flatMap(item => item.presets.map((each: CopybookMaterialPreset) =>
      blockFieldsFromPreset(item, each, { paperId: current.paperId, name, paperVersion: current.paperVersion }))),
    `${shortPaperName(name)} · ${items[0]?.kind ?? ''}`)
  }, [onAdd])

  useEffect(() => {
    if (presetStep === 'missing') finishPreset('没找到这套卷，换一套试试', 'error')
    else if (presetStep === 'picked') finishPreset()
    else if (presetStep === 'add' && paper && materials && !presetDone.current) {
      const chosen = primaryMaterials(materials.items, presetGroupId.current ?? '')
      if (chosen.length) add(chosen, materials, paper.name)
      finishPreset(chosen.length
        ? (chosen[0].part === 'filledText' ? '已把填好答案的全文加到纸上' : '已加到纸上')
        : '这一组没有能直接抄写的原文，可以另选一段', chosen.length ? 'success' : 'info')
    }
  }, [presetStep, paper, materials, add, finishPreset])

  const papers = useMemo(() => {
    const byPaper = new Map<string, PaperChoice>()
    for (const card of cards ?? []) {
      if (!card.canonicalPaperId || !card.paperName.trim()) continue
      const entry = byPaper.get(card.canonicalPaperId) ?? { paperId: card.canonicalPaperId, name: card.paperName.trim(), groups: [] }
      entry.groups.push(card)
      byPaper.set(card.canonicalPaperId, entry)
    }
    const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
    return [...byPaper.values()].filter(each => words.every(word => each.name.toLowerCase().includes(word))).slice(0, 30)
      .map(each => ({ ...each, groups: inPaperOrder(each.groups) }))
  }, [cards, query])

  // 听力有十来段：收成一行「听力原文 · N 段」，点开再列，不把阅读、写作挤出一屏。
  const [listeningOpen, setListeningOpen] = useState(false)
  const listeningListId = useId()
  const materialRows = useMemo(() => {
    const rows: Array<{ kind: 'one'; item: CopybookMaterial } | { kind: 'listening'; items: CopybookMaterial[] }> = []
    for (const item of materials?.items ?? []) {
      if (item.part !== 'transcript') { rows.push({ kind: 'one', item }); continue }
      const fold = rows.find(row => row.kind === 'listening')
      if (fold && fold.kind === 'listening') fold.items.push(item)
      else rows.push({ kind: 'listening', items: [item] })
    }
    return rows
  }, [materials])
  const materialItem = (item: CopybookMaterial) => (
    <li key={item.key} className="copybook-material">
      <div className="copybook-material-main">
        <p className="copybook-material-title"><span className="copybook-material-kind">{item.kind}</span>{item.title}</p>
      </div>
      <Button
        tone="strong"
        size="sm"
        onClick={() => {
          if (!paper || !materials) return
          add([item], materials, paper.name)
          say('已加到纸上', 'success')
        }}
      >加到纸上</Button>
    </li>
  )

  if (paper) {
    return (
      <div className="copybook-bank">
        <Button tone="quiet" size="sm" onClick={() => { setPaper(null); setMaterials(null) }}>‹ 换一套卷</Button>
        <p className="copybook-bank-paper">{paper.name}</p>
        {!materials && !error && <p className="copybook-panel-note" role="status">正在读这套卷</p>}
        {materials && materials.items.length === 0 && <p className="copybook-panel-note">这套卷里没有能直接抄写的原文。</p>}
        <ul className="copybook-material-list">
          {materialRows.map(row => row.kind === 'listening' ? (
            <li key="listening" className="copybook-material copybook-material-fold">
              <div className="copybook-material-row">
                <div className="copybook-material-main">
                  <p className="copybook-material-title"><span className="copybook-material-kind">听力原文</span>{row.items.length} 段</p>
                </div>
                <Button
                  tone="quiet"
                  size="sm"
                  aria-expanded={listeningOpen}
                  aria-controls={listeningListId}
                  icon={listeningOpen ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
                  onClick={() => setListeningOpen(open => !open)}
                >{listeningOpen ? '收起' : '展开'}</Button>
              </div>
              <ul className="copybook-material-list copybook-material-sublist" id={listeningListId} hidden={!listeningOpen}>
                {row.items.map(item => materialItem(item))}
              </ul>
            </li>
          ) : materialItem(row.item))}
        </ul>
      </div>
    )
  }
  return (
    <div className="copybook-bank">
      <TextField label="按卷名找" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="如 2024 全国甲卷" />
      {error && <p className="copybook-panel-note" role="alert">{error}</p>}
      {!cards && !error && <p className="copybook-panel-note" role="status">正在读题库</p>}
      <ul className="copybook-material-list">
        {papers.map(each => (
          <li key={each.paperId} className="copybook-material">
            <div className="copybook-material-main">
              <p className="copybook-material-title copybook-paper-name" title={each.name}>{shortPaperName(each.name)}</p>
            </div>
            <Button tone="quiet" size="sm" onClick={() => { setError(''); setPaper(each) }}>选这套</Button>
          </li>
        ))}
      </ul>
    </div>
  )
}
