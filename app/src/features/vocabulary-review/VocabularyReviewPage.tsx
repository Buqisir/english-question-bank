import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { describeError, errorCopy } from '../shared/errorCopy.ts'
import { picturePracticeAnswerPaths } from './picturePracticeAnswerPaths'
import { CopyFeedbackIcon, DownloadFeedbackIcon, VolumeFeedbackIcon } from '../../icons/MotionIcons'
import { useAudioIconState } from '../../hooks/useAudioIconState'
import { iconMotionInput } from '../../icons/motionInput'
import { useClipboardCopy } from '../../hooks/useClipboardCopy'
import {
  BookMarked,
  Calendar,
  Check,
  BoardCheck,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Eye,
  InfoCircle,
  Pencil,
  QrCode,
  Grid2X2,
  RotateCcw,
  Save,
  VocabularyReview,
  WordBubble,
} from '../../icons'
import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { buildExampleCloze } from '../../../../shared/vocabulary/exampleCloze.mjs'
import { MARK_SHEET, markSheetCode } from '../../../../shared/vocabulary/markSheet.mjs'
import { getVocabularyDictationAnswer } from '../../../../shared/vocabulary/wordForms.mjs'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { DeskWordCards } from '../../shared-ui/deskObjects/DeskObjects.tsx'
import { Row, RowChevron, RowList } from '../../shared-ui/Row'
import { Surface } from '../../shared-ui/Surface'
import { Dialog } from '../../shared-ui/Dialog'
import { VocabularyWeekPlanDialog } from './VocabularyWeekPlanDialog.tsx'
import { PlanFields, PlanReviewDays } from './PlanFields.tsx'
import { loadStubbornWords } from './stubbornWords.ts'
import { ReviewSetStart } from './ReviewSetStart.tsx'
import { REVIEW_EVERY_OPTIONS, localDay, reviewCycle, reviewSetTitle, stubbornLimit } from './reviewCycle.ts'
import { STUBBORN_PER_DAY, isOncePlan, onceWords, planNewWords, readPlanChoice, savePlanChoice, type PlanChoice } from './weekPlan.ts'
import { coursePlace, groupName } from './coursePlace.ts'
import { Button } from '../../shared-ui/Button.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Skeleton } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy, useSlowWait } from '../../shared-ui/useDelayedBusy.ts'
import { SelectField, TextAreaField, TextField } from '../../shared-ui/Field.tsx'
import { SegmentedField, type ChoiceOption } from '../../shared-ui/OptionField.tsx'
import {
  countVocabularyDecisions,
  createVocabularyReviewState,
  filterVocabularyInput,
  formatCoreMeanings,
  formatVocabularyListEntry,
  getCoreMeanings,
  getUnfamiliarVocabularyEntries,
  getVocabularyReviewCompletion,
  revealVocabularyEntry,
  type VocabularyEntry,
  type VocabularyExampleContent,
  type VocabularyProgram,
  type VocabularyReviewVerdict,
  type VocabularySetEntry,
} from '../../domain/vocabulary'
import {
  createVocabularyStudent,
  createVocabularyReviewRun,
  createVocabularySetFromEntries,
  decideVocabularyReviewRun,
  discardVocabularyReviewRun,
  downloadVocabularySetPdf,
  downloadVocabularySetMaterialsZip,
  freezeVocabularyReviewRun,
  getVocabularyProgram as fetchVocabularyProgram,
  getVocabularyProgress,
  getVocabularyPrintJob,
  getCurrentVocabularyReviewRun,
  getVocabularySet,
  getVocabularyReviewRun,
  listVocabularyStudents,
  listVocabularyPrograms,
  listVocabularySets,
  renameVocabularySet,
  revokeVocabularySetShare,
  setVocabularyProgressStart,
  shareVocabularySet,
  undoVocabularyReviewRun,
  vocabularyReviewStudentStorageKey,
  VocabularyApiError,
  VOCABULARY_MATERIAL_KINDS,
  VOCABULARY_PICTURE_MATERIALS,
  type VocabularyHandwritingMode,
  type VocabularyPdfKind,
  type VocabularyReviewRunDto,
  VOCABULARY_WORD_LIMIT,
  type VocabularyProgramSummaryDto,
  type VocabularySetDto,
  type VocabularyStudentDto,
  getVocabularyMarkStates,
} from '../../services/vocabulary'
import { discardFileSaveTarget, prepareFileSaveTarget, type FileSaveMode, type FileSaveTarget } from '../../services/fileDownload.ts'
import { calibrationVocabularyProgram } from './calibrationVocabularyProgram'
import { VocabularyProgressExplorer } from './VocabularyProgressExplorer'
import { vocabularyVisualManifest } from './vocabularyVisualManifest'
import {
  getVocabularyAudioPath,
  readVocabularyAudioAccent,
  saveVocabularyAudioAccent,
  type VocabularyAudioAccent,
} from '../vocabulary-listen/vocabularyAudioVariants'
import {
  HANDWRITING_PRINT_ENTRIES_PER_PAGE,
  HANDWRITING_SINGLE_ENTRIES_PER_PAGE,
  VocabularyHandwritingPrint,
} from '../vocabulary-practice/VocabularyHandwritingPrint'
import { VocabularyHandwritingSelector } from '../vocabulary-practice/VocabularyHandwritingSelector'
import '../vocabulary-practice/vocabularyHandwriting.css'
import './vocabularyReviewPage.css'

const DEFAULT_PROGRAM_ID = 'wanwei-round-one-v1'
const LAST_PROGRAM_STORAGE_KEY = 'eqb-vocabulary-review-last-program'
const LEGACY_RUN_STORAGE_KEY = 'eqb-vocabulary-review-run-wanwei-round-one-v1'
const LEGACY_PAUSED_RUN_STORAGE_KEY = 'eqb-vocabulary-review-paused-wanwei-round-one-v1'
const TARGET_UNFAMILIAR_COUNT = 15
const CARD_PRINT_ENTRIES_PER_PAGE = 6
const DICTATION_PRINT_ENTRIES_PER_PAGE = 15
const CLOZE_PRINT_ENTRIES_PER_PAGE = 12
const PUBLIC_LISTEN_ORIGIN = 'https://eqbank.cc'

type VocabularyReviewPageProps = {
  onBackToWorkbench: () => void
  onOpenVocabularyPractice: (setId: string) => void
  onOpenVocabularyDictationWorkbench: (programId: string, studentId: string, meaningRecallSetId?: string) => void
  onVocabularySetRouteChange: (setId: string | null) => void
  requestedSetId?: string | null
  shellNav: AppTopbarNav
}

type VocabularyAccent = VocabularyAudioAccent
// 过一份的两种背法（Owner 2026-12-31）：整份带回去背一周，或者分到每天。
const PLAN_MODE_OPTIONS: ChoiceOption<'once' | 'days'>[] = [
  { value: 'once', label: '一份背一周' },
  { value: 'days', label: '分到每天' },
]

// 「过词读音」两个选项（SegmentedField）。
const REVIEW_ACCENT_OPTIONS: ChoiceOption<VocabularyAccent>[] = [
  { value: 'american', label: '美音' },
  { value: 'british', label: '英音' },
]
type VocabularyPrintKind = VocabularyPdfKind
type VocabularySetPrintKind = VocabularyPrintKind

const VOCABULARY_DOWNLOAD_OPTIONS: Array<{
  kind: VocabularySetPrintKind
  label: string
  description: string
}> = [
  { kind: 'cards', label: '单词纸', description: '背词卡，印有词义、音节和例句' },
  { ...VOCABULARY_PICTURE_MATERIALS[0], description: '学生用，只印题号和图片' },
  { ...VOCABULARY_PICTURE_MATERIALS[1], description: '按题号核对，列出未出题的词' },
  { kind: 'dictation', label: '听写纸', description: '15题一页，扫码自动听写' },
  { kind: 'answer', label: '教师答案', description: '与听写纸逐题对应' },
  { kind: 'cloze', label: '例句填空', description: '给中文，把例句里挖掉的词填回去，12 题一页' },
  { kind: 'cloze-answer', label: '例句填空答案', description: '与例句填空逐题对应' },
  { kind: 'handwriting', label: '衡水体字帖', description: '自选单词，描红后独立书写' },
]

type VocabularyPrintRequest = {
  setId: string | null
  printJobId: string | null
  accent: VocabularyAccent
  kind: VocabularyPrintKind
}

function readVocabularyPrintRequest(): VocabularyPrintRequest | null {
  const params = new URLSearchParams(window.location.search)
  const setId = params.get('vocabularyPrintSetId')?.trim()
  const printJobId = params.get('vocabularyPrintJobId')?.trim()
  if (!setId && !printJobId) return null
  const mode = params.get('vocabularyPrintMode')
  return {
    setId: setId || null,
    printJobId: printJobId || null,
    accent: params.get('printAccent') === 'british' ? 'british' : 'american',
    kind: mode === 'dictation' || mode === 'answer' || mode === 'handwriting'
      || mode === 'picture-practice' || mode === 'picture-answer' || mode === 'cloze' || mode === 'cloze-answer' ? mode : 'cards',
  }
}

function vocabularyPrintRequiresShare(kind: VocabularyPrintKind): kind is 'cards' | 'dictation' {
  return kind === 'cards' || kind === 'dictation'
}

function replaceVocabularySetUrl(setId: string | null) {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return
  const url = new URL(window.location.href)
  if (url.searchParams.get('view') !== 'vocabulary-review') return
  if (setId) url.searchParams.set('setId', setId)
  else url.searchParams.delete('setId')
  const nextSearch = url.searchParams.toString()
  window.history.replaceState(window.history.state, '', `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash || ''}`)
}

function readHandedVocabularyInput(): string {
  const value: unknown = window.history.state?.vocabularyDirectInput
  return typeof value === 'string' ? value.slice(0, 20_000) : ''
}

function programStorageKey(kind: 'run' | 'paused', programId: string) {
  if (programId === DEFAULT_PROGRAM_ID) {
    if (kind === 'run') return LEGACY_RUN_STORAGE_KEY
    return LEGACY_PAUSED_RUN_STORAGE_KEY
  }
  return `eqb-vocabulary-review-${kind}:${programId}`
}

function runStorageKey(programId: string, studentId: string) {
  return `${programStorageKey('run', programId)}:${studentId}`
}

function pausedRunStorageKey(programId: string, studentId: string) {
  return `${programStorageKey('paused', programId)}:${studentId}`
}

function readRequestedProgramId() {
  if (typeof window === 'undefined') return DEFAULT_PROGRAM_ID
  return new URLSearchParams(window.location.search).get('programId')?.trim()
    || window.localStorage.getItem(LAST_PROGRAM_STORAGE_KEY)
    || DEFAULT_PROGRAM_ID
}

function replaceVocabularyProgramUrl(programId: string) {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return
  const url = new URL(window.location.href)
  if (url.searchParams.get('view') !== 'vocabulary-review') return
  url.searchParams.set('programId', programId)
  const nextSearch = url.searchParams.toString()
  window.history.replaceState(window.history.state, '', `${url.pathname}?${nextSearch}${url.hash || ''}`)
}

function RunSetupSkeleton({ showSkeleton }: { showSkeleton: boolean }) {
  return (
    <section className="vocabulary-run-setup vocabulary-home-loading" role="status" aria-busy="true">
      <span className="visually-hidden">正在读取过词进度</span>
      {showSkeleton && <>
        <Skeleton width={180} height={24} />
        <Skeleton width={220} height={14} />
        <div className="vocabulary-run-start-row">
          <Skeleton width={96} height={36} /><Skeleton width={112} height={32} />
        </div>
        <Skeleton width={100} height={36} />
      </>}
    </section>
  )
}

function vocabularyExampleHighlightStart({ english, highlight }: VocabularyExampleContent): number {
  if (!highlight) return -1
  const escaped = highlight.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return english.search(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, 'u'))
}

function canShowVocabularyVisual(entry: VocabularyEntry, example: VocabularyExampleContent): boolean {
  const binding = entry.visual?.binding
  if (binding?.mode === 'no-picture') return false
  return binding?.mode !== 'sentence-scene'
    || (binding.sentenceId === `candidate-${example.candidateId}` && !entry.visual?.exampleTextMismatch
      && vocabularyExampleHighlightStart(example) >= 0)
}

type PicturePracticeRow = { entry: VocabularySetEntry; number: number } & (
  { image: string; reason?: never } | { image?: never; reason: string }
)

function isTextFreeVocabularySvg(source: string): boolean {
  const svg = new DOMParser().parseFromString(source, 'image/svg+xml')
  if (svg.documentElement.localName !== 'svg' || svg.querySelector('parsererror, text, foreignObject')) return false
  // Composite vocabulary illustrations embed the source artwork as SVG data.
  return Array.from(svg.querySelectorAll('image')).every((image) => {
    const href = image.getAttribute('href') ?? image.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
    const prefix = 'data:image/svg+xml;base64,'
    return Boolean(href?.startsWith(prefix) && isTextFreeVocabularySvg(atob(href.slice(prefix.length))))
  })
}

async function readPicturePracticeRows(entries: VocabularySetEntry[], signal: AbortSignal): Promise<PicturePracticeRow[]> {
  return Promise.all(entries.map(async (entry, index) => {
    const row = { entry, number: index + 1 }
    const path = entry.visual?.path || vocabularyVisualManifest[entry.visual?.key]?.src
    if (!path || entry.visual?.binding?.mode === 'no-picture') return { ...row, reason: '没有配图' }
    if (picturePracticeAnswerPaths.has(path)) return { ...row, reason: '图片印有答案提示' }
    if (/(?:\/gaokao-frequency-0123-live(?:--[^/]+)?|--(?:cartoon-last-will|cartoon-word-beside-book))\.svg$/u.test(path)) {
      return { ...row, reason: '图片印有目标词' }
    }
    if (entry.visual?.binding?.mode === 'sentence-scene') return { ...row, reason: '配图需要搭配原例句' }
    try {
      const response = await apiFetchKeepingNetworkErrors(path, { signal })
      if (response.ok) {
        return isTextFreeVocabularySvg(await response.text())
          ? { ...row, image: path }
          : { ...row, reason: '图片有文字或无法确认无字' }
      }
    } catch {
      // A missing or unreadable illustration has no student question.
    }
    return { ...row, reason: '图片无法读取' }
  }))
}

function VocabularyPicturePrint({ rows, teacher, title }: {
  rows: PicturePracticeRow[]
  teacher: boolean
  title: string
}) {
  const usable = rows.filter((row) => row.image)
  const items = teacher ? rows : usable
  const perPage = teacher ? 15 : CARD_PRINT_ENTRIES_PER_PAGE
  const pageCount = Math.ceil(items.length / perPage)
  const omitted = rows.length - usable.length
  return Array.from({ length: pageCount }, (_, pageIndex) => (
    <div className="vocabulary-print-page" key={pageIndex}>
      <header className="vocabulary-print-header">
        <div>
          <h1>{teacher ? '看图说义教师答案' : '看图说义练习纸'}</h1>
          <p>{teacher ? `${title} · 出题 ${usable.length} 词 · 未出题 ${omitted} 词` : '看图，用中文说出对应的词义。'}</p>
        </div>
      </header>
      {teacher ? (
        <div className="vocabulary-picture-answer-list">
          {items.slice(pageIndex * perPage, (pageIndex + 1) * perPage).map(({ entry, number, reason }) => (
            <div key={number}>
              <span>{number}</span>
              <strong>{entry.headword}</strong>
              <span>{entry.teachingSense}</span>
              {reason && <small>未出题 · {reason}</small>}
            </div>
          ))}
        </div>
      ) : (
        <div className="vocabulary-print-grid">
          {items.slice(pageIndex * perPage, (pageIndex + 1) * perPage).map(({ number, image }) => (
            <div className="vocabulary-picture-question" key={number}>
              <span>{number}</span>
              <img src={image} alt="" />
            </div>
          ))}
        </div>
      )}
      <footer className="vocabulary-dictation-print-footer">
        <span>{teacher ? '教师留存' : `共 ${usable.length} 题${omitted ? ' · 部分题号跳过' : ''}`}</span>
        <span>第 {pageIndex + 1} / {pageCount} 页</span>
      </footer>
    </div>
  ))
}

