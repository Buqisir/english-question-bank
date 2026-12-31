/**
 * Paper Asset V1 — Official TypeScript contract for the whole-paper asset schema.
 *
 * This file defines types only. It does NOT wire into runtime UI in C6a-1.
 * Import unit = whole paper. PaperSurface target = full English exam standard layout.
 */

import type { ContinuationAnalysis, ContinuationAnalysisV3 } from './continuationAnalysis.ts'
import type { ApplicationReviewCard } from '../../../shared/writing/applicationReviewCard.mjs'

export type {
  ContinuationAnalysis,
  ContinuationAnalysisV1,
  ContinuationAnalysisV2,
  ContinuationAnalysisV3,
} from './continuationAnalysis.ts'
export {
  isNarrativeContinuationAnalysis,
  isNarrativeContinuationWritingAnalysis,
} from './continuationAnalysis.ts'

// ─── Top-Level ──────────────────────────────────────────────────────────────────

export type PaperAssetV1 = {
  schemaVersion: 'paper-asset-v1'
  paper: PaperAssetPaper
  sources: PaperAssetSources
  layoutTree: PaperLayoutTree
  content: PaperContent
  answerKey: AnswerKey
  analysis: PaperAnalysis
}

// ─── Paper Metadata ─────────────────────────────────────────────────────────────

export type PaperAssetPaper = {
  paperId: string
  title: string
  subject: string
  source: string
  assetVersion: number
  status: 'draft' | 'published'
}

// ─── Sources ────────────────────────────────────────────────────────────────────

export type PaperAssetSources = {
  primarySourceType: 'docx' | 'pdf' | 'image' | 'analyzed-package'
  docx?: PaperSourceDocx
  provenance?: {
    kind: 'external_analyzed_package'
    reviewState: 'owner_review_required'
    manifest: Record<string, unknown>
    members: Array<Record<string, unknown>>
  }
}

export type PaperSourceDocx = {
  fileName: string
  sha256: string
  sourcePath: string
  extractedTextSummary?: string
  sourceNote?: string
}

// ─── Layout Tree ────────────────────────────────────────────────────────────────

export type PaperLayoutTree = {
  parts: PaperLayoutPart[]
}

export type PaperLayoutPart = {
  partId: string
  title: string
  sections: PaperLayoutSection[]
}

export type PaperLayoutSection = {
  sectionId: string
  title: string
  groups: PaperLayoutGroupRef[]
}

export type PaperLayoutGroupRef = {
  groupId: string
  title?: string
}

// ─── Content ────────────────────────────────────────────────────────────────────

export type PaperContent = {
  blocks: PaperContentBlock[]
  groups: Record<string, PaperContentGroup>
  questions: Record<string, PaperContentQuestion>
  blanks?: Record<string, PaperContentBlank>
  writingTasks?: Record<string, PaperWritingTask>
}

// ─── Content Blocks (semantic paper-order blocks) ───────────────────────────────

export type PaperContentBlock =
  | PaperBlockNotice
  | PaperBlockPartHeading
  | PaperBlockSectionHeading
  | PaperBlockInstruction
  | PaperBlockExampleQuestion
  | PaperBlockQuestionRange
  | PaperBlockGroup
  | PaperBlockAnswerBox
  | PaperBlockPageBreakHint

export type PaperBlockNotice = {
  type: 'notice'
  text: string
}

export type PaperBlockPartHeading = {
  type: 'partHeading'
  partId: string
  text: string
}

export type PaperBlockSectionHeading = {
  type: 'sectionHeading'
  sectionId: string
  text: string
}

export type PaperBlockInstruction = {
  type: 'instruction'
  instructionId?: string
  text: string
}

export type PaperBlockExampleQuestion = {
  type: 'exampleQuestion'
  text: string
}

export type PaperBlockQuestionRange = {
  type: 'questionRange'
  groupId: string
  startQuestion: number
  endQuestion: number
}

export type PaperBlockGroup = {
  type: 'group'
  groupId: string
}

export type PaperBlockAnswerBox = {
  type: 'answerBox'
  writingTaskId?: string
  label?: string
}

export type PaperBlockPageBreakHint = {
  type: 'pageBreakHint'
}

// ─── Content Group ──────────────────────────────────────────────────────────────

export type PaperContentGroup = {
  groupId: string
  groupType: 'reading' | 'cloze' | 'sevenChoices' | 'grammarFill' | 'listening' | 'writing'
  title: string
  questionIds: string[]
  blankIds?: string[]
  writingTaskId?: string
  passage?: PaperPassage
  optionBank?: PaperOptionBankItem[]
  clozeText?: string
  grammarText?: string
}

export type PaperPassage = {
  paragraphs: PaperParagraph[]
}

export type PaperParagraph = {
  paragraphId: string
  text: string
}

export type PaperOptionBankItem = {
  label: string
  text: string
}

// ─── Content Question ───────────────────────────────────────────────────────────

