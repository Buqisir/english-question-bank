export type Difficulty = 'low' | 'medium' | 'high'

export type SourceType = 'real_exam' | 'mock_exam' | 'self_made' | 'other'

export type GroupType =
  | 'reading'
  | 'cloze'
  | 'seven_choices'
  | 'grammar_cloze'
  | 'writing'
  | 'continuation'
  | 'listening'
  | 'other'

export type VersionType = 'student' | 'teacher'

export type QuestionGroupCard = {
  id: string
  title: string
  source: string
  sourceType: SourceType
  year: number
  month?: number | null
  region: string
  paperName: string
  section: string
  passageTitle: string
  summary: string
  groupType: GroupType
  questionCount: number
  difficulty: Difficulty
  tags: string[]
  topicLabels: TopicLabel[]
  hit: string
  answerPreview: string
  defaultScore: number
  /** Current published paper with a browsable projection; open/export revalidate its content. */
  canonicalPaperId?: string | null
  canonicalPublishedAt?: string | null
  paperUnavailableReason?: string | null
  hasPaperSurfaceAnalysis?: boolean
  paperSurfaceHref?: string | null
  paperSurfaceLabel?: string | null
  canAddToDraftPaper: boolean
  draftPaperButtonState: 'add' | 'in_current_draft' | 'disabled'
  currentDraftPaperId: string | null
  printUnavailableReason: string | null
  /** Read-only import time from sources.created_at. Additive; absent on paper-asset-only cards. */
  importedAt?: string
}

export type TopicLabel = {
  id?: string
  label: string
  theme: string
  themeGroup: string
  subtopic: string
  source?: string
  reason?: string
  confidence?: number
  createdAt?: string
  updatedAt?: string
}

export type QuestionOption = {
  id: string
  label: string
  content: string
  displayOrder: number
}

export type QuestionDetail = {
  id: string
  questionNo: string
  questionType: string
  stem: string
  answer: string
  explanation: string
  difficulty: Difficulty
  aiDifficultyScore?: number | null
  teacherDifficulty?: number | null
  difficultyOverrideReason?: string
  difficultyOverrideNote?: string
  difficultyTaggedAt?: string
  score: number
  displayOrder: number
  note: string
  options: QuestionOption[]
}

export type QuestionGroupDetail = QuestionGroupCard & {
  /** Bank-backed edit/delete support; independent of print readiness and user role. */
  canEdit: boolean
  instruction: string
  note: string
  sourceDetail: {
    id: string
    publisher: string
    originalUrl: string
    fileRef: string
    note: string
  }
  passage: {
    id: string
    title: string
    materialText: string
    summary: string
    theme: string
    discourseType: string
    wordCount: number | null
    note: string
  }
  questions: QuestionDetail[]
  readingParseResult?: ReadingParseQuestionGroupResult | null
  readingVerifyResult?: VerifyQuestionGroupResult | null
  clozeParseResult?: ClozeParseQuestionGroupResult | null
  sevenChoicesParseResult?: SevenChoicesParseQuestionGroupResult | null
  grammarParseResult?: GrammarParseQuestionGroupResult | null
}

export type BasketItem = QuestionGroupCard & {
  score: number
  sectionTitle: string
  note: string
}

// print-form: 打印形态（'a4' 散页 / 'a3' 对折 2-up）。只影响断篇判据与
// 「共 N 版 · M 张」计数，不改变分页排版本身（docs/cuts/print-form/plan.md）。
export type DraftPrintForm = 'a4' | 'a3'

export type DraftPaperSummary = {
  id: string
  title: string
  subject: string
  status: 'active' | 'deleted'
  isCurrent: boolean
  itemCount: number
  totalQuestions: number
  createdAt: string
  updatedAt: string
  lastPrintedAt: string | null
  // draft-student-field (E4): optional owner-facing "whose one-on-one session"
  // metadata. Free text, nullable, never renders onto the paper face (Print/PDF
  // never read this field — see docs/cuts/draft-student-field/plan.md).
  studentLabel: string | null
  printForm: DraftPrintForm
}