function VocabularyVisual({
  entry,
  example = entry.learning.example,
  compact = false,
}: {
  entry: VocabularyEntry
  example?: VocabularyExampleContent
  compact?: boolean
}) {
  const manifestVisual = vocabularyVisualManifest[entry.visualKey]
  const visual = entry.visual
    ? { src: entry.visual.path, alt: entry.visual.alt, caption: entry.teachingSense, width: undefined, height: undefined }
    : manifestVisual
  if (!canShowVocabularyVisual(entry, example)) {
    return compact ? <span data-vocabulary-print-image-omitted hidden /> : null
  }
  return (
    <figure className={compact ? 'vocabulary-visual vocabulary-visual-compact' : 'vocabulary-visual'}>
      <img
        src={visual.src}
        alt={`${entry.headword}：${visual.alt}`}
        width={visual.width}
        height={visual.height}
      />
      {!compact && <figcaption>{visual.caption}</figcaption>}
    </figure>
  )
}

function adaptVocabularyProgram(program: Awaited<ReturnType<typeof fetchVocabularyProgram>>): VocabularyProgram {
  const groupCounts = new Map<number, number>()
  return {
    id: program.id,
    version: program.version,
    title: program.title,
    subtitle: program.subtitle,
    sourceTitle: program.sourceTitle,
    sourceEdition: program.sourceEdition,
    totalPlannedEntries: program.totalPlannedEntries,
    calibrationSize: program.entries.length,
    structure: program.structure,
    groups: program.groups.map((group) => ({
      id: group.id,
      stage: group.stage,
      week: group.week,
      group: group.group,
      sourceLabel: group.sourceLabel,
      startOrder: group.startOrder,
      endOrder: group.endOrder,
    })),
    entries: program.entries.map((entry) => {
      const indexInGroup = (groupCounts.get(entry.source.day) ?? 0) + 1
      groupCounts.set(entry.source.day, indexInGroup)
      return {
        id: entry.id,
        headword: entry.headword,
        phonetic: entry.phonetic,
        phonetics: entry.phonetics,
        partOfSpeech: entry.partOfSpeech,
        sourceMeanings: entry.sourceMeanings,
        teachingSense: entry.teachingSense,
        teachingSenses: entry.teachingSenses,
        examFrequency: entry.examFrequency,
        primaryStageReview: false,
        visualKey: entry.visual.key as VocabularyEntry['visualKey'],
        visual: entry.visual,
        audio: entry.audio,
        audioVariants: entry.audioVariants,
        learning: {
          pronunciationGuide: {
            mode: entry.pronunciationMode,
            parts: entry.syllables.map((syllable) => typeof syllable === 'string'
              ? { spelling: syllable, phonetic: '' }
              : syllable),
          },
          example: entry.example,
          visualExample: entry.visualExample,
        },
        pronunciationParts: entry.pronunciationParts,
        source: {
          title: entry.source.title,
          edition: entry.source.edition,
          stage: entry.source.stage,
          week: program.groups.find((group) => group.stage === entry.source.stage && group.group === entry.source.day)?.week ?? 1,
          group: entry.source.day,
          sourceLabel: program.groups.find((group) => group.stage === entry.source.stage && group.group === entry.source.day)?.sourceLabel ?? `Day ${entry.source.day}`,
          indexInGroup,
          globalOrder: entry.source.sourceOrder,
          printedPage: entry.source.printedPage,
          verification: entry.source.verification,
          metadata: entry.source.metadata,
        },
      }
    }),
  }
}

function vocabularyStageLabel(program: VocabularyProgram, stage: string): string {
  const configured = program.structure?.stages?.find((candidate) => candidate.key === stage)
  if (configured) return configured.label
  if (stage === 'core') return '核心掌握词'
  if (stage === 'basic') return '基础识记词'
  return stage === 'recognition' ? '认识拓展词' : stage
}

function VocabularyPronunciationGuide({
  entry,
  compact = false,
  accent = 'american',
}: {
  entry: VocabularyEntry
  compact?: boolean
  accent?: VocabularyAccent
}) {
  const { mode } = entry.learning.pronunciationGuide
  const parts = entry.pronunciationParts?.[accent] ?? entry.learning.pronunciationGuide.parts
  if (parts.length === 1 && !parts[0].phonetic && parts[0].spelling === entry.headword) return null // 短语不拆音节，也没有音标
  const separator = mode === 'forms' ? '/' : '·'
  const label = mode === 'forms'
    ? `${entry.headword} 的两个词形及读音`
    : `${entry.headword} 按音节拆分及对应读音`

  return (
    <div
      className={compact ? 'vocabulary-breakdown vocabulary-breakdown-compact' : 'vocabulary-breakdown'}
      aria-label={label}
    >
      {parts.map((part, index) => (
        <span className="vocabulary-breakdown-group" key={`${accent}-${part.spelling}-${part.phonetic}`}>
          {index > 0 && (
            <i className="vocabulary-breakdown-connector" aria-hidden="true">
              {separator}
            </i>
          )}
          <span className="vocabulary-breakdown-part">
            <strong>{part.spelling}</strong>
            {part.phonetic && <small lang="en-fonipa">{part.phonetic}</small>}
          </span>
        </span>
      ))}
    </div>
  )
}

function VocabularyExample({
  example,
  compact = false,
}: {
  example: VocabularyExampleContent
  compact?: boolean
}) {
  const { english, chinese, highlight } = example
  const highlightStart = vocabularyExampleHighlightStart(example)
  const before = highlightStart >= 0 ? english.slice(0, highlightStart) : english
  const after = highlightStart >= 0 ? english.slice(highlightStart + highlight.length) : ''

  return (
    <div className={compact ? 'vocabulary-example vocabulary-example-compact' : 'vocabulary-example'}>
      <p lang="en">
        {before}
        {highlightStart >= 0 && <strong>{highlight}</strong>}
        {after}
      </p>
      <span>{chinese}</span>
    </div>
  )
}

function paginateVocabularyEntries(
  entries: VocabularyEntry[],
  entriesPerPage: number,
  sections: Array<{ startIndex: number; title: string; markSheetId?: string; markSheetUrl?: string }> = [],
  restartNumbers = false,
): Array<{ entries: VocabularyEntry[]; title: string; startIndex: number; markSheet?: { id: string; url: string; page: number } }> {
  const normalizedSections = sections.length ? sections : [{ startIndex: 0, title: '' }]
  const pages: ReturnType<typeof paginateVocabularyEntries> = []
  normalizedSections.forEach((section, sectionIndex) => {
    const endIndex = normalizedSections[sectionIndex + 1]?.startIndex ?? entries.length
    const sectionEntries = entries.slice(section.startIndex, endIndex)
    for (let index = 0; index < sectionEntries.length; index += entriesPerPage) {
      pages.push({
        entries: sectionEntries.slice(index, index + entriesPerPage),
        title: section.title,
        startIndex: (restartNumbers ? 0 : section.startIndex) + index,
        ...(section.markSheetId ? { markSheet: { id: section.markSheetId, url: section.markSheetUrl ?? '', page: index / entriesPerPage + 1 } } : {}),
      })
    }
  })
  return pages
}

/** 例句填空：上面中文，下面挖了空的例句。挖哪几个词见 shared/vocabulary/exampleCloze.mjs。 */
function VocabularyClozePrint({ pages, teacher, title }: {
  pages: ReturnType<typeof paginateVocabularyEntries>
  teacher: boolean
  title: string
}) {
  const label = teacher ? '例句填空答案' : '例句填空'
  return pages.map(({ entries, title: pageTitle, startIndex }, pageIndex) => (
    <div className="vocabulary-print-page" key={pageIndex}>
      <header className="vocabulary-print-header">
        <div>
          <h1>{pageTitle || title || label}</h1>
          <p>{teacher ? label : '看中文，把例句补完整。给了首字母的从它写起。'}</p>
        </div>
      </header>
      <ol className="vocabulary-cloze-list">
        {entries.map((entry, index) => {
          const { example } = entry.learning
          return (
            <li key={`${entry.id}-${index}`}>
              <span>{startIndex + index + 1}</span>
              <div>
                <p>{example.chinese}</p>
                <p lang="en">
                  {buildExampleCloze(entry.headword, example).map((part, partIndex) => part.answer === undefined
                    ? <Fragment key={partIndex}>{part.text}</Fragment>
                    : teacher
                      ? <strong key={partIndex}>{part.answer}</strong>
                      : <span className="vocabulary-cloze-blank" key={partIndex}>{part.hint || '\u00a0'}</span>)}
                </p>
                {teacher && <small>{entry.headword} · {formatCoreMeanings(entry)}</small>}
              </div>
            </li>
          )
        })}
      </ol>
      <footer className="vocabulary-dictation-print-footer">
        <span>{title} · {label}</span>
        <span>第 {pageIndex + 1} / {pages.length} 页</span>
      </footer>
    </div>
  ))
}

/** 教师答案一格放不下的长词收小一两档，不从词中间断开；档位按服务器出 PDF 用的较宽衬线字体量的。 */
function answerFitClass(text: string, long: number, longest: number): string {
  const length = Math.max(...text.split(/[\s/]+/u).map((part) => part.length))
  return length > longest ? ' is-longest' : length > long ? ' is-long' : ''
}

function splitVocabularyDictationColumns(entries: VocabularyEntry[]): [VocabularyEntry[], VocabularyEntry[]] {
  const leftColumnCount = Math.ceil(entries.length / 2)
  return [entries.slice(0, leftColumnCount), entries.slice(leftColumnCount)]
}

function formatVocabularyList(entries: VocabularyEntry[]): string {
  return entries
    .map((entry, index) => `${index + 1}. ${formatVocabularyListEntry(entry)}`)
    .join('\n')
}

function frequencyStageLabel(stage: string | undefined): string {
  if (stage === 'high_frequency') return '高频词'
  if (stage === 'mid_frequency') return '中频词'
  if (stage === 'low_frequency') return '低频词'
  return ''
}

function curriculumTagLabel(tag: NonNullable<VocabularyEntry['source']['metadata']>['curriculumTag']): string {
  if (tag === 'initial') return '初中已学'
  if (tag === 'required') return '高中必修'
  if (tag === 'elective') return '高中选择性必修'
  return ''
}

function adaptVocabularySetEntry(entry: VocabularySetEntry): VocabularyEntry {
  return {
    id: entry.id,
    headword: entry.headword,
    phonetic: entry.phonetic,
    phonetics: entry.phonetics,
    partOfSpeech: entry.partOfSpeech,
    sourceMeanings: entry.sourceMeanings?.length ? entry.sourceMeanings : [entry.teachingSense],
    teachingSense: entry.teachingSense,
    teachingSenses: entry.teachingSenses,
    visualKey: entry.visual.key,
    visual: entry.visual,
    audio: entry.audio,
    audioVariants: entry.audioVariants,
    learning: {
      pronunciationGuide: {
        mode: entry.pronunciationMode,
        parts: entry.syllables.map((part) => typeof part === 'string'
          ? { spelling: part, phonetic: '' }
          : part),
      },
      example: entry.example,
    },
    pronunciationParts: entry.pronunciationParts,
    source: {
      title: '',
      edition: '',
      stage: 'core',
      week: 1,
      group: 1,
      sourceLabel: '',
      indexInGroup: 1,
      globalOrder: 1,
      printedPage: 1,
      verification: 'index-and-heading-reviewed',
    },
  }
}

