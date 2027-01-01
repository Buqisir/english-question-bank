import { ApiError, apiFetch, INVALID_RESPONSE_CODE, readJsonResponse } from './httpClient.ts'
import type {
  PublicVocabularyDictationSet,
  PublicVocabularySet,
  VocabularyAudioAsset,
  VocabularyExampleContent,
  VocabularyPhonetics,
  VocabularyPronunciationPart,
  VocabularyPronunciationParts,
  VocabularySetEntry,
  VocabularyStage,
  VocabularyVisualAsset,
} from '../domain/vocabulary'
import { directDownloadTarget, saveBlobToTarget, type FileSaveTarget } from './fileDownload.ts'

export const DEFAULT_VOCABULARY_PROGRAM_ID = 'wanwei-round-one-v1'

export function vocabularyReviewStudentStorageKey(programId: string) {
  return programId === DEFAULT_VOCABULARY_PROGRAM_ID
    ? `eqb-vocabulary-active-student-${programId}`
    : `eqb-vocabulary-review-student:${programId}`
}

export type VocabularyProgramDto = {
  id: string
  version: string
  title: string
  subtitle: string
  sourceTitle: string
  sourceEdition: string
  totalPlannedEntries: number
  structure: VocabularyProgramStructure
  availability: 'available' | 'hidden'
  groups: Array<{
    id: string
    stage: VocabularyStage
    week: number
    group: number
    sourceLabel: string
    startOrder: number
    endOrder: number
  }>
  entries: Array<{
    id: string
    headword: string
    phonetic: string
    phonetics?: VocabularyPhonetics
    partOfSpeech: string
    sourceMeanings: string[]
    teachingSense: string
    teachingSenses?: string[]
    examFrequency: number
    pronunciationMode: 'syllables' | 'forms'
    syllables: Array<string | VocabularyPronunciationPart>
    pronunciationParts?: VocabularyPronunciationParts
    example: VocabularyExampleContent & { reviewStatus: 'approved' }
    visualExample?: VocabularyExampleContent & { reviewStatus: 'approved' }
    visual: VocabularyVisualAsset
    audio: VocabularyAudioAsset
    audioVariants?: {
      american: VocabularyAudioAsset
      british: VocabularyAudioAsset
    }
    source: {
      title: string
      edition: string
      stage: VocabularyStage
      day: number
      sourceOrder: number
      printedPage: number
      verification: 'page-checked'
      metadata?: {
        frequencyRank?: number
        frequencyStage?: VocabularyStage
        sourceGroup?: number
        curriculumTag?: 'initial' | 'required' | 'elective'
      }
    }
  }>
}

export type VocabularyProgramStructure = {
  dayCount?: number
  daysPerWeek?: number
  stages?: Array<{
    key: VocabularyStage
    label: string
    entryCount: number
    dayStart: number
    dayEnd: number
  }>
}

export type VocabularyProgramSummaryDto = Omit<VocabularyProgramDto, 'groups' | 'entries'> & {
  progress?: {
    studentId: string
    programId: string
    cursor: number
    lastTarget: number
    updatedAt: string | null
  }
}

export type VocabularyReviewRunDto = {
  id: string
  studentId: string
  programId: string
  mode: 'main' | 'temporary'
  targetUnfamiliarCount: number
  cursor: number
  status: 'active' | 'target_reached' | 'program_exhausted' | 'frozen'
  decisions: Record<string, 'known' | 'unfamiliar'>
  decisionOrder: string[]
}

export type VocabularySetDto = Omit<PublicVocabularySet, 'entries'> & {
  id: string
  studentId: string
  programId: string
  reviewRunId: string | null
  entries: VocabularySetEntry[]
  share: null | {
    shareId: string
    status: 'active' | 'revoked'
  }
}

export type VocabularyStudentDto = {
  id: string
  displayName: string
  isDefault: boolean
  createdAt: string
  updatedAt: string
}

export type VocabularySetLibraryItemDto = VocabularySetDto & {
  dictationSummary: {
    recordCount: number
    latestWrongCount: number
    latestDate: string | null
    pendingCount: number
    meaningRecall: {
      latestDate: string | null
      pendingCount: number
      repeatedCount: number
    }
  }
}

export type VocabularySetLibraryDto = {
  items: VocabularySetLibraryItemDto[]
  page: number
  pageSize: number
  total: number
  hasMore: boolean
}

export type VocabularyDictationTaskDto = {
  id: string
  studentId: string
  programId: string
  taskDate: string
  title: string
  accent: 'american' | 'british'
  materialLayout: 'merged' | 'grouped'
  entryCount: number
  entries: Array<VocabularySetEntry & { sourceSetIds: string[] }>
  sourceSets: Array<{
    setId: string
    title: string
    entryCount: number
    createdAt: string
  }>
  share: null | {
    shareId: string
    status: 'active' | 'revoked'
    createdAt: string
    revokedAt: string | null
  }
  meaningRecallSource: null | {
    recordId: string
    title: string
    recallDate: string
  }
  createdAt: string
}