export type DraftPaperItem = {
  id: string
  draftPaperId: string
  groupId: string
  sourcePaperId: string
  orderIndex: number
  pageBreakBefore: boolean
  printReady: boolean
  printUnavailableReason: string | null
  questionGroup: QuestionGroupCard | null
  // True when the referenced question group no longer exists in the shared bank
  // database (e.g. dropped by a bank-file replacement). The item is still listed and
  // deletable, but is excluded from print/export — see ADR-0011 orphan tolerance.
  groupMissing: boolean
  /** 原卷被 Owner 撤回为软发布（仅管理可见）：这一组暂时不可用，原卷重新上线后自动恢复。 */
  groupWithdrawn?: boolean
  /**
   * 这一项是草稿卷内容块（单元练习、单句语法填空等），不是题库里的题组。
   * 服务端分开给 blocks，前端合进 items（services/draftPapers.ts withBlockItems）：
   * id 是块 id，groupId 是「block:<块 id>」（卷面 data-group-id 也是它），questionGroup 为 null。
   */
  contentBlock?: DraftContentBlockInfo
  createdAt: string
  updatedAt: string
}

export type DraftContentBlockInfo = {
  kind: string
  /** 结构栏、页轨里的名字，例如「单元练习 · 13 道」。 */
  label: string
  /** 还能出的题数（下线的不算）。 */
  questionCount: number
  offlineCount: number
}

/** 服务端 GET 草稿卷带的内容块（server/draft-paper/draftPaperBlocks.mjs presentDraftBlock）。 */
export type DraftPaperBlock = {
  id: string
  kind: string
  orderIndex: number
  pageBreakBefore: boolean
  view?: { label?: string; itemCount?: number; onlineCount?: number; offlineCount?: number }
  createdAt?: string
  updatedAt?: string
}

// print-form: 词数启发式建议已退役；分页建议改由 /pagination 响应携带
// （真分页衍生），draft GET 不再返回 pageBreakSuggestions。
export type DraftPaper = DraftPaperSummary & {
  /** 题组和内容块按 orderIndex 合在一起（内容块见 DraftPaperItem.contentBlock）。 */
  items: DraftPaperItem[]
  blocks?: DraftPaperBlock[]
  printHtml: string
}

export type MySpaceFolder = {
  id: string
  name: string
  artifactCount: number
  createdAt: string
  updatedAt: string
}

export type MySpaceArtifact = {
  id: string
  folderId: string | null
  title: string
  fileName: string
  fileUrl: string
  artifactType: 'student-paper'
  sourceDraftPaperId: string
  sourceDraftTitle: string
  // draft-student-field (E4): live-joined from the source draft's studentLabel;
  // empty string once the source draft is gone or was never labeled.
  sourceDraftStudentLabel: string
  sourceDraftExists: boolean
  pageCount: number
  generatedAt: string
  createdAt: string
  updatedAt: string
}

export type CreateQuestionGroupInput = {
  sourceType: SourceType
  year: number
  region: string
  paperName: string
  section: string
  passageTitle: string
  materialText: string
  summary: string
  theme: string
  discourseType: string
  groupTitle: string
  groupType: GroupType
  instruction: string
  difficulty: Difficulty
  defaultScore: number
  questionCount: number
  questionType: string
  questionStem: string
  answer: string
  explanation: string
  questions: Array<{
    questionNo: string
    questionType: string
    stem: string
    answer: string
    explanation: string
    difficulty?: Difficulty
    score?: number
    note?: string
    options: Array<{
      label: string
      content: string
    }>
  }>
  tags: string[]
}

// region is optional on edit: leaving it out keeps the stored value.
export type UpdateQuestionGroupInput = Omit<CreateQuestionGroupInput, 'region'> & { region?: string }

export type CreatePaperSetInput = {
  id?: string
  title: string
  description?: string
  items: Array<{
    questionGroupId: string
    score: number
    sectionTitle?: string
    note?: string
  }>
  layout?: PaperSetLayout | null
}