export type PaperContentQuestion = {
  questionId: string
  questionNo: number
  groupId: string
  stem: string
  options?: PaperQuestionOption[]
  blankId?: string
}

export type PaperQuestionOption = {
  label: string
  text: string
}

// ─── Content Blank ──────────────────────────────────────────────────────────────

export type PaperContentBlank = {
  blankId: string
  groupId: string
  questionId: string
  position?: string
  prompt?: string
}

// ─── Writing Task ───────────────────────────────────────────────────────────────

export type PaperWritingTask = {
  writingTaskId: string
  groupId: string
  taskType: 'application' | 'continuation'
  title: string
  instruction: string
  wordCountTarget?: number
  continuationStarters?: string[]
  materialText?: string
  officialModelAnswer?: string
  // I7: application given 上下格式/title rendered inside the answer box — `top`
  // (salutation/opening or a given title) and `bottom` (closing/signature).
  // Absent when the paper gives no skeleton.
  applicationGiven?: { top: string[]; bottom: string[] }
}

// ─── Answer Key ─────────────────────────────────────────────────────────────────

export type AnswerKey = {
  answers: Record<string, AnswerKeyEntry>
}

export type AnswerKeyEntry = {
  questionId: string
  questionNo: number
  answer: string
  score?: number
  note?: string
}

// ─── Analysis (future shape, kept empty/meta-only in C6a-1) ─────────────────────

export type PaperAnalysis = {
  meta?: AnalysisMeta
  groups?: Record<string, GroupAnalysis>
  questions?: Record<string, QuestionAnalysis>
}

export type AnalysisMeta = {
  generatedBy: 'external-ai' | 'human'
  model?: string
  promptVersion?: string
  reviewedBy?: string
  reviewedAt?: string
}

// ─── Writing Analysis ───────────────────────────────────────────────────────────

export type WritingAnalysis = ApplicationWritingAnalysis | ContinuationWritingAnalysis

export type ApplicationWritingAnalysis = {
  taskType: 'application'
  modelAnswer?: string
  officialModelAnswer?: string
  reviewCard?: ReviewCard
  applicationAnalysis?: ApplicationAnalysisV4
  highlightExpressions?: HighlightExpression[]
}

export type ReviewCard = ApplicationReviewCard

export type ApplicationQuoteNote = { quote: string; explain: string }

export type ApplicationPointMapEntry = { point: string; quote: string }

/** V4 application analysis. When present, `modelAnswer` equals `standard.essay`. */
export type ApplicationAnalysisV4 = {
  schemaVersion: 'application-analysis-v4'
  taskCard: {
    taskRequires: string[]
    thisEssayChooses: string
    basics?: { form: string; personTense: string; readerTone: string; goal: string }
  }
  standard: {
    essay: string
    pointMap: ApplicationPointMapEntry[]
    notes: { paragraph: number; role: string; items: ApplicationQuoteNote[] }[]
    expressions: { expression: string; function: string }[]
  }
  advanced: {
    essay: string
    pointMap: ApplicationPointMapEntry[]
    beyondStandard: ApplicationQuoteNote[]
  }
}

export type ContinuationWritingAnalysis =
  | ContinuationWritingAnalysisV1
  | ContinuationWritingAnalysisLegacy

export type ContinuationWritingAnalysisV1 = {
  taskType: 'continuation'
  modelAnswer?: string
  officialModelAnswer?: string
  continuationAnalysis: ContinuationAnalysis | ContinuationAnalysisV3
}

export type ContinuationWritingAnalysisLegacy = {
  taskType: 'continuation'
  modelAnswer?: string
  officialModelAnswer?: string
  continuationDesign: ContinuationDesign
  highlightExpressions: HighlightExpression[]
}

export type ContinuationDesign = {
  theme: string
  paragraphs: [string, string]
}

export type HighlightExpression = {
  text: string
  note: string
}

// ─── Group Analysis ─────────────────────────────────────────────────────────────

export type GroupAnalysis = {
  overview?: string
  discourseStructure?: DiscourseStructure
  writing?: WritingAnalysis
}

export type DiscourseStructure = {
  summary: string
  paragraphs: DiscourseStructureParagraph[]
}

export type DiscourseStructureParagraph = {
  paragraphId: string
  summary: string
  function: string
}

// ─── Question Analysis (Reading Choice) ─────────────────────────────────────────

export type QuestionAnalysis = ReadingChoiceAnalysis

export type ReadingChoiceAnalysis = {
  skill: SkillClassification
  questionFocus: string
  stemTranslationZh: string
  optionAnalysis: OptionAnalysisItem[]
  locationParaphrases: LocationParaphrase[]
}

export type SkillClassification = {
  primary: ReadingSkillPrimary
  secondary?: 'inference'
}

export type ReadingSkillPrimary =
  | 'detail'
  | 'inference'
  | 'mainIdea'
  | 'wordMeaning'
  | 'authorPurpose'
  | 'attitude'
  | 'title'
  | 'structure'

