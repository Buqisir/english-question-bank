import { applicationDrawingAreaStyles } from '../shared/paper-canonical/applicationDrawingArea.mjs'
/**
 * Print Renderer — generates semantic HTML + CSS for Vivliostyle PDF.
 * Input: renderer-neutral Print contract
 * (title, versionType, printStyle, items, blocks, questionNumberStart).
 * Output: complete HTML string ready for Vivliostyle or browser print.
 *
 * 刀⑤ render-fidelity Chunk B: page margins / line-height / font stacks now
 * consume `shared/papersurface/tokens.mjs` (the single typography-primitive
 * source shared with the screen PaperSurface / writing page — Chunk A).
 * The `@page` box model, footer page-number, and blank/writing-box mm
 * values are page-layer concepts specific to the print face and are NOT
 * added to `tokens.mjs` (out of scope there — see that file's header).
 *
 * Blank-marker styling reuses `shared/papersurface/blankPattern.mjs`
 * (`paperBlankPattern`, the SAME pattern the screen PaperSurface uses) —
 * per PA F2, NOT I15's `grammarFillBlankPattern` (that one matches
 * `NN._____`, which does not appear in stored paper-asset text; stored
 * grammar-fill blanks use the `__NN__` form, same family as cloze /
 * 七选五).
 *
 * figure-render cut (fig-token P0): covers ALL THREE print/A4 surfaces in
 * one place (plan.md render-face #3) — export print HTML/PDF, 工作台 A4
 * 预览, and 草稿卷预览 all wrap THIS module's output (`draftPaperPreviewHtml.
 * ts` / `DraftPaperWorkbench.tsx` only pretty-print + paginate it, no token
 * logic of their own). `buildPrintHtml` takes two new OPTIONAL, defaulted
 * params — `paperAssetsDir` and `imageMode` — so every existing caller that
 * omits them keeps byte-identical output (no figures/manifest.json lookup
 * happens at all unless a caller opts in). Line-granular marker replacement
 * (never substring) via the shared `resolveFigureMarker` — same rule
 * `paperAssetSurfaceAdapter.ts` enforces, so Screen and Print/PDF cannot
 * drift on which unit counts as "this line IS a figure".
 *
 * heading-fidelity cut (刀⑤ SW-B 销账, docs/cuts/heading-fidelity/plan.md):
 * `.section-header` 拆 part/section 两态 (headingKind.mjs 单源判定,
 * Screen 与 Print/PDF 共用) — 10.5pt 一律不放大, 部标题黑体加粗顶格 /
 * 节标题宋体常规并按 Owner-gold 与部标题共用 body-left;
 * h1 卷名 → 20pt (标准唯一放大项).
 */

import path from 'node:path'
import { readFileSync } from 'node:fs'
import { embeddedPaperFontCss } from './paper-fonts.mjs'
import { figureBlockHtml, figureBlockTree } from '../shared/papersurface/figureBlockTree.mjs'
import { paperSurfaceTokens } from '../shared/papersurface/tokens.mjs'
import { readingFigureOptionStyles, measuredReadingFigureStyles } from '../shared/papersurface/readingFigureOptions.mjs'
import { hasSourceBulletLines } from '../shared/papersurface/readingParagraphLayout.mjs'
import { paperBlankPattern } from '../shared/papersurface/blankPattern.mjs'
import { sourceMarksAttr, displaysBold } from '../shared/papersurface/sourceMarks.mjs'
import { tableWordsOverflow } from '../shared/papersurface/tableWordFit.mjs'
import {
  grammarFillBlankRulingForRhythm,
  paperBlankRuling,
} from '../shared/papersurface/blankRuling.mjs'
import { headingKind } from '../shared/papersurface/headingKind.mjs'
import { applicationClosingAlign } from '../shared/papersurface/applicationGivenLayout.mjs'
import { resolveFigureMarker } from '../shared/figures/resolveFigureMarker.mjs'
import {
  abcdLayoutRules,
  translateAbcdPlanToPointPlacement,
} from '../shared/paper-canonical/abcdLayout.mjs'
import {
  applicationWritingNoticeLines,
  continuationStarterDisplayInlines,
  continuationStarterDisplayText,
  writingNoticeDisplayInlines,
  writingNoticeGroup,
  writingNoticeGroups,
} from '../shared/paper-canonical/applicationWritingDisplay.mjs'
import {
  readingPassageLetterGeometryForLetter,
  readingPassageLetterTypography,
} from '../shared/paper-canonical/readingPassageLetter.mjs'
import { sevenChoicesRhythm } from '../shared/paper-canonical/sevenChoicesRhythm.mjs'
import { clozeRhythm, resolveConsumerClozeGeometry } from '../shared/paper-canonical/clozeRhythm.mjs'
import {
  grammarFillRhythm,
  grammarFillRhythmForPaperAuthority,
} from '../shared/paper-canonical/grammarFillRhythm.mjs'
import {
  paperTypographyRuntime,
  sectionHeadingContract,
  sectionHeadingRuntime,
  sectionHeadingTextRuns,
} from '../shared/paper-canonical/sectionHeadingContract.mjs'
import {
  draftQuestionNumberById,
  renumberDraftCanonicalGroup,
} from '../shared/paper-canonical/draftQuestionNumbers.mjs'
import { applicationWritingRhythm } from '../shared/paper-canonical/applicationWritingRhythm.mjs'
import { continuationWritingRhythm } from '../shared/paper-canonical/continuationWritingRhythm.mjs'
import {
  hasGrammarFillPublicGeometryFixtureAuthority,
  resolveGrammarFillPublicGeometryFixture,
} from '../shared/paper-canonical/grammarFillPublicGeometryFixtures.mjs'
import { digestJson } from '../shared/paper-canonical/stable.mjs'
import {
  canonicalWritingChromeOwnsRenderedDocument,
  projectCanonicalConsumerGroup,
  projectCanonicalWritingChrome,
  selectedFamilyContractIdForGroup,
} from '../shared/paper-canonical/consumerProjection.mjs'
import {
  assertCanonicalConsumptionVisibleStructure,
} from '../shared/paper-canonical/visibleStructure.mjs'
import {
  canonicalSourceConsumptionForGroup,
} from './paper-canonical/consumerRuntime.mjs'
import { continuationWritingPresentation, writingPromptBlocksForDisplay } from '../shared/paper-canonical/writingPresentation.mjs'
import { blankPresentationParagraphs } from '../shared/paper-canonical/blankPresentation.mjs'
import { resolveConsumerPresentation } from '../shared/paper-canonical/consumers.mjs'
import {
  paperOpeningForConsumption,
  ownsCompletePaperOpening,
  projectListeningGroupPresentation,
} from '../shared/paper-canonical/listeningPresentation.mjs'
import { resolveGroupFigures } from './figures/paperFigures.mjs'
import { coverNameChunks, paperCoverName } from '../shared/paper-canonical/paperCoverName.mjs'
import { CONTENT_BLOCK_PRINT_CSS, renderContentBlockAnswerPage, renderContentBlockQuestions } from './draft-paper/contentBlockPrint.mjs'

const readingLayoutCss = readFileSync(
  new URL('../shared/papersurface/readingLayout.css', import.meta.url),
  'utf8',
)
const paperLayoutCss = readFileSync(
  new URL('../shared/papersurface/paperLayout.css', import.meta.url),
  'utf8',
)
const figureBlockCss = readFileSync(
  new URL('../shared/papersurface/figureBlock.css', import.meta.url),
  'utf8',
)
const errorCorrectionLayoutCss = readFileSync(
  new URL('../shared/papersurface/errorCorrectionLayout.css', import.meta.url),
  'utf8',
)
const fontRenderingCss = readFileSync(
  new URL('../shared/papersurface/fontRendering.css', import.meta.url),
  'utf8',
)

function renderSectionHeadingText(text) {
  return sectionHeadingTextRuns(text)
    .map((run) => run.kind === 'numeric'
      ? `<span data-canonical-section-heading-numeric-run="">${escapeHtml(run.text)}</span>`
      : escapeHtml(run.text))
    .join('')
}

function partToFirstSectionMarginTopPt({ printPdf = false } = {}) {
  const geometry = paperTypographyRuntime.partToFirstSectionGeometry
  const fontSizePt = sectionHeadingRuntime.printPdf.fontSizePt
  const visibleGlyphHeightRatio = printPdf
    ? geometry.visibleGlyphHeightToFontSizeRatio.printPdf
    : geometry.visibleGlyphHeightToFontSizeRatio.screen
  const glyphOverhangPt = printPdf
    ? 0
    : (geometry.visibleGlyphHeightToFontSizeRatio.screen - 1) * fontSizePt
  // Keep the accepted inter-heading spacing independent of live font offsets.
  const numericBaselineCompensationPt = printPdf
    ? (
      sectionHeadingContract.typography.numericRunBaselineShiftEm
      - geometry.printPdfNumericRunBaselineCalibrationEm
    ) * fontSizePt
    : 0
  return Math.max(
    0,
    geometry.visibleGlyphBottomStepRatio * visibleGlyphHeightRatio * fontSizePt
      - sectionHeadingRuntime.printPdf.lineHeightPt
      - glyphOverhangPt
      + numericBaselineCompensationPt,
  )
}

const groupTypeLabels = {
  reading: '阅读理解',
  cloze: '完形填空',
  seven_choices: '七选五',
  grammar_cloze: '语法填空',
  errorCorrection: '短文改错',
  writing: '写作',
  continuation: '读后续写',
  listening: '听力',
  other: '其他',
}

// draft-numbering-style (docs/cuts/draft-numbering-style/plan.md): the three
// group types whose passage text carries literal in-text blank markers
// (`__41__` / `_____36_____` / `__56__`, matched by `paperBlankPattern`)
// that must stay numerically in lockstep with the small-question list below
// them. `reading` / `writing` never carry these markers in real data
// (verified empirically against all 174 non-target-type groups in
// data/question-bank.sqlite, 2026-07-10 — zero paperBlankPattern matches),
// so the hard consistency assertion below is scoped to only these three.
const BLANK_BEARING_GROUP_TYPES = new Set(['cloze', 'grammar_cloze', 'seven_choices'])