export type PaperSetLayout = {
  blocks: PaperBlock[]
  questionNumberStart: number
  printStyle: 'exam' | 'handout'
}

export type PrintExportInput = {
  title: string
  versionType: VersionType
  printStyle?: 'exam' | 'handout'
  items: Array<{
    questionGroupId: string
    score: number
    sectionTitle?: string
    note?: string
  }>
  questionNumberStart?: number
  blocks?: PaperExportBlock[]
}

export type PaperExportBlock =
  | { type: 'section_header'; title: string }
  | { type: 'page_break' }
  | { type: 'question_group'; questionGroupId: string; score: number; sectionTitle?: string; note?: string }

export type PaperBlock =
  | { id: string; type: 'section_header'; title: string }
  | { id: string; type: 'page_break' }
  | { id: string; type: 'question_group'; questionGroupId: string; score: number }

export type PrintExportResult = {
  blob: Blob
  fileName: string
}

export type PaperSetSummary = {
  id: string
  title: string
  itemCount: number
  totalQuestions: number
  totalScore: number
  createdAt?: string
  updatedAt?: string
}

export type PaperSetItem = {
  id: string
  itemType: 'question_group' | 'question'
  itemId: string
  displayOrder: number
  score: number
  sectionTitle: string
  note: string
  questionGroup?: QuestionGroupCard
}

export type PaperSetDetail = PaperSetSummary & {
  items: PaperSetItem[]
  layout?: PaperSetLayout | null
  layoutWarnings?: string[]
}

export const sourceTypeLabel: Record<SourceType, string> = {
  real_exam: '真题',
  mock_exam: '模拟题',
  self_made: '自建',
  other: '其他',
}

export const groupTypeLabel: Record<GroupType, string> = {
  reading: '阅读理解',
  cloze: '完形填空',
  seven_choices: '七选五',
  grammar_cloze: '语法填空',
  writing: '写作',
  continuation: '读后续写',
  listening: '听力',
  other: '其他',
}

export type VerifyVerdict = 'correct' | 'answer_wrong' | 'explanation_wrong' | 'both_wrong' | 'uncertain' | 'skipped'

export type VerifyResult = {
  questionId: string
  questionNo: string
  verdict: VerifyVerdict
  reason: string
  correctAnswer?: string
  apiCall?: boolean
  apiLatencyMs?: number
}

export type VerifyQuestionGroupResult = {
  questionGroupId: string
  title: string
  questionCount: number
  verifiedCount: number
  results: VerifyResult[]
  allApiCalled?: number
  totalLatencyMs?: number
  calledCount?: number
  keyFingerprint?: string
  keyMask?: string
  model?: string
  thinkingMode?: boolean
  keySource?: string
  requestId?: string
  requestMs?: number
  provider?: string
}

export type ReadingParseArticleAnalysis = {
  framework?: string
  summary?: string
  keyChunks?: Array<{ chunk: string; pos: string; phonetic: string; reason: string }>
}

export type ReadingParseSynonymDifficulty = {
  cardId: string
  name: string
  soloLevel: string
  higherOrderThinking: string
  difficultyDefault: number
  confidence: number
  sourceExpression: string
  optionExpression: string
  reason: string
  boundaryCheck?: string
  studentBlocker: string
  teachingMove: string
  reviewNeeded: boolean
  boundaryFlags: string[]
  evidenceSource?: string
}

export type ReadingParseSurfaceQuestion = {
  type: string
  scope?: string
  answeringMove: string
  reason?: string
}

export type ReadingParseDifficultyProfile = {
  vocabLoad?: {
    starWordDensity?: {
      passage?: string
      answerPath?: string
      options?: string
    }
    blockerWords?: Array<{
      word: string
      position?: string
      role?: string
      reason?: string
    }>
    level?: string
  }
  syntaxLoad?: {
    level?: string
    evidenceSentence?: string
    reason?: string
  }
  infoSpan?: {
    level?: string
    source?: string
    evidence?: string
  }
  reasoningAbstraction?: string
  distractorStrength?: string
  topicAbstractness?: string
  mainBlockers?: string[]
  finalScore?: number
  finalLabel?: string
  reason?: string
}