export type VocabularyDictationResult = 'correct' | 'wrong' | 'untested'

export type VocabularyDictationRecordDto = {
  id: string
  studentId: string
  taskId: string
  taskTitle: string
  mode: 'all' | 'partial'
  status: 'draft' | 'completed' | 'void'
  dictationDate: string
  note: string
  entries: Array<VocabularySetEntry & {
    sourceSetIds: string[]
    result: VocabularyDictationResult
    wrongSpelling: string
  }>
  createdAt: string
  updatedAt: string
  completedAt: string | null
  voidedAt: string | null
}

/** 认词、推荐、过词目标和一组生词的上限，和 server/vocabulary/vocabularyStore.mjs 的 REVIEW_WORD_LIMIT 一致。 */
export const VOCABULARY_WORD_LIMIT = 3000

export type VocabularyMeaningRecallRecordDto = {
  id: string
  studentId: string
  programId: string
  title: string
  orderMode: 'random' | 'source'
  status: 'draft' | 'completed' | 'void'
  recallDate: string
  entryCount: number
  entries: Array<VocabularySetEntry & {
    sourceSetIds: string[]
    result: VocabularyDictationResult
  }>
  sourceSets: VocabularyDictationTaskDto['sourceSets']
  dictationTasks: Array<{
    taskId: string
    title: string
    createdAt: string
  }>
  createdAt: string
  updatedAt: string
  completedAt: string | null
  voidedAt: string | null
}

export type StudentVocabularyMeaningStateDto = VocabularySetEntry & {
  status: 'pending' | 'repeated' | 'improved'
  attempts: number
  meaningAttempts: number
  totalWrong: number
  currentWrongDateCount: number
  currentCorrectDateCount: number
  lastForgottenDate: string | null
  lastCheckedDate: string | null
  latestEvidenceDate: string
  latestResult: 'correct' | 'wrong'
  latestSource: 'meaning_recall' | 'dictation'
  pinned: boolean
  paused: boolean
  sourceSetIds: string[]
}

export type VocabularyMeaningSuggestionDto = VocabularySetEntry & {
  sourceSetIds: string[]
  meaningStatus: 'pending' | 'repeated' | 'improved' | 'remembered' | 'unchecked'
  dictationStatus: 'pending' | 'stubborn' | 'improved' | 'none'
  doublePending: boolean
  lastCheckedDate: string | null
  lastForgottenDate: string | null
  /** 上次错了，或者撑不到下次课。 */
  due: boolean
  /** 上次看词说义是哪天；听写不算。 */
  lastRecallDate: string | null
  /** 现在还记得的可能，0–1；没查过是 null。 */
  recallProbability: number | null
  pinned: boolean
  paused: boolean
  reason: string
}

export type VocabularyMaterialKind = 'cards' | 'dictation' | 'answer' | 'handwriting'
export type VocabularyPictureMaterialKind = 'picture-practice' | 'picture-answer'
export type VocabularyClozeMaterialKind = 'cloze' | 'cloze-answer'
export type VocabularyPdfKind = VocabularyMaterialKind | VocabularyPictureMaterialKind | VocabularyClozeMaterialKind
export type VocabularyHandwritingMode = 'standard' | 'single'

export const VOCABULARY_PICTURE_MATERIALS = [
  { kind: 'picture-practice', label: '看图说义练习纸' },
  { kind: 'picture-answer', label: '看图说义教师答案' },
] as const

export const VOCABULARY_MATERIAL_KINDS: VocabularyMaterialKind[] = [
  'cards',
  'dictation',
  'answer',
  'handwriting',
]

export type VocabularyPrintJobDto = {
  vocabularySet: VocabularySetDto
  sections: Array<{ startIndex: number; title: string; markSheetId?: string; markSheetUrl?: string }>
  /** 每一段的题号从 1 起（按天分的资料）。 */
  restartNumbers?: boolean
  shareKind: 'listen' | 'dictation' | null
  accent: 'american' | 'british'
  kind: VocabularyPdfKind
  handwritingMode?: VocabularyHandwritingMode
}

// 词汇接口的报错（BUB-332 起是 ApiError）：status、code（服务器的错误码）、serverMessage（服务器原话或这里的中文兜底）。
// 给老师看的话由 features/shared/errorCopy.ts 换，不直接显示 message。
export class VocabularyApiError extends ApiError {
  declare code: string

  constructor(serverMessage: string, status: number, code = 'vocabulary_api_error') {
    super(status, serverMessage, code)
    this.name = 'VocabularyApiError'
  }
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    return await response.json() as Record<string, unknown>
  } catch {
    return {}
  }
}