// ─── Option Analysis ────────────────────────────────────────────────────────────

export type OptionAnalysisItem = {
  label: string
  optionTranslationZh: string
  status: 'correct' | 'wrong'
  evidence?: Array<CorrectOptionEvidence | FigureEvidence>
  trap?: TrapDiagnosis
  trapEvidence?: TrapEvidenceItem[]
}

/** 「见图」（BUB-655）：答案只在图里，不引原文，写明哪张图、看图上哪里。 */
export type FigureEvidence = {
  role: 'primary' | 'supporting'
  mediaId: string
  figureZh: string
  lookZh: string
}

export type CorrectOptionEvidence = {
  role: 'primary' | 'supporting'
  paragraphId: string
  quote: string
  anchor?: string
}

// ─── Trap Diagnosis ─────────────────────────────────────────────────────────────

export type TrapDiagnosis =
  | SourceLexicalTrap
  | PolarityReversal
  | ScopeShift
  | EntityMismatch
  | UnsupportedClaim

export type TrapPrimaryType =
  | 'sourceLexicalTrap'
  | 'polarityReversal'
  | 'scopeShift'
  | 'entityMismatch'
  | 'unsupportedClaim'

/**
 * r2-trap-audit — 摘牌机制（纯增量字段，2026-07-16）。机审判定为
 * 机器可证伪的坏数据打上的显示门控标记：`badge`＝定性标签贴错但解释
 * 仍可用（面板隐藏类型徽章/兼有/细分，解释文案照显）；`row`＝子结构
 * 坏死无可用解释（面板整行不显、讲评文本跳过该项）。本刀只摘牌不改
 * 判——`primaryType`/解释文本本身绝不因这个字段而改写。
 */
export type TrapSuspensionLevel = 'badge' | 'row'

export type TrapSuspension = {
  level: TrapSuspensionLevel
  reason: string
  suspendedAt: string
}

export type SourceLexicalTrap = {
  primaryType: 'sourceLexicalTrap'
  secondaryType?: Exclude<TrapPrimaryType, 'sourceLexicalTrap'>
  sourceText: string
  optionText: string
  matchType: 'exact' | 'wordFamily'
  relationNote: string
  suspension?: TrapSuspension
}

export type PolarityReversalSubtype =
  | 'oppositeAction'
  | 'oppositeAttitude'
  | 'oppositeTrend'
  | 'causeEffectReversal'
  | 'timeOrderReversal'
  | 'negationReversal'

export type PolarityReversal = {
  primaryType: 'polarityReversal'
  secondaryType?: Exclude<TrapPrimaryType, 'polarityReversal'>
  subtype: PolarityReversalSubtype
  sourceQuote: string
  sourceHighlight: string
  optionText: string
  optionHighlight: string
  explanation: string
  suspension?: TrapSuspension
}

export type ScopeShiftSubtype =
  | 'overgeneralization'
  | 'overstatement'
  | 'understatement'
  | 'conditionRemoved'

export type ScopeShift = {
  primaryType: 'scopeShift'
  secondaryType?: Exclude<TrapPrimaryType, 'scopeShift'>
  subtype: ScopeShiftSubtype
  sourceQuote: string
  sourceHighlight: string
  optionText: string
  optionHighlight: string
  explanation: string
  suspension?: TrapSuspension
}

export type EntityMismatch = {
  primaryType: 'entityMismatch'
  secondaryType?: Exclude<TrapPrimaryType, 'entityMismatch'>
  sourceQuote: string
  sourceEntity: string
  optionText: string
  optionEntity: string
  explanation: string
  suspension?: TrapSuspension
}

export type UnsupportedClaim = {
  primaryType: 'unsupportedClaim'
  secondaryType?: Exclude<TrapPrimaryType, 'unsupportedClaim'>
  claim: string
  explanation: string
  suspension?: TrapSuspension
}

// ─── Trap Evidence ──────────────────────────────────────────────────────────────

export type TrapEvidenceItem = {
  paragraphId: string
  quote: string
  anchor?: string
}

// ─── Location Paraphrase ────────────────────────────────────────────────────────

export type LocationParaphrase = {
  sourceText: string
  sourceRole: 'stem' | 'correctOption'
  targetText: string
  targetParagraphId: string
  relationType: 'locationCue' | 'paraphrase' | 'wordFamily' | 'calculation'
  note: string
  /** 题干定位：原文里对应的那几个词（和题干写法不同时才有，readingLocate.mjs 校验过是 targetText 里的原词）。 */
  targetCue?: string
  /** 题干定位：题干那几个词的中文意思（写法不同时才有）。 */
  sourceZh?: string
  /** 题干定位：targetCue 在这里的中文意思。 */
  targetCueZh?: string
  /** 题干定位：正确项原文依据里答案所在的那一段原文。 */
  answerText?: string
}