export type ReadingParseQuestionGroupResult = {
  questionGroupId: string
  title: string
  passageSummary?: string
  questionCount: number
  parsedCount: number
  matchedCount: number
  unmatchedQuestionNos: string[]
  articleAnalysis?: ReadingParseArticleAnalysis | null
  questions: Array<{
    questionNo: string
    questionType?: string
    surfaceQuestion?: ReadingParseSurfaceQuestion | null
    questionTranslation?: string
    strategy?: string
    locationSentence?: string
    locationSentenceTranslation?: string
    answerSentence?: string
    answer?: string
    explanation?: string
	    distractorAnalysis?: Array<{ option: string; type: string; reason: string }>
	    synonymMappings?: Array<{ text: string; replacement: string }>
	    synonymDifficulty?: ReadingParseSynonymDifficulty | null
	    difficultyProfile?: ReadingParseDifficultyProfile | null
	    languageFeatures?: string
	  }>
  keySource?: string
  keyFingerprint?: string
  keyMask?: string
  requestId?: string
  requestMs?: number
  model?: string
  thinkingMode?: boolean
  provider?: string
  totalLatencyMs?: number
  savedAt?: string
  savedResultId?: string
  allApiCalled?: number
  calledCount?: number
}

export type SynonymDifficultyCardId =
  | 'T1'
  | 'T2'
  | 'T3'
  | 'T4'
  | 'T5'
  | 'T6'
  | 'T7'
  | 'T8'
  | 'T9'
  | 'T10'

export type SynonymDifficultyQuestionResult = {
  questionId: string
  questionNo: string
  cardId: SynonymDifficultyCardId
  name: string
  soloLevel: string
  higherOrderThinking: string
  difficultyDefault: number
  confidence: number
  reviewNeeded: boolean
  boundaryFlags: string[]
  deepSeekRecommended: boolean
  deepSeekTriggers: string[]
  candidateCards: SynonymDifficultyCardId[]
  routeReasons: string[]
  reason: string
  sourceExpression: string
  optionExpression: string
  evidenceSource?: string
  provider: string
  model: string
  latencyMs?: number
  retryCount?: number
  rawCardId?: string
  invalidCardId?: boolean
}

export type SynonymDifficultyQuestionGroupResult = {
  questionGroupId: string
  title: string
  questionCount: number
  classifiedCount: number
  reviewNeededCount: number
  deepSeekRecommendedCount: number
  provider: string
  model: string
  keySource: 'local' | string
  requestId: string
  knowledgeVersion: string
  totalLatencyMs?: number
  results: SynonymDifficultyQuestionResult[]
}

export type GrammarParseQuestion = {
  questionNo: string
  answer: string
  hintMeaning: string
  analysis: string
  sentenceTranslation: string
}

export type ClozeParseQuestion = {
  questionNo: string
  answer: string
  answerText: string
  answerMeaning: string
  analysis: string
  distractorAnalysis: Array<{ option: string; text: string; reason: string }>
}

export type ClozeParseQuestionGroupResult = {
  questionGroupId: string
  title: string
  questionCount: number
  parsedCount: number
  answerLine: string
  storyTitle: string
  storySummary: string
  condensedStory: string
  questions: ClozeParseQuestion[]
  keySource?: string
  keyFingerprint?: string
  keyMask?: string
  requestId?: string
  model?: string
  thinkingMode?: boolean
  provider?: string
  totalLatencyMs?: number
  savedAt?: string
}

export type SevenChoicesParseQuestion = {
  questionNo: string
  answer: string
  optionText: string
  optionTranslation: string
  positionContext: string
  analysis: string
}