export function VocabularyReviewPage(props: VocabularyReviewPageProps) {
  const [printRequest] = useState<VocabularyPrintRequest | null>(readVocabularyPrintRequest)
  const picturePrint = printRequest?.kind === 'picture-practice' || printRequest?.kind === 'picture-answer'
  const [program, setProgram] = useState<VocabularyProgram>(calibrationVocabularyProgram)
  const [programs, setPrograms] = useState<VocabularyProgramSummaryDto[]>([])
  const [activeProgramId, setActiveProgramId] = useState(readRequestedProgramId)
  const [programLoadState, setProgramLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [reviewState, setReviewState] = useState(() => createVocabularyReviewState(TARGET_UNFAMILIAR_COUNT))
  const [runId, setRunId] = useState<string | null>(null)
  const [runStatus, setRunStatus] = useState<VocabularyReviewRunDto['status']>('active')
  const [mainProgressCursor, setMainProgressCursor] = useState(0)
  const [reviewAccent, setReviewAccent] = useState<VocabularyAccent>(() => readVocabularyAudioAccent(activeProgramId))
  const [runState, setRunState] = useState<'loading' | 'setup' | 'active' | 'error'>('loading')
  const [students, setStudents] = useState<VocabularyStudentDto[]>([])
  const [studentSelection, setStudentSelection] = useState<{ programId: string; studentId: string | null } | null>(null)
  const activeStudentId = studentSelection?.programId === activeProgramId ? studentSelection.studentId : null
  // 要新过几个由计划算出来（背几天、每天几个，减去上次的错词）；老师也可以直接改这个数，null 就是照计划。
  const [targetInput, setTargetInput] = useState<string | null>(null)
  const [, redrawPlan] = useReducer((count: number) => count + 1, 0)
  const [wrongWords, setWrongWords] = useState<{ studentId: string; programId: string; count: number | null } | null>(null)
  const planChoice = readPlanChoice(activeStudentId ?? '')
  const wrongWordsHere = wrongWords?.studentId === activeStudentId && wrongWords.programId === activeProgramId ? wrongWords : null
  const wrongWordCount = wrongWordsHere?.count ?? 0
  const reviewEvery = planChoice.reviewEvery ?? 0
  // 定了几份一复习的，错词等复习份，顽固生词另外带，都不占新词；没定的照旧给上次的错词留名额（BUB-797）。
  const [stubborn, setStubborn] = useState<{ key: string; total: number; ready: number; carriedToday: number } | null>(null)
  const stubbornKey = `${activeProgramId}:${activeStudentId}`
  const stubbornHere = reviewEvery && stubborn?.key === stubbornKey ? stubborn : null
  const stubbornCount = Math.min(stubbornHere?.ready ?? 0, stubbornLimit(planChoice, stubbornHere?.carriedToday))
  const plan = planNewWords(planChoice, reviewEvery ? 0 : wrongWordCount)
  const oncePlan = isOncePlan(planChoice)
  const targetText = targetInput ?? String(oncePlan ? onceWords(planChoice) : plan.fresh)
  const targetCount = Math.max(1, Math.min(VOCABULARY_WORD_LIMIT, Math.trunc(Number(targetText)) || 1))
  // 到了该复习的那次，老师也可以先不复习、照常过新词；下次来再提醒。
  const [reviewSkippedFor, setReviewSkippedFor] = useState<string | null>(null)
  const changePlan = (choice: PlanChoice) => {
    if (activeStudentId) savePlanChoice(activeStudentId, choice)
    setTargetInput(null)
    redrawPlan()
  }
  const setActiveStudentId = useCallback((studentId: string | null) => {
    setStudentSelection({ programId: activeProgramId, studentId })
  }, [activeProgramId])
  const [studentsState, setStudentsState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [studentCreateOpen, setStudentCreateOpen] = useState(false)
  // ⓘ 开着的是哪一个词：换词时自然关上，不用另写 effect 去关。
  const [entryInfoFor, setEntryInfoFor] = useState<string | null>(null)
  const [studentNameInput, setStudentNameInput] = useState('')
  const [studentFormError, setStudentFormError] = useState('')
  const [requestBusy, setRequestBusy] = useState(false)
  const [requestError, setRequestError] = useState('')
  // 「没存住」这一类报错要上危险色（DESIGN.md §5 Notices：只有「没保存」「会丢东西」才上）。
  // 记下这句报错的原文；页面上的报错还是这句时才标危险，被别的报错换掉或清空就自然不标了。
  const [unsavedError, setUnsavedError] = useState('')
  const reportUnsaved = useCallback((text: string) => {
    setUnsavedError(text)
    setRequestError(text)
  }, [])
  // 加载失败的「重试」（BUB-332）：只重新取失败的那一份，不刷新整页。记下是哪句报错配的重试，
  // 页面上的报错被别的话换掉或清空时，重试键自然不显示。再试也没用的（不存在、没权限）不给重试。
  const [loadRetry, setLoadRetry] = useState({ programs: 0, program: 0, students: 0 })
  const [requestRetry, setRequestRetry] = useState<{ text: string; run: () => void } | null>(null)
  const reportLoadFailure = useCallback((task: string, error: unknown, retry: () => void) => {
    const text = describeError(task, error)
    setRequestError(text)
    setRequestRetry(errorCopy(error).retryable ? {
      text,
      run: () => {
        setRequestError('')
        setRequestRetry(null)
        retry()
      },
    } : null)
  }, [])
  const [vocabularySet, setVocabularySet] = useState<VocabularySetDto | null>(null)
  // 带着某一组的链接进来（BUB-671）：先问清这一组是哪套词库、哪个学生的，三样一趟取齐就把词表画出来；
  // 整套词库（几 MB）和进度在后面接着读。取不齐就放行，照平常的顺序读，报错也由那边说。
  const [routeResolved, setRouteResolved] = useState(() => Boolean(printRequest) || !props.requestedSetId)
  const routeReady = routeResolved || !props.requestedSetId
  // 上面取齐的东西，下面三段各跳过一次重复读取。
  const routeLoadedRef = useRef({ programs: false, students: false, progress: false })
  const [recentSets, setRecentSets] = useState<VocabularySetDto[]>([])
  const [shareId, setShareId] = useState<string | null>(null)
  const listClipboard = useClipboardCopy()
  const [weekPlanOpen, setWeekPlanOpen] = useState(false)
  // 每次回到首页都重读上次的错词：老师可能刚在手机上批改过。
  const planOnScreen = Boolean(activeStudentId) && runState === 'setup' && !vocabularySet
  useEffect(() => {
    if (!planOnScreen || !activeStudentId) return
    let cancelled = false
    const studentId = activeStudentId
    getVocabularyMarkStates(studentId, activeProgramId)
      .then(({ wrong }) => { if (!cancelled) setWrongWords({ studentId, programId: activeProgramId, count: wrong.length }) })
      .catch(() => { if (!cancelled) setWrongWords({ studentId, programId: activeProgramId, count: null }) })
    return () => { cancelled = true }
  }, [planOnScreen, activeStudentId, activeProgramId])
  useEffect(() => {
    if (!planOnScreen || !activeStudentId || !reviewEvery) return
    let cancelled = false
    loadStubbornWords({ programId: activeProgramId, studentId: activeStudentId, sets: recentSets })
      .then(({ total, readyIds, carriedToday }) => { if (!cancelled) setStubborn({ key: stubbornKey, total, ready: readyIds.length, carriedToday }) })
      .catch((error: unknown) => { if (!cancelled) setRequestError(describeError('读取顽固生词', error)) })
    return () => { cancelled = true }
  }, [planOnScreen, activeStudentId, activeProgramId, reviewEvery, recentSets, stubbornKey])
  const cycle = reviewEvery ? reviewCycle(recentSets, reviewEvery, localDay(new Date()), planChoice.reviewSince) : null
  // 带上日期：今天说了先不复习，下次来还会提醒。
  const reviewKey = `${activeProgramId}:${activeStudentId}:${localDay(new Date())}`
  // 过到一半的那轮先过完，不拦。
  const reviewNow = Boolean(cycle?.due) && !runId && reviewSkippedFor !== reviewKey
  const shareClipboard = useClipboardCopy()
  const copyStatus = listClipboard.copied ? 'copied' : listClipboard.error ? 'error' : 'idle'
  const shareCopyStatus = shareClipboard.copied ? 'copied' : shareClipboard.error ? 'error' : 'idle'
  const [printAccent, setPrintAccent] = useState<VocabularyAccent>(printRequest?.accent ?? 'american')
  const [printLoadState, setPrintLoadState] = useState<'idle' | 'loading' | 'ready' | 'error'>(printRequest ? 'loading' : 'idle')
  const [pictureRows, setPictureRows] = useState<PicturePracticeRow[] | null>(null)
  const [printSections, setPrintSections] = useState<Array<{ startIndex: number; title: string; markSheetId?: string; markSheetUrl?: string }>>([])
  const [printRestartNumbers, setPrintRestartNumbers] = useState(false)
  const [printShareKind, setPrintShareKind] = useState<'listen' | 'dictation' | null>(null)
  const [printHandwritingMode, setPrintHandwritingMode] = useState<VocabularyHandwritingMode>('standard')
  const [pdfDownloadBusy, setPdfDownloadBusy] = useState(false)
  // 等待第五轮（2026-11-15）：下载（PDF / ZIP）等过 10 秒，在键下方、出错那一行的位置多说一句（键上的图标照旧自己演）。
  const pdfDownloadSlow = useSlowWait(pdfDownloadBusy)
  // 等待第五轮（2026-11-15）：读词库、学生档案、过词进度这一段整页在等，画开始页的灰块，走门槛（300ms 内不出、出了至少留 500ms）。
  // 已经打开一组词时不等整套词库：词表用的是这一组自己存的内容。打印页另有自己的就绪判断。
  const setPanelReady = !printRequest && Boolean(props.requestedSetId && vocabularySet) && studentsState === 'ready' && runState === 'setup'
  const progressLoading = !setPanelReady
    && (programLoadState === 'loading' || studentsState === 'loading' || runState === 'loading')
  const progressOpeningPhase = useDelayedBusy(progressLoading)
  // 等待第六轮（2026-11-15）：右上那一栏也画灰块，和下面开始页那块同一个阶段（读完、留够 500ms 一起换成真的）。读出错时不画。
  const headingSkeletonPending = (progressLoading || progressOpeningPhase === 'waiting')
    && programLoadState !== 'error' && studentsState !== 'error'
  const [downloadOptionsOpen, setDownloadOptionsOpen] = useState(false)
  const [downloadKind, setDownloadKind] = useState<VocabularySetPrintKind | 'bundle'>('cards')
  // 本卷词汇页「生成听写单」带词过来（history.state，刷新后仍在；直接打开链接时没有，照常是空的）。
  const [handedInput] = useState(readHandedVocabularyInput)
  const [directInputOpen, setDirectInputOpen] = useState(Boolean(handedInput))
  const [collectedRunOpen, setCollectedRunOpen] = useState<string | null>(null)
  const [pendingShareDownload, setPendingShareDownload] = useState<{
    kind: 'cards' | 'dictation' | 'bundle'
    mode: FileSaveMode
  } | null>(null)
  const [handwritingSelectionMode, setHandwritingSelectionMode] = useState<FileSaveMode | null>(null)
  const [directVocabularyInput, setDirectVocabularyInput] = useState(handedInput)
  const [setTitleInput, setSetTitleInput] = useState('')
  const [editingSetTitle, setEditingSetTitle] = useState(false)
  const renameTriggerRef = useRef<HTMLButtonElement>(null)
  const [progressExplorerOpen, setProgressExplorerOpen] = useState(false)
  const [progressExplorerWeek, setProgressExplorerWeek] = useState(1)
  const [progressSelectionId, setProgressSelectionId] = useState<string | null>(null)
  const [progressUpdateMessage, setProgressUpdateMessage] = useState('')
  const [progressUpdateError, setProgressUpdateError] = useState('')
  const [progressReload, setProgressReload] = useState(0)
  const reviewAudioRef = useRef<HTMLAudioElement | null>(null)
  const audioIcon = useAudioIconState()
  const playAudioIcon = audioIcon.play
  const downloadTriggerRef = useRef<HTMLButtonElement>(null)
  const progressToggleRef = useRef<HTMLButtonElement>(null)
  const progressCurrentRef = useRef<HTMLDivElement | null>(null)
  const shiftKeyCandidateRef = useRef(false)

  function syncVocabularySetRoute(setId: string | null) {
    replaceVocabularySetUrl(setId)
    if (setId === null) props.onVocabularySetRouteChange(null)
  }

  const completion = runStatus === 'frozen' ? 'frozen' : runStatus === 'target_reached'
    ? 'target-reached'
    : runStatus === 'program_exhausted'
      ? 'program-exhausted'
      : getVocabularyReviewCompletion(program, reviewState)
  const currentEntry = program.entries[reviewState.cursor] ?? null
  const boundHintExample = currentEntry?.learning.visualExample
  const hintScene = reviewState.revealed && currentEntry && boundHintExample
    && currentEntry.visual?.binding?.mode === 'sentence-scene'
    && boundHintExample.version === currentEntry.learning.example.version
    && canShowVocabularyVisual(currentEntry, boundHintExample)
    ? boundHintExample
    : undefined
  const separateHintScene = hintScene && hintScene.english !== currentEntry?.learning.example.english
  const knownCount = countVocabularyDecisions(reviewState, 'known')
  const unfamiliarEntries = useMemo(
    () => getUnfamiliarVocabularyEntries(program, reviewState),
    [program, reviewState],
  )
  const printEntries = useMemo(
    () => vocabularySet ? vocabularySet.entries.map(adaptVocabularySetEntry) : unfamiliarEntries,
    [unfamiliarEntries, vocabularySet],
  )
  const picturePrintEmpty = printRequest?.kind === 'picture-practice' && pictureRows !== null
    && !pictureRows.some((row) => row.image)
  const picturePrintError = picturePrintEmpty
    ? '所选单词没有适合单独出题的图片。下载「看图说义教师答案」可查看原因。'
    : ''
  useEffect(() => {
    if (!picturePrint || !vocabularySet) return
    const controller = new AbortController()
    void readPicturePracticeRows(vocabularySet.entries, controller.signal).then((rows) => {
      if (!controller.signal.aborted) setPictureRows(rows)
    })
    return () => controller.abort()
  }, [picturePrint, vocabularySet])
  const printPages = useMemo(
    () => paginateVocabularyEntries(
      printEntries,
      printRequest?.kind === 'handwriting'
          ? printHandwritingMode === 'single'
            ? HANDWRITING_SINGLE_ENTRIES_PER_PAGE
            : HANDWRITING_PRINT_ENTRIES_PER_PAGE
        : printRequest?.kind === 'cloze' || printRequest?.kind === 'cloze-answer'
        ? CLOZE_PRINT_ENTRIES_PER_PAGE
        : printRequest?.kind === 'dictation' || printRequest?.kind === 'answer'
        ? DICTATION_PRINT_ENTRIES_PER_PAGE
        : CARD_PRINT_ENTRIES_PER_PAGE,
      printSections,
      printRestartNumbers,
    ),
    [printEntries, printHandwritingMode, printRequest?.kind, printRestartNumbers, printSections],
  )
  const directInputResult = useMemo(
    () => filterVocabularyInput(directVocabularyInput, program.entries),
    [directVocabularyInput, program.entries],
  )
  const directInputOverLimit = directInputResult.matchedEntries.length > VOCABULARY_WORD_LIMIT
  const activeStudent = students.find((student) => student.id === activeStudentId) ?? null
  const mainProgressEntry = program.entries[mainProgressCursor] ?? null
  const hasUnfinishedRun = Boolean(runId && runStatus !== 'frozen')
  const currentStage = currentEntry?.source.stage ?? 'core'
  const entryInfoOpen = Boolean(currentEntry && entryInfoFor === currentEntry.id)
  const setEntryInfoOpen = (open: boolean) => setEntryInfoFor(open && currentEntry ? currentEntry.id : null)
  const currentStageLabel = vocabularyStageLabel(program, currentStage)
  const showSetupTools = !progressExplorerOpen && !vocabularySet && runState !== 'active'
  /** 开始页（还没进词、没开词组和进度）：页题用「过生词」。 */
  const onHome = showSetupTools && programLoadState !== 'error' && studentsState !== 'error'
  const showingWord = runState === 'active' && completion === 'active' && !vocabularySet && !progressExplorerOpen
  const courseFinished = !mainProgressEntry
  const nextEntry = hasUnfinishedRun ? currentEntry : mainProgressEntry
  const collectedOpen = Boolean(runId && collectedRunOpen === runId)

  useEffect(() => {
    if (progressExplorerOpen) progressCurrentRef.current?.focus()
  }, [progressExplorerOpen])

  useEffect(() => {
    setDownloadOptionsOpen(false)
    setPendingShareDownload(null)
    setDownloadKind('cards')
    setHandwritingSelectionMode(null)
  }, [vocabularySet?.id])

  const playEntry = useCallback((entry: VocabularyEntry, reportError: boolean) => {
    reviewAudioRef.current?.pause()
    const audio = new Audio(getVocabularyAudioPath(entry, reviewAccent))
    reviewAudioRef.current = audio
    void playAudioIcon(audio, entry.id).catch(() => {
      if (reviewAudioRef.current !== audio || !reportError) return
      setRequestError(`${reviewAccent === 'american' ? '美音' : '英音'}暂时无法播放，请稍后重试。`)
    })
  }, [playAudioIcon, reviewAccent])

  const applyRun = useCallback((run: VocabularyReviewRunDto, options: { activate?: boolean } = {}) => {
    if (!activeStudentId || run.studentId !== activeStudentId) return
    setRunId(run.id)
    setRunStatus(run.status)
    setTargetInput(String(run.targetUnfamiliarCount))
    setReviewState({
      cursor: run.cursor,
      targetUnfamiliarCount: run.targetUnfamiliarCount,
      decisions: run.decisions,
      decisionOrder: run.decisionOrder,
      revealed: false,
    })
    if (run.mode === 'main') setMainProgressCursor(run.cursor)
    window.localStorage.setItem(runStorageKey(activeProgramId, activeStudentId), run.id)
    if (options.activate === false) {
      setRunState('setup')
    } else {
      window.localStorage.removeItem(pausedRunStorageKey(activeProgramId, activeStudentId))
      setRunState('active')
    }
  }, [activeProgramId, activeStudentId])

  useEffect(() => {
    if (routeReady || !props.requestedSetId) return
    let cancelled = false
    Promise.all([getVocabularySet(props.requestedSetId), listVocabularyPrograms(), listVocabularyStudents()])
      .then(([set, nextPrograms, nextStudents]) => {
        if (cancelled) return
        if (nextPrograms.some((item) => item.id === set.programId)
          && nextStudents.some((student) => student.id === set.studentId)) {
          routeLoadedRef.current = { programs: true, students: true, progress: true }
          setPrograms(nextPrograms)
          setActiveProgramId(set.programId)
          setStudents(nextStudents)
          setStudentSelection({ programId: set.programId, studentId: set.studentId })
          setStudentsState('ready')
          setVocabularySet(set)
          setShareId(set.share?.status === 'active' ? set.share.shareId : null)
          setRunState('setup')
        }
        setRouteResolved(true)
      })
      .catch(() => { if (!cancelled) setRouteResolved(true) })
    return () => { cancelled = true }
  }, [props.requestedSetId, routeReady])

  useEffect(() => {
    if (printRequest || !routeReady) return
    if (routeLoadedRef.current.programs) {
      routeLoadedRef.current.programs = false
      return
    }
    listVocabularyPrograms()
      .then((nextPrograms) => {
        if (!nextPrograms.length) throw new Error('当前没有可用的词汇课程。')
        const requestedId = readRequestedProgramId()
        const nextProgramId = nextPrograms.some((item) => item.id === requestedId)
          ? requestedId
          : nextPrograms[0].id
        setPrograms(nextPrograms)
        setActiveProgramId(nextProgramId)
      })
      .catch((error: unknown) => {
        setProgramLoadState('error')
        reportLoadFailure('加载词汇课程列表', error, () => {
          setProgramLoadState('loading')
          setLoadRetry((keys) => ({ ...keys, programs: keys.programs + 1 }))
        })
      })
  }, [printRequest, loadRetry.programs, routeReady])

  useEffect(() => {
    if (picturePrint) return
    if (!printRequest && !programs.some((item) => item.id === activeProgramId)) return
    // 打印页等单词集回来、知道它属于哪套词库后再取词库，不先白取一次默认词库。
    if (printRequest && printLoadState !== 'ready') return
    let cancelled = false
    setProgramLoadState('loading')
    if (!printRequest) {
      const savedAccent = readVocabularyAudioAccent(activeProgramId)
      setReviewAccent(savedAccent)
      setPrintAccent(savedAccent)
    }
    fetchVocabularyProgram(activeProgramId)
      .then((nextProgram) => {
        if (cancelled) return
        setProgram(adaptVocabularyProgram(nextProgram))
        setProgramLoadState('ready')
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setProgramLoadState('error')
        reportLoadFailure('加载完整词库', error, () => {
          setProgramLoadState('loading')
          setLoadRetry((keys) => ({ ...keys, program: keys.program + 1 }))
        })
      })
    return () => { cancelled = true }
  }, [activeProgramId, picturePrint, printRequest, printLoadState, programs, loadRetry.program])

  useEffect(() => {
    if (printRequest) {
      setStudentsState('ready')
      setRunState('setup')
      const loadPrint = printRequest.printJobId
        ? getVocabularyPrintJob(printRequest.printJobId).then((printJob) => {
            if (printJob.vocabularySet.programId !== activeProgramId) {
              setActiveProgramId(printJob.vocabularySet.programId)
            }
            setVocabularySet(printJob.vocabularySet)
            setShareId(printJob.vocabularySet.share?.status === 'active' ? printJob.vocabularySet.share.shareId : null)
            setPrintSections(printJob.sections)
            setPrintRestartNumbers(printJob.restartNumbers === true)
            setPrintShareKind(printJob.shareKind)
            setPrintAccent(printJob.accent)
            setPrintHandwritingMode(printJob.handwritingMode === 'single' ? 'single' : 'standard')
          })
        : getVocabularySet(printRequest.setId!).then((nextSet) => {
            if (vocabularyPrintRequiresShare(printRequest.kind) && nextSet.share?.status !== 'active') {
              throw new Error('请先生成公开二维码，再下载带二维码的单词卡或听写纸。')
            }
            if (nextSet.programId !== activeProgramId) setActiveProgramId(nextSet.programId)
            setVocabularySet(nextSet)
            setShareId(nextSet.share?.status === 'active' ? nextSet.share.shareId : null)
            setPrintShareKind(printRequest.kind === 'dictation' ? 'dictation' : 'listen')
            setPrintHandwritingMode('standard')
          })
      loadPrint
        .then(() => setPrintLoadState('ready'))
        .catch((error: unknown) => {
          setPrintLoadState('error')
          reportLoadFailure('加载单词纸内容', error, () => {
            setPrintLoadState('loading')
            setLoadRetry((keys) => ({ ...keys, students: keys.students + 1 }))
          })
        })
      return
    }
    if (!routeReady) return
    if (routeLoadedRef.current.students) {
      routeLoadedRef.current.students = false
      return
    }
    let cancelled = false
    listVocabularyStudents()
      .then((nextStudents) => {
        if (cancelled) return
        const preferredId = window.localStorage.getItem(vocabularyReviewStudentStorageKey(activeProgramId))
        const nextActive = nextStudents.find((student) => student.id === preferredId) ?? nextStudents[0]
        setStudents(nextStudents)
        setActiveStudentId(nextActive?.id ?? null)
        setStudentsState('ready')
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setStudentsState('error')
        setRunState('error')
        reportLoadFailure('加载学生档案', error, () => {
          setStudentsState('loading')
          setRunState('loading')
          setLoadRetry((keys) => ({ ...keys, students: keys.students + 1 }))
        })
      })
    return () => { cancelled = true }
  }, [activeProgramId, printRequest, setActiveStudentId, loadRetry.students, routeReady])

  useEffect(() => {
    if (!activeStudentId) return
    const studentId = activeStudentId
    const isDefaultStudent = students.find((student) => student.id === studentId)?.isDefault === true
    let cancelled = false
    window.localStorage.setItem(vocabularyReviewStudentStorageKey(activeProgramId), studentId)
    // 这一组已经画出来了：只在后面补读最近几组和进度，不收回词表。
    const setAlreadyOpen = routeLoadedRef.current.progress && Boolean(props.requestedSetId)
    routeLoadedRef.current.progress = false
    if (!setAlreadyOpen) {
      setRunState('loading')
      setVocabularySet(null)
      setShareId(null)
    }
    setRunId(null)
    setRunStatus('active')
    setRecentSets([])
    setMainProgressCursor(0)
    setReviewState(createVocabularyReviewState(TARGET_UNFAMILIAR_COUNT))
    setProgressExplorerOpen(false)
    setProgressSelectionId(null)
    setProgressUpdateMessage('')
    setProgressUpdateError('')

    async function loadStudentVocabulary() {
      try {
        const [nextSets, progress] = await Promise.all([
          listVocabularySets(activeProgramId, studentId),
          getVocabularyProgress(activeProgramId, studentId),
        ])
        if (cancelled) return
        setRecentSets(nextSets)
        setTargetInput(null)
        setMainProgressCursor(progress.cursor)
        if (setAlreadyOpen) return
        if (props.requestedSetId) {
          const requestedSet = nextSets.find((set) => set.id === props.requestedSetId)
            ?? await getVocabularySet(props.requestedSetId)
          if (cancelled) return
          if (requestedSet.programId !== activeProgramId) {
            setActiveProgramId(requestedSet.programId)
            return
          }
          if (requestedSet.studentId !== studentId) {
            const requestedStudent = students.find((student) => student.id === requestedSet.studentId)
            if (!requestedStudent) throw new Error('这个生词组不属于当前教师的学生档案。')
            setActiveStudentId(requestedStudent.id)
            return
          }
          setVocabularySet(requestedSet)
          setShareId(requestedSet.share?.status === 'active' ? requestedSet.share.shareId : null)
          setRunState('setup')
          return
        }
        const savedRunId = window.localStorage.getItem(runStorageKey(activeProgramId, studentId))
          ?? (activeProgramId === DEFAULT_PROGRAM_ID && isDefaultStudent
            ? window.localStorage.getItem(LEGACY_RUN_STORAGE_KEY)
            : null)
        const currentRun = await getCurrentVocabularyReviewRun(activeProgramId, studentId)
        if (cancelled) return
        if (currentRun) {
          const pausedRunId = window.localStorage.getItem(pausedRunStorageKey(activeProgramId, studentId))
          applyRun(currentRun, { activate: pausedRunId !== currentRun.id })
          return
        }
        if (savedRunId) {
          try {
            const { reviewRun: run, vocabularySet: frozenSet } = await getVocabularyReviewRun(savedRunId)
            if (cancelled) return
            if (run.studentId !== studentId) throw new Error('保存的过词轮次不属于当前学生。')
            if (run.status !== 'frozen') throw new Error('本地轮次已不是服务端当前轮次。')
            if (!frozenSet) throw new Error('已冻结的生词组没有找到，请稍后重试。')
            if (activeProgramId === DEFAULT_PROGRAM_ID && isDefaultStudent) {
              window.localStorage.removeItem(LEGACY_RUN_STORAGE_KEY)
            }
            setVocabularySet(frozenSet)
            setShareId(frozenSet.share?.status === 'active' ? frozenSet.share.shareId : null)
            applyRun(run, { activate: false })
            return
          } catch {
            window.localStorage.removeItem(runStorageKey(activeProgramId, studentId))
            if (activeProgramId === DEFAULT_PROGRAM_ID && isDefaultStudent) {
              window.localStorage.removeItem(LEGACY_RUN_STORAGE_KEY)
            }
          }
        }
        setRunState('setup')
      } catch (error) {
        if (cancelled) return
        if (!setAlreadyOpen) setRunState('error')
        reportLoadFailure('加载学生过词进度', error, () => {
          // 词表还开着：重试也只补读，不收回词表。
          if (setAlreadyOpen) routeLoadedRef.current.progress = true
          setProgressReload((version) => version + 1)
        })
      }
    }

    void loadStudentVocabulary()
    return () => { cancelled = true }
  }, [activeProgramId, activeStudentId, applyRun, progressReload, props.requestedSetId, setActiveStudentId, students])

  useEffect(() => () => {
    reviewAudioRef.current?.pause()
    reviewAudioRef.current = null
  }, [])

  useEffect(() => {
    if (vocabularySet) setSetTitleInput(vocabularySet.title)
    setEditingSetTitle(false)
  }, [vocabularySet?.id, vocabularySet?.title])

  useEffect(() => {
    if (runState !== 'active' || progressExplorerOpen || completion !== 'active' || !currentEntry) return
    playEntry(currentEntry, false)
  }, [completion, currentEntry, playEntry, progressExplorerOpen, runState])

  const decide = useCallback((verdict: VocabularyReviewVerdict) => {
    const entry = program.entries[reviewState.cursor]
    if (programLoadState !== 'ready' || runState !== 'active' || progressExplorerOpen || !runId || !entry || requestBusy || completion !== 'active') return
    setRequestBusy(true)
    setRequestError('')
    decideVocabularyReviewRun(runId, entry.id, verdict)
      .then(applyRun)
      .catch((error: unknown) => reportUnsaved(describeError('保存这次判断', error)))
      .finally(() => setRequestBusy(false))
  }, [applyRun, reportUnsaved, completion, program.entries, programLoadState, progressExplorerOpen, requestBusy, reviewState.cursor, runId, runState])

  const reveal = useCallback(() => {
    if (programLoadState !== 'ready' || runState !== 'active' || progressExplorerOpen) return
    setReviewState((current) => revealVocabularyEntry(current))
  }, [programLoadState, progressExplorerOpen, runState])

  const undo = useCallback(() => {
    if (programLoadState !== 'ready' || runState !== 'active' || progressExplorerOpen || !runId || requestBusy || !reviewState.decisionOrder.length) return
    setRequestBusy(true)
    setRequestError('')
    undoVocabularyReviewRun(runId, reviewState.decisionOrder[reviewState.decisionOrder.length - 1])
      .then(applyRun)
      .catch((error: unknown) => reportUnsaved(describeError('保存撤销', error)))
      .finally(() => setRequestBusy(false))
  }, [applyRun, reportUnsaved, programLoadState, progressExplorerOpen, requestBusy, reviewState.decisionOrder, runId, runState])

  useEffect(() => {
    if (runStatus === 'frozen' || entryInfoOpen || vocabularySet) return
    const isTypingTarget = (target: EventTarget | null) => {
      const element = target instanceof HTMLElement ? target : null
      return Boolean(element?.closest('input, textarea, select, [contenteditable="true"], [role="menu"], dialog')
        || (element?.closest('a, button') && !element.closest('.vocabulary-review-stage, .topbar-task')))
    }

    function onKeyDown(event: KeyboardEvent) {
      if (runState !== 'active' || progressExplorerOpen) {
        shiftKeyCandidateRef.current = false
        return
      }
      if (isTypingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) {
        shiftKeyCandidateRef.current = false
        return
      }
      if (event.key === 'Shift') {
        if (!event.repeat) shiftKeyCandidateRef.current = true
        event.preventDefault()
        return
      }
      if (event.shiftKey) {
        shiftKeyCandidateRef.current = false
        return
      }
      if (event.repeat) return

      // Tab 到按钮后，回车和空格由按钮自己处理。单按 Shift 等课堂快捷键仍可用。
      if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof Element && event.target.closest('button, a[href]')) return
      if (event.key === 'Enter') {
        event.preventDefault()
        decide('known')
      } else if (event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault()
        undo()
      } else if (event.key === ' ') {
        event.preventDefault()
        if (currentEntry) playEntry(currentEntry, true)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        reveal()
      }
    }

    function onKeyUp(event: KeyboardEvent) {
      if (event.key !== 'Shift' || runState !== 'active' || progressExplorerOpen) return
      const shouldDecide = shiftKeyCandidateRef.current
        && !isTypingTarget(event.target)
        && !event.metaKey
        && !event.ctrlKey
        && !event.altKey
      shiftKeyCandidateRef.current = false
      if (!shouldDecide) return
      event.preventDefault()
      decide('unfamiliar')
    }

    function onWindowBlur() {
      shiftKeyCandidateRef.current = false
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [currentEntry, decide, entryInfoOpen, playEntry, progressExplorerOpen, reveal, runState, runStatus, undo, vocabularySet])

  async function startReview() {
    if (programLoadState !== 'ready' || !activeStudentId) return
    setRequestBusy(true)
    setRequestError('')
    try {
      setVocabularySet(null)
      setShareId(null)
      window.localStorage.removeItem(pausedRunStorageKey(activeProgramId, activeStudentId))
      applyRun(await createVocabularyReviewRun(activeProgramId, activeStudentId, targetCount, { mode: 'main', updateTarget: true }))
    } catch (error) {
      setRequestError(describeError('开始过词', error))
      setRunState('error')
    } finally {
      setRequestBusy(false)
    }
  }

  function toggleProgressExplorer() {
    setProgressExplorerOpen((open) => {
      if (open) return false
      reviewAudioRef.current?.pause()
      reviewAudioRef.current = null
      const nextEntry = program.entries[mainProgressCursor] ?? program.entries[program.entries.length - 1]
      setProgressExplorerWeek(nextEntry?.source.week ?? 1)
      setProgressSelectionId(null)
      setProgressUpdateMessage('')
      setProgressUpdateError('')
      return true
    })
  }

  async function confirmProgressStart(entry: VocabularyEntry) {
    if (!activeStudentId || requestBusy) return
    setRequestBusy(true)
    setProgressUpdateMessage('')
    setProgressUpdateError('')
    try {
      const result = await setVocabularyProgressStart(activeProgramId, activeStudentId, entry.id, hasUnfinishedRun ? runId : null)
      const nextState = createVocabularyReviewState(result.progress.lastTarget)
      setMainProgressCursor(result.progress.cursor)
      setTargetInput(null)
      setReviewState({ ...nextState, cursor: result.progress.cursor })
      setRunId(null)
      setRunStatus('active')
      setRunState('setup')
      setProgressExplorerWeek(entry.source.week)
      setProgressSelectionId(null)
      setProgressUpdateMessage(`已将下一词设为 ${result.startEntry.headword}（第 ${result.startEntry.sourceOrder} 词）。`)
      window.requestAnimationFrame(() => progressCurrentRef.current?.focus())
      window.localStorage.removeItem(runStorageKey(activeProgramId, activeStudentId))
      window.localStorage.removeItem(pausedRunStorageKey(activeProgramId, activeStudentId))
      if (activeProgramId === DEFAULT_PROGRAM_ID && activeStudent?.isDefault) {
        window.localStorage.removeItem(LEGACY_RUN_STORAGE_KEY)
      }
      if (vocabularySet) syncVocabularySetRoute(null)
      setVocabularySet(null)
      setShareId(null)
    } catch (error) {
      if (error instanceof VocabularyApiError && ['vocabulary_progress_has_active_run', 'vocabulary_progress_run_changed'].includes(error.code)) {
        setRequestError('另一处已更新轮次。请核对当前进度后重新选择起点。')
        setProgressReload((version) => version + 1)
      } else {
        setProgressUpdateError(describeError('调整主进度', error))
      }
    } finally {
      setRequestBusy(false)
    }
  }

  function pauseReview() {
    if (!activeStudentId || !runId) return
    reviewAudioRef.current?.pause()
    reviewAudioRef.current = null
    window.localStorage.setItem(pausedRunStorageKey(activeProgramId, activeStudentId), runId)
    setReviewState((current) => ({ ...current, revealed: false }))
    setRequestError('')
    setRunState('setup')
  }

  async function startAnotherReview() {
    if (requestBusy) return
    setRequestBusy(true)
    setRequestError('')
    try {
      if (runId && !vocabularySet) {
        if (unfamiliarEntries.length) await saveRunVocabularySet(runId)
        else await discardVocabularyReviewRun(runId)
      }
      if (vocabularySet) syncVocabularySetRoute(null)
      if (activeStudentId) window.localStorage.removeItem(runStorageKey(activeProgramId, activeStudentId))
      if (activeStudentId) window.localStorage.removeItem(pausedRunStorageKey(activeProgramId, activeStudentId))
      if (activeProgramId === DEFAULT_PROGRAM_ID && activeStudent?.isDefault) {
        window.localStorage.removeItem(LEGACY_RUN_STORAGE_KEY)
      }
      setRunId(null)
      setRunStatus('active')
      setVocabularySet(null)
      setShareId(null)
      setReviewState(createVocabularyReviewState(targetCount))
      setRunState('setup')
      listClipboard.reset()
      shareClipboard.reset()
    } catch (error) {
      setRequestError(describeError('开始下一轮', error))
    } finally {
      setRequestBusy(false)
    }
  }

  function closeVocabularySet() {
    syncVocabularySetRoute(null)
    setVocabularySet(null)
    setShareId(null)
    setRequestError('')
    if (runStatus !== 'frozen') return

    if (activeStudentId) {
      window.localStorage.removeItem(runStorageKey(activeProgramId, activeStudentId))
      window.localStorage.removeItem(pausedRunStorageKey(activeProgramId, activeStudentId))
    }
    if (activeProgramId === DEFAULT_PROGRAM_ID && activeStudent?.isDefault) {
      window.localStorage.removeItem(LEGACY_RUN_STORAGE_KEY)
    }
    setRunId(null)
    setRunStatus('active')
    setReviewState(createVocabularyReviewState(targetCount))
  }

  async function saveRunVocabularySet(id: string) {
    // 结束时再挑一次：中途刷新过页面，或者刚查过，也不会漏、不会多。
    const choice = readPlanChoice(activeStudentId ?? '')
    const stubbornNow = choice.reviewEvery && activeStudentId
      ? await loadStubbornWords({ programId: activeProgramId, studentId: activeStudentId, sets: recentSets }) : null
    const extra = stubbornNow?.readyIds.slice(0, stubbornLimit(choice, stubbornNow.carriedToday)) ?? []
    const nextSet = await freezeVocabularyReviewRun(id, extra)
    setRecentSets((current) => [nextSet, ...current.filter((item) => item.id !== nextSet.id)])
    return nextSet
  }

  async function generateVocabularySet() {
    if (!runId || requestBusy) return
    setRequestBusy(true)
    setRequestError('')
    try {
      const nextSet = await saveRunVocabularySet(runId)
      syncVocabularySetRoute(nextSet.id)
      setVocabularySet(nextSet)
      setRunStatus('frozen')
      setRunState('active')
      reviewAudioRef.current?.pause()
      setShareId(nextSet.share?.status === 'active' ? nextSet.share.shareId : null)
      setSetTitleInput(nextSet.title)
      // 过词前已经定了背几天的，过完直接给他看分好的样子；整份背一周的停在词组，去下载资料。
      setWeekPlanOpen(!oncePlan)
    } catch (error) {
      setRequestError(describeError('生成生词纸', error))
    } finally {
      setRequestBusy(false)
    }
  }

  async function generateReviewSet(entryIds: string[]) {
    if (!activeStudentId || requestBusy || !entryIds.length) return
    setRequestBusy(true)
    setRequestError('')
    try {
      const nextSet = await createVocabularySetFromEntries(activeProgramId, activeStudentId, entryIds, reviewSetTitle(entryIds.length))
      syncVocabularySetRoute(nextSet.id)
      setVocabularySet(nextSet)
      setRecentSets((current) => [nextSet, ...current.filter((item) => item.id !== nextSet.id)])
      setShareId(null)
      setSetTitleInput(nextSet.title)
      setWeekPlanOpen(!oncePlan)
    } catch (error) {
      setRequestError(describeError('生成复习词组', error))
    } finally {
      setRequestBusy(false)
    }
  }

  async function generateVocabularySetFromInput() {
    if (
      programLoadState !== 'ready'
      || !activeStudentId
      || requestBusy
      || !directInputResult.matchedEntries.length
      || directInputOverLimit
    ) return
    setRequestBusy(true)
    setRequestError('')
    try {
      const nextSet = await createVocabularySetFromEntries(
        activeProgramId,
        activeStudentId,
        directInputResult.matchedEntries.map((entry) => entry.id),
      )
      syncVocabularySetRoute(nextSet.id)
      setVocabularySet(nextSet)
      setRecentSets((current) => [nextSet, ...current.filter((item) => item.id !== nextSet.id)])
      setShareId(null)
      setDirectVocabularyInput('')
      if (window.history.state?.vocabularyDirectInput) {
        const state = { ...window.history.state }
        delete state.vocabularyDirectInput
        window.history.replaceState(state, '', window.location.href)
      }
      setSetTitleInput(nextSet.title)
    } catch (error) {
      setRequestError(describeError('按输入的词表生成', error))
    } finally {
      setRequestBusy(false)
    }
  }

  async function createStudentProfile() {
    const displayName = studentNameInput.trim()
    if (!displayName || requestBusy) return
    setRequestBusy(true)
    setStudentFormError('')
    try {
      const student = await createVocabularyStudent(displayName)
      setStudents((current) => [...current, student])
      setStudentNameInput('')
      setStudentCreateOpen(false)
      chooseVocabularyStudent(student.id)
    } catch (error) {
      setStudentFormError(describeError('新建学生档案', error))
    } finally {
      setRequestBusy(false)
    }
  }

  async function activateShare(setForShare = vocabularySet): Promise<string> {
    if (shareId) return shareId
    if (!setForShare) throw new Error('生词组还没有准备好。')
    const share = await shareVocabularySet(setForShare.id)
    setShareId(share.shareId)
    const nextSet = { ...setForShare, share }
    setVocabularySet(nextSet)
    setRecentSets((current) => current.map((item) => item.id === nextSet.id ? nextSet : item))
    return share.shareId
  }

  async function createShare() {
    if (!vocabularySet || requestBusy) return
    setRequestBusy(true)
    setRequestError('')
    try {
      await activateShare()
    } catch (error) {
      setRequestError(describeError('生成听写链接', error))
    } finally {
      setRequestBusy(false)
    }
  }

  async function revokeShare() {
    if (!vocabularySet || !shareId || requestBusy) return
    setRequestBusy(true)
    setRequestError('')
    try {
      await revokeVocabularySetShare(vocabularySet.id)
      const nextSet: VocabularySetDto = { ...vocabularySet, share: { shareId, status: 'revoked' } }
      setVocabularySet(nextSet)
      setRecentSets((current) => current.map((item) => item.id === nextSet.id ? nextSet : item))
      setShareId(null)
    } catch (error) {
      setRequestError(describeError('撤销分享', error))
    } finally {
      setRequestBusy(false)
    }
  }

  function openVocabularySet(nextSet: VocabularySetDto) {
    syncVocabularySetRoute(nextSet.id)
    setVocabularySet(nextSet)
    setSetTitleInput(nextSet.title)
    setShareId(nextSet.share?.status === 'active' ? nextSet.share.shareId : null)
    setRequestError('')
  }

  async function copyVocabularySet() {
    if (!printEntries.length) return
    await listClipboard.copy(formatVocabularyList(printEntries))
  }

  async function copyShareLink() {
    if (!shareId) return
    await shareClipboard.copy(`${PUBLIC_LISTEN_ORIGIN}/vocabulary/listen/${shareId}`)
  }

  async function downloadVocabularySheet(
    kind: VocabularySetPrintKind = 'cards',
    mode: FileSaveMode = 'download',
    options: {
      shareConfirmed?: boolean
      selectedEntryIds?: string[]
      handwritingMode?: VocabularyHandwritingMode
    } = {},
  ) {
    if (!vocabularySet || pdfDownloadBusy) return
    if (kind === 'handwriting' && !options.selectedEntryIds) {
      setDownloadOptionsOpen(false)
      setHandwritingSelectionMode(mode)
      return
    }
    if (vocabularyPrintRequiresShare(kind) && !shareId && !options.shareConfirmed) {
      setDownloadOptionsOpen(false)
      setPendingShareDownload({ kind, mode })
      return
    }
    setDownloadOptionsOpen(false)
    setPendingShareDownload(null)
    setRequestError('')
    let target: FileSaveTarget | null = null
    let saved = false
    try {
      const title = setTitleInput.trim()
      if (!title) throw new Error('请先填写单词纸名称。')
      const option = VOCABULARY_DOWNLOAD_OPTIONS.find((item) => item.kind === kind)
      target = await prepareFileSaveTarget({
        mode,
        suggestedName: kind === 'picture-practice'
          ? '看图说义练习纸.pdf'
          : kind === 'picture-answer'
          ? `${title}-看图说义教师答案.pdf`
          : kind === 'handwriting'
          ? `${title}-衡水体字帖${options.handwritingMode === 'single' ? '-每词1遍' : ''}-${options.selectedEntryIds?.length ?? printEntries.length}词.pdf`
          : kind === 'cloze' || kind === 'cloze-answer'
          ? `${title}-${option?.label}.pdf`
          : `${title}-${option?.label || '生词资料'}-${printAccent === 'american' ? '美音' : '英音'}.pdf`,
        mimeType: 'application/pdf',
      })
      if (!target) return
      setPdfDownloadBusy(true)
      let setForDownload = vocabularySet
      if (title !== vocabularySet.title) {
        setForDownload = await renameVocabularySet(vocabularySet.id, title)
        setVocabularySet(setForDownload)
        setRecentSets((current) => current.map((item) => item.id === setForDownload.id ? setForDownload : item))
      }
      if (vocabularyPrintRequiresShare(kind) && !shareId) await activateShare(setForDownload)
      await downloadVocabularySetPdf(
        setForDownload.id,
        printAccent,
        kind,
        target,
        options.selectedEntryIds,
        options.handwritingMode,
      )
      saved = true
    } catch (error) {
      if (!saved) await discardFileSaveTarget(target)
      setRequestError(describeError(mode === 'save-as' ? '文件另存为' : '文件下载', error))
    } finally {
      setPdfDownloadBusy(false)
    }
  }

  async function downloadVocabularyBundle(
    mode: FileSaveMode = 'download',
    options: { shareConfirmed?: boolean } = {},
  ) {
    if (!vocabularySet || pdfDownloadBusy) return
    if (!shareId && !options.shareConfirmed) {
      setDownloadOptionsOpen(false)
      setPendingShareDownload({ kind: 'bundle', mode })
      return
    }
    setDownloadOptionsOpen(false)
    setPendingShareDownload(null)
    setRequestError('')
    let target: FileSaveTarget | null = null
    let saved = false
    try {
      const title = setTitleInput.trim()
      if (!title) throw new Error('请先填写单词纸名称。')
      target = await prepareFileSaveTarget({
        mode,
        suggestedName: `${title}-全套资料.zip`,
        mimeType: 'application/zip',
      })
      if (!target) return
      setPdfDownloadBusy(true)
      let setForDownload = vocabularySet
      if (title !== vocabularySet.title) {
        setForDownload = await renameVocabularySet(vocabularySet.id, title)
        setVocabularySet(setForDownload)
        setRecentSets((current) => current.map((item) => item.id === setForDownload.id ? setForDownload : item))
      }
      if (!shareId) await activateShare(setForDownload)
      await downloadVocabularySetMaterialsZip(setForDownload.id, printAccent, target, VOCABULARY_MATERIAL_KINDS)
      saved = true
    } catch (error) {
      if (!saved) await discardFileSaveTarget(target)
      setRequestError(describeError(mode === 'save-as' ? '资料包另存为' : '资料包下载', error))
    } finally {
      setPdfDownloadBusy(false)
    }
  }

  async function saveVocabularySetTitle() {
    if (!vocabularySet || requestBusy) return
    const title = setTitleInput.trim()
    if (!title) {
      setRequestError('生词组名称不能为空。')
      return
    }
    if (title === vocabularySet.title) return
    setRequestBusy(true)
    setRequestError('')
    try {
      const nextSet = await renameVocabularySet(vocabularySet.id, title)
      renameTriggerRef.current?.focus()
      setVocabularySet(nextSet)
      setSetTitleInput(nextSet.title)
      setRecentSets((current) => current.map((item) => item.id === nextSet.id ? nextSet : item))
    } catch (error) {
      reportUnsaved(describeError('保存生词组名称', error))
    } finally {
      setRequestBusy(false)
    }
  }

  function playCurrentEntry() {
    if (currentEntry) playEntry(currentEntry, true)
  }

  function chooseReviewAccent(accent: VocabularyAccent) {
    setReviewAccent(accent)
    setPrintAccent(accent)
    saveVocabularyAudioAccent(accent, activeProgramId)
  }

  function chooseVocabularyStudent(studentId: string) {
    setStudentCreateOpen(false)
    syncVocabularySetRoute(null)
    setRequestError('')
    setActiveStudentId(studentId)
  }

  function chooseVocabularyProgram(programId: string) {
    if (programId === activeProgramId || runState === 'active') return
    setStudentCreateOpen(false)
    reviewAudioRef.current?.pause()
    reviewAudioRef.current = null
    syncVocabularySetRoute(null)
    setVocabularySet(null)
    setShareId(null)
    setRequestError('')
    setProgressExplorerOpen(false)
    setActiveProgramId(programId)
    window.localStorage.setItem(LAST_PROGRAM_STORAGE_KEY, programId)
    replaceVocabularyProgramUrl(programId)
  }

  const currentGlobalOrder = currentEntry?.source.globalOrder ?? program.entries.length
  const printAccentControl = vocabularySet ? (
    <SelectField
      className="vocabulary-print-accent-control"
      label="下载读音"
      layout="inline"
      size="md"
      value={printAccent}
      onChange={(event) => {
        const accent = event.target.value as VocabularyAccent
        setPrintAccent(accent)
        saveVocabularyAudioAccent(accent, activeProgramId)
      }}
      options={[{ value: 'american', label: '美式' }, { value: 'british', label: '英式' }]}
    />
  ) : null
  function downloadSelection(mode: FileSaveMode) {
    downloadTriggerRef.current?.focus({ preventScroll: true })
    if (downloadKind === 'bundle') void downloadVocabularyBundle(mode)
    else void downloadVocabularySheet(downloadKind, mode)
  }

  const downloadControl = (
    <Button
      ref={downloadTriggerRef}
      tone="primary"
      size="lg"
      aria-expanded={downloadOptionsOpen}
      aria-controls="vocabulary-download-options"
      onClick={() => setDownloadOptionsOpen(!downloadOptionsOpen)}
      busy={pdfDownloadBusy}
      iconShowsBusy
      icon={<DownloadFeedbackIcon size={16} working={pdfDownloadBusy} />}
    >
      下载资料
    </Button>
  )
  const downloadOptions = downloadOptionsOpen && (
    <Surface as="section" variant="board" padding="md" id="vocabulary-download-options" aria-label="下载资料"
      className="vocabulary-download-options" onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setDownloadOptionsOpen(false)
          downloadTriggerRef.current?.focus()
        }
      }}>
      <SelectField
        label="下载内容"
        value={downloadKind}
        onChange={(event) => setDownloadKind(event.target.value as typeof downloadKind)}
        options={[...VOCABULARY_DOWNLOAD_OPTIONS.map(({ kind, label }) => ({ value: kind, label })), { value: 'bundle', label: '下载全套' }]}
        hint={VOCABULARY_DOWNLOAD_OPTIONS.find(({ kind }) => kind === downloadKind)?.description ?? '四份 PDF 打包为一个 ZIP'}
      />
      {printAccentControl}
      <div className="vocabulary-inline-actions">
        <Button tone="solid" onClick={() => downloadSelection('download')}>下载</Button>
        <Button tone="quiet" icon={<Save size={16} />} onClick={() => downloadSelection('save-as')}>另存为…</Button>
      </div>
    </Surface>
  )
  const shareDownloadConfirmation = (
    <Dialog
      open={Boolean(pendingShareDownload)}
      title="这份文件需要公开二维码"
      description="单词卡扫码听音频，听写纸扫码自动听写。拿到二维码的人可以打开，你可以随时撤销。"
      className="vocabulary-share-download-confirmation"
      onClose={() => setPendingShareDownload(null)}
      returnFocus={() => downloadTriggerRef.current}
      cancel={{ label: '取消' }}
      confirm={{
        label: pendingShareDownload?.mode === 'save-as' ? '生成链接并另存为…' : '生成链接并下载',
        onClick: () => {
          if (!pendingShareDownload) return
          const { kind, mode } = pendingShareDownload
          if (kind === 'bundle') void downloadVocabularyBundle(mode, { shareConfirmed: true })
          else void downloadVocabularySheet(kind, mode, { shareConfirmed: true })
        },
      }}
    />
  )
  // 过生词改版②（Owner 2026-11-17 定方向）：生词组一张卡——名字（可改）、一行状态、词表、一排动作。
  const renderVocabularySetPanel = (set: VocabularySetDto, closing: React.ReactNode) => (
    <section className="vocabulary-set-panel" aria-labelledby="vocabulary-set-reopen-title">
      <div className="vocabulary-set-head">
        <h2 id="vocabulary-set-reopen-title">{set.title}</h2>
        <Button ref={renameTriggerRef} tone="quiet" size="sm" icon={<Pencil size={14} />}
          label={editingSetTitle ? '取消改名' : '修改生词组名称'} aria-expanded={editingSetTitle}
          onClick={() => {
            setSetTitleInput(set.title)
            setEditingSetTitle(!editingSetTitle)
          }} />
        {closing}
      </div>
      {editingSetTitle && (
        <form onSubmit={(event) => { event.preventDefault(); void saveVocabularySetTitle() }}>
          <TextField label="单词纸名称" autoFocus maxLength={30} value={setTitleInput}
            onChange={(event) => setSetTitleInput(event.target.value)}
            trailing={<Button tone="strong" type="submit" disabled={requestBusy || !setTitleInput.trim() || setTitleInput.trim() === set.title}>保存名称</Button>} />
        </form>
      )}
      <div className="vocabulary-set-meta">
        <span>{set.entryCount} 个词</span>
        {shareId ? (
          <>
            <span className="vocabulary-set-share-on"><QrCode size={14} aria-hidden="true" />扫码可听音频、自动听写</span>
            <Button tone="quiet" size="sm" disabled={shareClipboard.state === 'pending'} aria-busy={shareClipboard.state === 'pending'} onClick={() => void copyShareLink()} icon={<CopyFeedbackIcon size={14} state={shareClipboard.state} />}>
              {shareCopyStatus === 'copied' ? '链接已复制' : shareCopyStatus === 'error' ? '复制失败' : '复制公开链接'}
            </Button>
            <Button tone="quiet" size="sm" onClick={() => void revokeShare()} disabled={requestBusy}>撤销二维码</Button>
          </>
        ) : (
          <Button tone="quiet" size="sm" icon={<QrCode size={14} />} onClick={() => void createShare()} disabled={requestBusy}>生成公开二维码</Button>
        )}
      </div>
      <div className="vocabulary-set-actions">
        {downloadControl}
        <Button tone="quiet" icon={<Calendar size={16} />} aria-haspopup="dialog" onClick={() => setWeekPlanOpen(true)}>分到几天</Button>
        <Button tone="quiet" icon={<Grid2X2 size={16} />} onClick={() => props.onOpenVocabularyPractice(set.id)}>趣味练习</Button>
        <Button tone="quiet" icon={<WordBubble size={16} />} onClick={() => props.onOpenVocabularyDictationWorkbench(set.programId, set.studentId, set.id)}>看词说义</Button>
      </div>
      <VocabularyWeekPlanDialog key={set.id} open={weekPlanOpen} onClose={() => setWeekPlanOpen(false)} vocabularySet={set} entries={printEntries}
        accent={printAccent} accentControl={printAccentControl} materials={VOCABULARY_DOWNLOAD_OPTIONS} />
      {downloadOptions}
      <div className="vocabulary-set-list-heading">
        <span>词表</span>
        <Button tone="quiet" size="sm" className="vocabulary-collected-copy" onClick={() => void copyVocabularySet()} disabled={listClipboard.state === 'pending'} aria-busy={listClipboard.state === 'pending'} icon={<CopyFeedbackIcon size={14} state={listClipboard.state} />}>
          {copyStatus === 'copied' ? '已复制' : copyStatus === 'error' ? '复制失败' : '复制清单'}
        </Button>
      </div>
      <ol className="vocabulary-set-list">
        {printEntries.map((entry) => (
          <li key={entry.id}><strong>{entry.headword}</strong><span>{getCoreMeanings(entry)[0] ?? ''}</span></li>
        ))}
      </ol>
      {shareDownloadConfirmation}
      {requestError ? <Notice kind="error" className="vocabulary-request-error" danger={requestError === unsavedError} action={requestRetry?.text === requestError ? { label: '重试', onClick: requestRetry.run } : undefined}>{requestError}</Notice>
        : pdfDownloadSlow ? <Notice kind="waiting" className="vocabulary-download-wait">正在生成，比平时慢，可以先去做别的</Notice> : null}
    </section>
  )
  const handwritingSelector = handwritingSelectionMode && vocabularySet ? (
    <VocabularyHandwritingSelector
      title={setTitleInput.trim() || vocabularySet.title}
      entries={printEntries}
      busy={pdfDownloadBusy}
      // 打开它的是下载资料里的字帖选项，关上后焦点回到「下载资料」。
      returnFocus={() => downloadTriggerRef.current}
      onCancel={() => setHandwritingSelectionMode(null)}
      onConfirm={(selectedEntryIds, practiceMode) => {
        const saveMode = handwritingSelectionMode
        setHandwritingSelectionMode(null)
        void downloadVocabularySheet('handwriting', saveMode, {
          selectedEntryIds,
          handwritingMode: practiceMode,
        })
      }}
    />
  ) : null
  const embeddedPrintState = printRequest
    ? printLoadState === 'error' || (!picturePrint && programLoadState === 'error') || picturePrintEmpty
      ? 'error'
      : printLoadState === 'ready'
        && (picturePrint
          ? Boolean(pictureRows?.length)
          // 打印页先按默认词库取一次，等单词集回来再换成它自己的词库（如高考 3000）。
          // 只有手里的词库就是单词集那一套时才算 ready，否则服务端会在中途抓到一次「ready」再看到「loading」，等 30 秒后报错。
          : programLoadState === 'ready' && program.id === vocabularySet?.programId && printPages.length > 0)
        ? 'ready'
        : 'loading'
    : undefined

  return (
    <div className="vocabulary-review-page" data-vocabulary-print-state={embeddedPrintState} data-vocabulary-print-error={picturePrintError || undefined} {...iconMotionInput}>
      <AppTopbar
        variant="sub"
        pageTitle="过生词"
        onBack={props.onBackToWorkbench}
        {...props.shellNav}
        pageWidth="standard"
        task={showingWord && currentEntry ? {
          exitLabel: '退出过词',
          onExit: pauseReview,
          exitDisabled: requestBusy,
          title: '过生词',
          detail: [activeStudent?.displayName, groupName(currentEntry.source)].filter(Boolean).join(' · '),
          progress: `第 ${currentGlobalOrder} 词`,
        } : undefined}
      />

      <main {...pageColumnProps('standard', 'vocabulary-review-shell')} aria-label="过生词">
        <header className="vocabulary-review-heading">
          <h1 className={showingWord ? 'visually-hidden' : onHome ? 'vocabulary-home-title' : undefined}>
            {onHome ? '过生词' : programLoadState === 'ready' && program.id === activeProgramId
              ? program.title : programs.find((item) => item.id === activeProgramId)?.title ?? '过生词'}
          </h1>
          {headingSkeletonPending ? (
            <div className="vocabulary-heading-actions" aria-hidden="true">
              {progressOpeningPhase === 'waiting' && <Skeleton width={184} height={32} />}
            </div>
          ) : programLoadState === 'ready' && studentsState === 'ready' && activeStudent && showSetupTools ? (
            <div className="vocabulary-heading-actions">
              {programs.length > 1 && (
                // 字段构件第二轮（2026-11-15）：课程、学生两个下拉和「学生姓名」换成 shared-ui/Field（大号 36），字没改；
                // 读屏名字照旧是 aria-label（「切换词汇课程」「切换当前学生」，看得见的标签在名字里）。
                <SelectField
                  className="vocabulary-program-switcher"
                  label="词汇课程"
                  hideLabel
                  size="md"
                  aria-label="切换词汇课程"
                  value={activeProgramId}
                  disabled={requestBusy}
                  onChange={(event) => chooseVocabularyProgram(event.target.value)}
                  options={programs.map((item) => ({ value: item.id, label: item.title }))}
                />
              )}
              <div className="vocabulary-student-switcher">
                <SelectField
                  className="vocabulary-student-picker"
                  label="当前学生"
                  hideLabel
                  size="md"
                  aria-label="切换当前学生"
                  value={activeStudentId ?? ''}
                  disabled={requestBusy}
                  onChange={(event) => chooseVocabularyStudent(event.target.value)}
                  options={students.map((student) => ({ value: student.id, label: student.displayName }))}
                />
                {/* 描边键不再单做一种（Owner 2026-11-14 决定 #2）：墨字大号，类名留着当挂钩。 */}
                <Button
                  tone="quiet"
                  size="md"
                  className="vocabulary-student-add-button"
                  aria-expanded={studentCreateOpen}
                  onClick={() => {
                    setStudentCreateOpen((current) => !current)
                    setStudentNameInput('')
                    setStudentFormError('')
                  }}
                >
                  {studentCreateOpen ? '取消' : '新建学生'}
                </Button>
              </div>
              {studentCreateOpen && (
                <form className="vocabulary-student-create" onSubmit={(event) => { event.preventDefault(); void createStudentProfile() }}>
                  {/* 出错照字段构件的写法：框边变危险色、aria-invalid，出错那一行挂 aria-describedby，字不改。
                      按「保存」以后出错要马上念：用字段的 announce（出错那一行自己在播报区里，2026-11-15 起），
                      不再另放一句只给读屏的 role=alert，读屏逐行读时不会念两遍。 */}
                  <TextField
                    className="vocabulary-student-name-field"
                    id="vocabulary-student-name"
                    label="学生姓名"
                    size="lg"
                    error={studentFormError || undefined}
                    announce
                    value={studentNameInput}
                    maxLength={30}
                    autoComplete="off"
                    autoFocus
                    placeholder="例如：小林"
                    onChange={(event) => setStudentNameInput(event.target.value)}
                    trailing={<Button tone="strong" size="lg" type="submit" className="vocabulary-student-save" disabled={requestBusy || !studentNameInput.trim()}>保存</Button>}
                  />
                </form>
              )}
            </div>
          ) : activeStudent && (progressExplorerOpen || vocabularySet || completion !== 'active') ? (
            <span className="vocabulary-context-student">{activeStudent.displayName}</span>
          ) : null}
        </header>

        {programLoadState === 'error' && !setPanelReady ? (
          <section className="vocabulary-run-setup" aria-labelledby="vocabulary-program-error-title">
            <VocabularyReview size={32} aria-hidden="true" />
            <h2 id="vocabulary-program-error-title">词库没有加载出来</h2>
            <p>为了不把进度记错，要等词库加载完才能开始。</p>
            {requestRetry?.text !== requestError && <Button tone="solid" onClick={() => window.location.reload()}>重新加载</Button>}
            {requestError && <Notice kind="error" className="vocabulary-request-error" danger={requestError === unsavedError} action={requestRetry?.text === requestError ? { label: '重试', onClick: requestRetry.run } : undefined}>{requestError}</Notice>}
          </section>
        ) : studentsState === 'error' ? (
          <section className="vocabulary-run-setup" aria-labelledby="vocabulary-student-error-title">
            <VocabularyReview size={32} aria-hidden="true" />
            <h2 id="vocabulary-student-error-title">学生档案没有加载出来</h2>
            <p>为了不把不同学生的进度混在一起，要等档案加载完才能继续。</p>
            {requestRetry?.text !== requestError && <Button tone="solid" onClick={() => window.location.reload()}>重新加载</Button>}
            {requestError && <Notice kind="error" className="vocabulary-request-error" danger={requestError === unsavedError} action={requestRetry?.text === requestError ? { label: '重试', onClick: requestRetry.run } : undefined}>{requestError}</Notice>}
          </section>
        ) : progressLoading || progressOpeningPhase === 'waiting' ? (
          <RunSetupSkeleton showSkeleton={progressOpeningPhase === 'waiting'} />
        ) : progressExplorerOpen && activeStudent ? (
          <div id="vocabulary-progress-explorer">
            <VocabularyProgressExplorer
              program={program}
              cursor={mainProgressCursor}
              selectedWeek={progressExplorerWeek}
              selectedEntryId={progressSelectionId}
              hasUnfinishedRun={hasUnfinishedRun}
              busy={requestBusy}
              statusMessage={progressUpdateMessage}
              errorMessage={progressUpdateError}
              closeLabel={runState === 'active' ? '返回过词' : '返回开始设置'}
              currentPositionRef={progressCurrentRef}
              onWeekChange={(week) => {
                setProgressExplorerWeek(week)
                setProgressSelectionId(null)
                setProgressUpdateMessage('')
                setProgressUpdateError('')
              }}
              onEntrySelect={(entryId) => {
                setProgressSelectionId(entryId)
                setProgressUpdateMessage('')
                setProgressUpdateError('')
              }}
              onConfirm={(entry) => void confirmProgressStart(entry)}
              onClose={() => {
                setProgressExplorerOpen(false)
                requestAnimationFrame(() => progressToggleRef.current?.focus())
              }}
            />
          </div>
        ) : runState === 'setup' && vocabularySet ? (
          renderVocabularySetPanel(vocabularySet, <Button tone="quiet" onClick={closeVocabularySet}>返回</Button>)
        ) : runState === 'setup' || runState === 'error' ? (
          <div className="vocabulary-home">
          <Surface as="section" variant="sheet" className="vocabulary-home-start" aria-labelledby="vocabulary-run-title">
            {(reviewNow || nextEntry) && <DeskWordCards word={(reviewNow ? cycle?.sets[0]?.entries[0] : nextEntry)?.headword ?? ''} layers={Math.min(3, recentSets.length)} />}
            <div className="vocabulary-run-setup">
            <h2 id="vocabulary-run-title">{reviewNow ? '这次该复习了' : nextEntry
              ? <>从 <span lang="en">{nextEntry.headword}</span> {mainProgressCursor || runId ? '继续' : '开始'}</>
              : '这门课已过完'}</h2>
            {!reviewNow && <div className="vocabulary-run-position">
              <p>{nextEntry ? `${coursePlace(nextEntry.source)} · 第 ${nextEntry.source.globalOrder} / ${program.entries.length} 词` : `已过完 ${program.entries.length} 词`}</p>
              <Button tone="quiet" size="sm" ref={progressToggleRef} onClick={toggleProgressExplorer}>查看 / 调整进度</Button>
            </div>}
            {(nextEntry || cycle) && <div className="vocabulary-week-options">
              <SegmentedField
                label="怎么背"
                value={oncePlan ? 'once' : 'days'}
                options={PLAN_MODE_OPTIONS}
                onChange={(mode) => changePlan({ ...planChoice, mode })}
              />
              <SelectField label="多久复习一次" size="md" value={String(reviewEvery)} disabled={requestBusy} options={REVIEW_EVERY_OPTIONS}
                onChange={(event) => { setReviewSkippedFor(null); changePlan({ ...planChoice, reviewEvery: Number(event.target.value) }) }} />
            </div>}
            {cycle && !reviewNow && <p className="vocabulary-plan-sum">
              {cycle.due ? `已背 ${cycle.done} 份，该复习了` : cycle.reached ? `已背 ${cycle.done} 份，下次来复习` : `这一轮已背 ${cycle.done} 份，再背 ${reviewEvery - cycle.done} 份就复习`}
              {stubbornHere && stubbornHere.total > 0 && <><br />顽固生词 {stubbornHere.total} 个，{oncePlan ? `这次另带 ${stubbornCount} 个` : `每天最多带 ${STUBBORN_PER_DAY} 个，这次共 ${stubbornCount} 个`}</>}
            </p>}
            {reviewNow && activeStudentId ? (
              <ReviewSetStart key={reviewKey} programId={activeProgramId} studentId={activeStudentId} sets={cycle!.sets} first={cycle!.first} lessons={cycle!.done} choice={planChoice}
                busy={requestBusy} onCheck={() => props.onOpenVocabularyDictationWorkbench(activeProgramId, activeStudentId, 'today')} onCreate={(entryIds) => void generateReviewSet(entryIds)} onSkip={nextEntry ? () => {
                  // 还没复习过的，以前背的不算，从今天起数；不然攒了几份的学生每次来都拦一下。
                  if (cycle!.first) changePlan({ ...planChoice, reviewSince: localDay(new Date()) })
                  setReviewSkippedFor(reviewKey)
                } : undefined} />
            ) : nextEntry ? <>
              {!oncePlan && <>
                <div className="vocabulary-week-options">
                  <PlanFields choice={planChoice} onChange={changePlan} disabled={requestBusy} />
                </div>
                <PlanReviewDays choice={planChoice} onChange={changePlan} disabled={requestBusy} />
                <p className="vocabulary-plan-sum">
                  新背 {plan.newDays} 天，每天 {planChoice.perDay} 个，共 {plan.total} 个
                  {!reviewEvery && plan.carried > 0 && (plan.carried < wrongWordCount ? `；上次错了 ${wrongWordCount} 个，最多占一半，先排 ${plan.carried} 个` : `；上次的错词占 ${plan.carried} 个`)}
                  {!reviewEvery && wrongWordsHere?.count === null && '；没读到上次的错词，没有扣掉'}
                  {targetInput !== null && targetCount !== plan.fresh && `；照计划要新过 ${plan.fresh} 个`}
                </p>
              </>}
              <div className="vocabulary-run-start-row">
                <TextField
                  className="vocabulary-run-target"
                  label="这次要新过"
                  size="lg"
                  type="number"
                  min="1"
                  max={VOCABULARY_WORD_LIMIT}
                  step="1"
                  value={targetText}
                  onChange={(event) => setTargetInput(event.target.value)}
                  onBlur={() => {
                    if (oncePlan) changePlan({ ...planChoice, onceCount: targetCount })
                    else setTargetInput(String(targetCount))
                  }}
                />
                {/* 切换组那一轮（2026-11-15）：SegmentedField（单选组，一个 Tab 位，方向键切换）。 */}
                <SegmentedField
                  className="vocabulary-review-accent-control"
                  label="过词读音"
                  value={reviewAccent}
                  options={REVIEW_ACCENT_OPTIONS}
                  onChange={chooseReviewAccent}
                />
              </div>
              <div className="vocabulary-inline-actions vocabulary-home-actions">
              <Button tone="primary" size="lg" className="vocabulary-run-start" onClick={() => void startReview()} disabled={requestBusy || (!runId && mainProgressCursor >= program.entries.length)}>
                {runId ? '继续过词' : '开始过词'}
              </Button>
              {runId && unfamiliarEntries.length > 0 && (
                <Button tone="quiet" size="lg" onClick={() => void generateVocabularySet()} disabled={requestBusy}>
                  结束本轮，生成 {unfamiliarEntries.length} 词生词组
                </Button>
              )}
              </div>
            </> : activeStudent && (
              <Button tone="primary" size="lg" onClick={() => props.onOpenVocabularyDictationWorkbench(activeProgramId, activeStudent.id)}>去单词复习</Button>
            )}
            {requestError && <Notice kind="error" className="vocabulary-request-error" danger={requestError === unsavedError} action={requestRetry?.text === requestError ? { label: '重试', onClick: requestRetry.run } : undefined}>{requestError}</Notice>}
            </div>
            <section className="vocabulary-direct-set" aria-label="直接生成词表">
              <Button tone="strong" aria-expanded={directInputOpen} aria-controls="vocabulary-direct-fields"
                icon={<ChevronRight size={16} />} onClick={() => setDirectInputOpen(!directInputOpen)}>直接生成词表</Button>
              {directInputOpen && <div id="vocabulary-direct-fields">
                <p>只匹配当前课程已入库的 {program.entries.length} 词</p>
                <TextAreaField
                  className="vocabulary-direct-set-input"
                  id="vocabulary-direct-set-input"
                  label="用中文逗号隔开"
                  size="lg"
                  rows={4}
                  value={directVocabularyInput}
                  placeholder="about，advice，accept"
                  onChange={(event) => setDirectVocabularyInput(event.target.value)}
                />
                {directVocabularyInput.trim() && (
                  <div className="vocabulary-direct-set-feedback" aria-live="polite">
                    <p>
                      <strong>可生成 {directInputResult.matchedEntries.length} 词</strong>
                      <span>已去重 {directInputResult.duplicateTerms.length}</span>
                      <span>未收录 {directInputResult.rejectedTerms.length}</span>
                    </p>
                    {directInputResult.rejectedTerms.length > 0 && (
                      <small>
                        未收录：{directInputResult.rejectedTerms.join('，')}
                      </small>
                    )}
                    {directInputOverLimit && <small role="alert">每组最多 {VOCABULARY_WORD_LIMIT} 词，请分组生成。</small>}
                  </div>
                )}
                <Button
                  tone="strong"
                  size="lg"
                  onClick={() => void generateVocabularySetFromInput()}
                  disabled={requestBusy || !directInputResult.matchedEntries.length || directInputOverLimit}
                >
                  生成固定词组
                </Button>
              </div>}
            </section>
          </Surface>
              <section className="vocabulary-recent-sets" aria-labelledby="vocabulary-recent-title">
                <div className="vocabulary-recent-heading">
                  <h2 id="vocabulary-recent-title">最近生词组</h2>
                  <div className="vocabulary-recent-actions">
                    {!printRequest && activeStudent && recentSets.length > 0 && (
                      <Button tone="strong" size="md" icon={<WordBubble size={16} />} onClick={() => props.onOpenVocabularyDictationWorkbench(activeProgramId, activeStudent.id, 'today')}>
                        看词说义
                      </Button>
                    )}
                    {!printRequest && nextEntry && activeStudent && (
                      <Button tone="quiet" size="md" icon={<BoardCheck size={16} />} onClick={() => props.onOpenVocabularyDictationWorkbench(activeProgramId, activeStudent.id)}>
                        单词复习
                      </Button>
                    )}
                  </div>
                </div>
                {recentSets.length === 0 ? <p>过词时收下的词会存成词组，放在这里。</p> : <RowList className="vocabulary-recent-set-list">
                  {recentSets.slice(0, 6).map((set) => {
                    const words = set.entries.slice(0, 4).map((entry) => entry.headword).join('、')
                    const preview = set.entryCount > 4 ? `${words}…` : words
                    const named = set.title !== `${program.title} · ${set.entryCount}词`
                    const title = named || !preview ? set.title : preview
                    return (
                      <Row key={set.id} padding="home" action={{
                        kind: 'link',
                        label: `${title}，${set.entryCount} 词`,
                        href: `?view=vocabulary-review&programId=${encodeURIComponent(set.programId)}&setId=${encodeURIComponent(set.id)}`,
                        onNavigate: () => openVocabularySet(set),
                      }}>
                        <div><strong>{title}</strong>{named && <small>{preview}</small>}</div>
                        <small>{set.entryCount} 词{set.share?.status === 'active' ? ' · 已分享' : ''}</small>
                        <RowChevron />
                      </Row>
                    )
                  })}
                </RowList>}
              </section>
          </div>
        ) : <div className="vocabulary-review-layout">
          <section className="vocabulary-review-stage" aria-live="polite">
            {completion === 'active' && currentEntry && !vocabularySet ? (
              <>
                {/* 学生、Day、第几词和「退出过词」在任务顶栏里（AppTopbar task，Owner 2026-12-07 定「任务中收起」）。
                    第几词仍在这块播报区里给读屏念一遍（顶栏不在播报区里）。 */}
                <span className="visually-hidden">第 {currentGlobalOrder} 词</span>
                <Surface as="article" variant="sheet" className="vocabulary-word-card" aria-labelledby="vocabulary-current-word">
                  <div className="vocabulary-word-block">
                    <h2 lang="en" id="vocabulary-current-word">{currentEntry.headword}</h2>
                    <span>{currentEntry.partOfSpeech}</span>
                    <Button tone="subtle" size="md" className="vocabulary-word-replay" aria-keyshortcuts="Space"
                      title="重播（空格）" icon={<VolumeFeedbackIcon size={16} state={audioIcon.stateFor(currentEntry.id)} />} onClick={playCurrentEntry}>
                      重播<span className="visually-hidden"> {currentEntry.headword} 的{reviewAccent === 'american' ? '美音' : '英音'}</span>
                    </Button>
                    <Button tone="quiet" size="md" className="vocabulary-control-reveal"
                      icon={<Eye size={16} variant={reviewState.revealed ? 'fill' : 'line'} />} selected={reviewState.revealed}
                      aria-expanded={reviewState.revealed} aria-controls="vocabulary-word-hint" aria-keyshortcuts="ArrowRight" title="看提示（→）"
                      onClick={() => reviewState.revealed ? setReviewState((current) => ({ ...current, revealed: false })) : reveal()}>
                      {reviewState.revealed ? '收起提示' : '看提示'}
                    </Button>
                  </div>
                  <Button className="vocabulary-entry-info-toggle" tone="quiet" size="sm" icon={<InfoCircle size={16} />}
                    label="词条信息（给老师看）" aria-haspopup="dialog" onClick={() => setEntryInfoOpen(true)} />
                  <div className="vocabulary-decision-main" role="group" aria-label="过词判断">
                    <Button tone="strong" size="lg" className="vocabulary-control-known" icon={<Check size={16} />}
                      aria-keyshortcuts="Enter" onClick={() => decide('known')} disabled={requestBusy}>
                      认识<kbd aria-hidden="true">Enter</kbd>
                    </Button>
                    <Button tone="primary" size="lg" className="vocabulary-control-unfamiliar" icon={<BookMarked size={16} />}
                      aria-keyshortcuts="Shift" onClick={() => decide('unfamiliar')} disabled={requestBusy}>
                      不认识，收下<kbd aria-hidden="true">Shift</kbd>
                    </Button>
                  </div>
                </Surface>
                <div className="vocabulary-round-actions">
                  {unfamiliarEntries.length ? (
                    <Button tone="quiet" size="sm" aria-expanded={collectedOpen} aria-controls="vocabulary-collected-words"
                      icon={collectedOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      onClick={() => setCollectedRunOpen(collectedOpen ? null : runId)}>
                      已收 {unfamiliarEntries.length} / {reviewState.targetUnfamiliarCount}
                    </Button>
                  ) : <span>已收 0 / {reviewState.targetUnfamiliarCount}</span>}
                  <Button tone="quiet" size="sm" className="vocabulary-control-back" icon={<RotateCcw size={14} />}
                    aria-keyshortcuts="Delete Backspace" title="上一个（Delete）" onClick={undo} disabled={!reviewState.decisionOrder.length}>上一个</Button>
                  <Button tone="quiet" size="sm" ref={progressToggleRef} onClick={toggleProgressExplorer}>查看 / 调整进度</Button>
                </div>
                {reviewState.revealed && (
                  <div className="vocabulary-revealed-card" id="vocabulary-word-hint">
                    {!separateHintScene && <VocabularyVisual entry={currentEntry} example={hintScene} />}
                    <div className="vocabulary-sense-block">
                      {/* 短语没有音标，上面「重播」就能听，不再单放一个喇叭 */}
                      {currentEntry.phonetic && <Button
                        tone="subtle"
                        size="md"
                        className="vocabulary-pronunciation"
                        icon={<VolumeFeedbackIcon size={16} state={audioIcon.stateFor(currentEntry.id)} />}
                        onClick={playCurrentEntry}
                        title={`播放${reviewAccent === 'american' ? '美音' : '英音'}`}
                      >
                        <span lang="en-fonipa">{currentEntry.phonetics?.[reviewAccent] ?? currentEntry.phonetic}</span>
                      </Button>}
                      <div className="vocabulary-core-meanings">
                        <span>{currentEntry.partOfSpeech}</span>
                        <p>{formatCoreMeanings(currentEntry)}</p>
                      </div>
                      <VocabularyPronunciationGuide entry={currentEntry} accent={reviewAccent} />
                      <VocabularyExample example={hintScene?.english === currentEntry.learning.example.english
                        ? { ...currentEntry.learning.example, highlight: hintScene.highlight }
                        : currentEntry.learning.example} />
                    </div>
                    {separateHintScene && (
                      <div className="vocabulary-hint-scene">
                        <VocabularyVisual entry={currentEntry} example={hintScene} />
                        <VocabularyExample example={hintScene} />
                      </div>
                    )}
                  </div>
                )}
                <Dialog open={entryInfoOpen} size="sm" title={`${currentEntry.headword} · 词条信息`}
                  closeLabel="关闭词条信息" onClose={() => setEntryInfoOpen(false)} bodyClassName="vocabulary-entry-info-panel">
                  <dl>
                    {currentEntry.source.metadata?.frequencyRank && (
                      <div>
                        <dt>频序</dt>
                        <dd>第 {currentEntry.source.metadata.frequencyRank} 词</dd>
                      </div>
                    )}
                    {currentEntry.source.metadata?.frequencyStage && (
                      <div>
                        <dt>频率</dt>
                        <dd>{frequencyStageLabel(currentEntry.source.metadata.frequencyStage)}</dd>
                      </div>
                    )}
                    {currentEntry.source.metadata?.curriculumTag && (
                      <div>
                        <dt>课标</dt>
                        <dd>{curriculumTagLabel(currentEntry.source.metadata.curriculumTag)}</dd>
                      </div>
                    )}
                    {currentEntry.source.metadata?.sourceGroup && (
                      <div>
                        <dt>源书组</dt>
                        <dd>No. {currentEntry.source.metadata.sourceGroup}</dd>
                      </div>
                    )}
                    {currentEntry.examFrequency != null && currentEntry.examFrequency > 0 && (
                      <div>
                        <dt>来源考频</dt>
                        <dd>{currentEntry.examFrequency}考</dd>
                      </div>
                    )}
                    <div><dt>课程位置</dt><dd>{coursePlace(currentEntry.source)} · {currentStageLabel}</dd></div>
                    <div>
                      <dt>释义状态</dt>
                      <dd>独立复核通过</dd>
                    </div>
                  </dl>
                </Dialog>
                {requestError && <Notice kind="error" className="vocabulary-request-error" danger={requestError === unsavedError} action={requestRetry?.text === requestError ? { label: '重试', onClick: requestRetry.run } : undefined}>{requestError}</Notice>}
              </>
            ) : (
              vocabularySet ? renderVocabularySetPanel(vocabularySet, (
                <Button tone="quiet" icon={<RotateCcw size={16} />} onClick={() => void startAnotherReview()} disabled={requestBusy}>{courseFinished ? '返回过生词' : '接着过下一轮'}</Button>
              )) : (
              <div className="vocabulary-completion-state">
                <h2>{completion === 'target-reached' ? `已收满 ${reviewState.targetUnfamiliarCount} 个生词` : '这门课已过完'}</h2>
                <p>
                  本轮共判断 {reviewState.decisionOrder.length} 词：认识 {knownCount} 词，收下 {unfamiliarEntries.length} 词。
                </p>
                <div className="vocabulary-inline-actions">
                  {unfamiliarEntries.length > 0 ? (
                    <Button tone="primary" size="lg" icon={<BookMarked size={16} />} onClick={() => void generateVocabularySet()} disabled={requestBusy}>保存生词组</Button>
                  ) : activeStudent && (
                    <Button tone="primary" size="lg" onClick={() => props.onOpenVocabularyDictationWorkbench(activeProgramId, activeStudent.id)}>去单词复习</Button>
                  )}
                  {courseFinished ? (
                    <Button tone="quiet" ref={progressToggleRef} onClick={toggleProgressExplorer} disabled={requestBusy}>调整起点</Button>
                  ) : (
                    <Button tone="quiet" onClick={() => void startAnotherReview()} disabled={requestBusy}>
                      {unfamiliarEntries.length ? '保存并准备下一轮' : '接着过下一轮'}
                    </Button>
                  )}
                  {reviewState.decisionOrder.length > 0 && (
                    <Button tone="quiet" size="sm" icon={<RotateCcw size={14} />} onClick={undo} disabled={requestBusy}>撤销上一个判断</Button>
                  )}
                  {unfamiliarEntries.length > 0 && (
                    <Button tone="quiet" size="sm" onClick={() => void copyVocabularySet()} disabled={listClipboard.state === 'pending'} icon={<CopyFeedbackIcon size={14} state={listClipboard.state} />}>
                      {copyStatus === 'copied' ? '已复制' : copyStatus === 'error' ? '复制失败' : '复制清单'}
                    </Button>
                  )}
                </div>
                {unfamiliarEntries.length > 0 && (
                  <ol className="vocabulary-set-list">
                    {unfamiliarEntries.map((entry) => (
                      <li key={entry.id}><strong>{entry.headword}</strong><span>{getCoreMeanings(entry)[0] ?? ''}</span></li>
                    ))}
                  </ol>
                )}
                {requestError && <Notice kind="error" className="vocabulary-request-error" danger={requestError === unsavedError} action={requestRetry?.text === requestError ? { label: '重试', onClick: requestRetry.run } : undefined}>{requestError}</Notice>}
              </div>
              )
            )}
          </section>

          {completion === 'active' && !vocabularySet && unfamiliarEntries.length > 0 && collectedOpen && (
            <section id="vocabulary-collected-words" className="vocabulary-collected" aria-labelledby="vocabulary-collected-title">
              <div className="vocabulary-collected-heading">
                <h2 id="vocabulary-collected-title">本轮生词 {unfamiliarEntries.length} / {reviewState.targetUnfamiliarCount}</h2>
                <Button tone="quiet" size="sm" className="vocabulary-collected-copy" onClick={() => void copyVocabularySet()} disabled={listClipboard.state === 'pending'} aria-busy={listClipboard.state === 'pending'} icon={<CopyFeedbackIcon size={14} state={listClipboard.state} />}>
                  {copyStatus === 'copied' ? '已复制' : copyStatus === 'error' ? '复制失败' : '复制'}
                </Button>
              </div>
              <ol className="vocabulary-collected-list">
                {unfamiliarEntries.map((entry) => (
                  <li key={entry.id}>
                    <strong>{entry.headword}</strong>
                    <small>{getCoreMeanings(entry)[0] ?? ''}</small>
                  </li>
                ))}
              </ol>
              <Button tone="quiet" onClick={() => void generateVocabularySet()} disabled={requestBusy}>
                结束本轮，生成 {unfamiliarEntries.length} 词生词组
              </Button>
            </section>
          )}
        </div>}
      </main>

      {handwritingSelector}

      <section className={`vocabulary-print-sheet is-${printRequest?.kind ?? 'cards'}`} aria-hidden="true">
        {picturePrint ? (
          <VocabularyPicturePrint rows={pictureRows ?? []} teacher={printRequest.kind === 'picture-answer'} title={vocabularySet?.title ?? ''} />
        ) : printRequest?.kind === 'cloze' || printRequest?.kind === 'cloze-answer' ? (
          <VocabularyClozePrint pages={printPages} teacher={printRequest.kind === 'cloze-answer'} title={vocabularySet?.title ?? ''} />
        ) : printRequest?.kind === 'handwriting' ? (
          <VocabularyHandwritingPrint
            title={vocabularySet?.title ?? '生词衡水体字帖'}
            entryCount={printEntries.length}
            pages={printPages}
            mode={printHandwritingMode}
          />
        ) : printPages.map(({ entries: pageEntries, title: pageTitle, startIndex: pageStartIndex, markSheet }, pageIndex) => (
          printRequest?.kind === 'dictation' || printRequest?.kind === 'answer' ? (
            <div className={`vocabulary-print-page vocabulary-dictation-print-page${markSheet ? ' is-mark-sheet' : ''}`} key={`print-page-${pageIndex + 1}`}>
              <header className="vocabulary-dictation-print-header">
                <div>
                  <h1>{pageTitle || vocabularySet?.title || '生词听写纸'}</h1>
                  <p>{printRequest.kind === 'answer' ? '教师答案' : '听写纸'}</p>
                </div>
                {printRequest.kind === 'dictation' && pageIndex === 0 && shareId && (
                  <aside className="vocabulary-print-qr vocabulary-dictation-print-qr" aria-label="扫码自动听写二维码">
                    <QRCodeSVG value={`${PUBLIC_LISTEN_ORIGIN}/vocabulary/dictation/${shareId}?accent=${printAccent}`} size={72} level="M" marginSize={0} title="扫码自动听写" />
                    <span>扫码自动听写</span>
                  </aside>
                )}
              </header>
              <div className="vocabulary-dictation-print-meta">
                <span>姓名：</span><i />
                <span>日期：</span><i />
                <span>得分：</span><i />
                {markSheet && <>
                  <p className="vocabulary-mark-tip">拼写错勾左格，意思错勾右格<br />全部改完，勾这里<b className="vocabulary-mark-box" /></p>
                  <span className="vocabulary-mark-anchors" aria-hidden="true"><b /><b /><b /><b /><b /></span>
                  <span className="vocabulary-mark-code" aria-hidden="true">
                    {markSheetCode(markSheet.id, markSheet.page).map((bit, index) => bit === 1
                      && <b key={index} style={{ left: `${MARK_SHEET.codeStart + index * MARK_SHEET.codeStep - 1}mm` }} />)}
                  </span>
                  <aside className="vocabulary-mark-scan">
                    <span>改完后老师扫码拍照，<br />错词会排进下一周</span>
                    <QRCodeSVG value={markSheet.url} size={72} level="L" marginSize={0} title="扫码记错词" />
                  </aside>
                </>}
              </div>
              <div
                className={`vocabulary-dictation-print-table is-${printRequest.kind}`}
                role="table"
                aria-label={printRequest.kind === 'answer' ? '教师答案' : '学生听写纸'}
              >
                {splitVocabularyDictationColumns(pageEntries).map((columnEntries, columnIndex, columns) => (
                  <section className="vocabulary-dictation-print-column" role="rowgroup" key={`dictation-column-${columnIndex + 1}`}>
                    <div className="vocabulary-dictation-print-table-head" role="row">
                      <span role="columnheader">序号</span>
                      <span role="columnheader">英文单词</span>
                      <span role="columnheader">词性</span>
                      <span role="columnheader">中文意思</span>
                    </div>
                    {columnEntries.map((entry, entryIndex) => {
                      const columnOffset = columnIndex === 0 ? 0 : columns[0].length
                      const number = pageStartIndex + columnOffset + entryIndex + 1
                      const answer = printRequest.kind === 'answer' ? getVocabularyDictationAnswer(
                        entry.headword,
                        entry.learning.pronunciationGuide.mode,
                        (entry.pronunciationParts?.american?.[0] ?? entry.learning.pronunciationGuide.parts[0])?.spelling,
                      ) : ''
                      return (
                        <div className="vocabulary-dictation-print-row" role="row" key={`${entry.id}-${entryIndex}`}>
                          <span className="vocabulary-dictation-number" role="cell">{number}</span>
                          {markSheet && <b className="vocabulary-mark-box" aria-hidden="true" />}
                          <div className={`vocabulary-dictation-word-cell${answerFitClass(answer, 8, 11)}`} role="cell">
                            {printRequest.kind === 'answer' ? (
                              <strong>{answer}</strong>
                            ) : (
                              <span className="vocabulary-dictation-writing-guide" aria-hidden="true">
                                <i /><i /><i /><i />
                              </span>
                            )}
                          </div>
                          <span className={`vocabulary-dictation-part-of-speech${answerFitClass(entry.partOfSpeech, 6, 10)}`} role="cell">
                            {/* 「prep./conj.」中间没有空格，在斜杠后给一个可换行处。 */}
                            {printRequest.kind === 'answer' && <span>{entry.partOfSpeech.split('/').map((part, partIndex) => (
                              <Fragment key={partIndex}>{partIndex > 0 && <>/<wbr /></>}{part}</Fragment>
                            ))}</span>}
                          </span>
                          <p className={formatCoreMeanings(entry).length > 20 ? 'is-longest' : formatCoreMeanings(entry).length > 11 ? 'is-long' : undefined} role="cell">{printRequest.kind === 'answer' ? formatCoreMeanings(entry) : ''}</p>
                          {markSheet && <b className="vocabulary-mark-box is-meaning" aria-hidden="true" />}
                        </div>
                      )
                    })}
                  </section>
                ))}
              </div>
              <footer className="vocabulary-dictation-print-footer">
                <span><strong>{vocabularySet?.title ?? program.title}</strong> · {printRequest.kind === 'answer' ? '教师答案' : '听写纸'} · {vocabularySet?.entryCount ?? printEntries.length}词</span>
                <span>第 {pageIndex + 1} / {printPages.length} 页</span>
              </footer>
            </div>
          ) : (
            <div className="vocabulary-print-page" key={`print-page-${pageIndex + 1}`}>
              <header className="vocabulary-print-header">
                <div>
                  <h1>{pageTitle || vocabularySet?.title || '生词记忆纸'}</h1>
                  <p>看图 · 分音节 · 放进句子里</p>
                </div>
                <div className="vocabulary-print-key" aria-label="拆分说明">
                  <span><strong>拆分</strong> 按音节或词形拆拼写</span>
                  <span><strong>读音</strong> {printAccent === 'american' ? '美式' : '英式'}整词与分节一致</span>
                </div>
              </header>
              <div className="vocabulary-print-grid">
                {pageEntries.map((entry, entryIndex) => (
                  <article className={`vocabulary-print-entry${entry.headword.length > 32 ? ' has-long-headword' : ''}`} key={`${entry.id}-${entryIndex}`}>
                    <VocabularyVisual entry={entry} compact />
                    <div className="vocabulary-print-word">
                      <div className="vocabulary-print-word-heading"><h2>{entry.headword}</h2></div>
                      {entry.phonetic && <p className="vocabulary-print-phonetic" lang="en-fonipa">{entry.phonetics?.[printAccent] ?? entry.phonetic}</p>}
                      <div className="vocabulary-print-meaning"><span>{entry.partOfSpeech}</span><strong>{formatCoreMeanings(entry)}</strong></div>
                      <VocabularyPronunciationGuide entry={entry} compact accent={printAccent} />
                    </div>
                    <VocabularyExample example={entry.learning.example} compact />
                  </article>
                ))}
              </div>
              <footer className={pageIndex === 0 && shareId ? 'vocabulary-print-footer has-qr' : 'vocabulary-print-footer'}>
                <span><strong>{vocabularySet?.title ?? program.title}</strong> · 固定生词组 · 本轮{vocabularySet?.entryCount ?? printEntries.length}词</span>
                <span>第 {pageIndex + 1} / {printPages.length} 页</span>
                {pageIndex === 0 && shareId && (
                  <aside className="vocabulary-print-qr" aria-label={printShareKind === 'dictation' ? '扫码自动听写二维码' : '扫码听音频二维码'}>
                    <QRCodeSVG
                      value={printShareKind === 'dictation'
                        ? `${PUBLIC_LISTEN_ORIGIN}/vocabulary/dictation/${shareId}?accent=${printAccent}`
                        : `${PUBLIC_LISTEN_ORIGIN}/vocabulary/listen/${shareId}`}
                      size={72}
                      level="M"
                      marginSize={0}
                      title={printShareKind === 'dictation' ? '扫码自动听写' : '扫码听音频'}
                    />
                    <span>{printShareKind === 'dictation' ? '扫码自动听写' : '扫码听音频'}</span>
                  </aside>
                )}
              </footer>
            </div>
          )
        ))}
      </section>
    </div>
  )
}