async function requestJson(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await apiFetch(path, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const body = await readJson(response)
    throw new VocabularyApiError(
      typeof body.message === 'string' ? body.message : '',
      response.status,
      typeof body.error === 'string' ? body.error : undefined,
    )
  }
  return readJsonResponse<Record<string, unknown>>(response)
}

export async function listVocabularyPrograms(studentId?: string): Promise<VocabularyProgramSummaryDto[]> {
  const query = studentId ? `?studentId=${encodeURIComponent(studentId)}` : ''
  const body = await requestJson(`/api/vocabulary/programs${query}`)
  return body.programs as VocabularyProgramSummaryDto[]
}

export async function getVocabularyProgram(programId: string): Promise<VocabularyProgramDto> {
  const body = await requestJson(`/api/vocabulary/programs/${encodeURIComponent(programId)}`)
  return body.program as VocabularyProgramDto
}

export async function listVocabularyStudents(): Promise<VocabularyStudentDto[]> {
  const body = await requestJson('/api/vocabulary/students')
  return body.students as VocabularyStudentDto[]
}

export async function createVocabularyStudent(displayName: string): Promise<VocabularyStudentDto> {
  const body = await requestJson('/api/vocabulary/students', {
    method: 'POST',
    body: JSON.stringify({ displayName }),
  })
  return body.student as VocabularyStudentDto
}

export async function getVocabularyProgress(programId: string, studentId: string): Promise<{ cursor: number; lastTarget: number }> {
  const body = await requestJson(`/api/vocabulary/progress/${encodeURIComponent(programId)}?studentId=${encodeURIComponent(studentId)}`)
  return body.progress as { cursor: number; lastTarget: number }
}