export type SevenChoicesParseQuestionGroupResult = {
  questionGroupId: string
  title: string
  questionCount: number
  parsedCount: number
  answerLine: string
  articleSummary: string
  questions: SevenChoicesParseQuestion[]
  keySource?: string
  keyFingerprint?: string
  keyMask?: string
  requestId?: string
  model?: string
  thinkingMode?: boolean
  provider?: string
  totalLatencyMs?: number
  savedAt?: string
}

export type GrammarParseQuestionGroupResult = {
  questionGroupId: string
  title: string
  questionCount: number
  parsedCount: number
  fullTranslation: string
  questions: GrammarParseQuestion[]
  keySource?: string
  keyFingerprint?: string
  keyMask?: string
  requestId?: string
  model?: string
  thinkingMode?: boolean
  provider?: string
  totalLatencyMs?: number
  savedAt?: string
}

export const verdictLabel: Record<VerifyVerdict, string> = {
  correct: '正确',
  answer_wrong: '答案错误',
  explanation_wrong: '解析有误',
  both_wrong: '答案和解析均误',
  uncertain: '不确定',
  skipped: '已跳过',
}

// ─── similar-rail (E2/E6) — response types for POST /api/similar-questions
// and POST /api/similar-passages, consumed read-only by
// app/src/services/similarQuestions.ts. Shapes mirror
// server/search/similarQuestions.mjs's findSimilar()/findSimilarPassages()
// return values verbatim (v2 engine, docs/cuts/similar-v2-engine/plan.md;
// kind vocabulary single-sourced at
// docs/cuts/similar-v2-engine/reasons-chips-table.md).

/** Every `reason.kind` the v2 engine emits, across both endpoints. Rendered
 * unconditionally (full list, no switch/whitelist) — see
 * SimilarQuestionsRailView / SimilarPassagesPanel. */
export type SimilarQuestionReasonKind =
  | 'topic-match'
  | 'position-slot'
  | 'authentic-source'
  | 'facet-hit'
  | 'verb-vector'

export type SimilarQuestionReason = {
  kind: SimilarQuestionReasonKind
  label: string
}

export type SimilarQuestionResult = {
  groupId: string
  paperId: string | null
  title: string
  sourceLabel: string
  score: number
  reasons: SimilarQuestionReason[]
  /** SW-2 (E1 CR): may be empty even for a highly-ranked candidate — never
   * assume non-empty. */
  matchedQuestionIds: string[]
}

export type SimilarQuestionsSeedProfile = {
  groupType: string
  facets: Array<{ key: string; values: Array<string | number> }>
  topicLabels: string[]
}

export type SimilarQuestionsResponse = {
  seedProfile: SimilarQuestionsSeedProfile
  results: SimilarQuestionResult[]
  poolStats: { totalInPool: number; returned: number }
  groupCards?: QuestionGroupCard[]
}

// similar-passages-entry (E6) — POST /api/similar-passages ("篇章相似",
// whole-group level, all four non-writing groupTypes). No `matchedQuestionIds`
// (that's a small-question-only concept) and no `facets` on seedProfile
// (the passages recipe's only seed-side dimension is topicLabels, used as a
// hard gate — see server/search/similarQuestions.mjs findSimilarPassages).
export type SimilarPassageResult = {
  groupId: string
  paperId: string | null
  title: string
  sourceLabel: string
  score: number
  reasons: SimilarQuestionReason[]
  /** v3 vector engine only: cosine of the two content profiles, and its band. */
  similarity?: number
  band?: '很像' | '相近'
}

export type SimilarPassagesSeedProfile = {
  groupType: string
  topicLabels: string[]
}

export type SimilarPassagesResponse = {
  /** v3 (相似篇章 v3 Spec): which engine produced `results`. Absent = rules. */
  engine?: 'rules' | 'vector'
  seedProfile: SimilarPassagesSeedProfile
  results: SimilarPassageResult[]
  poolStats: { totalInPool: number; returned: number }
  groupCards?: QuestionGroupCard[]
  /** Non-null = honest-empty copy (seed has zero topic labels, PA SF-3) —
   * render verbatim, never synthesize a different empty-state string. */
  notice: string | null
}