// draft-numbering-style v2 (owner 拍板 2026-07-10 二轮改判): 大题头改数字
// 「n、」为汉字「n、」(一、二、三…), 避免与小题阿拉伯号同型撞层级 —
// 中文试卷惯例。 一~二十够用 (真实草稿卷大题数远小于 20); 超出该表回退
// 阿拉伯数字并在此注释存档, 不做通用中文数字算法 (YAGNI — 没有真实卷子
// 会有 20+ 个大题).
const CHINESE_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
function chineseNumeral(n) {
  if (!Number.isInteger(n) || n < 1) return String(n)
  if (n <= 10) return n === 10 ? '十' : CHINESE_DIGITS[n]
  if (n < 20) return `十${CHINESE_DIGITS[n - 10]}`
  if (n === 20) return '二十'
  return String(n) // fallback: no real paper has 20+ 大题 (see comment above)
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function isShortOptions(options) {
  if (!options || options.length === 0) return false
  return options.every((o) => String(o.content || '').length <= 20)
}

// paper-import publisher.mjs writes a metadata stub into questions.note
// (`paperId=...; assetVersion=...`) for every imported question — it is not
// a real explanation. Restart cut ③: hide it so print never shows raw
// tracking metadata as if it were teacher analysis.
function isMetaStub(text) {
  return /^paperId=.*assetVersion=/.test(String(text || ''))
}

/**
 * Renders one passage line, escaping prose text and replacing every
 * `paperBlankPattern` match (`__41__` / `_____36_____` / `__56__`) with a
 * styled underline + centered-number span — standard §6.
 *
 * Escape order matters (PA F2): only the PROSE slices around a match are
 * HTML-escaped; the blank's own markup is injected separately so the
 * underscore/space delimiters are never mangled by `escapeHtml`.
 *
 * `seven_choices` gets the longer (≈4.6em) underline; cloze / grammar_cloze
 * get the shorter (≈3.3em) underline (standard §6, 3+3 vs 2+2 whitespace
 * calibration).
 *
 * draft-numbering-style (owner 拍板 v2, 2026-07-10 二轮改判): the DISPLAYED
 * number is no longer the literal captured marker (`match[1]`, e.g. "41")
 * — it is the WHOLE-PAPER-continuous small-question number, assigned
 * strictly by ORDER OF APPEARANCE within the passage via `blankCounter`
 * (a `{ next }` ref the caller seeds to that group's FIRST continuous
 * question number and threads through every line of that one passage —
 * never reset per line, since a blank can be the Nth in the group
 * regardless of which line it lands on). This is deliberately NOT a lookup
 * keyed by the original marker value: order-of-appearance is the only
 * signal that stays correct even if the source text has skipped/out-of-
 * order literal numbers (plan.md: "顺序即真相"). Format matches the
 * small-question list format exactly: plain `n`, no parens — v2 supersedes
 * the round-1 `(n)` form (owner QA: bracket read as visually odd against a
 * real exam's plain blank number, and per-group reset caused multiple
 * `(1)`s on one paper).
 */
function renderPassageLineWithBlanks(line, groupType, blankCounter) {
  const text = String(line ?? '')
  paperBlankPattern.lastIndex = 0
  if (!paperBlankPattern.test(text)) return escapeHtml(text)
  paperBlankPattern.lastIndex = 0

  const blankWidthClass = groupType === 'seven_choices' ? 'print-blank--seven' : 'print-blank--short'
  let out = ''
  let cursor = 0
  let match
  while ((match = paperBlankPattern.exec(text)) !== null) {
    if (match.index > cursor) {
      out += escapeHtml(text.slice(cursor, match.index))
    }
    const localNum = blankCounter.next++
    out += `<span class="print-blank ${blankWidthClass}"><span class="print-blank-num">${localNum}</span></span>`
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) {
    out += escapeHtml(text.slice(cursor))
  }
  return out
}

function renderCanonicalParagraph(canonicalGroup, paragraph, displayNumberByQuestionId, consumerContractRef) {
  const sourceSpacing = resolveConsumerPresentation(consumerContractRef)?.policy.inlineBlankSpacing === 'source_text_boundaries'
  const blankWidthClass =
    canonicalGroup.groupType === 'sevenChoices'
      ? 'print-blank--seven'
      : 'print-blank--short'
  return paragraph.nodes.map((node) => {
    if (node.type === 'text') return node.marks
      ? `<span data-source-marks="${escapeHtml(sourceMarksAttr(node.marks))}">${escapeHtml(node.text)}</span>`
      : escapeHtml(node.text)
    const displayNumber = canonicalPrintBlankNumber(node, displayNumberByQuestionId)
    const isGrammarFill = canonicalGroup.groupType === 'grammarFill'
    const hint = node.hint
      ? `<span class="print-blank-hint"${isGrammarFill ? ' data-canonical-grammar-fill-rhythm-role="prompt_text"' : ''}>(${escapeHtml(node.hint)})</span>`
      : ''
    const pairAttrs = canonicalGroup.groupType === 'sevenChoices'
      ? ` data-canonical-pair="${escapeHtml(`${node.questionId}:${node.blankId}`)}" data-canonical-question-id="${escapeHtml(node.questionId)}" data-canonical-blank-id="${escapeHtml(node.blankId)}" data-canonical-seven-choices-rhythm-role="inline_blank_marker"`
      : canonicalGroup.groupType === 'cloze'
        ? ` data-canonical-pair="${escapeHtml(`${node.questionId}:${node.blankId}`)}" data-canonical-question-id="${escapeHtml(node.questionId)}" data-canonical-blank-id="${escapeHtml(node.blankId)}" data-canonical-cloze-rhythm-role="inline_blank_marker"`
        : isGrammarFill
          ? ` data-canonical-pair="${escapeHtml(`${node.questionId}:${node.blankId}`)}" data-canonical-question-id="${escapeHtml(node.questionId)}" data-canonical-blank-id="${escapeHtml(node.blankId)}" data-canonical-grammar-fill-rhythm-role="inline_blank_marker" data-canonical-grammar-fill-unit=""`
          : ''
    const spacingAttrs = sourceSpacing ? ` data-blank-spacing="source-text"${!hint ? ' data-blank-hint="absent"' : ''}` : ''
    const rule = sourceSpacing ? '<svg class="print-blank-rule" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="M0 5.5H100" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="butt"/></svg>' : ''
    return `<span class="print-blank-unit"${pairAttrs}${spacingAttrs}><span class="print-blank ${blankWidthClass}"><span class="print-blank-num">${displayNumber}</span>${rule}</span>${hint}</span>`
  }).join('')
}

function canonicalSevenChoicesPassageRole(paragraph) {
  if (paragraph.role === 'title') return 'passage_title'
  if (paragraph.role === 'subtitle') return 'passage_subtitle'
  return 'passage_body_line'
}

function canonicalGroupMatchesPrintDetail(canonicalGroup, detail) {
  const expectedGroupType =
    canonicalGroup.groupType === 'grammarFill'
      ? 'grammar_cloze'
      : canonicalGroup.groupType === 'sevenChoices'
        ? 'seven_choices'
        : canonicalGroup.groupType === 'continuation'
          ? 'writing'
      : canonicalGroup.groupType
  return (
    detail.groupType === expectedGroupType
    && canonicalGroup.questions.length === detail.questions.length
    && canonicalGroup.questions.every(
      (question, index) => question.questionId === detail.questions[index]?.id,
    )
  )
}

function canonicalFamilyForPrintDetail(detail, selectedFamilyContractId) {
  if (detail.groupType === 'errorCorrection') return 'error-correction'
  if (detail.groupType === 'listening') return 'listening'
  if (detail.groupType === 'cloze') return 'cloze'
  if (['grammarFill', 'grammar_cloze'].includes(detail.groupType)) {
    return 'grammar-fill'
  }
  if (['sevenChoices', 'seven_choices'].includes(detail.groupType)) {
    return 'seven-choices'
  }
  if (detail.groupType === 'reading') return 'reading'
  if (
    ['writing', 'continuation'].includes(detail.groupType)
    && ['application-writing', 'continuation-writing'].includes(
      selectedFamilyContractId,
    )
  ) return selectedFamilyContractId
  return null
}

function requiresCanonicalPrintConsumption(detail) {
  return [
    'errorCorrection',
    'listening',
    'cloze',
    'grammarFill',
    'grammar_cloze',
    'sevenChoices',
    'seven_choices',
    'reading',
    'writing',
    'continuation',
  ].includes(detail?.groupType)
}

function rejectCanonicalPrint(message) {
  const error = new Error(message)
  error.code = 'CANONICAL_CONSUMPTION_REJECTED'
  throw error
}

function rejectCanonicalGrammarFill(message) {
  const error = new Error(message)
  error.code = 'CANONICAL_CONSUMPTION_REJECTED'
  throw error
}

function assertCanonicalGrammarFillSourceBinding({
  canonicalConsumption,
  grammarFillChrome,
  items,
  teacher,
}) {
  const selection = canonicalConsumption?.selections?.find(
    (candidate) =>
      candidate.familyContractId === 'grammar-fill'
      && candidate.mode === 'canonical',
  )
  if (!selection) return
  const groupId = grammarFillRhythm.publicArtifactOracle.grammarFill.groupId
  if (!items.some((candidate) => candidate.detail.id === groupId)) return
  const sourceConsumption = canonicalSourceConsumptionForGroup(
    canonicalConsumption,
    groupId,
  )
  const rhythm = grammarFillRhythmForPaperAuthority({
    paperId: sourceConsumption.paperId,
    manifestVersion: sourceConsumption.authorityRef?.manifestVersion,
  })
  const oracle = rhythm.publicArtifactOracle
  const sourceSelection = sourceConsumption?.selections?.find(
    (candidate) =>
      candidate.familyContractId === 'grammar-fill'
      && candidate.mode === 'canonical',
  )
  const requiresBinding =
    Number(sourceConsumption.authorityRef?.manifestVersion) >= 20
    && sourceConsumption.paperId === oracle.paperId
    && sourceSelection?.groupIds.includes(oracle.grammarFill.groupId)
  const binding = grammarFillChrome?.sourceBinding
  if (!binding) {
    if (requiresBinding) {
      rejectCanonicalGrammarFill(
        'Canonical Grammar Fill public artifact source binding is unavailable',
      )
    }
    return
  }
  if (
    binding.paperId !== oracle.paperId
    || binding.sourceAssetVersion !== sourceConsumption.sourceAssetVersion
    || binding.sourceDigests?.paperAsset
      !== `sha256:${oracle.sourceBindings.paperAsset.sha256}`
    || binding.groupId !== groupId
    || sourceSelection?.groupIds.length !== 1
    || sourceSelection.groupIds[0] !== groupId
  ) {
    rejectCanonicalGrammarFill(
      'Canonical Grammar Fill public artifact identity disagrees',
    )
  }
  const occurrence = sourceSelection.projectedOccurrences?.find(
    (candidate) => candidate.groupId === groupId,
  )
  const occurrenceDigest = sourceSelection.projectedOccurrenceDigests?.find(
    (candidate) => candidate.groupId === groupId,
  )?.digest
  const expectedOccurrenceDigest = binding.proofVariantId
    ? oracle.adversarialProjectedOccurrenceDigests[binding.proofVariantId]
    : oracle.expectedProjectedOccurrenceDigest
  if (
    !occurrence
    || typeof expectedOccurrenceDigest !== 'string'
    || occurrenceDigest !== expectedOccurrenceDigest
    || occurrenceDigest !== binding.projectedOccurrenceDigest
    || digestJson(occurrence) !== occurrenceDigest
  ) {
    rejectCanonicalGrammarFill(
      'Canonical Grammar Fill projected source occurrence disagrees',
    )
  }
  if (
    binding.geometry?.blankWidthEm
      !== rhythm.blankGeometry.widthEm
    || binding.geometry?.promptGapEm
      !== rhythm.promptGeometry.gapEm
    || binding.geometry?.promptAttachment
      !== rhythm.promptGeometry.attachment
  ) {
    rejectCanonicalGrammarFill(
      'Canonical Grammar Fill prompt or blank geometry authority disagrees',
    )
  }
  const canonicalGroup = projectCanonicalConsumerGroup({
    consumption: sourceConsumption,
    familyContractId: 'grammar-fill',
    groupId,
  })
  const projectedBlankRows = canonicalGroup.paragraphs.flatMap(
    (paragraph) => paragraph.nodes
      .filter((node) => node.type === 'blank')
      .map((node) => ({
        questionId: node.questionId,
        blankId: node.blankId,
        prompt: node.hint ?? null,
      })),
  )
  const supplements = binding.questionSupplements
  if (
    !Array.isArray(supplements)
    || supplements.length !== oracle.grammarFill.questionIds.length
    || JSON.stringify(projectedBlankRows)
      !== JSON.stringify(supplements.map((row) => ({
        questionId: row.questionId,
        blankId: row.blankId,
        prompt: row.prompt ?? null,
      })))
  ) {
    rejectCanonicalGrammarFill(
      'Canonical Grammar Fill Question/Blank/Prompt source order disagrees',
    )
  }
  const item = items.find((candidate) => candidate.detail.id === groupId)
  if (
    !item
    || item.detail.questions.length !== supplements.length
    || item.detail.questions.some((question, index) => {
      const expected = supplements[index]
      return (
        question.id !== expected.questionId
        || question.answer !== expected.answer
        || (
          teacher
          && Object.hasOwn(expected, 'explanation')
          && (
            typeof expected.explanation !== 'string'
            || question.explanation !== expected.explanation
          )
        )
      )
    })
  ) {
    rejectCanonicalGrammarFill(
      `Canonical Grammar Fill ${teacher ? 'Teacher' : 'Student'} supplements disagree with source-bound answers or analysis`,
    )
  }
}

function grammarFillRenderMappingForConsumption({ consumption, items }) {
  const selection = consumption?.selections?.find(
    (candidate) =>
      candidate.familyContractId === 'grammar-fill'
      && candidate.mode === 'canonical',
  )
  const groupIds = selection?.groupIds.filter((groupId) =>
    items.some((item) => item.detail.id === groupId),
  ) || []
  if (groupIds.length === 0) {
    return { rhythm: grammarFillRhythm, ruling: paperBlankRuling.cloze }
  }
  const mappings = groupIds.map((groupId) => {
    const source = canonicalSourceConsumptionForGroup(consumption, groupId)
    const rhythm = grammarFillRhythmForPaperAuthority({
      paperId: source.paperId,
      manifestVersion: source.authorityRef?.manifestVersion,
    })
    const requiresBoundRule = source.paperId === 'paper-2026-i'
      && Number(source.authorityRef?.manifestVersion) >= 43
    const ruling = requiresBoundRule
      ? grammarFillBlankRulingForRhythm(rhythm)
      : paperBlankRuling.cloze
    const renderKey = JSON.stringify({
      blankWidthEm: rhythm.blankGeometry.widthEm,
      promptGapEm: rhythm.promptGeometry.gapEm,
      numberAlignment: ruling.numberAlignment,
      printLineWidthPt: ruling.printLineWidthPt,
      ruleVerticalAlignment: ruling.ruleVerticalAlignment,
      screenLineWidthPx: ruling.screenLineWidthPx,
      whiteSpace: ruling.whiteSpace,
    })
    return { rhythm, ruling, renderKey }
  })
  if (mappings.some(({ renderKey }) => renderKey !== mappings[0].renderKey)) {
    rejectCanonicalGrammarFill(
      'Mixed-source Grammar Fill renderer mappings are incompatible',
    )
  }
  return mappings[0]
}

function renderCanonicalSharedBank(canonicalGroup, {
  heading = null,
  followingSectionId,
  teacher = false,
} = {}) {
  if (!canonicalGroup.optionBank) return ''
  const { bankId, options } = canonicalGroup.optionBank
  const isSevenChoices = canonicalGroup.groupType === 'sevenChoices'
  const headingHtml = heading && isSevenChoices
    ? `<div class="canonical-option-bank-heading" data-canonical-seven-choices-rhythm-role="bank_heading">${escapeHtml(heading)}</div>`
    : ''
  const optionHtml = options.map((option, index) => {
    const rhythmAttrs = isSevenChoices
      ? ' data-canonical-seven-choices-rhythm-role="bank_option_line"'
      : ''
    const transitionAttrs =
      isSevenChoices
      && !teacher
      && index === options.length - 1
      && followingSectionId
        ? ` data-canonical-seven-choices-before-section="${escapeHtml(followingSectionId)}"`
        : ''
    return `<li class="canonical-option-bank-item" data-canonical-option-id="${escapeHtml(option.optionId)}"${rhythmAttrs}${transitionAttrs}><span class="canonical-option-bank-label">${escapeHtml(option.label)}.</span><span class="canonical-option-bank-text">${escapeHtml(option.text)}</span></li>`
  }).join('')
  return `<div class="canonical-option-bank-region" data-canonical-bank-heading-state="${headingHtml ? 'present' : 'absent'}">${headingHtml}<ol class="canonical-option-bank" data-canonical-bank-id="${escapeHtml(bankId)}" data-canonical-semantic-signature="${escapeHtml(canonicalGroup.semanticSignature)}" data-canonical-occurrence-signature="${escapeHtml(canonicalGroup.occurrenceSignature)}">${optionHtml}</ol></div>`
}

function canonicalMediaPresentationAttributes(media, extraStyle = '') {
  const presentation = media?.presentation
  if (!presentation) return extraStyle ? ` style="${extraStyle}"` : ''
  return ` data-canonical-media-alignment="${presentation.alignment}" data-canonical-media-spacing-before="${presentation.spacingBefore}" data-canonical-media-spacing-after="${presentation.spacingAfter}" style="--canonical-media-width-ratio:${presentation.widthRatio}${extraStyle ? `;${extraStyle}` : ''}"`
}

function renderCanonicalInlineNodes(nodes, tableCell = false) {
  return nodes.map((node) => {
    if (node.kind === 'media_ref') {
      const shown = node.mediaArtifact.displayVariant ?? node.mediaArtifact
      const src = `data:${shown.mimeType};base64,${shown.encodedBytes}`
      return `<img class="canonical-reading-table-media" data-canonical-content-node-id="${escapeHtml(node.nodeId)}" data-canonical-media-id="${escapeHtml(node.mediaId)}"${canonicalMediaPresentationAttributes(node.media)} src="${escapeHtml(src)}" alt="${escapeHtml(node.alt)}">`
    }
    const marks = node.marks ? ` data-source-marks="${escapeHtml(sourceMarksAttr(node.marks))}"` : ''
    let text = escapeHtml(node.text)
    if (tableCell && node.marks?.includes('italic')) text = `<em>${text}</em>`
    if (tableCell && displaysBold(node.marks)) text = `<strong>${text}</strong>`
    return `<span data-canonical-content-node-id="${escapeHtml(node.nodeId)}"${marks}>${text}</span>`
  }).join('')
}

function renderContinuationStarterInlineNodes(nodes, starterIndex) {
  if (nodes.some(node => node.marks?.length)) {
    return renderCanonicalInlineNodes(continuationStarterDisplayInlines(nodes, starterIndex))
  }
  let firstText = true
  return nodes.map((node) => {
    if (node.kind === 'media_ref') return renderCanonicalInlineNodes([node])
    const text = firstText
      ? continuationStarterDisplayText(node.text, starterIndex)
      : node.text
    firstText = false
    return `<span data-canonical-content-node-id="${escapeHtml(node.nodeId)}">${escapeHtml(text)}</span>`
  }).join('')
}

const PRINT_PAGE_CONTENT_HEIGHT_PT = (297 - 21 - 24) * (72 / 25.4)

export function estimateFramedColumnsMinHeightPt(block) {
  const lineHeightPt = readingPassageLetterTypography.lineHeightPt
  return Math.max(...(block.columns || []).map((column) =>
    (column.blocks || []).reduce((height, child) => {
      if (child?.kind === 'paragraph') return height + lineHeightPt
      if (child?.kind === 'table') {
        return height + ((child.rows || []).length * lineHeightPt)
      }
      return height + lineHeightPt
    }, 0)))
}

export function assertFramedColumnsFitsPrintPage(block) {
  const minHeightPt = estimateFramedColumnsMinHeightPt(block)
  if (minHeightPt > PRINT_PAGE_CONTENT_HEIGHT_PT) {
    const error = new Error(
      `framed_columns ${block.nodeId} exceeds one print page`,
    )
    error.code = 'CANONICAL_FRAMED_COLUMNS_EXCEEDS_PAGE'
    throw error
  }
}

function renderCanonicalReadingParagraph(block, { columnHeading = false } = {}) {
  const tag = !columnHeading && block.role === 'title' ? 'h3' : 'p'
  const className = columnHeading
    ? 'canonical-reading-column-heading'
    : `canonical-reading-${block.role}`
  const rhythmRole =
    block.role === 'title'
      ? 'passage_title'
      : block.role === 'subtitle'
        ? 'passage_subtitle'
        : 'passage_body_line'
  const headingAttr = columnHeading ? ' data-canonical-column-heading=""' : ''
  const bulletAttr = block.role === 'body' && hasSourceBulletLines(block.inlines)
    ? ' data-canonical-source-bullet-lines=""' : ''
  return `<${tag} class="${className}" data-canonical-block-id="${escapeHtml(block.nodeId)}" data-canonical-block-kind="paragraph" data-canonical-reading-role="${block.role}" data-canonical-reading-rhythm-role="${rhythmRole}"${headingAttr}${bulletAttr}>${renderCanonicalInlineNodes(block.inlines)}</${tag}>`
}

function renderCanonicalReadingTable(block, options) {
  const widths = block.columnWidths
  const colgroup = widths
    ? `<colgroup>${widths.map(width => `<col style="width:${width / widths.reduce((sum, share) => sum + share, 0) * 100}%">`).join('')}</colgroup>` : ''

  return `<table class="canonical-reading-table" data-canonical-block-id="${escapeHtml(block.nodeId)}" data-canonical-block-kind="table" data-canonical-reading-rhythm-role="native_table_line" data-canonical-table-columns="${block.columnCount}"${widths ? ' data-canonical-table-widths="" style="table-layout:fixed"' : tableWordsOverflow(block, options) ? ' data-canonical-table-tight=""' : ''}>${colgroup}<tbody>${block.rows.map((row) => `<tr data-canonical-row-id="${escapeHtml(row.rowId)}">${row.cells.map((cell) => `<td colspan="${cell.columnSpan}" rowspan="${cell.rowSpan}" data-canonical-cell-id="${escapeHtml(cell.cellId)}" data-canonical-column-start="${cell.columnStart}">${renderCanonicalInlineNodes(cell.inlines, true)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
}

function renderCanonicalReadingColumnChild(block, columnHeadingId) {
  if (block.kind === 'paragraph') {
    return renderCanonicalReadingParagraph(block, {
      columnHeading: columnHeadingId === block.nodeId,
    })
  }
  if (block.kind === 'table') return renderCanonicalReadingTable(block, { framed: true })
  rejectCanonicalPrint(
    `Canonical Reading framed_columns child ${block?.kind || 'unknown'} is not representable`,
  )
}

function renderCanonicalReadingBlock(block) {
  if (block.kind === 'paragraph') return renderCanonicalReadingParagraph(block)
  if (block.kind === 'table') return renderCanonicalReadingTable(block)
  if (block.kind === 'framed_columns') {
    assertFramedColumnsFitsPrintPage(block)
    return `<div class="canonical-reading-framed-columns" data-canonical-block-id="${escapeHtml(block.nodeId)}" data-canonical-block-kind="framed_columns" data-canonical-column-count="${block.columnCount}">${block.columns.map((column) => `<div class="canonical-reading-framed-column" data-canonical-column-id="${escapeHtml(column.columnId)}">${column.blocks.map((child) => renderCanonicalReadingColumnChild(child, column.columnHeading)).join('')}</div>`).join('')}</div>`
  }
  if (block.kind === 'figure') return renderCanonicalSourceFigure(block)
  rejectCanonicalPrint(
    `Canonical Reading block ${block?.kind || 'unknown'} is not representable`,
  )
}

// Shared source-backed figure presentation for every canonical prompt stream.
function renderCanonicalSourceFigure(block, stemFigure = false) {
  const displayArtifact = block.mediaArtifact.displayVariant ?? block.mediaArtifact
  const src = `data:${displayArtifact.mimeType};base64,${displayArtifact.encodedBytes}`
  const caption = block.caption
    ? `<figcaption>${renderCanonicalInlineNodes(block.captionInlines)}</figcaption>`
    : ''
  const { figureBlock, presentation } = block.media ?? {}
  if (figureBlock) {
    // The canvas has the picture's aspect ratio and its width, so the page keeps its layout.
    // Width comes from the figure's own ratio, which the PDF layouts may scale.
    const drawn = figureBlockHtml(figureBlockTree(figureBlock, {
      imageHref: src,
      width: presentation ? 'calc(var(--canonical-media-width-ratio) * 100cqw)' : `${displayArtifact.pixelWidth ?? figureBlock.canvas.width}px`,
    }))
    return `<figure class="canonical-reading-figure" data-canonical-block-id="${escapeHtml(block.nodeId)}" data-canonical-block-kind="figure" data-canonical-media-id="${escapeHtml(block.mediaId)}"${stemFigure ? ` data-canonical-content-node-id="${escapeHtml(block.nodeId)}"` : ''}${canonicalMediaPresentationAttributes(block.media, stemFigure ? 'max-height:none' : '')}>${drawn}${caption}</figure>`
  }
  return `<figure class="canonical-reading-figure" data-canonical-block-id="${escapeHtml(block.nodeId)}" data-canonical-block-kind="figure" data-canonical-media-id="${escapeHtml(block.mediaId)}"${stemFigure ? ` data-canonical-content-node-id="${escapeHtml(block.nodeId)}"` : ''}${canonicalMediaPresentationAttributes(block.media, stemFigure ? 'max-height:none' : '')}><img src="${escapeHtml(src)}" alt=""${canonicalMediaPresentationAttributes(block.media, stemFigure ? 'flex-shrink:0' : '')}>${caption}</figure>`
}

function renderCanonicalReadingBlocks(canonicalGroup, keepFigureHeadings, displayPassageLetter) {
  const passageLetter = displayPassageLetter ?? canonicalGroup.passageLetter
  // The typography contract defines geometry for A–D only; a fifth or later
  // passage in a long draft is preceded by a prior question tail, like B–D.
  const precedingGeometry =
    readingPassageLetterGeometryForLetter(
      /^[A-D]$/.test(passageLetter) ? passageLetter : 'D',
      'print_pdf',
    )
  const beforeAdjustment = precedingGeometry.pdfBeforeAdjustmentPt
  if (beforeAdjustment === null) {
    throw Object.assign(
      new Error(
        `Missing Print/PDF Reading predecessor geometry for ${canonicalGroup.groupId}`,
      ),
      { code: 'CANONICAL_READING_COMPANION_REJECTED' },
    )
  }
  const beforeStyle = beforeAdjustment < 0
    ? `margin-top:${beforeAdjustment}pt`
    : `padding-top:${beforeAdjustment}pt`
  const blocks = []
  for (let index = 0; index < canonicalGroup.blocks.length; index += 1) {
    const block = canonicalGroup.blocks[index]
    const next = canonicalGroup.blocks[index + 1]
    if (keepFigureHeadings && block.kind === 'paragraph'
      && ['title', 'subtitle'].includes(block.role) && next?.kind === 'figure') {
      blocks.push(`<div class="canonical-reading-heading-figure">${renderCanonicalReadingBlock(block)}${renderCanonicalReadingBlock(next)}</div>`)
      index += 1
    } else blocks.push(renderCanonicalReadingBlock(block))
  }
  return `<div class="canonical-reading-start"><div class="canonical-reading-passage-letter" data-canonical-passage-letter="${escapeHtml(passageLetter)}" data-canonical-reading-rhythm-role="passage_letter" data-canonical-reading-preceding-kind="${precedingGeometry.precedingKind}" style="${beforeStyle}">${escapeHtml(passageLetter)}</div></div><div class="canonical-reading" data-canonical-reading-semantic-signature="${escapeHtml(canonicalGroup.semanticSignature)}">${blocks.join('')}</div>`
}

function renderCanonicalWritingChrome(
  chrome,
  className,
  family,
  previousFamilyBoundary = null,
) {
  return [
    ...(chrome.part
      ? [{ instruction: chrome.part, role: 'part_heading' }]
      : []),
    ...(chrome.section
      ? [{ instruction: chrome.section, role: 'section_heading' }]
      : []),
    ...chrome.instructions.map((instruction) => ({
      instruction,
      role: 'instruction',
    })),
  ].map(({ instruction, role }) => {
    const applicationRhythmRole =
      family === 'application'
        ? role
        : family === 'continuation'
          ? role === 'section_heading'
            ? 'continuation_section'
            : role === 'instruction'
              ? 'continuation_prompt'
              : null
          : null
    const rhythmAttr = applicationRhythmRole
      ? ` data-canonical-application-writing-rhythm-role="${applicationRhythmRole}"`
      : ''
    const continuationRhythmAttr = family === 'continuation'
      ? ` data-canonical-continuation-writing-rhythm-role="${role}"`
      : ''
    const previousFamilyAttrs =
      family === 'application'
      && role === 'part_heading'
      && previousFamilyBoundary
        ? ` data-canonical-grammar-fill-rhythm-role="next_section" data-canonical-grammar-fill-section-id="${escapeHtml(previousFamilyBoundary.sectionId)}" data-canonical-grammar-fill-following-for="${escapeHtml(previousFamilyBoundary.groupId)}"`
        : ''
    const partFirstSectionAttrs =
      role === 'section_heading' && chrome.part
        ? ' data-canonical-part-first-section=""'
        : ''
    const content = role === 'part_heading' || role === 'section_heading'
      ? renderSectionHeadingText(instruction.text)
      : escapeHtml(instruction.text)
    return `<p class="${className} ${className}--${role}" data-canonical-instruction-id="${escapeHtml(instruction.instructionId)}" data-canonical-writing-chrome-role="${role}"${rhythmAttr}${continuationRhythmAttr}${previousFamilyAttrs}${partFirstSectionAttrs}>${content}</p>`
  }).join('')
}

function renderCanonicalOpaqueWriting(
  canonicalGroup,
  writingChrome,
  family,
  previousFamilyBoundary = null,
  consumerContractRef = null,
) {
  const application = family === 'application'
  const chrome = renderCanonicalWritingChrome(
    writingChrome,
    application ? 'canonical-application-instruction' : 'canonical-continuation-instruction',
    family,
    previousFamilyBoundary,
  )
  const presentation = application ? null : continuationWritingPresentation(canonicalGroup, consumerContractRef)
  const sourceBlocks = presentation?.materialBlocks || writingPromptBlocksForDisplay(canonicalGroup.sourceBlocks)
  const source = [
    ...sourceBlocks.map((block) =>
      `<p data-canonical-block-id="${escapeHtml(block.nodeId)}" data-canonical-legacy-opaque-source-block="">${renderCanonicalInlineNodes(block.inlines)}</p>`),
    ...(
      application
        ? (canonicalGroup.sourceOwnedInstructions || []).map((instruction) => {
            const noticeLines = applicationWritingNoticeLines(instruction.text)
            const content = noticeLines
              ? noticeLines.map((line) => `<span class="canonical-application-notice-line canonical-application-notice-line--${line.kind}" data-canonical-application-notice-line="${line.kind}">${escapeHtml(line.text)}</span>`).join('')
              : escapeHtml(instruction.text)
            return `<p data-canonical-source-block-index="${instruction.sourceBlockIndex}" data-canonical-application-writing-rhythm-role="${noticeLines ? 'notice_line' : 'prompt_line'}"${noticeLines ? ' data-canonical-application-notice=""' : ''}>${content}</p>`
          })
        : []
    ),
  ].join('')
  const response = canonicalGroup.answerRegion
  const geometry = application
    ? applicationWritingRhythm.responseGeometry
    : continuationWritingRhythm.responseGeometry
  const familyClass = application
    ? 'canonical-application-writing'
    : 'canonical-continuation-writing'
  const responseClass = application
    ? 'canonical-application-response'
    : 'canonical-continuation-response'
  const starters = (presentation?.starterLines || []).map((block, index) => {
        const contentRef = block.contentRef
        return `<div class="writing-continuation-row"><p class="writing-starter-line" data-canonical-starter-id="${escapeHtml(contentRef)}" data-canonical-block-id="${escapeHtml(contentRef)}" data-canonical-continuation-writing-rhythm-role="starter_${index + 1}">${renderContinuationStarterInlineNodes(block.inlines, index)}</p><span class="writing-continuation-writable-area" data-canonical-continuation-writing-rhythm-role="writable_after_starter_${index + 1}"></span></div>`
      }).join('')
  return `<div class="${familyClass} canonical-legacy-opaque-writing" data-canonical-writing-mode="legacy_opaque" data-canonical-writing-semantic-signature="${escapeHtml(canonicalGroup.semanticSignature)}" data-canonical-writing-occurrence-signature="${escapeHtml(canonicalGroup.occurrenceSignature)}" data-canonical-word-count-target="${canonicalGroup.wordCountTarget}" data-canonical-word-count-certainty="${escapeHtml(canonicalGroup.wordCountTargetCertainty)}" data-canonical-word-count-scope="${escapeHtml(canonicalGroup.wordCountScope)}">${application ? chrome : `<div class="canonical-continuation-chrome">${chrome}</div>`}<div class="passage canonical-legacy-opaque-source">${source}</div><div class="writing-answer-box ${responseClass} canonical-legacy-opaque-response" data-canonical-legacy-opaque-response="" data-canonical-response-ownership="${escapeHtml(response.ownership)}" data-canonical-answer-region-ref="${escapeHtml(response.answerRegionRef)}" data-canonical-response-slot-id="${escapeHtml(response.responseSlotId)}" style="width:${geometry.widthMm}mm;height:${geometry.heightMm}mm;">${starters}</div></div>`
}

// Both writing families keep source blocks/inline identities while presenting
// a split or combined notice as the same visual group used by Screen.
function renderCanonicalWritingBlocks(blocks, family, multipleApplicationNotices = false) {
  // A source figure contributes no text, so it ends any notice run while
  // paragraphs keep their source block indices.
  const texts = blocks.map(block => block.kind === 'figure' ? '' : block.inlines.map(inline => inline.text || '').join(''))
  const notices = family === 'application' && multipleApplicationNotices
    ? writingNoticeGroups(texts) : [writingNoticeGroup(texts)].filter(Boolean)
  const starts = new Map(notices.map(notice => [notice.startIndex, notice]))
  const covered = new Set(notices.flatMap(notice => Array.from({ length: notice.blockCount - 1 }, (_, index) => notice.startIndex + index + 1)))
  return blocks.map((block, index) => {
    if (block.kind === 'figure') {
      if (family !== 'application') rejectCanonicalPrint('Only Application Writing prompts own source figures')
      return renderCanonicalSourceFigure(block)
    }
    if (covered.has(index)) return ''
    const notice = starts.get(index)
    const isNotice = notice?.startIndex === index
    const role = isNotice ? 'notice_line' : family === 'application' ? 'prompt_line' : 'material_paragraph'
    const content = isNotice ? notice.lines.map(line => {
      const sourceBlock = blocks[index + line.blockOffset]
      const marked = sourceBlock.inlines.some(inline => inline.marks?.length)
      const blockAttr = line.blockOffset > 0
        ? ` data-canonical-block-id="${escapeHtml(sourceBlock.nodeId)}"` : ''
      const inlineAttr = !marked && (line.blockOffset > 0 || line.lineIndex === 0)
        ? ` data-canonical-content-node-id="${escapeHtml(sourceBlock.inlines[0].nodeId)}"` : ''
      const lineContent = marked
        ? renderCanonicalInlineNodes(writingNoticeDisplayInlines(sourceBlock.inlines, line.lineIndex, line.preserveSourceNumbering))
        : escapeHtml(line.text)
      return `<span class="canonical-application-notice-line canonical-application-notice-line--${line.kind}"${blockAttr}${inlineAttr} data-canonical-${family}-notice-line="${line.kind}">${lineContent}</span>`
    }).join('') : renderCanonicalInlineNodes(block.inlines)
    return `<p data-canonical-block-id="${escapeHtml(block.nodeId)}" data-canonical-${family}-writing-rhythm-role="${role}"${isNotice ? ` data-canonical-${family}-notice=""` : ''}>${content}</p>`
  }).join('')
}

function renderCanonicalApplicationWriting(
  canonicalGroup,
  writingChrome,
  previousFamilyBoundary,
) {
  if (canonicalGroup.writingMode === 'legacy_opaque') {
    return renderCanonicalOpaqueWriting(
      canonicalGroup,
      writingChrome,
      'application',
      previousFamilyBoundary,
    )
  }
  const renderGivenParts = (parts, position) => parts.map((part) =>
    `<p class="canonical-application-given canonical-application-given--${position}" data-canonical-given-part-id="${escapeHtml(part.givenPartId)}" data-canonical-given-role="${escapeHtml(part.role)}" data-canonical-given-placement="${escapeHtml(part.placement)}" data-canonical-application-writing-rhythm-role="${part.role === 'title' ? 'given_title' : position === 'bottom' ? 'given_closing' : 'given_addressee'}">${renderCanonicalInlineNodes(part.inlines)}</p>`).join('')
  const prompt = renderCanonicalWritingBlocks(writingPromptBlocksForDisplay(canonicalGroup.promptBlocks), 'application', canonicalGroup.multipleApplicationNotices)
  const response = canonicalGroup.answerRegion
  const css = style => Object.entries(style).map(([key, value]) =>
    `${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}:${value}`).join(';')
  const drawing = response.drawingArea
  const top = drawing
    ? `<div class="canonical-application-given-top" style="${css(applicationDrawingAreaStyles.top)}"><div style="${css(applicationDrawingAreaStyles.given)}">${renderGivenParts(response.givenTop, 'top')}</div><div class="canonical-application-drawing-area" data-canonical-drawing-area-id="${escapeHtml(drawing.drawingAreaId)}" data-canonical-drawing-label-block-ref="${escapeHtml(drawing.labelBlockRef)}" style="${css(applicationDrawingAreaStyles.area)};--drawing-area-border:var(--writing-box-rule)">${renderCanonicalInlineNodes(drawing.inlines)}</div></div>`
    : `<div class="canonical-application-given-top">${renderGivenParts(response.givenTop, 'top')}</div>`
  const chrome = renderCanonicalWritingChrome(
    writingChrome,
    'canonical-application-instruction',
    'application',
    previousFamilyBoundary,
  )
  return `<div class="canonical-application-writing" data-canonical-application-semantic-signature="${escapeHtml(canonicalGroup.semanticSignature)}" data-canonical-application-occurrence-signature="${escapeHtml(canonicalGroup.occurrenceSignature)}">${chrome}<div class="passage canonical-application-prompt">${prompt}</div><div class="writing-answer-box canonical-application-response" data-canonical-application-writing-rhythm-role="response_box" data-canonical-answer-region-ref="${escapeHtml(response.answerRegionRef)}" data-canonical-response-slot-id="${escapeHtml(response.responseSlotId)}" style="width:${applicationWritingRhythm.responseGeometry.widthMm}mm;height:${applicationWritingRhythm.responseGeometry.heightMm}mm;">${top}<div class="canonical-application-given-bottom"${applicationClosingAlign(response.givenBottom) === 'left' ? ' data-given-align="left"' : ''}${drawing ? ' style="flex-shrink:0"' : ''}>${renderGivenParts(response.givenBottom, 'bottom')}</div></div></div>`
}

function renderCanonicalContinuationWriting(canonicalGroup, writingChrome, consumerContractRef) {
  if (canonicalGroup.writingMode === 'legacy_opaque') {
    return renderCanonicalOpaqueWriting(canonicalGroup, writingChrome, 'continuation', null, consumerContractRef)
  }
  const chrome = renderCanonicalWritingChrome(
    writingChrome,
    'canonical-continuation-instruction',
    'continuation',
  )
  const material = renderCanonicalWritingBlocks(canonicalGroup.materialBlocks, 'continuation')
  const justifyMaterial = resolveConsumerPresentation(consumerContractRef)?.policy.continuationMaterialAlignment === 'justify_except_last_line'
  const response = canonicalGroup.answerRegion
  const starters = response.starterLines.map((starter, index) =>
    `<div class="writing-continuation-row"><p class="writing-starter-line" data-canonical-starter-id="${escapeHtml(starter.starterId)}" data-canonical-block-id="${escapeHtml(starter.contentRef)}" data-canonical-continuation-writing-rhythm-role="starter_${index + 1}">${renderContinuationStarterInlineNodes(starter.inlines, index)}</p><span class="writing-continuation-writable-area" data-canonical-continuation-writing-rhythm-role="writable_after_starter_${index + 1}"></span></div>`).join('')
  return `<div class="canonical-continuation-writing" data-canonical-writing-semantic-signature="${escapeHtml(canonicalGroup.semanticSignature)}" data-canonical-writing-occurrence-signature="${escapeHtml(canonicalGroup.occurrenceSignature)}" data-canonical-word-count-scope="${escapeHtml(canonicalGroup.wordCountRuling.countScope)}" data-canonical-word-count-target="${canonicalGroup.wordCountRuling.target}"><div class="canonical-continuation-chrome">${chrome}</div><div class="passage canonical-continuation-material"${justifyMaterial ? ' data-canonical-continuation-material-alignment="justify"' : ''}>${material}</div><div class="writing-answer-box canonical-continuation-response" data-canonical-continuation-writing-rhythm-role="response_box" data-canonical-answer-region-ref="${escapeHtml(response.answerRegionRef)}" data-canonical-response-slot-id="${escapeHtml(response.responseSlotId)}" style="width:${continuationWritingRhythm.responseGeometry.widthMm}mm;height:${continuationWritingRhythm.responseGeometry.heightMm}mm;">${starters}</div></div>`
}

function renderCanonicalQuestionOptions(
  question,
  preserveInlineIdentity = false,
  readingTail = null,
) {
  if (question.options.some((option) => option.figure)) {
    if (question.options.length !== 4 || !question.options.every((option) => option.figure)) {
      throw new Error('Reading figure options must be a complete A-D set')
    }
    const css = (style) => Object.entries(style).map(([key, value]) =>
      `${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:${value}`).join(';')
    const measured = question.figureLayout && measuredReadingFigureStyles(question.figureLayout)
    return `<div style="overflow-x:auto;max-width:100%"><div data-canonical-figure-options="" style="${css(measured?.bank || readingFigureOptionStyles.bank)}">${question.options.map((option, index) => {
      const { mediaId, mediaArtifact } = option.figure
      const shown = mediaArtifact.displayVariant ?? mediaArtifact
      return `<div data-canonical-option-id="${escapeHtml(option.optionId)}" style="${css(measured ? { display: 'contents' } : readingFigureOptionStyles.option)}"><span style="${css(measured?.options[index].label || {})}">${escapeHtml(option.label)}.</span><img src="data:${escapeHtml(shown.mimeType)};base64,${escapeHtml(shown.encodedBytes)}" alt="Option ${escapeHtml(option.label)}" data-canonical-media-id="${escapeHtml(mediaId)}" data-canonical-media-sha256="${escapeHtml(shown.sha256)}" style="${css(measured?.options[index].image || readingFigureOptionStyles.image)}"></div>`
    }).join('')}</div></div>`
  }
  const placement = translateAbcdPlanToPointPlacement(question.layoutPlan)
  const attrs = ` data-canonical-placement-signature="${escapeHtml(placement.placementSignature)}" data-canonical-placement-mode="${placement.mode}" data-canonical-column-starts-pt="${placement.columnStartsPt.join(',')}" data-canonical-question-stem-start-pt="${placement.questionStemStartPt}" style="width:${placement.rowWidthPt}pt;margin-left:${placement.questionStemStartPt}pt;grid-template-columns:${placement.columnWidthsPt.map((width) => `${width}pt`).join(' ')}"`
  return `<div class="canonical-options canonical-options--${placement.mode}"${attrs}>${question.options.map((option, index) => {
    const physical = placement.placements[index]
    const continuation = physical.continuationStartPt
    const style = continuation === null
      ? ''
      : ` style="padding-left:${continuation}pt;text-indent:-${continuation}pt"`
    const content = preserveInlineIdentity && Array.isArray(option.content)
      ? renderCanonicalInlineNodes(option.content)
      : escapeHtml(option.text)
    const isTailOption =
      readingTail
      && readingTail.isLastQuestion
      && index === question.options.length - 1
    const rhythmAttrs = preserveInlineIdentity
      ? ' data-canonical-reading-rhythm-role="option_line"'
      : ''
    const tailAttrs = isTailOption
      ? ` data-canonical-reading-anchor-for="${escapeHtml(readingTail.targetId)}" data-canonical-reading-predecessor-question-id="${escapeHtml(question.questionId)}" data-canonical-reading-predecessor-option-id="${escapeHtml(option.optionId)}"${readingTail.successorGroupId ? ` data-canonical-reading-preceding-kind="prior_question_tail"${readingTail.visiblePredecessorOnOption ? ` data-canonical-reading-preceding-for="${escapeHtml(readingTail.successorGroupId)}"` : ''}` : readingTail.visiblePredecessorOnOption ? ` data-canonical-reading-before-section="${escapeHtml(readingTail.followingSectionId)}"` : ''}`
      : ''
    return `<span data-canonical-option-id="${escapeHtml(option.optionId)}"${rhythmAttrs}${tailAttrs} data-canonical-start-pt="${physical.startPt}"${continuation === null ? '' : ` data-canonical-continuation-start-pt="${continuation}"`}${style}><span>${escapeHtml(option.label)}.</span> ${content}</span>`
  }).join('')}</div>`
}

function cssBackgroundForBlankRuling(ruling) {
  if (
    ruling.lineStyle !== 'single-thin'
    || ruling.ruleVerticalAlignment !== 'blank-bottom'
  ) {
    throw new Error(`Unsupported paper blank line style ${ruling.lineStyle}`)
  }
  return `linear-gradient(#000, #000) bottom / 100% ${ruling.printLineWidthPt}pt no-repeat`
}

/** standard §8: 写作题组 (应用文 / 读后续写) get a bordered blank answer box. */
function isWritingGroupType(groupType) {
  return groupType === 'writing' || groupType === 'continuation'
}

// figure-render cut — exam-paper-format-standards §1: 版心宽 = A4(210mm) -
// 24mm*2 页边距 = 162mm. Figures never exceed the passage's own content
// width, so a plain `max-width: 100%` on `.print-figure img` (§ below in
// the <style> block) already caps at 162mm — this constant exists only so
// the number is named once, matching PaperSurface.css's identical citation.
const PRINT_FIGURE_PLACEHOLDER_TEXT = '〔表格：见原卷〕'

/**
 * Resolves a figure's `<img>` src for the print/PDF/A4-preview HTML.
 *
 * TWO consumers share `buildPrintHtml`'s output and need DIFFERENT
 * strategies for the SAME figure file:
 *   - 'web' (default): the browser-rendered surfaces (print-preview page,
 *     工作台 A4 预览, 草稿卷预览 — all served through the app's own origin,
 *     which already exposes `/paper-assets/**` as a static route). A
 *     root-relative path resolves correctly regardless of whether the HTML
 *     is injected via `srcDoc` (which inherits the parent document's
 *     origin) or fetched directly.
 *   - 'file': the Vivliostyle-CLI PDF path (`exportPrintPdf` /
 *     `exportDraftPaperPdf`) writes this HTML to a scratch tempdir and
 *     converts it OFFLINE with headless Chromium. An absolute
 *     `file://<real path>` URL does NOT work here — Chromium's default
 *     file:// security policy blocks a file:// page from loading a
 *     resource OUTSIDE its own directory (browser-QA finding: the PDF
 *     rendered a broken-image icon, not the table). The fix is the
 *     standard workaround: emit a bare RELATIVE filename as `src`, and
 *     have the caller physically copy the real PNG into the SAME tempdir
 *     as the HTML before invoking Vivliostyle (same-directory file://
 *     resource loading is unrestricted) — see `images`, the out-parameter
 *     this function populates with `{ relativeName, absoluteSourcePath }`
 *     so the caller knows what to copy where.
 */
function figureImageSrc({ paperAssetsDir, baseDir, file }, imageMode, images) {
  const absolutePath = path.join(baseDir, 'figures', file)
  if (imageMode === 'file') {
    const relativeName = `fig-${images.length + 1}${path.extname(file) || '.png'}`
    images.push({ relativeName, absoluteSourcePath: absolutePath })
    return relativeName
  }
  const relativeFromRoot = path.relative(paperAssetsDir, absolutePath).split(path.sep).join('/')
  return `/paper-assets/${relativeFromRoot}`
}

/**
 * Renders ONE Print/PDF passage line (`\n`-split — plan.md
 * 行为规则 1). `figuresInfo` is null when the caller omitted
 * `paperAssetsDir` (default, byte-identical to pre-cut output) or when this
 * group isn't paper-asset sourced / its paper has no manifest — in every
 * one of those cases `resolveFigureMarker` is never even called, so a
 * non-figure line renders through the EXACT unchanged `<p>` + blanks path.
 *
 * caption is operational metadata (manifest note: "source paper.pdf p.4")
 * — never rendered on this or any student/试卷 surface (plan.md rule 2 /
 * PA SW-4).
 */
function renderPassageLine(line, groupType, figuresInfo, imageMode, images, blankCounter) {
  const resolved = figuresInfo ? resolveFigureMarker(line, figuresInfo.figures) : null
  if (resolved?.kind === 'figure') {
    const src = figureImageSrc(
      { paperAssetsDir: figuresInfo.paperAssetsDir, baseDir: figuresInfo.baseDir, file: resolved.figure.file },
      imageMode,
      images,
    )
    return `<figure class="print-figure"><img src="${escapeHtml(src)}" alt="${escapeHtml(resolved.figure.figureId)}"></figure>`
  }
  if (resolved?.kind === 'placeholder') {
    return `<p class="print-figure-placeholder">${escapeHtml(PRINT_FIGURE_PLACEHOLDER_TEXT)}</p>`
  }
  return `<p>${renderPassageLineWithBlanks(line, groupType, blankCounter)}</p>`
}

/**
 * 应用文 vs 读后续写 sizing (standard §8: 144×65mm vs 145×57mm). The
 * paper-asset schema stores both task types under the single `writing`
 * groupType (only the legacy DB-only `continuation` groupType is already
 * distinct) — distinguish by title text, which import publishes verbatim
 * from the writing task title ("应用文写作" / "读后续写").
 */
function isContinuationWriting(detail) {
  if (detail.groupType === 'continuation') return true
  return /续写/.test(String(detail.title || detail.passage?.title || ''))
}

// writing-box-starters (owner 拍板 2026-07-16, Locked Decision 2): a
// continuation box with a valid `detail.writingTask.continuationStarters`
// (>=2 entries) prints each of the first two starter sentences at its
// paragraph's own starting position — first hugging the box's top inner
// lining, second at the box's 50% height mark — verbatim, no "Paragraph N:"
// prefix (real-paper form; stored data for known assets carries none, but
// this never adds one regardless). Missing/short starters (or an
// application box, which never carries starters) fall through to the
// pre-cut empty box unchanged.
function renderWritingAnswerBox(detail) {
  const continuation = isContinuationWriting(detail)
  const widthMm = continuation ? 145 : 144
  const heightMm = continuation ? 57 : 65
  const starters = continuation ? detail.writingTask?.continuationStarters : null
  const starterLines =
    Array.isArray(starters) && starters.length >= 2
      ? [starters[0], starters[1]]
          .map((text, i) => `<p class="writing-starter-line writing-starter-line--${i + 1}">${escapeHtml(text)}</p>`)
          .join('')
      : ''
  return `<div class="writing-answer-box" style="width:${widthMm}mm;height:${heightMm}mm;">${starterLines}</div>`
}

function renderTeacherOfficialModelAnswer(detail) {
  const answer = detail.officialModelAnswer
  if (typeof answer !== 'string' || !answer.trim()) return ''
  const paragraphs = answer
    .split('\n')
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('')
  return `<aside class="teacher-official-model-answer" data-model-answer-source="official"><h4>【参考范文】</h4>${paragraphs}</aside>`
}

function assertPrintVisibleStructure(canonicalConsumption) {
  if (
    Array.isArray(canonicalConsumption?.visibleStructure)
    || (
      canonicalConsumption?.composition?.kind !== 'draft-paper'
      && Number(canonicalConsumption?.authorityRef?.manifestVersion) >= 30
    )
  ) {
    assertCanonicalConsumptionVisibleStructure(canonicalConsumption)
  }
}

function canonicalPrintBlankNumber(node, displayNumberByQuestionId) {
  const displayNumber = displayNumberByQuestionId.get(node.questionId)
  if (displayNumber === undefined) {
    throw new Error(
      `Canonical Print HTML blank references missing question ${node.questionId}`,
    )
  }
  return displayNumber
}

function assertLegacyPrintBlankCount(detail, blanksFound) {
  // The passage and the question list must assign the same numbers.
  if (blanksFound !== detail.questions.length) {
    throw new Error(
      `draft-numbering-style: in-text blank count (${blanksFound}) does not match question count `
      + `(${detail.questions.length}) for question_group "${detail.id}" (${detail.groupType}) `
      + `— refusing to render a paper where the passage blanks and the question list would not line up. `
      + `Likely cause: source materialText has extra/missing paperBlankPattern-shaped markers (stray `
      + `numbers, OCR noise, or an unsupported blank format like "NN._____") — check the source text for `
      + `this group.`,
    )
  }
}

function printPassageText(detail) {
  return (detail.passage.materialText || detail.passage.summary || '').trim()
}

function resolveCanonicalPrintGroup(canonicalConsumption, groupId, detail) {
  if (canonicalConsumption) {
    const sourceConsumption = canonicalSourceConsumptionForGroup(
      canonicalConsumption,
      groupId,
    )
    const selectedFamilyContractId =
      selectedFamilyContractIdForGroup({
        consumption: sourceConsumption,
        groupId,
      })
    const familyContractId = canonicalFamilyForPrintDetail(
      detail,
      selectedFamilyContractId,
    )
    if (!familyContractId) {
      if (requiresCanonicalPrintConsumption(detail)) {
        rejectCanonicalPrint(
          `Canonical Print consumption does not select ${groupId}`,
        )
      }
      return null
    }
    const canonicalGroup = projectCanonicalConsumerGroup({
      consumption: sourceConsumption,
      familyContractId,
      groupId,
    })
    if (!canonicalGroupMatchesPrintDetail(canonicalGroup, detail)) {
      const error = new Error(`Canonical Print input does not match ${groupId}`)
      error.code = 'CANONICAL_CONSUMPTION_REJECTED'
      throw error
    }
    return {
      status: 'ready',
      group: canonicalGroup,
      diagnostic: {
        status: 'ready',
        source: 'whole-paper-consumption',
        paperId: sourceConsumption.paperId,
        groupId,
      },
    }
  }
  return null
}

function resolveCanonicalPrintWritingChrome(canonicalConsumption, canonicalGroup, renderedGroupIds) {
  if (!['writing', 'continuation'].includes(canonicalGroup?.groupType)) return null
  return projectCanonicalWritingChrome({
    consumption: canonicalSourceConsumptionForGroup(canonicalConsumption, canonicalGroup.groupId),
    groupId: canonicalGroup.groupId,
    renderedGroupIds,
  })
}

// Draft mutations use the same data gates as the Print blocks path. Layout
// checks, font loading and HTML serialization belong to the print entry points.
export function assertDraftPrintData({ items, blocks, canonicalConsumption, grammarFillChrome, paperAssetsDir }) {
  assertPrintVisibleStructure(canonicalConsumption)
  grammarFillRenderMappingForConsumption({ consumption: canonicalConsumption, items })
  assertCanonicalGrammarFillSourceBinding({ canonicalConsumption, grammarFillChrome, items, teacher: false })

  const groupIds = blocks.filter(block => block.type === 'question_group').map(block => block.questionGroupId)
  if (groupIds.length !== items.length || new Set(groupIds).size !== groupIds.length
    || items.some(({ detail }, index) => detail.id !== groupIds[index])) {
    rejectCanonicalPrint('Draft Print groups do not match the selected Group order')
  }
  for (const { detail } of items) {
    const canonicalGroup = resolveCanonicalPrintGroup(canonicalConsumption, detail.id, detail)?.group
    if (canonicalGroup) {
      resolveCanonicalPrintWritingChrome(canonicalConsumption, canonicalGroup, groupIds)
      // Only the canonical passage branch renders these numbered blank nodes.
      if (['cloze', 'sevenChoices', 'grammarFill'].includes(canonicalGroup.groupType)) {
        const source = canonicalSourceConsumptionForGroup(canonicalConsumption, detail.id)
        const numbers = new Map(canonicalGroup.questions.map(question => [question.questionId, question.questionNo]))
        for (const paragraph of blankPresentationParagraphs(canonicalGroup, source.consumerContractRef)) {
          for (const node of paragraph.nodes) {
            if (node.type !== 'text') canonicalPrintBlankNumber(node, numbers)
          }
        }
      }
    } else if (BLANK_BEARING_GROUP_TYPES.has(detail.groupType)) {
      const figures = paperAssetsDir && resolveGroupFigures(paperAssetsDir, detail.id)
      const count = printPassageText(detail).split(/\n/).reduce((total, line) => {
        // The Print branch replaces the entire figure or placeholder line.
        if (figures && resolveFigureMarker(line, figures.figures)) return total
        return total + (line.match(paperBlankPattern)?.length ?? 0)
      }, 0)
      assertLegacyPrintBlankCount(detail, count)
    }
  }
}

/**
 * 共享打印抬头：标题下一行「班级 ____ 姓名 ____」（Owner 2026-12-11 定，记在 DESIGN.md「打印抬头」）。
 * 服务端打印只在这里定义一次：buildPrintHtml({ nameLine: true }) 印在卷名下面，学生卷才印。
 * 字帖等其他打印以后要「姓名」行也改用它（fields 换成只有「姓名」）。
 */
export const PRINT_NAME_LINE_FIELDS = Object.freeze(['班级', '姓名'])

export function printNameLineHtml({ fields = PRINT_NAME_LINE_FIELDS } = {}) {
  const items = fields.map(label => `<span class="print-name-field">${escapeHtml(label)}<span class="print-name-blank"></span></span>`)
  return `<p class="print-name-line" data-print-name-line>${items.join('')}</p>`
}

// 横线用下边框画（和卷面挖空同一种 1px 实线），每格 7em 宽，两格之间空 2em；整行居中在卷名下面。
export const PRINT_NAME_LINE_CSS = `
.print-name-line { margin: 0.2em 0 0; text-align: center; font-size: 1em; line-height: 1.6; break-after: avoid; }
.print-name-field { display: inline-block; white-space: nowrap; }
.print-name-field + .print-name-field { margin-left: 2em; }
.print-name-blank { display: inline-block; width: 7em; margin-left: 0.3em; border-bottom: 1px solid currentColor; vertical-align: baseline; height: 1em; }
`

/**
 * CSS 字符串里的字（页脚 content 用）：先截到 60 个字，再把字母、数字、汉字、空格和常见标点以外的字
 * 一律写成 CSS 转义（\\3C 这种），引号、反斜杠、尖括号都出不了字符串，也关不掉 <style>。
 */
export function cssStringText(value) {
  return Array.from(String(value ?? '').replace(/[\n\r]/g, ' ')).slice(0, 60)
    .map(ch => /[\p{L}\p{N} ·.,:;!?()（）\-—_]/u.test(ch) ? ch : `\\${ch.codePointAt(0).toString(16).toUpperCase()} `)
    .join('')
}

// 卷头（BUB-524）：真题印「英 语」；非真题只印一行卷名（字号由 paperCoverName 按真实字宽算），
// 放不下时用 Owner 过目的对照表，方阵版是「联盟名｜两行小字名单｜年份+卷名」。
// 屏幕整卷页（PaperBrowsePage）用同一个 paperCoverName 和同一套 class。
export function coverTitleHtml(consumption, paperName, subjectTitle) {
  const cover = paperCoverName({ sourceType: consumption?.paperSourceType, paperId: consumption?.paperId, paperName })
  if (!cover) return `<h1 class="canonical-paper-cover-title" data-canonical-cover-title>${escapeHtml(subjectTitle)}</h1>`
  const open = `<h1 class="canonical-paper-cover-title canonical-paper-cover-name" data-canonical-cover-title data-canonical-mock-name data-cover-name-kind="${cover.kind}" style="--canonical-cover-name-size:${cover.fontSizePt}pt">`
  // 每段一个不可拆的行内块，块与块之间才能折行；段尾空格放到块外，打印一行时照常留空。
  const wrappable = text => coverNameChunks(text)
    .map(chunk => `<span class="canonical-cover-name-chunk">${escapeHtml(chunk.trimEnd())}</span>${chunk.endsWith(' ') ? ' ' : ''}`).join('')
  if (cover.kind === 'line') return `${open}${wrappable(cover.text)}</h1>`
  const rows = cover.matrix.map(row => `<span class="canonical-cover-name-matrix-row">${row.map(item => `<span>${escapeHtml(item)}</span>`).join('')}</span>`).join('')
  return `${open}<span class="canonical-cover-name-lead">${wrappable(cover.lead)}</span><span class="canonical-cover-name-matrix">${rows}</span><span class="canonical-cover-name-rest">${wrappable(cover.rest)}</span></h1>`
}

export function buildPrintHtml({
  title,
  versionType,
  printStyle,
  items,
  blocks,
  questionNumberStart,
  // figure-render cut — all optional, all default to pre-cut behavior
  // (see the module header comment + renderPassageLine's doc comment).
  // `images` is an OUT-PARAMETER populated ONLY in imageMode:'file' — the
  // caller must
  // copy each entry's file into the SAME directory as the written HTML
  // before invoking Vivliostyle (same-directory file:// resource loading
  // is unrestricted; cross-directory is not — see figureImageSrc's doc
  // comment for the browser-QA finding that drove this design).
  paperAssetsDir = null,
  imageMode = 'web',
  images = [],
  normalizationDiagnostics = [],
  canonicalConsumption = null,
  sevenChoicesBankHeading = null,
  grammarFillChrome = null,
  grammarFillGeometryVariantId = null,
  grammarFillGeometrySurface = null,
  // Owner 2026-11-14（走查 find-compose-export 第四节第 1 条）：草稿卷按老师
  // 排的顺序重排篇目字母。groupId → 卷面字母，由 draftPaperStore 传入；不传
  // 时仍印 Canonical 投影自带的源卷字母。
  readingPassageLetterByGroupId = null,
  // DP2-SPEC-3 (docs/cuts/draft-paper-v2/spec.md section 1): a teacher
  // draft's 学生卷 numbers every Canonical Question by the continuous counter
  // below (draft order, from `questionNumberStart`) instead of its source
  // number, so it matches the 答案. In-passage blank numbers and the listening
  // 「回答第 X 至 Y 题」 range follow; the segment ordinal and the short/long
  // listening chrome stay source-keyed. Only renderDraftProduct's student
  // render passes true; every other caller keeps source numbers.
  sequentialQuestionNumbers = false,
  // 单元包一键出纸（BUB-386，Fable 12-10）：整份只有单元练习时不是「英语试题」，页脚印「必修第一册 Unit 1 · 第 N 页」。
  // 不传时照旧印共享页脚。
  footerLabel = null,
  // 共享打印抬头「班级 ____ 姓名 ____」（Owner 2026-12-11）：标题下一行，学生卷才印。
  nameLine = false,
  // BUB-554: font CSS for the document. Default: the fonts embedded as base64
  // (~32 MB; standalone HTML). A caller that only hands the HTML to the
  // renderer passes rendererPaperFontCss(), sparing the main thread building,
  // hashing and swapping that string on every render.
  paperFontCss = null,
}) {
  assertPrintVisibleStructure(canonicalConsumption)
  const renumberCanonical = sequentialQuestionNumbers === true
  // draft-numbering-style v2 (owner 拍板 2026-07-10 二轮改判): small-question
  // numbering in the `blocks`-array path is WHOLE-PAPER continuous again
  // (round-1's per-group reset to `(1)` is retired — owner QA verdict B).
  // `startNum` seeds it, same as pre-round1 draft-depassage-letter form.
  const startNum = Number.isInteger(questionNumberStart) && questionNumberStart >= 1 ? questionNumberStart : 1
  const isExam = printStyle === 'exam'
  const isTeacher = versionType === 'teacher'
  const grammarFillRenderMapping = grammarFillRenderMappingForConsumption({
    consumption: canonicalConsumption,
    items,
  })
  const activeGrammarFillRhythm = grammarFillRenderMapping.rhythm
  const sharedInlineBlankRuling = grammarFillRenderMapping.ruling
  if (
    (grammarFillGeometryVariantId == null)
      !== (grammarFillGeometrySurface == null)
  ) {
    const error = new Error(
      'Canonical Grammar Fill geometry fixture requires variant and surface',
    )
    error.code = 'CANONICAL_GRAMMAR_FILL_GEOMETRY_FIXTURE_REJECTED'
    throw error
  }
  const hasBoundGrammarFillFixtureAuthority =
    hasGrammarFillPublicGeometryFixtureAuthority(
      canonicalConsumption,
      grammarFillGeometrySurface,
    )
  if (
    grammarFillGeometryVariantId == null
    || hasBoundGrammarFillFixtureAuthority
  ) {
    assertCanonicalGrammarFillSourceBinding({
      canonicalConsumption,
      grammarFillChrome,
      items,
      teacher: isTeacher,
    })
  }
  const grammarFillGeometryFixture =
    resolveGrammarFillPublicGeometryFixture(
      grammarFillGeometryVariantId,
      grammarFillGeometrySurface,
      canonicalConsumption,
    )
  const grammarFillGeometryFixtureCss =
    grammarFillGeometryFixture == null
      ? ''
      : [
          ...grammarFillGeometryFixture.paragraphWidths.map(
            ({ paragraphId, usableWidthEm }) =>
              `[data-canonical-group-id="${grammarFillGeometryFixture.groupId}"] `
              + `[data-canonical-paragraph-id="${paragraphId}"] {`
              + `width:${usableWidthEm}em!important;`
              + `max-width:${usableWidthEm}em!important;}`,
          ),
          ...(grammarFillGeometryFixture.pageBreakBeforeQuestionId
            ? [
                `[data-canonical-question-id="${grammarFillGeometryFixture.pageBreakBeforeQuestionId}"] {`
                + 'break-before:page!important;'
                + 'page-break-before:always!important;}',
              ]
            : []),
        ].join('\n')
  const itemByGroupId = new Map(items.map((item) => [item.detail.id, item]))
  const renderedGroupIds = Array.isArray(blocks) && blocks.length > 0
    ? blocks
      .filter((block) => block.type === 'question_group')
      .map((block) => block.questionGroupId)
    : items.map((item) => item.detail.id)
  const listeningOpening = paperOpeningForConsumption(canonicalConsumption)
  const coverNoticesHtml = `<ol>${listeningOpening.notices.map(notice => `<li>${escapeHtml(notice)}</li>`).join('')}</ol>`
  const canonicalListeningOwnsOpening = ownsCompletePaperOpening(
    canonicalConsumption,
    renderedGroupIds,
  )
  const listeningChromeEndBlockIndex = Array.isArray(blocks)
    ? blocks.findLastIndex((block) => block.type === 'question_group'
      && itemByGroupId.get(block.questionGroupId)?.detail.groupType === 'listening')
    : -1
  const canonicalReadingSelection = canonicalConsumption?.selections?.find(
    (selection) =>
      selection.familyContractId === 'reading'
      && selection.mode === 'canonical',
  )
  // Reading rhythm (first/last passage, successor anchors) follows the order
  // the blocks actually render in. For a source-ordered paper this equals the
  // selection order; a teacher-reordered draft (Owner 2026-11-14) renders its
  // own order.
  const canonicalReadingGroupIds = canonicalReadingSelection
    ? renderedGroupIds.filter((groupId) =>
        canonicalReadingSelection.groupIds.includes(groupId))
    : []
  const nextReadingGroupIdByPredecessorGroupId = new Map(
    canonicalReadingGroupIds.slice(0, -1).map((groupId, index) => [
      groupId,
      canonicalReadingGroupIds[index + 1],
    ]),
  )
  const firstReadingGroupBlockIndex = Array.isArray(blocks)
    ? blocks.findIndex(
        (block) =>
          block.type === 'question_group'
          && block.questionGroupId === canonicalReadingGroupIds[0],
      )
    : -1
  const lastReadingGroupBlockIndex = Array.isArray(blocks)
    ? blocks.findLastIndex(
        (block) =>
          block.type === 'question_group'
          && block.questionGroupId
            === canonicalReadingGroupIds[canonicalReadingGroupIds.length - 1],
      )
    : -1
  const followingReadingSectionBlockIndex =
    Array.isArray(blocks) && lastReadingGroupBlockIndex >= 0
      ? blocks.findIndex(
          (block, index) =>
            index > lastReadingGroupBlockIndex
            && block.type === 'section_header'
            && block.title,
        )
      : -1
  const followingReadingSectionId =
    followingReadingSectionBlockIndex >= 0
      ? `print-section-${followingReadingSectionBlockIndex}`
      : undefined
  const canonicalSevenChoicesSelection = canonicalConsumption?.selections?.find(
    (selection) =>
      selection.familyContractId === 'seven-choices'
      && selection.mode === 'canonical',
  )
  if (canonicalSevenChoicesSelection) {
    for (const groupId of canonicalSevenChoicesSelection.groupIds) {
      const renderedCount = renderedGroupIds.filter(
        (renderedGroupId) => renderedGroupId === groupId,
      ).length
      const suppliedByItems = items.some(
        (item) => item.detail.id === groupId,
      )
      if (renderedCount > 1 || (suppliedByItems && renderedCount !== 1)) {
        const error = new Error(
          `Canonical Seven Choices Group must occur exactly once when supplied: ${groupId}`,
        )
        error.code = 'CANONICAL_CONSUMPTION_REJECTED'
        throw error
      }
    }
  }
  const canonicalSevenChoicesGroupIds = canonicalSevenChoicesSelection
    ? canonicalSevenChoicesSelection.groupIds.filter((groupId) =>
        renderedGroupIds.includes(groupId))
    : []
  const firstSevenChoicesGroupBlockIndex = Array.isArray(blocks)
    ? blocks.findIndex(
        (block) =>
          block.type === 'question_group'
          && block.questionGroupId === canonicalSevenChoicesGroupIds[0],
      )
    : -1
  const lastSevenChoicesGroupBlockIndex = Array.isArray(blocks)
    ? blocks.findLastIndex(
        (block) =>
          block.type === 'question_group'
          && block.questionGroupId
            === canonicalSevenChoicesGroupIds[
              canonicalSevenChoicesGroupIds.length - 1
            ],
      )
    : -1
  const followingSevenChoicesSectionBlockIndex =
    Array.isArray(blocks) && lastSevenChoicesGroupBlockIndex >= 0
      ? blocks.findIndex(
          (block, index) =>
            index > lastSevenChoicesGroupBlockIndex
            && block.type === 'section_header'
            && block.title,
        )
      : -1
  const followingSevenChoicesSectionId =
    followingSevenChoicesSectionBlockIndex >= 0
      ? `print-section-${followingSevenChoicesSectionBlockIndex}`
      : undefined
  let firstSevenChoicesPredecessorBlockIndex = -1
  let sevenChoicesChromeStartBlockIndex = firstSevenChoicesGroupBlockIndex
  if (firstSevenChoicesGroupBlockIndex >= 0) {
    for (
      let index = firstSevenChoicesGroupBlockIndex - 1;
      index >= 0;
      index -= 1
    ) {
      const block = blocks[index]
      if (block.type === 'section_header' || block.type === 'instruction') {
        if (firstSevenChoicesPredecessorBlockIndex < 0) {
          firstSevenChoicesPredecessorBlockIndex = index
        }
        sevenChoicesChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'page_break') continue
      break
    }
  }
  const isSevenChoicesChromeBlock = (blockIndex) =>
    blockIndex >= sevenChoicesChromeStartBlockIndex
    && blockIndex < firstSevenChoicesGroupBlockIndex
  const canonicalClozeSelection = canonicalConsumption?.selections?.find(
    (selection) =>
      selection.familyContractId === 'cloze'
      && selection.mode === 'canonical',
  )
  if (canonicalClozeSelection) {
    for (const groupId of canonicalClozeSelection.groupIds) {
      const renderedCount = renderedGroupIds.filter(
        (renderedGroupId) => renderedGroupId === groupId,
      ).length
      const suppliedByItems = items.some(
        (item) => item.detail.id === groupId,
      )
      if (renderedCount > 1 || (suppliedByItems && renderedCount !== 1)) {
        const error = new Error(
          `Canonical Cloze Group must occur exactly once when supplied: ${groupId}`,
        )
        error.code = 'CANONICAL_CONSUMPTION_REJECTED'
        throw error
      }
    }
  }
  const canonicalClozeGroupIds = canonicalClozeSelection
    ? canonicalClozeSelection.groupIds.filter((groupId) =>
        renderedGroupIds.includes(groupId))
    : []
  const firstClozeGroupBlockIndex = Array.isArray(blocks)
    ? blocks.findIndex(
        (block) =>
          block.type === 'question_group'
          && block.questionGroupId === canonicalClozeGroupIds[0],
      )
    : -1
  const lastClozeGroupBlockIndex = Array.isArray(blocks)
    ? blocks.findLastIndex(
        (block) =>
          block.type === 'question_group'
          && block.questionGroupId
            === canonicalClozeGroupIds[canonicalClozeGroupIds.length - 1],
      )
    : -1
  const followingClozeSectionBlockIndex =
    Array.isArray(blocks) && lastClozeGroupBlockIndex >= 0
      ? blocks.findIndex(
          (block, index) =>
            index > lastClozeGroupBlockIndex
            && block.type === 'section_header'
            && block.title,
        )
      : -1
  const followingClozeSectionId =
    followingClozeSectionBlockIndex >= 0
      ? blocks[followingClozeSectionBlockIndex]?.sectionId
        || blocks[followingClozeSectionBlockIndex]?.partId
        || `print-section-${followingClozeSectionBlockIndex}`
      : undefined
  const followingClozeGroupId =
    canonicalConsumption?.selections?.find(
      (selection) =>
        selection.familyContractId === 'grammar-fill'
        && selection.mode === 'canonical',
    )?.groupIds.find((groupId) => renderedGroupIds.includes(groupId))
  let firstClozePredecessorBlockIndex = -1
  let clozeChromeStartBlockIndex = firstClozeGroupBlockIndex
  if (firstClozeGroupBlockIndex >= 0) {
    for (
      let index = firstClozeGroupBlockIndex - 1;
      index >= 0;
      index -= 1
    ) {
      const block = blocks[index]
      if (block.type === 'section_header' || block.type === 'instruction') {
        if (firstClozePredecessorBlockIndex < 0) {
          firstClozePredecessorBlockIndex = index
        }
        clozeChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'page_break') continue
      break
    }
  }
  const isClozeChromeBlock = (blockIndex) =>
    blockIndex >= clozeChromeStartBlockIndex
    && blockIndex < firstClozeGroupBlockIndex
  const canonicalGrammarFillSelection =
    canonicalConsumption?.selections?.find(
      (selection) =>
        selection.familyContractId === 'grammar-fill'
        && selection.mode === 'canonical',
    )
  if (canonicalGrammarFillSelection) {
    for (const groupId of canonicalGrammarFillSelection.groupIds) {
      const renderedCount = renderedGroupIds.filter(
        (renderedGroupId) => renderedGroupId === groupId,
      ).length
      const suppliedByItems = items.some(
        (item) => item.detail.id === groupId,
      )
      if (renderedCount > 1 || (suppliedByItems && renderedCount !== 1)) {
        const error = new Error(
          `Canonical Grammar Fill Group must occur exactly once when supplied: ${groupId}`,
        )
        error.code = 'CANONICAL_CONSUMPTION_REJECTED'
        throw error
      }
    }
  }
  const canonicalGrammarFillGroupIds = canonicalGrammarFillSelection
    ? canonicalGrammarFillSelection.groupIds.filter((groupId) =>
        renderedGroupIds.includes(groupId))
    : []
  const canonicalApplicationGroupIds =
    canonicalConsumption?.selections?.find(
      (selection) =>
        selection.familyContractId === 'application-writing'
        && selection.mode === 'canonical',
    )?.groupIds.filter((groupId) => renderedGroupIds.includes(groupId))
      || []
  const canonicalContinuationGroupIds =
    canonicalConsumption?.selections?.find(
      (selection) =>
        selection.familyContractId === 'continuation-writing'
        && selection.mode === 'canonical',
    )?.groupIds.filter((groupId) => renderedGroupIds.includes(groupId))
      || []
  const canonicalWritingChromeBlockIndexes = new Set()
  if (Array.isArray(blocks)) {
    for (
      const groupId of [
        ...canonicalApplicationGroupIds,
        ...canonicalContinuationGroupIds,
      ]
    ) {
      const groupBlockIndex = blocks.findIndex(
        (block) =>
          block.type === 'question_group'
          && block.questionGroupId === groupId,
      )
      for (let index = groupBlockIndex - 1; index >= 0; index -= 1) {
        const block = blocks[index]
        if (block.type === 'section_header' || block.type === 'instruction') {
          canonicalWritingChromeBlockIndexes.add(index)
          continue
        }
        if (block.type === 'page_break') continue
        break
      }
    }
  }
  const firstGrammarFillGroupBlockIndex = Array.isArray(blocks)
    ? blocks.findIndex(
        (block) =>
          block.type === 'question_group'
          && block.questionGroupId === canonicalGrammarFillGroupIds[0],
      )
    : -1
  const lastGrammarFillGroupBlockIndex = Array.isArray(blocks)
    ? blocks.findLastIndex(
        (block) =>
          block.type === 'question_group'
          && block.questionGroupId
            === canonicalGrammarFillGroupIds[
              canonicalGrammarFillGroupIds.length - 1
            ],
      )
    : -1
  const followingGrammarFillSectionBlockIndex =
    Array.isArray(blocks) && lastGrammarFillGroupBlockIndex >= 0
      ? blocks.findIndex(
          (block, index) =>
            index > lastGrammarFillGroupBlockIndex
            && block.type === 'section_header'
            && block.title,
        )
      : -1
  const followingGrammarFillSectionId =
    followingGrammarFillSectionBlockIndex >= 0
      ? blocks[followingGrammarFillSectionBlockIndex]?.sectionId
        || blocks[followingGrammarFillSectionBlockIndex]?.partId
        || `print-section-${followingGrammarFillSectionBlockIndex}`
      : undefined
  let firstGrammarFillPredecessorBlockIndex = -1
  let grammarFillChromeStartBlockIndex = firstGrammarFillGroupBlockIndex
  if (firstGrammarFillGroupBlockIndex >= 0) {
    for (
      let index = firstGrammarFillGroupBlockIndex - 1;
      index >= 0;
      index -= 1
    ) {
      const block = blocks[index]
      if (block.type === 'section_header' || block.type === 'instruction') {
        if (firstGrammarFillPredecessorBlockIndex < 0) {
          firstGrammarFillPredecessorBlockIndex = index
        }
        grammarFillChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'page_break') continue
      if (block.type === 'question_group') break
      break
    }
  }
  const isGrammarFillChromeBlock = (blockIndex) =>
    blockIndex >= grammarFillChromeStartBlockIndex
    && blockIndex < firstGrammarFillGroupBlockIndex
  let firstReadingPredecessorBlockIndex = -1
  let readingChromeStartBlockIndex = firstReadingGroupBlockIndex
  if (firstReadingGroupBlockIndex >= 0) {
    for (
      let index = firstReadingGroupBlockIndex - 1;
      index >= 0;
      index -= 1
    ) {
      const block = blocks[index]
      if (block.type === 'section_header' || block.type === 'instruction') {
        if (firstReadingPredecessorBlockIndex < 0) {
          firstReadingPredecessorBlockIndex = index
        }
        readingChromeStartBlockIndex = index
        continue
      }
      if (block.type === 'page_break') continue
      if (block.type === 'question_group') break
      break
    }
  }
  const isReadingChromeBlock = (blockIndex) =>
    blockIndex >= readingChromeStartBlockIndex
    && blockIndex < firstReadingGroupBlockIndex
  const canonicalWritingChromeOwnsDocument =
    canonicalConsumption !== null
    && canonicalConsumption?.composition?.kind !== 'draft-paper'
    && canonicalWritingChromeOwnsRenderedDocument({
      consumption: canonicalConsumption,
      renderedGroupIds,
    })

  // figure-render cut: per-call cache so a multi-group paper doesn't
  // rescan paperAssetsDir once per passage LINE — resolveGroupFigures does
  // a directory scan, so it's memoized per groupId for the life of this
  // one buildPrintHtml call (never persisted across calls/requests).
  const figuresCache = new Map()
  function getFiguresInfo(groupId) {
    if (!paperAssetsDir) return null
    if (!figuresCache.has(groupId)) {
      const resolved = resolveGroupFigures(paperAssetsDir, groupId)
      figuresCache.set(groupId, resolved ? { ...resolved, paperAssetsDir } : null)
    }
    return figuresCache.get(groupId)
  }

  const sections = []

  function roleLayoutAttribute(groupId) {
    const source = canonicalSourceConsumptionForGroup(canonicalConsumption, groupId)
    return resolveConsumerPresentation(source?.consumerContractRef)?.policy.roleLayout === 'golden_reference_v1'
      ? ' data-canonical-role-layout="golden_reference_v1"'
      : ''
  }

  function renderOptions(options, groupType) {
    if (!options || options.length === 0) return ''
    if (groupType === 'listening') {
      return `<div class="options-grid options-grid--listening">${options.map((o) => `<span data-canonical-option-id="${escapeHtml(o.optionId)}">${escapeHtml(o.label)}. ${escapeHtml(o.content)}</span>`).join('')}</div>`
    }
    if (groupType === 'cloze') {
      return `<p class="options-inline">${options.map((o) => `<span>${escapeHtml(o.label)}. ${escapeHtml(o.content)}</span>`).join('')}</p>`
    }
    if (isShortOptions(options) && options.length === 4) {
      return `<div class="options-grid">${options.map((o) => `<span>${escapeHtml(o.label)}. ${escapeHtml(o.content)}</span>`).join('')}</div>`
    }
    return `<div class="options-list">${options.map((o) => `<p>${escapeHtml(o.label)}. ${escapeHtml(o.content)}</p>`).join('')}</div>`
  }

  const contentBlockAnswers = []
  const hasContentBlocks = Array.isArray(blocks) && blocks.some(block => block.type === 'content_block')
  if (Array.isArray(blocks) && blocks.length > 0) {
    let questionNum = startNum
    let groupNum = 0
    for (const [blockIndex, block] of blocks.entries()) {
      // Chrome belongs to its following group, including in mixed-version drafts.
      const chromeLayoutAttr = ['section_header', 'instruction'].includes(block.type)
        ? roleLayoutAttribute(blocks.slice(blockIndex + 1).find(next => next.type === 'question_group')?.questionGroupId)
        : ''
      if (
        canonicalListeningOwnsOpening
        && blockIndex <= listeningChromeEndBlockIndex
        && ['section_header', 'instruction'].includes(block.type)
      ) continue
      if (block.type === 'section_header' && block.title) {
        if (canonicalWritingChromeBlockIndexes.has(blockIndex)) continue
        // Profile v10 owns every visible heading string. Renderers only add
        // medium-specific geometry and rhythm metadata.
        const visibleTitle = block.title
        const kind = headingKind(visibleTitle)
        const headingId =
          block.sectionId || block.partId || `print-section-${blockIndex}`
        const rhythmRole =
          blockIndex === followingReadingSectionBlockIndex
            ? 'next_section'
            : isReadingChromeBlock(blockIndex) && kind === 'part'
              ? 'part_title'
              : isReadingChromeBlock(blockIndex) ? 'subsection' : null
        const rhythmRoleAttr = rhythmRole
          ? ` data-canonical-reading-rhythm-role="${rhythmRole}"`
          : ''
        const readingPredecessorAttrs =
          blockIndex === firstReadingPredecessorBlockIndex
            ? ` data-canonical-reading-preceding-for="${escapeHtml(canonicalReadingGroupIds[0])}" data-canonical-reading-preceding-kind="reading_heading" data-canonical-reading-anchor-id="print-section-${blockIndex}"`
            : ''
        const readingFollowingAttrs =
          blockIndex === followingReadingSectionBlockIndex
            ? ` data-canonical-reading-section-id="${escapeHtml(followingReadingSectionId)}" data-canonical-reading-following-for="${escapeHtml(canonicalReadingGroupIds.at(-1))}"`
            : ''
        const sevenChoicesRhythmRole =
          blockIndex === followingSevenChoicesSectionBlockIndex
            ? 'next_section'
            : isSevenChoicesChromeBlock(blockIndex) && kind === 'part'
              ? 'part_title'
              : isSevenChoicesChromeBlock(blockIndex)
                ? 'subsection'
                : null
        const sevenChoicesRhythmAttrs = sevenChoicesRhythmRole
          ? ` data-canonical-seven-choices-rhythm-role="${sevenChoicesRhythmRole}"${isSevenChoicesChromeBlock(blockIndex) ? ' data-canonical-seven-choices-chrome=""' : ''}`
          : ''
        const sevenChoicesPredecessorAttrs =
          blockIndex === firstSevenChoicesPredecessorBlockIndex
            ? ` data-canonical-seven-choices-preceding-for="${escapeHtml(canonicalSevenChoicesGroupIds[0])}"`
            : ''
        const sevenChoicesBoundaryAttrs =
          blockIndex === followingReadingSectionBlockIndex
          && isSevenChoicesChromeBlock(blockIndex)
            ? ` data-canonical-seven-choices-reading-boundary-group-id="${escapeHtml(canonicalReadingGroupIds.at(-1))}"`
            : ''
        const sevenChoicesFollowingAttrs =
          blockIndex === followingSevenChoicesSectionBlockIndex
            ? ` data-canonical-seven-choices-section-id="${escapeHtml(followingSevenChoicesSectionId)}" data-canonical-seven-choices-following-for="${escapeHtml(canonicalSevenChoicesGroupIds.at(-1))}"`
            : ''
        const clozeRhythmRole =
          blockIndex === followingClozeSectionBlockIndex
            ? 'next_section'
            : isClozeChromeBlock(blockIndex) && kind === 'part'
              ? 'part_title'
              : isClozeChromeBlock(blockIndex)
                ? 'subsection'
                : null
        const clozeRhythmAttrs = clozeRhythmRole
          ? ` data-canonical-cloze-rhythm-role="${clozeRhythmRole}"${isClozeChromeBlock(blockIndex) ? ' data-canonical-cloze-chrome=""' : ''}`
          : ''
        const clozePredecessorAttrs =
          blockIndex === firstClozePredecessorBlockIndex
            ? ` data-canonical-cloze-preceding-for="${escapeHtml(canonicalClozeGroupIds[0])}" data-canonical-cloze-previous-family-group-id="${escapeHtml(canonicalSevenChoicesGroupIds.at(-1) || '')}"`
            : ''
        const clozeFollowingAttrs =
          blockIndex === followingClozeSectionBlockIndex
            ? ` data-canonical-cloze-section-id="${escapeHtml(followingClozeSectionId)}"${followingClozeGroupId ? ` data-canonical-cloze-following-group-id="${escapeHtml(followingClozeGroupId)}"` : ''} data-canonical-cloze-following-for="${escapeHtml(canonicalClozeGroupIds.at(-1))}"`
            : ''
        const grammarFillRhythmRole =
          blockIndex === followingGrammarFillSectionBlockIndex
            ? 'next_section'
            : isGrammarFillChromeBlock(blockIndex)
              ? 'subsection'
              : null
        const grammarFillRhythmAttrs = grammarFillRhythmRole
          ? ` data-canonical-grammar-fill-rhythm-role="${grammarFillRhythmRole}"${isGrammarFillChromeBlock(blockIndex) ? ' data-canonical-grammar-fill-chrome=""' : ''}`
          : ''
        const grammarFillPartContextAttrs =
          clozeRhythmRole === 'part_title'
          && canonicalGrammarFillGroupIds.length > 0
            ? ' data-canonical-grammar-fill-rhythm-role="part_context"'
            : ''
        const grammarFillPredecessorAttrs =
          blockIndex === firstGrammarFillPredecessorBlockIndex
            ? ` data-canonical-grammar-fill-preceding-for="${escapeHtml(canonicalGrammarFillGroupIds[0])}" data-canonical-grammar-fill-previous-family-group-id="${escapeHtml(canonicalClozeGroupIds.at(-1) || '')}"`
            : ''
        const grammarFillFollowingAttrs =
          blockIndex === followingGrammarFillSectionBlockIndex
            ? ` data-canonical-grammar-fill-section-id="${escapeHtml(followingGrammarFillSectionId)}" data-canonical-grammar-fill-following-for="${escapeHtml(canonicalGrammarFillGroupIds.at(-1))}"`
            : ''
        const partFirstSectionAttrs =
          kind === 'section'
          && blocks[blockIndex - 1]?.type === 'section_header'
          && headingKind(blocks[blockIndex - 1].title) === 'part'
            ? ' data-canonical-part-first-section=""'
            : ''
        sections.push(`<h2 class="section-header section-header--${kind}" id="${escapeHtml(headingId)}"${chromeLayoutAttr}${rhythmRoleAttr}${readingPredecessorAttrs}${readingFollowingAttrs}${sevenChoicesRhythmAttrs}${sevenChoicesPredecessorAttrs}${sevenChoicesBoundaryAttrs}${sevenChoicesFollowingAttrs}${clozeRhythmAttrs}${clozePredecessorAttrs}${clozeFollowingAttrs}${grammarFillRhythmAttrs}${grammarFillPartContextAttrs}${grammarFillPredecessorAttrs}${grammarFillFollowingAttrs}${partFirstSectionAttrs}>${renderSectionHeadingText(visibleTitle)}</h2>`)
      } else if (
        block.type === 'instruction'
        && block.text
        && !canonicalWritingChromeBlockIndexes.has(blockIndex)
        && (
          isReadingChromeBlock(blockIndex)
          || isSevenChoicesChromeBlock(blockIndex)
          || isClozeChromeBlock(blockIndex)
          || isGrammarFillChromeBlock(blockIndex)
        )
      ) {
        const readingPredecessorAttrs =
          blockIndex === firstReadingPredecessorBlockIndex
            ? ` data-canonical-reading-preceding-for="${escapeHtml(canonicalReadingGroupIds[0])}" data-canonical-reading-preceding-kind="reading_heading" data-canonical-reading-anchor-id="${escapeHtml(block.instructionId || `print-instruction-${blockIndex}`)}"`
            : ''
        const readingRhythmAttrs = isReadingChromeBlock(blockIndex)
          ? ' data-canonical-reading-rhythm-role="meta_instruction"'
          : ''
        const sevenChoicesRhythmAttrs = isSevenChoicesChromeBlock(blockIndex)
          ? ' data-canonical-seven-choices-rhythm-role="meta_instruction" data-canonical-seven-choices-chrome=""'
          : ''
        const sevenChoicesPredecessorAttrs =
          blockIndex === firstSevenChoicesPredecessorBlockIndex
            ? ` data-canonical-seven-choices-preceding-for="${escapeHtml(canonicalSevenChoicesGroupIds[0])}"`
            : ''
        const clozeRhythmAttrs = isClozeChromeBlock(blockIndex)
          ? ' data-canonical-cloze-rhythm-role="meta_instruction" data-canonical-cloze-chrome=""'
          : ''
        const clozePredecessorAttrs =
          blockIndex === firstClozePredecessorBlockIndex
            ? ` data-canonical-cloze-preceding-for="${escapeHtml(canonicalClozeGroupIds[0])}" data-canonical-cloze-previous-family-group-id="${escapeHtml(canonicalSevenChoicesGroupIds.at(-1) || '')}"`
            : ''
        const grammarFillRhythmAttrs = isGrammarFillChromeBlock(blockIndex)
          ? ' data-canonical-grammar-fill-rhythm-role="meta_instruction" data-canonical-grammar-fill-chrome=""'
          : ''
        const grammarFillPredecessorAttrs =
          blockIndex === firstGrammarFillPredecessorBlockIndex
            ? ` data-canonical-grammar-fill-preceding-for="${escapeHtml(canonicalGrammarFillGroupIds[0])}" data-canonical-grammar-fill-previous-family-group-id="${escapeHtml(canonicalClozeGroupIds.at(-1) || '')}"`
            : ''
        const instructionHtml = `<p class="reading-meta-instruction"${chromeLayoutAttr}${readingRhythmAttrs}${readingPredecessorAttrs}${sevenChoicesRhythmAttrs}${sevenChoicesPredecessorAttrs}${clozeRhythmAttrs}${clozePredecessorAttrs}${grammarFillRhythmAttrs}${grammarFillPredecessorAttrs}>${escapeHtml(block.text)}</p>`
        if (isGrammarFillChromeBlock(blockIndex) && blocks[blockIndex - 1]?.type === 'section_header'
          && sections.at(-1)?.startsWith('<h2 ')) {
          sections[sections.length - 1] = `<div class="canonical-grammar-fill-opening">${sections.at(-1)}${instructionHtml}</div>`
        } else sections.push(instructionHtml)
      } else if (block.type === 'page_break') {
        sections.push('<div class="page-break"></div>')
      } else if (block.type === 'content_block' && block.contentBlock) {
        // 草稿卷内容块（如单句语法填空）：题号接全卷连续编号；排版在 draft-paper/contentBlockPrint.mjs。
        groupNum += 1
        const rendered = renderContentBlockQuestions(block.contentBlock, { startNumber: questionNum, teacher: isTeacher })
        sections.push(rendered.html)
        questionNum = rendered.nextNumber
        if (!isTeacher && block.contentBlock.payload?.answersAtEnd !== false) {
          contentBlockAnswers.push({ blockId: block.contentBlock.blockId, kind: block.contentBlock.kind, heading: block.contentBlock.heading,
            headingText: block.contentBlock.headingText, answers: rendered.answers })
        }
      } else if (block.type === 'question_group' && block.questionGroupId) {
        const item = itemByGroupId.get(block.questionGroupId)
        if (!item) continue
        const { detail } = item
        const canonicalResolution = resolveCanonicalPrintGroup(canonicalConsumption, block.questionGroupId, detail)
        const canonicalGroup = canonicalResolution?.group ?? null
        if (canonicalResolution?.diagnostic) normalizationDiagnostics.push(canonicalResolution.diagnostic)
        const score = Number.isFinite(Number(block.score)) ? Number(block.score) : item.score
        const passage = printPassageText(detail)

        // draft-depassage-letter (docs/cuts/draft-depassage-letter/plan.md):
        // retires the paper-passage-letter cut's A-D letter derivation —
        // 草稿卷是练习单非仿真卷, A/B/C/D 是源卷结构属性不该带走。取而代之
        // 渲染大题号徽标+题型标签, 跨 section_header 不重置。
        // draft-numbering-style v2 (owner 拍板 2026-07-10 二轮改判): 大题号
        // 由阿拉伯数字改汉字, 避免与全卷连续的小题阿拉伯号同型撞层级。
        groupNum += 1
        const hasBlockScore = Number.isFinite(Number(block.score))
        const groupHeaderScoreSuffix = hasBlockScore ? `（每题 ${score} 分）` : ''
        const groupHeaderLabel = groupTypeLabels[detail.groupType] || detail.groupType
        const canonicalWritingChrome = resolveCanonicalPrintWritingChrome(
          canonicalConsumption, canonicalGroup, renderedGroupIds,
        )

        const collapsedSevenChoicesBoundaryAttr =
          canonicalGroup?.groupType === 'sevenChoices'
          && canonicalGroup.groupId === canonicalSevenChoicesGroupIds[0]
          && firstSevenChoicesPredecessorBlockIndex < 0
          && canonicalReadingGroupIds.length > 0
            ? ` data-canonical-seven-choices-reading-boundary-group-id="${escapeHtml(canonicalReadingGroupIds.at(-1))}"`
            : ''
        const collapsedClozeBoundaryAttr =
          canonicalGroup?.groupType === 'cloze'
          && canonicalGroup.groupId === canonicalClozeGroupIds[0]
          && firstClozePredecessorBlockIndex < 0
            ? ` data-canonical-cloze-previous-family-group-id="${escapeHtml(canonicalSevenChoicesGroupIds.at(-1) || '')}"`
            : ''
        const collapsedGrammarFillBoundaryAttr =
          canonicalGroup?.groupType === 'grammarFill'
          && canonicalGroup.groupId === canonicalGrammarFillGroupIds[0]
          && firstGrammarFillPredecessorBlockIndex < 0
            ? ` data-canonical-grammar-fill-previous-family-group-id="${escapeHtml(canonicalClozeGroupIds.at(-1) || '')}"`
            : ''
        let groupHtml = canonicalGroup
          ? `<section class="question-group"${roleLayoutAttribute(canonicalGroup.groupId)} data-canonical-group-id="${escapeHtml(canonicalGroup.groupId)}" data-canonical-group-type="${escapeHtml(canonicalGroup.groupType)}" data-canonical-semantic-signature="${escapeHtml(canonicalGroup.semanticSignature)}"${canonicalGroup.occurrenceSignature ? ` data-canonical-occurrence-signature="${escapeHtml(canonicalGroup.occurrenceSignature)}"` : ''}${collapsedSevenChoicesBoundaryAttr}${collapsedClozeBoundaryAttr}${collapsedGrammarFillBoundaryAttr}>`
          : '<section class="question-group">'
        // Under DP2-SPEC-3 this group's Questions take the next continuous
        // numbers in `detail.questions` order, the order the loop below and
        // the answer renderer both count in. The draft sheet on screen
        // numbers through the same shared functions (BUB-325).
        const sequentialNumberByQuestionId = canonicalGroup && renumberCanonical
          ? draftQuestionNumberById(detail.questions.map((question) => question.id), questionNum)
          : null
        // Short/long chrome and the 「听第 N 段材料」 ordinal stay as projected
        // from the source numbers; only the cue's Question range follows the
        // draft numbers (renumberDraftCanonicalGroup keeps the source lead number).
        const listeningPresentation = canonicalGroup?.groupType === 'listening'
          ? projectListeningGroupPresentation(sequentialNumberByQuestionId
            ? renumberDraftCanonicalGroup(canonicalGroup, sequentialNumberByQuestionId)
            : canonicalGroup)
          : null

        let groupLeadHtml = ''
        if (
          !canonicalWritingChrome
          && canonicalGroup?.groupType !== 'reading'
          && canonicalGroup?.groupType !== 'sevenChoices'
          && canonicalGroup?.groupType !== 'cloze'
          && canonicalGroup?.groupType !== 'grammarFill'
          && canonicalGroup?.groupType !== 'listening'
        ) {
          groupLeadHtml += `<div class="group-header">${chineseNumeral(groupNum)}、${escapeHtml(groupHeaderLabel)}${escapeHtml(groupHeaderScoreSuffix)}</div>`
        }

        if (
          !isExam
          && canonicalGroup?.groupType !== 'reading'
          && canonicalGroup?.groupType !== 'sevenChoices'
          && canonicalGroup?.groupType !== 'cloze'
          && canonicalGroup?.groupType !== 'grammarFill'
          && canonicalGroup?.groupType !== 'listening'
        ) {
          groupLeadHtml += `<div class="group-meta"><strong>${escapeHtml(detail.title)}</strong> · ${groupTypeLabels[detail.groupType] || detail.groupType} · 每题 ${score} 分</div>`
        }

        // draft-numbering-style v2 (owner 拍板 2026-07-10 二轮改判):
        // small-question numbering is whole-paper continuous (`questionNum`,
        // declared outside this per-group block, never reset). `blankCounter`
        // is seeded to THIS group's first continuous number so every in-text
        // blank marker found in the passage below gets the SAME number as
        // the corresponding small-question list entry — see
        // `renderPassageLineWithBlanks`'s doc comment.
        const blankCounter = { next: questionNum }

        if (canonicalGroup) {
          if (canonicalGroup.groupType === 'listening') {
            // The same Canonical Question projection as PaperSurface; no
            // passage/transcript block belongs in the student question area.
            groupHtml += `<header class="canonical-listening-chrome" data-canonical-listening-chrome>${listeningPresentation.partHeading ? `<h2 class="canonical-listening-part">${escapeHtml(listeningPresentation.partHeading)}</h2>` : ''}${listeningPresentation.transferNotice ? `<p class="canonical-listening-transfer-notice">${escapeHtml(listeningPresentation.transferNotice)}</p>` : ''}<h3 class="canonical-listening-section">${escapeHtml(listeningPresentation.sectionHeading)}</h3><p class="canonical-listening-instruction">${escapeHtml(listeningPresentation.instruction)}</p>${listeningPresentation.example ? `<div class="canonical-listening-example" data-canonical-listening-example><p>例：${escapeHtml(listeningPresentation.example.stem)}</p><div class="canonical-listening-example-options">${listeningPresentation.example.options.map((option) => `<span>${option.label}. ${escapeHtml(option.text)}</span>`).join('')}</div><p class="canonical-listening-example-answer">答案是 ${escapeHtml(listeningPresentation.example.answer)}。</p></div>` : ''}</header>`
          } else if (canonicalGroup.groupType === 'errorCorrection') {
            groupHtml += groupLeadHtml + `<div class="canonical-error-correction">${writingPromptBlocksForDisplay(canonicalGroup.paragraphs).map(paragraph =>
              `<p data-canonical-paragraph-id="${escapeHtml(paragraph.paragraphId)}">${paragraph.nodes.map(node => escapeHtml(node.text)).join('')}</p>`).join('')}</div>`
          } else if (canonicalGroup.groupType === 'reading') {
            groupHtml += renderCanonicalReadingBlocks(
              canonicalGroup,
              Boolean(roleLayoutAttribute(canonicalGroup.groupId)),
              readingPassageLetterByGroupId?.get(canonicalGroup.groupId),
            )
          } else if (canonicalGroup.groupType === 'writing') {
            groupHtml += groupLeadHtml
            groupHtml += renderCanonicalApplicationWriting(
              canonicalGroup,
              canonicalWritingChrome,
              canonicalGroup.groupId === canonicalApplicationGroupIds[0]
              && canonicalGrammarFillGroupIds.length > 0
                ? {
                    groupId: canonicalGrammarFillGroupIds.at(-1),
                    sectionId: followingGrammarFillSectionId
                      || canonicalGroup.paperChrome.part.instructionId,
                  }
                : null,
            )
          } else if (canonicalGroup.groupType === 'continuation') {
            groupHtml += groupLeadHtml
            groupHtml += renderCanonicalContinuationWriting(
              canonicalGroup,
              canonicalWritingChrome,
              canonicalSourceConsumptionForGroup(canonicalConsumption, canonicalGroup.groupId).consumerContractRef,
            )
          } else {
            groupHtml += groupLeadHtml
            const displayNumberByQuestionId = sequentialNumberByQuestionId ?? new Map(
              canonicalGroup.questions.map((question) => [
                question.questionId,
                question.questionNo,
              ]),
            )
            const displayParagraphs = blankPresentationParagraphs(
              canonicalGroup,
              canonicalSourceConsumptionForGroup(canonicalConsumption, canonicalGroup.groupId).consumerContractRef,
            )
            groupHtml += `<div class="passage">${displayParagraphs
              .map(
                (paragraph) =>
                  `<p data-canonical-paragraph-id="${escapeHtml(paragraph.paragraphId)}"${canonicalGroup.groupType === 'sevenChoices' ? ` data-canonical-seven-choices-rhythm-role="${canonicalSevenChoicesPassageRole(paragraph)}"` : canonicalGroup.groupType === 'cloze' ? ' data-canonical-cloze-rhythm-role="passage_body_line"' : canonicalGroup.groupType === 'grammarFill' ? ' data-canonical-grammar-fill-rhythm-role="passage_body_line"' : ''}>${renderCanonicalParagraph(
                    canonicalGroup,
                    paragraph,
                    displayNumberByQuestionId,
                    canonicalSourceConsumptionForGroup(canonicalConsumption, canonicalGroup.groupId).consumerContractRef,
                  )}</p>`,
              )
              .join('')}</div>`
            groupHtml += renderCanonicalSharedBank(canonicalGroup, {
              heading:
                canonicalGroup.groupType === 'sevenChoices'
                  ? sevenChoicesBankHeading
                  : null,
              followingSectionId:
                canonicalGroup.groupType === 'sevenChoices'
                  ? followingSevenChoicesSectionId
                  : undefined,
              teacher: isTeacher,
            })
          }
        } else if (passage) {
          groupHtml += groupLeadHtml
          const figuresInfo = getFiguresInfo(block.questionGroupId)
          groupHtml += `<div class="passage">${passage.split(/\n/).map((line) => renderPassageLine(line, detail.groupType, figuresInfo, imageMode, images, blankCounter)).join('')}</div>`
        } else {
          groupHtml += groupLeadHtml
        }

        if (!canonicalGroup && BLANK_BEARING_GROUP_TYPES.has(detail.groupType)) {
          assertLegacyPrintBlankCount(detail, blankCounter.next - questionNum)
        }

        if (
          isWritingGroupType(detail.groupType)
          && !['writing', 'continuation'].includes(canonicalGroup?.groupType)
        ) {
          groupHtml += renderWritingAnswerBox(detail)
        }
        if (isTeacher && isWritingGroupType(detail.groupType)) {
          groupHtml += renderTeacherOfficialModelAnswer(detail)
        }

        const canonicalQuestionById = canonicalGroup
          ? new Map(canonicalGroup.questions.map((question) => [question.questionId, question]))
          : null
        const readingSuccessorGroupId =
          canonicalGroup?.groupType === 'reading'
            ? nextReadingGroupIdByPredecessorGroupId.get(
                canonicalGroup.groupId,
              )
            : undefined
        const readingFollowingSectionId =
          canonicalGroup?.groupType === 'reading'
          && canonicalGroup.groupId === canonicalReadingGroupIds.at(-1)
            ? followingReadingSectionId
            : undefined
        const lastReadingQuestionId =
          canonicalGroup?.groupType === 'reading'
            ? canonicalGroup.questions.at(-1)?.questionId
            : undefined
        const isCanonicalSevenChoices =
          canonicalGroup?.groupType === 'sevenChoices'
          && canonicalSevenChoicesGroupIds.includes(canonicalGroup.groupId)
        const lastSevenChoicesQuestionId = isCanonicalSevenChoices
          ? canonicalGroup.questions.at(-1)?.questionId
          : undefined
        const isCanonicalCloze =
          canonicalGroup?.groupType === 'cloze'
          && canonicalClozeGroupIds.includes(canonicalGroup.groupId)
        const lastClozeQuestionId = isCanonicalCloze
          ? canonicalGroup.questions.at(-1)?.questionId
          : undefined
        const isCanonicalGrammarFill =
          canonicalGroup?.groupType === 'grammarFill'
          && canonicalGrammarFillGroupIds.includes(canonicalGroup.groupId)
        const lastGrammarFillQuestionId = isCanonicalGrammarFill
          ? canonicalGroup.questions.at(-1)?.questionId
          : undefined
        for (const question of canonicalGroup?.groupType === 'errorCorrection' ? [] : detail.questions) {
          const canonicalQuestion = canonicalQuestionById?.get(question.id)
          const correctOption = canonicalQuestion?.options.find(option => option.label === question.answer)
            ?? canonicalQuestion?.options.find(option => option.optionId === canonicalQuestion.correctOptionId)
          const listeningCue = listeningPresentation?.segmentCues.find((cue) =>
            cue.beforeQuestionId === canonicalQuestion?.questionId)
          if (listeningCue) groupHtml += `<p class="canonical-listening-segment-cue" data-canonical-listening-segment-cue>${escapeHtml(listeningCue.text)}</p>`
          const printQuestion = canonicalQuestion
            ? {
                ...question,
                stem: canonicalQuestion.stem ?? '',
                ...(canonicalGroup.groupType === 'reading'
                  ? { stemContent: canonicalQuestion.stemContent,
                    ...(canonicalQuestion.stemFigures ? { stemFigures: canonicalQuestion.stemFigures } : {}) }
                  : {}),
                options: canonicalQuestion.options.map((option) => ({
                  optionId: option.optionId,
                  label: option.label,
                  content: option.text,
                  ...(canonicalGroup.groupType === 'reading'
                    ? { canonicalContent: option.content }
                    : {}),
                })),
                canonicalPlacement: canonicalQuestion.layoutPlan
                  ? translateAbcdPlanToPointPlacement(
                      canonicalQuestion.layoutPlan,
                    )
                  : null,
                answer: correctOption?.label ?? question.answer,
              }
            : question
          const stemText = String(printQuestion.stem || '').trim()
          const hasOptions = Array.isArray(printQuestion.options) && printQuestion.options.length > 0
          const displayQuestionNo = canonicalQuestion && !renumberCanonical
            ? canonicalQuestion.questionNo
            : questionNum
          const canonicalQuestionAttrs = canonicalQuestion
            ? ` data-canonical-question-id="${escapeHtml(canonicalQuestion.questionId)}"${canonicalQuestion.stemFigures?.length ? ' data-canonical-stem-figures="" style="container-type:inline-size"' : ''}${canonicalGroup?.groupType === 'reading' ? ' data-canonical-reading-rhythm-role="question_block"' : isCanonicalCloze ? ' data-canonical-cloze-rhythm-role="choice_row"' : ''}${canonicalQuestion.questionId === lastReadingQuestionId && readingSuccessorGroupId ? ` data-canonical-reading-last-question-for="${escapeHtml(readingSuccessorGroupId)}"` : ''}${canonicalQuestion.questionId === lastReadingQuestionId && readingFollowingSectionId ? ` data-canonical-reading-last-question-before-section="${escapeHtml(readingFollowingSectionId)}"` : ''}${isCanonicalCloze && canonicalQuestion.questionId === lastClozeQuestionId && followingClozeSectionId ? ` data-canonical-cloze-before-section="${escapeHtml(followingClozeSectionId)}"` : ''}${isCanonicalGrammarFill && canonicalQuestion.questionId === lastGrammarFillQuestionId && followingGrammarFillSectionId ? ` data-canonical-grammar-fill-before-section="${escapeHtml(followingGrammarFillSectionId)}"` : ''}${isTeacher ? ` data-canonical-correct-option-id="${escapeHtml(correctOption?.optionId || '')}"` : ''}`
            : ''
          // 空题干:挖空题号已在文中(语法填空/完形/七选五)。有选项则题号与选项同行
          // (真卷完形形态);无选项且非教师版则整行不出(语法填空文后无内容)。
          const suppressCanonicalSevenChoicesStem =
            isCanonicalSevenChoices
            && isTeacher
            && !stemText
            && !hasOptions
          const suppressCanonicalGrammarFillStem =
            isCanonicalGrammarFill
            && isTeacher
            && !stemText
            && !hasOptions
          if (!stemText && !hasOptions && !isTeacher) {
            questionNum += 1
            continue
          }
          if (
            suppressCanonicalSevenChoicesStem
            || suppressCanonicalGrammarFillStem
          ) {
            const tailClass = suppressCanonicalSevenChoicesStem
              ? 'question--canonical-seven-choices-tail'
              : 'question--canonical-grammar-fill-tail'
            groupHtml += `<div class="question ${tailClass}"${canonicalQuestionAttrs}>`
          } else if (!stemText && hasOptions && !printQuestion.stemFigures?.length) {
            // 真卷完形形态:题号与选项同一行「41. A. xxx B. xxx C. xxx D. xxx」
            const placement = printQuestion.canonicalPlacement
            const clozeChoiceMapping =
              isCanonicalCloze
                ? resolveConsumerClozeGeometry(canonicalSourceConsumptionForGroup(canonicalConsumption, canonicalGroup.groupId).consumerContractRef)
                : null
            const optionWidth = clozeChoiceMapping?.proportional
              ? '100%'
              : `${clozeChoiceMapping ? clozeChoiceMapping.rowWidthPt - clozeChoiceMapping.questionLabelWidthPt : placement?.rowWidthPt}pt`
            const columnStartAttrs = clozeChoiceMapping?.proportional || !placement
              ? ''
              : ` data-canonical-column-starts-pt="${(clozeChoiceMapping?.columnStartsPt || placement.columnStartsPt).join(',')}"`
            const placementAttrs = placement
              ? ` data-canonical-placement-signature="${escapeHtml(placement.placementSignature)}" data-canonical-placement-mode="${placement.mode}"${columnStartAttrs}${clozeChoiceMapping ? ` data-canonical-cloze-geometry-authority="${digestJson(clozeChoiceMapping)}"` : ''} style="width:${optionWidth};grid-template-columns:${(clozeChoiceMapping?.columnWidthSharesPt || clozeChoiceMapping?.columnWidthsPt || placement.columnWidthsPt).map((width) => clozeChoiceMapping?.proportional ? `minmax(0, ${width}fr)` : `${width}pt`).join(' ')}"`
              : ''
            const renderedOptions = printQuestion.options.map((o, index) => {
              if (!o.canonicalContent) {
                return `<span><span${isCanonicalCloze ? ' data-canonical-cloze-rhythm-role="choice_label"' : ''}>${escapeHtml(o.label)}.</span> <span${isCanonicalCloze ? ' data-canonical-cloze-rhythm-role="choice_text"' : ''}>${escapeHtml(o.content)}</span></span>`
              }
              const physical = placement?.placements[index]
              const canonicalStart =
                clozeChoiceMapping?.proportional ? undefined : clozeChoiceMapping?.columnStartsPt?.[index]
                ?? physical?.startPt
              const continuation = physical?.continuationStartPt
              const style =
                isCanonicalCloze
                || continuation === null
                || continuation === undefined
                ? ''
                : ` style="padding-left:${continuation}pt;text-indent:-${continuation}pt"`
              const identityAttrs = canonicalQuestion
                ? ` data-canonical-option-id="${escapeHtml(o.optionId)}"${canonicalStart === undefined ? '' : ` data-canonical-start-pt="${canonicalStart}"`}${physical && continuation !== null ? ` data-canonical-continuation-start-pt="${continuation}"` : ''}`
                : ''
              const content = renderCanonicalInlineNodes(o.canonicalContent)
              return `<span${identityAttrs}${style}><span${isCanonicalCloze ? ' data-canonical-cloze-rhythm-role="choice_label"' : ''}>${escapeHtml(o.label)}.</span> <span${isCanonicalCloze ? ' data-canonical-cloze-rhythm-role="choice_text"' : ''}>${content}</span></span>`
            }).join('')
            groupHtml += `<div class="question"${canonicalQuestionAttrs}><p class="options-inline options-inline--numbered${placement ? ' options-inline--canonical' : ''}"${clozeChoiceMapping?.proportional ? ' data-cloze-proportional=""' : ''}><span class="qnum">${displayQuestionNo}.</span>${placement ? `<span class="canonical-options canonical-options--${placement.mode}"${placementAttrs}>${renderedOptions}</span>` : renderedOptions}</p>`
          } else {
            const renderedStem = canonicalQuestion
              ? (
                  Array.isArray(printQuestion.stemContent)
                    ? renderCanonicalInlineNodes(printQuestion.stemContent)
                    : escapeHtml(printQuestion.stem)
                )
              : escapeHtml(printQuestion.stem)
            const stemPlacement = canonicalQuestion?.layoutPlan
              ? translateAbcdPlanToPointPlacement(
                  canonicalQuestion.layoutPlan,
                )
              : null
            const stemAttrs = stemPlacement
              ? ` data-canonical-question-stem-start-pt="${stemPlacement.questionStemStartPt}" style="grid-template-columns:${stemPlacement.questionStemStartPt}pt minmax(0,1fr)"`
              : ''
            groupHtml += `<div class="question"${canonicalQuestionAttrs}><p class="stem${stemPlacement ? ' stem--canonical' : ''}"${canonicalGroup?.groupType === 'reading' ? ' data-canonical-reading-rhythm-role="question_stem_line"' : ''}${stemAttrs}><span class="qnum">${displayQuestionNo}.</span>${stemPlacement ? `<span class="canonical-stem-text">${renderedStem}</span>` : ` ${renderedStem}`}</p>`
            groupHtml += (printQuestion.stemFigures || []).map(block => renderCanonicalSourceFigure(block, true)).join('')
            groupHtml += canonicalQuestion && (canonicalQuestion.layoutPlan || canonicalQuestion.options.some((option) => option.figure))
              ? renderCanonicalQuestionOptions(
                  canonicalQuestion,
                  canonicalGroup.groupType === 'reading',
                  canonicalGroup.groupType === 'reading'
                    && (readingSuccessorGroupId || readingFollowingSectionId)
                    ? {
                        isLastQuestion:
                          canonicalQuestion.questionId
                            === lastReadingQuestionId,
                        targetId:
                          readingSuccessorGroupId
                          || readingFollowingSectionId,
                        successorGroupId: readingSuccessorGroupId,
                        followingSectionId: readingFollowingSectionId,
                        visiblePredecessorOnOption: !isTeacher,
                      }
                    : null,
                )
              : renderOptions(printQuestion.options, detail.groupType)
          }
          if (isTeacher) {
            const isReadingTransitionTail =
              canonicalGroup?.groupType === 'reading'
              && canonicalQuestion?.questionId === lastReadingQuestionId
              && (readingSuccessorGroupId || readingFollowingSectionId)
            const rawExplanation = question.explanation || question.note || ''
            const explanation = isMetaStub(rawExplanation) ? '' : rawExplanation
            const answerTransitionAttrs =
              isReadingTransitionTail && !explanation
                ? ` data-canonical-reading-predecessor-question-id="${escapeHtml(canonicalQuestion.questionId)}" data-canonical-reading-predecessor-option-id="${escapeHtml(canonicalQuestion.options.at(-1)?.optionId || '')}"${readingSuccessorGroupId ? ` data-canonical-reading-preceding-for="${escapeHtml(readingSuccessorGroupId)}" data-canonical-reading-preceding-kind="prior_question_tail"` : ` data-canonical-reading-before-section="${escapeHtml(readingFollowingSectionId)}"`}`
                : ''
            const answerRhythmAttrs =
              canonicalGroup?.groupType === 'reading'
                ? ' data-canonical-reading-rhythm-role="answer_line"'
                : isCanonicalSevenChoices
                  ? ' data-canonical-seven-choices-rhythm-role="answer_line"'
                  : isCanonicalCloze
                    ? ' data-canonical-cloze-rhythm-role="answer_line"'
                    : isCanonicalGrammarFill
                      ? ' data-canonical-grammar-fill-rhythm-role="answer_line"'
                      : ''
            const sevenChoicesAnswerTransitionAttrs =
              isCanonicalSevenChoices
              && canonicalQuestion?.questionId === lastSevenChoicesQuestionId
              && followingSevenChoicesSectionId
              && !explanation
                ? ` data-canonical-seven-choices-before-section="${escapeHtml(followingSevenChoicesSectionId)}"`
                : ''
            const clozeAnswerTransitionAttrs =
              isCanonicalCloze
              && canonicalQuestion?.questionId === lastClozeQuestionId
              && followingClozeSectionId
              && !explanation
                ? ` data-canonical-cloze-before-section="${escapeHtml(followingClozeSectionId)}"`
                : ''
            const grammarFillAnswerTransitionAttrs =
              isCanonicalGrammarFill
              && canonicalQuestion?.questionId === lastGrammarFillQuestionId
              && followingGrammarFillSectionId
              && !explanation
                ? ` data-canonical-grammar-fill-before-section="${escapeHtml(followingGrammarFillSectionId)}"`
                : ''
            groupHtml += `<div class="answer"><p${answerRhythmAttrs}${answerTransitionAttrs}${sevenChoicesAnswerTransitionAttrs}${clozeAnswerTransitionAttrs}${grammarFillAnswerTransitionAttrs}><strong>【答案】</strong>${escapeHtml(printQuestion.answer || '待补')}</p>`
            if (explanation) {
              const explanationTransitionAttrs =
                isReadingTransitionTail
                  ? ` data-canonical-reading-predecessor-question-id="${escapeHtml(canonicalQuestion.questionId)}" data-canonical-reading-predecessor-option-id="${escapeHtml(canonicalQuestion.options.at(-1)?.optionId || '')}"${readingSuccessorGroupId ? ` data-canonical-reading-preceding-for="${escapeHtml(readingSuccessorGroupId)}" data-canonical-reading-preceding-kind="prior_question_tail"` : ` data-canonical-reading-before-section="${escapeHtml(readingFollowingSectionId)}"`}`
                  : ''
              const explanationRhythmAttrs =
                canonicalGroup?.groupType === 'reading'
                  ? ' data-canonical-reading-rhythm-role="explanation_line"'
                  : isCanonicalSevenChoices
                    ? ' data-canonical-seven-choices-rhythm-role="explanation_line"'
                    : isCanonicalCloze
                      ? ' data-canonical-cloze-rhythm-role="explanation_line"'
                      : isCanonicalGrammarFill
                        ? ' data-canonical-grammar-fill-rhythm-role="explanation_line"'
                        : ''
              const sevenChoicesExplanationTransitionAttrs =
                isCanonicalSevenChoices
                && canonicalQuestion?.questionId
                  === lastSevenChoicesQuestionId
                && followingSevenChoicesSectionId
                  ? ` data-canonical-seven-choices-before-section="${escapeHtml(followingSevenChoicesSectionId)}"`
                  : ''
              const clozeExplanationTransitionAttrs =
                isCanonicalCloze
                && canonicalQuestion?.questionId === lastClozeQuestionId
                && followingClozeSectionId
                  ? ` data-canonical-cloze-before-section="${escapeHtml(followingClozeSectionId)}"`
                  : ''
              const grammarFillExplanationTransitionAttrs =
                isCanonicalGrammarFill
                && canonicalQuestion?.questionId === lastGrammarFillQuestionId
                && followingGrammarFillSectionId
                  ? ` data-canonical-grammar-fill-before-section="${escapeHtml(followingGrammarFillSectionId)}"`
                  : ''
              groupHtml += `<p class="explanation"${explanationRhythmAttrs}${explanationTransitionAttrs}${sevenChoicesExplanationTransitionAttrs}${clozeExplanationTransitionAttrs}${grammarFillExplanationTransitionAttrs}><strong>【解析】</strong>${escapeHtml(explanation)}</p>`
            }
            groupHtml += '</div>'
          }
          groupHtml += '</div>'
          questionNum++
        }

        groupHtml += '</section>'
        sections.push(groupHtml)
      }
    }
    // 学生卷：内容块的答案页放在全卷最后，另起一页。
    const contentBlockAnswerPage = renderContentBlockAnswerPage(contentBlockAnswers)
    if (contentBlockAnswerPage) sections.push(contentBlockAnswerPage)
  } else {
    // Legacy: render by items. draft-depassage-letter cut: never had
    // passage-letter rendering (nothing to retire) and is not given the new
    // .group-header 大题头 — every current export caller (paperExportPayload.ts
    // buildPrintPayload always sends a non-empty `blocks`
    // array (usePaperDraft.ts invariant 2: every basket item has exactly one
    // question_group block), so this branch has no real product consumer.
    // Left mechanically unchanged; recorded as fact per plan.md step 2.
    let questionNum = startNum
    for (const item of items) {
      const { detail } = item
      const passage = printPassageText(detail)
      let groupHtml = '<section class="question-group">'
      if (passage) {
        const figuresInfo = getFiguresInfo(detail.id)
        groupHtml += `<div class="passage">${passage.split(/\n/).map((line) => renderPassageLine(line, detail.groupType, figuresInfo, imageMode, images)).join('')}</div>`
      }
      if (isWritingGroupType(detail.groupType)) {
        groupHtml += renderWritingAnswerBox(detail)
        if (isTeacher) groupHtml += renderTeacherOfficialModelAnswer(detail)
      }
      for (const question of detail.questions) {
        groupHtml += `<div class="question"><p class="stem"><span class="qnum">${questionNum}.</span> ${escapeHtml(question.stem)}</p>`
        groupHtml += renderOptions(question.options, detail.groupType)
        if (isTeacher) {
          groupHtml += `<div class="answer"><p><strong>【答案】</strong>${escapeHtml(question.answer || '待补')}</p></div>`
        }
        groupHtml += '</div>'
        questionNum++
      }
      groupHtml += '</section>'
      sections.push(groupHtml)
    }
  }

  const versionLabel = isTeacher ? '（教师版 含答案解析）' : ''
  const densityClass = isExam ? 'exam' : 'handout'

  // 页脚外框：标准页脚和自带文字的页脚（footerLabel）共用，字节和原来的标准页脚一样。
  const footerBoxDeclarations = `    font-family: ${paperSurfaceTokens.paperFontStack};
    font-size: ${
      sectionHeadingRuntime.printPdf.fontSizePt
      * paperTypographyRuntime.footerContract.fontSizeRelativeToBody
    }pt;
    color: #000;
    vertical-align: top;
    padding-top: 4.1mm;`
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(title || '英语试题')}</title>
<!-- Font data is browser CSS, not paged-media CSS. Keep it out of Paged.js's
     CSS-tree parser (24-bit offsets cannot address a full OTF bundle). -->
<style data-pagedjs-ignore>
${paperFontCss ?? embeddedPaperFontCss()}
</style>
<style>
${fontRenderingCss}
/* 刀⑤ render-fidelity Chunk B — standard §1: 左右 24mm / 上 ≈21mm.
   Bottom margin is 24mm (not standard-mandated directly). Chromium's margin
   box places the 9pt footer literal ≈17.5mm from the physical bottom when the
   bottom-center content is top-aligned with 4.1mm top padding. */
@page {
  size: A4;
  margin: 21mm 24mm 24mm 24mm;

  @bottom-center {
    content: "${paperTypographyRuntime.footerContract.prefix}" counter(page) "${paperTypographyRuntime.footerContract.pageSuffix}" counter(pages) "${paperTypographyRuntime.footerContract.totalSuffix}";
${footerBoxDeclarations}
  }
}
${footerLabel ? `/* 自带页脚文字的纸（单元练习「必修第一册 Unit 1 · 第 N 页」，BUB-386）：只换页脚文字。
   Paged.js 后一条 @page 的 @bottom-center 整块替换前一条（不按属性层叠），所以字体、字号、位置要再写一遍。 */
@page {
  @bottom-center {
    content: "${cssStringText(footerLabel)} · 第 " counter(page) " 页";
${footerBoxDeclarations}
  }
}
` : ''}
body {
  /* A4 content height minus the largest supported before/after figure gaps.
     The shared flex layout reserves the actual caption height before fitting
     the image; object-fit preserves the source image's aspect ratio. */
  --paper-figure-max-height: calc(${PRINT_PAGE_CONTENT_HEIGHT_PT}pt - 12pt);
  --paper-passage-indent: ${sectionHeadingRuntime.printPdf.passageFirstLineIndentEm}em;
  --paper-seven-baseline: ${sevenChoicesRhythm.targets.printPdf.baselineStepPt}pt;
  --paper-cloze-baseline: ${clozeRhythm.targets.printPdf.baselineStepPt}pt;
  --paper-grammar-fill-baseline: ${grammarFillRhythm.rendererMapping.printPdf.baselineStepPt}pt;
  --paper-bank-label-gap: ${sevenChoicesRhythm.horizontalBankGeometry.rendererMapping.printPdf.labelTextGapEm}em;
  --paper-cloze-label-gap: ${clozeRhythm.horizontalChoiceGeometry.rendererMapping.labelToTextGapEm}em;
  --paper-part-indent: ${sectionHeadingRuntime.printPdf.partHeadingIndentEm}em;
  --paper-part-font: ${paperSurfaceTokens.paperFontStackHeading};
  --paper-section-indent: ${sectionHeadingRuntime.printPdf.sectionHeadingIndentEm}em;
  --paper-section-font: ${sectionHeadingRuntime.printPdf.fontStack};
  --paper-heading-size: ${sectionHeadingRuntime.printPdf.fontSizePt}pt;
  --paper-heading-line-height: ${sectionHeadingRuntime.printPdf.lineHeightPt}pt;
  --paper-section-weight: ${paperTypographyRuntime.visibleWeight.sectionHeading};
  --paper-instruction-indent: ${sectionHeadingRuntime.printPdf.groupInstructionFirstLineIndentEm}em;
  --paper-instruction-weight: ${paperTypographyRuntime.visibleWeight.instruction};
  --paper-application-response-width: ${applicationWritingRhythm.responseGeometry.widthMm}mm;
  --paper-application-response-height: ${applicationWritingRhythm.responseGeometry.heightMm}mm;
  --paper-application-response-padding: ${applicationWritingRhythm.responseGeometry.paddingMm}mm;
  --paper-application-response-margin-top: ${applicationWritingRhythm.rendererMapping.printPdf.responseMarginTopPt}pt;
  --paper-continuation-second-row: ${continuationWritingRhythm.starterGeometry.secondRowStartRatio * 100}%;
  --paper-continuation-response-width: ${continuationWritingRhythm.responseGeometry.widthMm}mm;
  --paper-continuation-response-height: ${continuationWritingRhythm.responseGeometry.heightMm}mm;
  --paper-continuation-response-margin-top: ${continuationWritingRhythm.rendererMapping.printPdf.responseMarginTopPt}pt;
  --paper-continuation-response-padding: ${continuationWritingRhythm.rendererMapping.printPdf.responsePaddingPt}pt;
  --paper-continuation-row-inset: ${continuationWritingRhythm.starterGeometry.rowTopInsetEm}em;
  --paper-continuation-starter-indent: ${continuationWritingRhythm.starterGeometry.firstLineIndentEm}em;
  --paper-continuation-trailing-inset: ${continuationWritingRhythm.starterGeometry.trailingInsetEm}em;
  font-family: ${paperSurfaceTokens.paperFontStack};
  font-size: 10.5pt;
  /* standard §3: the shared Owner-gold runtime fixes the Print/PDF
     baseline at 18pt for 10.5pt body and section-heading text. */
  line-height: ${
    sectionHeadingRuntime.printPdf.lineHeightPt
    / sectionHeadingRuntime.printPdf.fontSizePt
  };
  color: #000;
  margin: 0;
  padding: 0;
}

.paper-header {
  text-align: center;
  margin-bottom: 1.5em;
}

.paper-header h1 {
  font-family: ${paperSurfaceTokens.paperFontStackHeading};
  /* heading-fidelity cut (标准 §2): 卷名「英语」20pt — the standard's
     ONLY size-up heading; every other heading tier stays 10.5pt. */
  font-size: 20pt;
  font-weight: bold;
  margin: 0 0 0.3em;
}

.paper-header .version-label {
  font-size: 11pt;
  color: #555;
}

/* heading-fidelity cut (标准 §2/§4, Locked Decision 2): 部/节共用
   base rule (spacing / break behavior), 字重字体缩进按 --part / --section
   两态拆分 (headingKind.mjs 单源判定) — 层级靠字重与缩进区分, 两态一律
   10.5pt, 不放大字号 (12pt 旧值退场). */
.section-header {
  font-size: ${sectionHeadingRuntime.printPdf.fontSizePt}pt;
  margin-block: 1.2em 0.6em;
  margin-right: 0;
}

.section-header--part {
  padding-left: 0;
}

.section-header--section {
  padding-left: 0;
}

[data-canonical-section-heading-numeric-run] {
  position: relative;
  top: ${sectionHeadingRuntime.printPdf.numericRunBaselineShiftEm}em;
}

.section-header[data-canonical-seven-choices-chrome] {
  margin-bottom: ${sevenChoicesRhythm.visibleGeometryAdjustments.printPdf.singleChromeMarginBottomPt}pt;
}

.section-header[data-canonical-seven-choices-chrome]:has(
  + [data-canonical-seven-choices-chrome]
) {
  margin-bottom: ${sevenChoicesRhythm.visibleGeometryAdjustments.printPdf.adjacentChromeMarginBottomEm}em;
}

.section-header[data-canonical-reading-rhythm-role="part_title"] {
  margin-bottom: 0;
}

.section-header[data-canonical-reading-rhythm-role="part_title"]
  + .section-header[data-canonical-reading-rhythm-role="subsection"] {
  margin-top: ${partToFirstSectionMarginTopPt()}pt;
}

.page-break {
  break-before: page;
}

.question-group {
  margin-bottom: 1em;
}

.question-group[data-canonical-group-type="reading"] {
  margin-bottom: 0;
}

.section-header[data-canonical-cloze-chrome] {
  margin-top: 0;
  margin-bottom: 0;
  line-height: ${clozeRhythm.targets.printPdf.baselineStepPt}pt;
}

.section-header[data-canonical-cloze-rhythm-role="part_title"] {
  margin-top: ${clozeRhythm.targets.printPdf.baselineStepPt}pt;
}

.section-header--part + .section-header--section {
  margin-top: ${partToFirstSectionMarginTopPt()}pt;
}

.reading-meta-instruction[data-canonical-cloze-chrome] {
  margin-top: 0;
  margin-bottom: ${clozeRhythm.targets.printPdf.baselineStepPt / 2}pt;
  line-height: ${clozeRhythm.targets.printPdf.baselineStepPt}pt;
}

.section-header[data-canonical-cloze-rhythm-role="next_section"] {
  margin-top: ${clozeRhythm.targets.printPdf.baselineStepPt}pt;
  margin-bottom: 0;
  line-height: ${clozeRhythm.targets.printPdf.baselineStepPt}pt;
}

.section-header[data-canonical-grammar-fill-chrome] {
  margin-top: 0;
  margin-bottom: 0;
  line-height: ${grammarFillRhythm.rendererMapping.printPdf.baselineStepPt}pt;
}

.section-header[
  data-canonical-grammar-fill-chrome
][data-canonical-cloze-rhythm-role="next_section"] {
  margin-top: ${clozeRhythm.targets.printPdf.baselineStepPt}pt;
}

.reading-meta-instruction[data-canonical-grammar-fill-chrome] {
  margin-top: 0;
  margin-bottom: ${grammarFillRhythm.rendererMapping.printPdf.instructionMarginBottomPt}pt;
  line-height: ${grammarFillRhythm.rendererMapping.printPdf.baselineStepPt}pt;
}

.canonical-grammar-fill-opening {
  break-inside: avoid;
  break-after: avoid;
}

.section-header[data-canonical-grammar-fill-rhythm-role="next_section"] {
  margin-top: ${grammarFillRhythm.rendererMapping.printPdf.followingSectionMarginTopPt}pt;
  margin-bottom: 0;
  line-height: ${grammarFillRhythm.rendererMapping.printPdf.baselineStepPt}pt;
}

.group-meta {
  font-size: 9pt;
  color: #666;
  margin-bottom: 0.5em;
  border-bottom: 1px solid #ddd;
  padding-bottom: 0.3em;
}

/* draft-depassage-letter cut (owner 拍板 2026-07-09): 大题号徽标+题型标签
   ("N、题型（每题 N 分）") — 练习单气质, 比 .group-meta 更醒目 (它是主标,
   group-meta 是源卷归属附注)。heading-fidelity cut: .section-header 的两
   态 (part/section) 均归 10.5pt 后, .group-header 11pt 不再是"半字号区分"
   的下位关系 — 它是 .group-header 自家不属于本刀账上的既有值 (Locked
   Decision 4), 与 .section-header 现值无字号级差含义, 仅历史注记留存。 */
.group-header {
  font-family: ${paperSurfaceTokens.paperFontStackHeading};
  font-size: 11pt;
  font-weight: bold;
  margin: 0.6em 0 0.4em;
}

.group-header[data-canonical-reading-preceding-for] {
  break-after: avoid;
}

.canonical-reading-start {
  break-inside: avoid;
  break-after: avoid;
}

.passage {
  margin: 0.5em 0;
  text-indent: ${sectionHeadingRuntime.printPdf.passageFirstLineIndentEm}em;
}

.passage p {
  margin: 0 0 0.3em;
  text-indent: ${sectionHeadingRuntime.printPdf.passageFirstLineIndentEm}em;
}

.question-group[data-canonical-group-type="sevenChoices"] .passage {
  margin: 0;
}

.question-group[data-canonical-group-type="cloze"] .passage {
  margin: 0;
}

.question-group[data-canonical-group-type="grammarFill"] .passage {
  margin: 0;
}

/* figure-render cut — SW-2: figures never exceed the passage's own
   content width (already ≤162mm/版心, exam-paper-format-standards §1 —
   page margins already cap it, this is just belt-and-suspenders), and
   never split across a page break (§3b 阅读原子不跨页). */
.print-figure {
  margin: 0.5em 0;
  text-align: center;
  text-indent: 0;
  break-inside: avoid;
}

.print-figure img {
  max-width: 100%;
  height: auto;
}

.print-figure-placeholder {
  text-align: center;
  text-indent: 0;
  color: #555;
  border: 1px dashed #999;
  padding: 0.6em 0;
  margin: 0.5em 0 0.3em;
  break-inside: avoid;
}

.question {
  margin: 0.6em 0;
}

.stem {
  margin: 0 0 0.2em;
  text-indent: 0;
}

.stem--canonical {
  display: grid;
}

.qnum {
  font-weight: bold;
}

.question-group[data-canonical-group-type="reading"] .qnum,
.question-group[data-canonical-group-type="reading"] .canonical-options > span {
  font-weight: ${paperTypographyRuntime.visibleWeight.optionText};
}

.question-group[data-canonical-group-type="cloze"] .qnum,
.question-group[data-canonical-group-type="cloze"] [data-canonical-cloze-rhythm-role="choice_label"],
.question-group[data-canonical-group-type="cloze"] [data-canonical-cloze-rhythm-role="choice_text"] {
  font-weight: ${clozeRhythm.horizontalChoiceGeometry.rendererMapping.visibleWeight};
}

.options-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 2em;
  margin: 0.2em 0 0.2em 2em;
}

.options-grid span {
  display: block;
}

.options-list {
  margin: 0.2em 0 0.2em 2em;
}

.options-list p {
  margin: 0.1em 0;
}

.canonical-option-bank {
  margin: 0.4em 0 0.6em 2em;
}

.canonical-option-bank-item {
  margin: 0.1em 0;
  break-inside: avoid;
}

.canonical-option-bank-region[data-canonical-bank-heading-state] {
  font-size: 10.5pt;
  line-height: ${sevenChoicesRhythm.targets.printPdf.baselineStepPt}pt;
}

.canonical-option-bank-region[data-canonical-bank-heading-state] .canonical-option-bank {
  margin: 0 0 0 ${sevenChoicesRhythm.horizontalBankGeometry.rendererMapping.printPdf.bankInsetEm}em;
}

.canonical-option-bank-region[data-canonical-bank-heading-state="absent"] .canonical-option-bank {
  padding-top: ${sevenChoicesRhythm.targets.printPdf.baselineStepPt}pt;
}

.canonical-option-bank-heading {
  margin: 0 0 0 ${sevenChoicesRhythm.horizontalBankGeometry.rendererMapping.printPdf.bankInsetEm}em;
  line-height: ${sevenChoicesRhythm.targets.printPdf.baselineStepPt}pt;
  break-after: avoid;
}

${readingLayoutCss}
${paperLayoutCss}${items.some(item => item.detail.groupType === 'errorCorrection') ? `\n${errorCorrectionLayoutCss}` : ''}${sections.some(html => html.includes('<div class="figure-block"')) ? `\n${figureBlockCss}` : ''}

/* Print calibration and page breaks only; layout is shared with PaperSurface. */
.canonical-reading-body,
.canonical-reading-subtitle,
.canonical-reading-title {
  font-size: ${readingPassageLetterTypography.fontSizePt}pt;
  line-height: ${readingPassageLetterTypography.lineHeightPt}pt;
}

.canonical-reading-passage-letter {
  margin: ${readingPassageLetterTypography.marginBeforePt}pt 0 ${readingPassageLetterTypography.marginAfterPt}pt;
  padding: 0;
  font-size: ${readingPassageLetterTypography.fontSizePt}pt;
  line-height: ${readingPassageLetterTypography.lineHeightPt}pt;
  font-weight: ${readingPassageLetterTypography.fontWeight};
  text-align: center;
  break-after: avoid;
}

.canonical-reading-body {
  text-indent: ${sectionHeadingRuntime.printPdf.passageFirstLineIndentEm}em;
}

.canonical-reading-table {
  break-inside: avoid;
}

.canonical-reading-table td {
  padding: 0 4pt;
  border: 0.5pt solid #000;
}

.canonical-reading-table-media {
  width: min(100%, calc(var(--canonical-media-width-ratio) * 100cqw));
}

.canonical-reading-figure {
  break-inside: avoid;
}

/* Paged.js can move a figure with its following table while leaving the source
 * heading behind. Keep only that heading/figure pair atomic, not the passage. */
.canonical-reading-heading-figure {
  break-inside: avoid;
  page-break-inside: avoid;
}

.canonical-reading-figure[data-canonical-media-spacing-before="compact"] {
  margin-top: 3pt;
}

.canonical-reading-figure[data-canonical-media-spacing-before="normal"] {
  margin-top: 6pt;
}

.canonical-reading-figure[data-canonical-media-spacing-after="compact"] {
  margin-bottom: 3pt;
}

.canonical-reading-figure[data-canonical-media-spacing-after="normal"] {
  margin-bottom: 6pt;
}

.canonical-reading-figure img {
  width: min(100%, calc(var(--canonical-media-width-ratio) * 100cqw));
}

.canonical-reading-figure figcaption {
  color: #555;
  font-size: 9pt;
}

/* 阅读细线框：共享约定，不为单卷改。权威 exam-paper-format-standards.md §3c */
.canonical-reading-framed-columns {
  gap: 6pt;
  margin: 6pt 0;
  break-inside: avoid;
  page-break-inside: avoid;
}

.canonical-reading-framed-column {
  padding: 4pt 6pt;
  border: 0.5pt solid #000;
}

.canonical-reading-framed-column .canonical-reading-table {
  margin-top: 7pt;
}

.canonical-reading-framed-column .canonical-reading-table td {
  padding: 3pt 0;
  line-height: 16pt;
}

.canonical-reading-framed-column .canonical-reading-table td:first-child {
  padding-right: 12pt;
}

.canonical-reading-framed-column .canonical-reading-table + .canonical-reading-body {
  margin-top: 9pt;
}

.canonical-reading-column-heading {
  margin: 0 0 4pt;
  font-size: ${readingPassageLetterTypography.fontSizePt}pt;
  line-height: ${readingPassageLetterTypography.lineHeightPt}pt;
}


.options-inline {
  margin: 0.2em 0 0.2em 2em;
}

.options-inline span {
  margin-right: 2em;
}

.options-inline--numbered .qnum {
  margin-right: 0.6em;
}

.question-group[data-canonical-group-type="cloze"]
  .options-inline--numbered
  .qnum {
  margin-right: 0;
}

.canonical-options {
  width: 438.2pt;
  vertical-align: top;
}

.question > .canonical-options {
  margin: 0.2em 0 0.2em 2em;
}

.question-group[data-canonical-group-type="reading"] .canonical-reading + .question {
  margin-top: 0;
  padding-top: 18pt;
}

.question-group[data-canonical-group-type="reading"] .question,
.question-group[data-canonical-group-type="reading"] .stem,
.question-group[data-canonical-group-type="reading"] .question > .canonical-options,
.question-group[data-canonical-group-type="reading"] .answer,
.question-group[data-canonical-group-type="reading"] .answer p {
  margin-top: 0;
  margin-bottom: 0;
}

.question-group[data-canonical-group-type="reading"] .answer,
.question-group[data-canonical-group-type="reading"] .question > .canonical-options {
  margin-left: ${abcdLayoutRules.questionStemAndOuterOptionBlockStartTwip / 20}pt;
}

.question-group[data-canonical-group-type="reading"] .answer {
  font-size: 10.5pt;
}

.reading-meta-instruction {
  margin: -5.4pt 0 6.75pt;
  line-height: ${paperSurfaceTokens.paperLineHeight};
  text-indent: ${sectionHeadingRuntime.printPdf.groupInstructionFirstLineIndentEm}em;
  font-weight: ${paperTypographyRuntime.visibleWeight.instruction};
}

.reading-meta-instruction[data-canonical-seven-choices-rhythm-role="meta_instruction"] {
  margin: -6.3pt 0 4.5pt;
}

@media print {
  .reading-meta-instruction[data-canonical-seven-choices-rhythm-role="meta_instruction"] {
    padding-top: 1.5pt;
  }
}

.section-header[data-canonical-reading-following-for] {
  margin-top: 16.875pt;
}

.section-header[data-canonical-seven-choices-following-for] {
  margin-top: ${sevenChoicesRhythm.targets.printPdf.baselineStepPt}pt;
}

.question-group[data-canonical-group-type="sevenChoices"] .question,
.question-group[data-canonical-group-type="sevenChoices"] .answer,
.question-group[data-canonical-group-type="sevenChoices"] .answer p {
  margin-top: 0;
  margin-bottom: 0;
}

.question-group[data-canonical-group-type="sevenChoices"] .answer {
  margin-left: 21pt;
  font-size: 10.5pt;
  line-height: ${sevenChoicesRhythm.targets.printPdf.baselineStepPt}pt;
}

.question-group[data-canonical-group-type="cloze"] .passage + .question {
  padding-top: ${clozeRhythm.targets.printPdf.baselineStepPt}pt;
}

.question-group[data-canonical-group-type="cloze"] .question,
.question-group[data-canonical-group-type="cloze"] .options-inline,
.question-group[data-canonical-group-type="cloze"] .answer,
.question-group[data-canonical-group-type="cloze"] .answer p {
  margin-top: 0;
  margin-bottom: 0;
  line-height: ${clozeRhythm.targets.printPdf.baselineStepPt}pt;
}

.question-group[data-canonical-group-type="cloze"] .answer {
  margin-left: ${clozeRhythm.horizontalChoiceGeometry.rendererMapping.questionLabelWidthPt}pt;
  font-size: 10.5pt;
}

.question-group[data-canonical-group-type="cloze"] .canonical-options > span {
  margin-right: 0;
}

.question-group[data-canonical-group-type="cloze"] [data-canonical-cloze-rhythm-role="choice_label"],
.question-group[data-canonical-group-type="cloze"] [data-canonical-cloze-rhythm-role="choice_text"] {
  min-width: 0;
  margin-right: 0;
}

.question-group[data-canonical-group-type="cloze"] [data-canonical-cloze-rhythm-role="choice_label"] {
  white-space: nowrap;
}

.question-group[data-canonical-group-type="grammarFill"] .question,
.question-group[data-canonical-group-type="grammarFill"] .answer,
.question-group[data-canonical-group-type="grammarFill"] .answer p {
  margin: 0;
  line-height: ${grammarFillRhythm.targets.printPdf.baselineStepPt}pt;
}

.question-group[data-canonical-group-type="grammarFill"] .answer {
  font-size: 10.5pt;
}

.options-inline--canonical {
  display: grid;
  grid-template-columns: 21pt 438.2pt;
  margin-left: 0;
  width: 459.2pt;
}

.question-group[data-canonical-group-type="cloze"] .options-inline--canonical {
  grid-template-columns:
    ${clozeRhythm.horizontalChoiceGeometry.rendererMapping.questionLabelWidthPt}pt
    ${clozeRhythm.horizontalChoiceGeometry.rendererMapping.rowWidthPt - clozeRhythm.horizontalChoiceGeometry.rendererMapping.questionLabelWidthPt}pt;
  width: ${clozeRhythm.horizontalChoiceGeometry.rendererMapping.rowWidthPt}pt;
}

.question-group[data-canonical-group-type="cloze"] .options-inline--canonical[data-cloze-proportional] {
  /* Override the fixed generic option row: preserve the qnum/A join while
     the four reference track proportions fill this edition's passage width. */
  grid-template-columns:
    ${clozeRhythm.horizontalChoiceGeometry.rendererMapping.questionLabelWidthPt}pt
    minmax(0, 1fr);
  width: 100%;
}

.options-inline--canonical > .canonical-options {
  margin-right: 0;
}

.canonical-options--one_column > span {
  display: block;
}

/* standard §3b 分页纪律(owner 2026-07-08):段落可跨页;单个小题不拆;
   标题不落页尾;写作框整框不拆。 */
.question {
  break-inside: avoid;
}

.question[data-canonical-reading-last-question-for] {
  break-after: avoid;
}

.section-header,
.group-meta,
.group-header {
  break-after: avoid;
}

.answer {
  margin: 0.2em 0 0.2em 2em;
  font-size: 9.5pt;
  color: #333;
}

.answer p {
  margin: 0.1em 0;
}

.teacher-official-model-answer {
  margin: 9pt 0 0;
  font-size: 10pt;
  line-height: 1.55;
}

.teacher-official-model-answer h4 {
  margin: 0 0 4.5pt;
  font-size: 10.5pt;
}

.teacher-official-model-answer p {
  margin: 0 0 4.5pt;
  text-indent: 2em;
}

.teacher-official-model-answer p:empty {
  display: none;
}

.explanation {
  color: #555;
}

/* standard §6 — 挖空: 定长下划线 + 题号居中于线上, 线不得跨行断开.
   七选五 ≈4.6em (10.5pt 下 ≈48pt/17mm); 完形/语法填空 ≈3.3em (≈35pt/12mm). */
.print-blank-unit {
  white-space: ${sharedInlineBlankRuling.whiteSpace};
}

.print-blank-unit[data-canonical-grammar-fill-unit] {
  display: inline-grid;
  grid-template-columns: ${activeGrammarFillRhythm.blankGeometry.widthEm}em max-content;
  column-gap: ${activeGrammarFillRhythm.promptGeometry.gapEm}em;
  align-items: baseline;
  break-inside: avoid;
  text-align: left;
  text-indent: 0;
  vertical-align: baseline;
}

.print-blank-unit[data-canonical-grammar-fill-unit] > :where(.print-blank) {
  margin-left: 0;
  margin-right: 0;
}

.print-blank-unit[data-canonical-grammar-fill-unit] > :where(.print-blank-hint) {
  display: block;
  justify-self: start;
  margin-left: 0;
  text-align: left;
  text-indent: 0;
}

.print-blank {
  display: inline-block;
  white-space: ${sharedInlineBlankRuling.whiteSpace};
  background: ${cssBackgroundForBlankRuling(sharedInlineBlankRuling)};
  text-align: ${sharedInlineBlankRuling.numberAlignment};
  line-height: 1.05;
  vertical-align: baseline;
  margin: 0 0.15em;
  /* inline-block 会继承段落首行缩进并作用于自身首行，把题号推出横线（owner QA 实测撞字），必须归零 */
  text-indent: 0;
}

.print-blank--short { width: ${clozeRhythm.blankGeometry.widthEm}em; }
.print-blank--seven { width: ${paperBlankRuling.sevenChoices.width}; }

/* New presentation overrides the historical margin/two-track rules above:
   external gaps belong to source text; an absent hint contributes no geometry. */
.print-blank-unit[data-blank-spacing="source-text"] > .print-blank {
  margin-left: 0;
  margin-right: 0;
  position: relative;
  /* A real PDF stroke avoids background-rectangle pixel snapping. The SVG
     is out of flow and ends at the existing blank bottom; no baseline lift. */
  background: none;
}

.print-blank-rule {
  position: absolute;
  left: 0;
  bottom: 0;
  width: 100%;
  height: ${sharedInlineBlankRuling.printLineWidthPt * 6}pt;
  overflow: visible;
  pointer-events: none;
}

.print-blank-unit[data-blank-spacing="source-text"][data-canonical-grammar-fill-unit][data-blank-hint="absent"] {
  grid-template-columns: ${activeGrammarFillRhythm.blankGeometry.widthEm}em;
  column-gap: 0;
}

.print-blank-num {
  display: inline-block;
  line-height: 1.05;
}

${grammarFillGeometryFixtureCss}

/* standard §8 — 写作答题区: 应用文/读后续写各一个细边框素框, 框内无横线/提示行.
   writing-box-starters (owner 拍板 2026-07-16): 读后续写框内印两句段首语,
   各在自己段落的起笔位置(第一句贴框顶内衬, 第二句在框高 50% 处), position:
   relative 承载子行的 absolute 定位; 应用文框维持空框(无 starter 子元素时
   与刀前字节一致)。 */
.writing-answer-box {
  --writing-box-rule: 0.5pt;
  /* Empty writing space has no text nodes for Paged.js to carry to a next
     fragment. Move the complete fixed-size box rather than clipping it. */
  break-inside: avoid;
  page-break-inside: avoid;
  border: 0;
  background:
    linear-gradient(#000, #000) top / 100% var(--writing-box-rule) no-repeat,
    linear-gradient(#000, #000) bottom / 100% var(--writing-box-rule) no-repeat,
    linear-gradient(#000, #000) left / var(--writing-box-rule) 100% no-repeat,
    linear-gradient(#000, #000) right / var(--writing-box-rule) 100% no-repeat;
  margin: 1em auto 0;
  position: relative;
}

.canonical-application-response {
  --writing-box-rule: ${applicationWritingRhythm.responseGeometry.printBorderPt}pt;
  /* Must come after the .writing-answer-box 'margin: 1em auto 0' shorthand so
     this 9pt longhand wins the cascade at equal specificity (0,1,0); the early
     paperLayout.css longhand loses to the later shorthand. Do not dedupe
     against the paperLayout.css rule — source order is load-bearing here. */
  margin-top: var(--paper-application-response-margin-top);
}

[data-canonical-writing-chrome-role] {
  font-size: 10.5pt;
  line-height: ${paperSurfaceTokens.paperLineHeight};
  break-after: avoid;
}

[data-canonical-writing-chrome-role="part_heading"] {
  margin: 0;
}

[data-canonical-writing-chrome-role="part_heading"]
  + [data-canonical-writing-chrome-role="section_heading"] {
  margin-top: ${partToFirstSectionMarginTopPt()}pt;
}

[data-canonical-writing-chrome-role="section_heading"] {
  margin: 0 0 9pt;
}

[data-canonical-writing-chrome-role="part_heading"]
  + [data-canonical-writing-chrome-role="section_heading"] {
  margin-top: ${partToFirstSectionMarginTopPt()}pt;
}

@media print {
  .section-header[data-canonical-part-first-section],
  [data-canonical-writing-chrome-role="section_heading"][
    data-canonical-part-first-section
  ] {
    margin-top: ${partToFirstSectionMarginTopPt({ printPdf: true })}pt;
  }
}

[data-canonical-writing-chrome-role="instruction"] {
  margin: 0 0 9pt;
}

.canonical-continuation-response {
  --writing-box-rule: ${continuationWritingRhythm.responseGeometry.printBorderPt}pt;
}

.canonical-application-given p,
.canonical-application-given {
  margin: 0;
}

${items.some((item) => item.detail.groupType === 'listening') ? `.options-grid--listening {
  overflow-wrap: anywhere;
}` : ''}

.canonical-application-prompt p[data-canonical-application-notice] {
  margin-top: ${applicationWritingRhythm.rendererMapping.printPdf.noticeMarginTopPt}pt;
  text-align: left;
  text-indent: 0;
}

.canonical-application-notice-line--instruction {
  margin-left: 2em;
}

.canonical-application-prompt p {
  margin-bottom: ${applicationWritingRhythm.rendererMapping.printPdf.promptParagraphGapPt}pt;
}

.canonical-application-prompt {
  margin-top: ${applicationWritingRhythm.rendererMapping.printPdf.sectionToPromptGapPt}pt;
}

.canonical-application-instruction--part_heading,
.canonical-application-instruction--section_heading {
  margin-bottom: ${applicationWritingRhythm.rendererMapping.printPdf.pageBlockGapPt}pt;
}

.canonical-application-instruction--part_heading[data-canonical-grammar-fill-following-for] {
  margin-top: ${grammarFillRhythm.rendererMapping.printPdf.followingSectionMarginTopPt}pt;
}

.canonical-continuation-chrome {
  break-inside: avoid;
  page-break-inside: avoid;
}

.canonical-continuation-instruction--section_heading {
  margin-bottom: ${continuationWritingRhythm.rendererMapping.printPdf.sectionToInstructionGapPt}pt;
}

.canonical-continuation-instruction--instruction {
  margin-bottom: 0;
}

.canonical-continuation-material {
  margin-top: ${continuationWritingRhythm.rendererMapping.printPdf.instructionToMaterialGapPt}pt;
}

${isTeacher ? `
.question-group[data-canonical-group-type="continuation"] {
  break-before: page;
}
` : ''}

/* Exam density: tighter */
.exam .passage p { margin-bottom: 0.2em; }
.exam .question { margin: 0.4em 0; }
.exam .group-meta { display: none; }

/* Handout density: more spacing */
.handout .passage p { margin-bottom: 0.4em; }
.handout .question { margin: 0.8em 0; }

.exam .question-group[data-canonical-group-type="reading"] .question,
.handout .question-group[data-canonical-group-type="reading"] .question {
  margin: 0;
}

.exam .question-group[data-canonical-group-type="reading"] .canonical-reading + .question,
.handout .question-group[data-canonical-group-type="reading"] .canonical-reading + .question {
  margin-top: 0;
}
${hasContentBlocks ? CONTENT_BLOCK_PRINT_CSS : ''}${nameLine && !isTeacher ? PRINT_NAME_LINE_CSS : ''}</style>
</head>
<body class="${densityClass} paper-print">
${canonicalListeningOwnsOpening ? `<header class="canonical-paper-opening" data-canonical-paper-opening>${coverTitleHtml(canonicalConsumption, title, listeningOpening.title)}<div class="canonical-paper-cover-notices" data-canonical-cover-notices><strong>注意事项：</strong>${coverNoticesHtml}</div></header>` : canonicalWritingChromeOwnsDocument ? '' : `
<div class="paper-header">
  <h1>${escapeHtml(title || '英语试题')}</h1>
  ${versionLabel ? `<p class="version-label">${escapeHtml(versionLabel)}</p>` : ''}${nameLine && !isTeacher ? `\n  ${printNameLineHtml()}` : ''}
</div>`}
${sections.join('\n')}
</body>
</html>`
}