export async function setVocabularyProgressStart(
  programId: string,
  studentId: string,
  entryId: string,
  expectedRunId: string | null,
): Promise<{
  progress: { cursor: number; lastTarget: number }
  startEntry: { id: string; headword: string; sourceOrder: number }
  discardedRunId: string | null
}> {
  const body = await requestJson(`/api/vocabulary/progress/${encodeURIComponent(programId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ studentId, entryId, replaceActiveRun: Boolean(expectedRunId), expectedRunId }),
  })
  return body as {
    progress: { cursor: number; lastTarget: number }
    startEntry: { id: string; headword: string; sourceOrder: number }
    discardedRunId: string | null
  }
}

export async function createVocabularyReviewRun(
  programId: string,
  studentId: string,
  targetUnfamiliarCount: number,
  /** updateTarget：已有没过完的一轮时，把它的目标改成这次填的数。 */
  scope: { mode?: 'main' | 'temporary'; stage?: VocabularyStage; day?: number; updateTarget?: boolean } = {},
): Promise<VocabularyReviewRunDto> {
  const body = await requestJson('/api/vocabulary/review-runs', {
    method: 'POST',
    body: JSON.stringify({
      studentId,
      programId,
      mode: scope.mode ?? 'main',
      targetUnfamiliarCount,
      ...(scope.stage ? { temporaryStage: scope.stage } : {}),
      ...(scope.day ? { temporaryDay: scope.day } : {}),
      ...(scope.updateTarget ? { updateTarget: true } : {}),
    }),
  })
  return body.reviewRun as VocabularyReviewRunDto
}

export async function getVocabularyReviewRun(runId: string): Promise<{
  reviewRun: VocabularyReviewRunDto
  vocabularySet: VocabularySetDto | null
}> {
  const body = await requestJson(`/api/vocabulary/review-runs/${encodeURIComponent(runId)}`)
  return {
    reviewRun: body.reviewRun as VocabularyReviewRunDto,
    vocabularySet: (body.vocabularySet ?? null) as VocabularySetDto | null,
  }
}

export async function getCurrentVocabularyReviewRun(programId: string, studentId: string): Promise<VocabularyReviewRunDto | null> {
  const query = new URLSearchParams({
    studentId,
    programId,
  })
  const body = await requestJson(`/api/vocabulary/review-runs/current?${query.toString()}`)
  return (body.reviewRun ?? null) as VocabularyReviewRunDto | null
}

export async function discardVocabularyReviewRun(runId: string): Promise<void> {
  await requestJson(`/api/vocabulary/review-runs/${encodeURIComponent(runId)}`, { method: 'DELETE' })
}

export async function decideVocabularyReviewRun(
  runId: string,
  entryId: string,
  verdict: 'known' | 'unfamiliar',
): Promise<VocabularyReviewRunDto> {
  const body = await requestJson(`/api/vocabulary/review-runs/${encodeURIComponent(runId)}/decision`, {
    method: 'PATCH',
    body: JSON.stringify({ entryId, verdict }),
  })
  return body.reviewRun as VocabularyReviewRunDto
}

export async function undoVocabularyReviewRun(runId: string, expectedEntryId: string): Promise<VocabularyReviewRunDto> {
  const body = await requestJson(`/api/vocabulary/review-runs/${encodeURIComponent(runId)}/undo?${new URLSearchParams({ expectedEntryId })}`, {
    method: 'POST',
  })
  return body.reviewRun as VocabularyReviewRunDto
}

/** extraEntryIds：排在新词前面一起发的旧词（顽固生词）。 */
export async function freezeVocabularyReviewRun(runId: string, extraEntryIds: string[] = []): Promise<VocabularySetDto> {
  const body = await requestJson(`/api/vocabulary/review-runs/${encodeURIComponent(runId)}/freeze`, {
    method: 'POST',
    body: JSON.stringify(extraEntryIds.length ? { extraEntryIds } : {}),
  })
  return body.vocabularySet as VocabularySetDto
}

export async function shareVocabularySet(setId: string): Promise<{ shareId: string; status: 'active' }> {
  const body = await requestJson(`/api/vocabulary/sets/${encodeURIComponent(setId)}/share`, {
    method: 'POST',
  })
  return body.share as { shareId: string; status: 'active' }
}

export async function listVocabularySets(programId: string, studentId: string): Promise<VocabularySetDto[]> {
  const query = new URLSearchParams({ studentId, programId })
  const body = await requestJson(`/api/vocabulary/sets?${query.toString()}`)
  return body.vocabularySets as VocabularySetDto[]
}

export async function getVocabularySetLibrary(input: {
  studentId: string
  programId?: string
  page?: number
  pageSize?: number
  query?: string
  from?: string
  to?: string
}): Promise<VocabularySetLibraryDto> {
  const query = new URLSearchParams({
    studentId: input.studentId,
    programId: input.programId ?? DEFAULT_VOCABULARY_PROGRAM_ID,
    page: String(input.page ?? 1),
    pageSize: String(input.pageSize ?? 20),
  })
  if (input.query?.trim()) query.set('query', input.query.trim())
  if (input.from) query.set('from', input.from)
  if (input.to) query.set('to', input.to)
  const body = await requestJson(`/api/vocabulary/set-library?${query.toString()}`)
  return body.library as VocabularySetLibraryDto
}

export async function createVocabularyDictationTask(input: {
  studentId: string
  programId?: string
  sourceSetIds?: string[]
  sourceTaskIds?: string[]
  entryIds?: string[]
  taskDate?: string
  title: string
  accent: 'american' | 'british'
  materialLayout?: 'merged' | 'grouped'
  meaningRecallRecordId?: string
  share?: boolean
}): Promise<VocabularyDictationTaskDto> {
  const body = await requestJson('/api/vocabulary/dictation-tasks', {
    method: 'POST',
    body: JSON.stringify({ ...input, programId: input.programId ?? DEFAULT_VOCABULARY_PROGRAM_ID }),
  })
  return body.task as VocabularyDictationTaskDto
}

export async function createVocabularyMeaningRecallRecord(input: {
  studentId: string
  programId?: string
  sourceSetIds: string[]
  entryIds?: string[]
  title?: string
  orderMode?: 'random' | 'source'
  recallDate?: string
  status?: 'draft' | 'completed'
  results?: Array<{ entryId: string; result: VocabularyDictationResult }>
}): Promise<VocabularyMeaningRecallRecordDto> {
  const body = await requestJson('/api/vocabulary/meaning-recall-records', {
    method: 'POST',
    body: JSON.stringify({ ...input, programId: input.programId ?? DEFAULT_VOCABULARY_PROGRAM_ID }),
  })
  return body.record as VocabularyMeaningRecallRecordDto
}

export async function listVocabularyMeaningRecallRecords(
  studentId: string,
  programId = DEFAULT_VOCABULARY_PROGRAM_ID,
): Promise<VocabularyMeaningRecallRecordDto[]> {
  const query = new URLSearchParams({ studentId, programId })
  const body = await requestJson(`/api/vocabulary/meaning-recall-records?${query.toString()}`)
  return body.records as VocabularyMeaningRecallRecordDto[]
}

export async function getVocabularyMeaningRecallRecord(recordId: string): Promise<VocabularyMeaningRecallRecordDto> {
  const body = await requestJson(`/api/vocabulary/meaning-recall-records/${encodeURIComponent(recordId)}`)
  return body.record as VocabularyMeaningRecallRecordDto
}

export async function updateVocabularyMeaningRecallRecord(
  recordId: string,
  input: Partial<{
    title: string
    status: 'draft' | 'completed'
    recallDate: string
    results: Array<{ entryId: string; result: VocabularyDictationResult }>
  }>,
): Promise<VocabularyMeaningRecallRecordDto> {
  const body = await requestJson(`/api/vocabulary/meaning-recall-records/${encodeURIComponent(recordId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
  return body.record as VocabularyMeaningRecallRecordDto
}

/** 认词途中存进度：只发改过的词，也只回状态，几百个词的一轮也不卡。 */
export async function saveVocabularyMeaningRecallProgress(
  recordId: string,
  input: { recallDate: string; results: Array<{ entryId: string; result: VocabularyDictationResult }> },
): Promise<void> {
  await requestJson(`/api/vocabulary/meaning-recall-records/${encodeURIComponent(recordId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ ...input, status: 'draft', summaryOnly: true }),
  })
}

export async function voidVocabularyMeaningRecallRecord(recordId: string): Promise<VocabularyMeaningRecallRecordDto> {
  const body = await requestJson(`/api/vocabulary/meaning-recall-records/${encodeURIComponent(recordId)}/void`, {
    method: 'POST',
  })
  return body.record as VocabularyMeaningRecallRecordDto
}

export async function restoreVocabularyMeaningRecallRecord(recordId: string): Promise<VocabularyMeaningRecallRecordDto> {
  const body = await requestJson(`/api/vocabulary/meaning-recall-records/${encodeURIComponent(recordId)}/restore`, {
    method: 'POST',
  })
  return body.record as VocabularyMeaningRecallRecordDto
}

export async function getStudentVocabularyMeaningStates(
  studentId: string,
  programId = DEFAULT_VOCABULARY_PROGRAM_ID,
): Promise<StudentVocabularyMeaningStateDto[]> {
  const query = new URLSearchParams({ studentId, programId })
  const body = await requestJson(`/api/vocabulary/meaning-review-states?${query.toString()}`)
  return body.states as StudentVocabularyMeaningStateDto[]
}

export async function getSuggestedVocabularyMeaningRecall(
  studentId: string,
  target: number,
  /** 老师当地的今天，YYYY-MM-DD；服务器的日期在加州晚上会早一天翻页。 */
  today: string,
  programId = DEFAULT_VOCABULARY_PROGRAM_ID,
): Promise<VocabularyMeaningSuggestionDto[]> {
  const query = new URLSearchParams({
    studentId,
    programId,
    target: String(target),
    today,
    utcOffset: String(-new Date().getTimezoneOffset()),
  })
  const body = await requestJson(`/api/vocabulary/meaning-review-suggestion?${query.toString()}`)
  return body.entries as VocabularyMeaningSuggestionDto[]
}

export async function listVocabularyDictationTasks(
  studentId: string,
  programId = DEFAULT_VOCABULARY_PROGRAM_ID,
): Promise<VocabularyDictationTaskDto[]> {
  const query = new URLSearchParams({ studentId, programId })
  const body = await requestJson(`/api/vocabulary/dictation-tasks?${query.toString()}`)
  return body.tasks as VocabularyDictationTaskDto[]
}

export async function getVocabularyDictationTask(taskId: string): Promise<VocabularyDictationTaskDto> {
  const body = await requestJson(`/api/vocabulary/dictation-tasks/${encodeURIComponent(taskId)}`)
  return body.task as VocabularyDictationTaskDto
}

export async function shareVocabularyDictationTask(taskId: string): Promise<{ shareId: string; status: 'active' }> {
  const body = await requestJson(`/api/vocabulary/dictation-tasks/${encodeURIComponent(taskId)}/share`, { method: 'POST' })
  return body.share as { shareId: string; status: 'active' }
}

export async function revokeVocabularyDictationTaskShare(taskId: string): Promise<{ status: 'revoked' }> {
  const body = await requestJson(`/api/vocabulary/dictation-tasks/${encodeURIComponent(taskId)}/share`, { method: 'DELETE' })
  return body.share as { status: 'revoked' }
}

export async function listVocabularyDictationRecords(
  studentId: string,
  programId = DEFAULT_VOCABULARY_PROGRAM_ID,
): Promise<VocabularyDictationRecordDto[]> {
  const query = new URLSearchParams({ studentId, programId })
  const body = await requestJson(`/api/vocabulary/dictation-records?${query.toString()}`)
  return body.records as VocabularyDictationRecordDto[]
}

export async function updateStudentVocabularyWordFlag(
  studentId: string,
  entryId: string,
  input: { pinned: boolean; paused: boolean },
  programId = DEFAULT_VOCABULARY_PROGRAM_ID,
): Promise<void> {
  await requestJson(`/api/vocabulary/review-states/${encodeURIComponent(entryId)}/flag`, {
    method: 'PATCH',
    body: JSON.stringify({
      studentId,
      programId,
      ...input,
    }),
  })
}

export async function getVocabularySet(setId: string): Promise<VocabularySetDto> {
  const body = await requestJson(`/api/vocabulary/sets/${encodeURIComponent(setId)}`)
  return body.vocabularySet as VocabularySetDto
}

export async function getVocabularyPrintJob(printJobId: string): Promise<VocabularyPrintJobDto> {
  const body = await requestJson(`/api/vocabulary/print-jobs/${encodeURIComponent(printJobId)}`)
  return body.printJob as VocabularyPrintJobDto
}

export async function createVocabularySetFromEntries(
  programId: string,
  studentId: string,
  entryIds: string[],
  title?: string,
): Promise<VocabularySetDto> {
  const body = await requestJson('/api/vocabulary/sets', {
    method: 'POST',
    body: JSON.stringify({
      studentId,
      programId,
      entryIds,
      ...(title ? { title } : {}),
    }),
  })
  return body.vocabularySet as VocabularySetDto
}

export async function renameVocabularySet(setId: string, title: string): Promise<VocabularySetDto> {
  const body = await requestJson(`/api/vocabulary/sets/${encodeURIComponent(setId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  })
  return body.vocabularySet as VocabularySetDto
}

export async function revokeVocabularySetShare(setId: string): Promise<{ status: 'revoked' }> {
  const body = await requestJson(`/api/vocabulary/sets/${encodeURIComponent(setId)}/share`, {
    method: 'DELETE',
  })
  return body.share as { status: 'revoked' }
}

function decodeHeaderValue(value: string | null): string {
  if (!value) return ''
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export async function downloadVocabularySetPdf(
  setId: string,
  accent: 'american' | 'british',
  kind: VocabularyPdfKind = 'cards',
  target: FileSaveTarget = directDownloadTarget(),
  entryIds?: string[],
  handwritingMode?: VocabularyHandwritingMode,
): Promise<void> {
  const hasBody = Boolean(entryIds || handwritingMode)
  const response = await apiFetch(
    `/api/vocabulary/sets/${encodeURIComponent(setId)}/pdf?accent=${encodeURIComponent(accent)}&kind=${encodeURIComponent(kind)}`,
    {
      method: 'POST',
      headers: hasBody ? { Accept: 'application/json', 'Content-Type': 'application/json' } : undefined,
      body: hasBody ? JSON.stringify({ selectedEntryIds: entryIds, handwritingMode }) : undefined,
    },
  )
  if (!response.ok) {
    const body = await readJson(response)
    throw new VocabularyApiError(
      typeof body.message === 'string' ? body.message : '单词纸暂时无法下载，请重试。',
      response.status,
      typeof body.error === 'string' ? body.error : undefined,
    )
  }
  const blob = await response.blob()
  const fileName = decodeHeaderValue(response.headers.get('x-file-name')) || '生词记忆纸.pdf'
  await saveBlobToTarget(blob, fileName, target)
}

export async function downloadCombinedVocabularyPdf(input: {
  studentId: string
  programId?: string
  title: string
  sourceSetIds?: string[]
  entryIds?: string[]
  selectedEntryIds?: string[]
  handwritingMode?: VocabularyHandwritingMode
  mode?: 'dedupe' | 'grouped'
  accent: 'american' | 'british'
  kind: VocabularyMaterialKind
}, target: FileSaveTarget = directDownloadTarget()): Promise<void> {
  const response = await apiFetch('/api/vocabulary/combined-pdf', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, programId: input.programId ?? DEFAULT_VOCABULARY_PROGRAM_ID }),
  })
  if (!response.ok) {
    const body = await readJson(response)
    throw new VocabularyApiError(
      typeof body.message === 'string' ? body.message : '合并打印暂时无法生成，请重试。',
      response.status,
      typeof body.error === 'string' ? body.error : undefined,
    )
  }
  const blob = await response.blob()
  const fileName = decodeHeaderValue(response.headers.get('x-file-name')) || '生词合集.pdf'
  await saveBlobToTarget(blob, fileName, target)
}

export async function downloadVocabularyDictationTaskPdf(
  taskId: string,
  kind: VocabularyMaterialKind,
  target: FileSaveTarget = directDownloadTarget(),
  entryIds?: string[],
  handwritingMode?: VocabularyHandwritingMode,
): Promise<void> {
  const hasBody = Boolean(entryIds || handwritingMode)
  const response = await apiFetch(
    `/api/vocabulary/dictation-tasks/${encodeURIComponent(taskId)}/pdf?kind=${encodeURIComponent(kind)}`,
    {
      method: 'POST',
      headers: hasBody ? { Accept: 'application/json', 'Content-Type': 'application/json' } : undefined,
      body: hasBody ? JSON.stringify({ selectedEntryIds: entryIds, handwritingMode }) : undefined,
    },
  )
  if (!response.ok) {
    const body = await readJson(response)
    throw new VocabularyApiError(
      typeof body.message === 'string' ? body.message : '听写任务打印暂时无法生成，请重试。',
      response.status,
      typeof body.error === 'string' ? body.error : undefined,
    )
  }
  const blob = await response.blob()
  const fileName = decodeHeaderValue(response.headers.get('x-file-name')) || '综合听写.pdf'
  await saveBlobToTarget(blob, fileName, target)
}

export async function downloadVocabularyMeaningRecallRecordPdf(
  recordId: string,
  accent: 'american' | 'british',
  kind: VocabularyMaterialKind,
  target: FileSaveTarget = directDownloadTarget(),
  handwritingMode?: VocabularyHandwritingMode,
): Promise<void> {
  const response = await apiFetch(
    `/api/vocabulary/meaning-recall-records/${encodeURIComponent(recordId)}/material.pdf?kind=${encodeURIComponent(kind)}`,
    {
      method: 'POST',
      headers: { Accept: 'application/pdf', 'Content-Type': 'application/json' },
      body: JSON.stringify({ accent, handwritingMode }),
    },
  )
  if (!response.ok) {
    const body = await readJson(response)
    throw new VocabularyApiError(
      typeof body.message === 'string' ? body.message : '本轮错词资料暂时无法生成，请重试。',
      response.status,
      typeof body.error === 'string' ? body.error : undefined,
    )
  }
  const blob = await response.blob()
  const fileName = decodeHeaderValue(response.headers.get('x-file-name')) || '本轮错词.pdf'
  await saveBlobToTarget(blob, fileName, target)
}

export async function downloadVocabularyMeaningRecallRecordMaterialsZip(
  recordId: string,
  accent: 'american' | 'british',
  target: FileSaveTarget = directDownloadTarget(),
): Promise<void> {
  await downloadVocabularyMaterialsZip(
    `/api/vocabulary/meaning-recall-records/${encodeURIComponent(recordId)}/materials.zip`,
    { accent },
    '本轮错词-全套资料.zip',
    target,
  )
}

export function vocabularyMeaningRecallRecordMaterialFileName(
  record: VocabularyMeaningRecallRecordDto,
  accent: 'american' | 'british',
  kind: VocabularyMaterialKind | 'bundle',
  handwritingMode: VocabularyHandwritingMode = 'standard',
): string {
  const safeTitle = String(record.title || '认词记录')
    .replace(/[\\/:*?"<>|]/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 60) || '认词记录'
  const wrongCount = record.entries.filter((entry) => entry.result === 'wrong').length
  const base = `${safeTitle}-本轮错词`
  if (kind === 'bundle') return `${base}-${wrongCount}词-全套资料.zip`
  if (kind === 'answer') return `${base}-教师答案-${wrongCount}词.pdf`
  if (kind === 'dictation') return `${base}-听写纸-${wrongCount}词-${accent === 'american' ? '美式' : '英式'}.pdf`
  if (kind === 'handwriting') return `${base}-衡水体字帖${handwritingMode === 'single' ? '-每词1遍' : ''}-${wrongCount}词.pdf`
  return `${base}-${wrongCount}词-${accent === 'american' ? '美式' : '英式'}.pdf`
}

export async function downloadVocabularyDictationTaskMaterialsZip(
  taskIds: string[],
  kinds: VocabularyMaterialKind[] = VOCABULARY_MATERIAL_KINDS,
  target: FileSaveTarget = directDownloadTarget(),
): Promise<void> {
  const response = await apiFetch('/api/vocabulary/dictation-task-materials.zip', {
    method: 'POST',
    headers: { Accept: 'application/zip', 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskIds, kinds }),
  })
  if (!response.ok) {
    const body = await readJson(response)
    throw new VocabularyApiError(
      typeof body.message === 'string' ? body.message : '错词资料包暂时无法生成，请重试。',
      response.status,
      typeof body.error === 'string' ? body.error : undefined,
    )
  }
  const blob = await response.blob()
  const fileName = decodeHeaderValue(response.headers.get('x-file-name')) || '错词复听写-资料.zip'
  await saveBlobToTarget(blob, fileName, target)
}

async function downloadVocabularyMaterialsZip(
  path: string,
  input: Record<string, unknown>,
  fallbackName: string,
  target: FileSaveTarget,
) {
  const response = await apiFetch(path, {
    method: 'POST',
    headers: { Accept: 'application/zip', 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) {
    const body = await readJson(response)
    throw new VocabularyApiError(
      typeof body.message === 'string' ? body.message : '词汇资料包暂时无法生成，请重试。',
      response.status,
      typeof body.error === 'string' ? body.error : undefined,
    )
  }
  const blob = await response.blob()
  const fileName = decodeHeaderValue(response.headers.get('x-file-name')) || fallbackName
  await saveBlobToTarget(blob, fileName, target)
}

export async function downloadVocabularySetMaterialsZip(
  setId: string,
  accent: 'american' | 'british',
  target: FileSaveTarget = directDownloadTarget(),
  kinds: VocabularyMaterialKind[] = VOCABULARY_MATERIAL_KINDS,
) {
  await downloadVocabularyMaterialsZip(
    `/api/vocabulary/sets/${encodeURIComponent(setId)}/materials.zip`,
    { accent, kinds },
    '生词组-全套资料.zip',
    target,
  )
}

export type VocabularyMarkResult = { spellingWrong: boolean; meaningWrong: boolean; wrongSpelling: string; crop: string | null }

export type VocabularyMarkSheetDto = {
  id: string
  title: string
  setTitle: string
  studentName: string
  entries: Array<{ id: string; headword: string; meaning: string; result: VocabularyMarkResult | null }>
}

/** 上次检测（听写或看词说意）还错着的词；对的只给编号。 */
export type VocabularyMarkStatesDto = {
  wrong: Array<VocabularyMarkResult & { entryId: string; headword: string; meaning: string; wrongTimes: number }>
  passedEntryIds: string[]
}

export async function getVocabularyMarkSheet(sheetId: string) {
  const body = await requestJson(`/api/vocabulary/mark-sheets/${encodeURIComponent(sheetId)}`)
  return body.sheet as VocabularyMarkSheetDto
}

export async function saveVocabularyMarkSheetPage(sheetId: string, page: number, results: Array<VocabularyMarkResult & { entryId: string }>) {
  const body = await requestJson(`/api/vocabulary/mark-sheets/${encodeURIComponent(sheetId)}/results`, {
    method: 'POST',
    body: JSON.stringify({ page, results }),
  })
  return body.sheet as VocabularyMarkSheetDto
}

export async function getVocabularyMarkStates(studentId: string, programId: string) {
  return await requestJson(`/api/vocabulary/students/${encodeURIComponent(studentId)}/mark-states?programId=${encodeURIComponent(programId)}`) as VocabularyMarkStatesDto
}

export type VocabularyWeekPrintDay = { title: string; entryIds: string[]; review: boolean }

/** 一组词按天分：勾了几种资料就有几份 PDF，每份按天另起一页；只勾一种直接是 PDF。 */
export async function downloadVocabularyWeekMaterials(setId: string, input: {
  accent: 'american' | 'british'
  kinds: VocabularyPdfKind[]
  days: VocabularyWeekPrintDay[]
  weekTitle: string
}, target: FileSaveTarget = directDownloadTarget()) {
  await downloadVocabularyMaterialsZip(`/api/vocabulary/sets/${encodeURIComponent(setId)}/week-materials`, input, input.kinds.length > 1 ? '按天词卡.zip' : '按天词卡.pdf', target)
}

export async function downloadCombinedVocabularyMaterialsZip(input: {
  studentId: string
  programId?: string
  title: string
  sourceSetIds?: string[]
  entryIds?: string[]
  mode?: 'dedupe' | 'grouped'
  accent: 'american' | 'british'
  kinds?: VocabularyMaterialKind[]
}, target: FileSaveTarget = directDownloadTarget()) {
  await downloadVocabularyMaterialsZip(
    '/api/vocabulary/combined-materials.zip',
    { ...input, programId: input.programId ?? DEFAULT_VOCABULARY_PROGRAM_ID, kinds: input.kinds ?? VOCABULARY_MATERIAL_KINDS },
    '生词合集-全套资料.zip',
    target,
  )
}

export async function getPublicVocabularyDictationSet(
  shareId: string,
  signal?: AbortSignal,
): Promise<PublicVocabularyDictationSet> {
  const response = await apiFetch(`/api/public/vocabulary/dictation/${encodeURIComponent(shareId)}`, {
    headers: { Accept: 'application/json' },
    signal,
  })
  const body = await readJson(response)
  if (!response.ok) {
    const fallback = response.status === 410
      ? '这份听写练习已停止分享。'
      : response.status === 404
        ? '没有找到这份听写练习。'
        : '听写练习暂时无法打开，请稍后重试。'
    throw new VocabularyApiError(
      typeof body.message === 'string' ? body.message : fallback,
      response.status,
      typeof body.error === 'string' ? body.error : undefined,
    )
  }
  if (!body.vocabularySet) throw new ApiError(response.status, '', INVALID_RESPONSE_CODE, { retryable: true })
  return body.vocabularySet as PublicVocabularyDictationSet
}

export async function getPublicVocabularySet(
  shareId: string,
  signal?: AbortSignal,
): Promise<PublicVocabularySet> {
  const response = await apiFetch(`/api/public/vocabulary/listen/${encodeURIComponent(shareId)}`, {
    headers: { Accept: 'application/json' },
    signal,
  })
  const body = await readJson(response)
  if (!response.ok) {
    const fallback = response.status === 410
      ? '这份听写单已停止分享。'
      : response.status === 404
        ? '没有找到这份听写单。'
        : '听写单暂时无法打开，请稍后重试。'
    throw new VocabularyApiError(
      typeof body.message === 'string' ? body.message : fallback,
      response.status,
      typeof body.error === 'string' ? body.error : undefined,
    )
  }
  if (!body.vocabularySet) throw new ApiError(response.status, '', INVALID_RESPONSE_CODE, { retryable: true })
  return body.vocabularySet as PublicVocabularySet
}
