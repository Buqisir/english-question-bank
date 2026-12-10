import { ApiError, apiErrorFromResponse, apiFetch, INVALID_RESPONSE_CODE, readJsonResponse } from './httpClient'

// BUB-332：失败一律抛 ApiError（断网是 status 0，code 保留服务器的错误码），给老师看的话由 errorCopy 换。

export type PaperDictionaryStatus = {
  schemaVersion: string
  enabled: boolean
  available: boolean
  phrasesAvailable?: boolean
  dictionaryVersion: string | null
  reason: string
  sensePick?: {
    enabled: boolean
    reason?: string
  }
  limits: {
    maxWordUtf16: number
    maxBodyBytes: number
    maxResponseBytes: number
  }
}

export type PaperDictionaryAudio = {
  url: string
  source: string | null
  author: string | null
  license: string | null
  licenseUrl: string | null
  sourceUrl?: string | null
  synthetic?: boolean
  fallbackUrl?: string
}

export type PaperDictionaryPronunciation = {
  pronunciationId: string
  ipa: string | null
  dialect: string
  dialectLabel: string
  spokenForm: string
  audio: PaperDictionaryAudio | null
}

export type PaperDictionarySense = {
  senseId: string
  priority: 'core' | 'common' | 'rare' | string
  shortGloss: string | null
  learnerExplanation: string | null
}

export type PaperDictionaryPosGroup = {
  posGroupIndex: number
  pos: string
  posLabel: string
  etymologyId: string | null
  morphologyLabels: string[]
  matchedForm: string
  senses: PaperDictionarySense[]
  pronunciations: PaperDictionaryPronunciation[]
}

export type PaperDictionaryEntry = {
  entryId: string
  headword: string
  posGroups: PaperDictionaryPosGroup[]
  gaokao?: {
    frequencyStage: 'high' | 'mid' | 'low'
    frequencyRank: number
  }
}

export type PaperDictionaryResponse = {
  schemaVersion: string
  requestId: string
  sourceRevision: string
  dictionaryVersion: string
  selectedText: string
  status: 'found' | 'ambiguous' | 'not-found'
  entries: PaperDictionaryEntry[]
  truncated: boolean
  omittedSenseCount?: number
  attribution: string
  otter?: OtterEntry | null
  otterSenseId?: string | null
  phrases?: OtterPhraseHit[]
}

export type OtterEntryLink = { entryId: string; headword: string }
export type OtterPhraseHit = OtterEntryLink & {
  senseId: string
  glossZh: string
  source: { groupId: string | null; paragraphId?: string; questionId?: string }
}

type WordCounts = { gaokao: number; mock: number }
type Accents = { uk: string | null; us: string | null }

export type OtterExample = {
  exampleId: string
  text: string
  highlightRanges?: [start: number, end: number][]
  zh?: string
  source: {
    paperId: string
    label: string
    groupId: string
    locator: { paragraphId?: string; questionId?: string }
  }
}

export type OtterSense = {
  senseId: string
  pos: string
  glossZh: string
  pronunciationId: string
  origin: 'gaokao' | 'mock' | 'dictionary'
  counts: WordCounts
  folded: boolean
  examples: OtterExample[]
}

export type OtterEntry = {
  entryId: string
  version: number
  headword: string
  lists: string[]
  variants: string[]
  forms: { form: string }[]
  pronunciations: { pronunciationId: string; ipa: Accents; audio: Accents; label?: string }[]
  counts: WordCounts
  senses: OtterSense[]
  kind?: 'word' | 'phrase'
  relatedPhraseLinks?: OtterEntryLink[]
}

export async function fetchOtterEntry(word: string, signal: AbortSignal): Promise<OtterEntry | null> {
  const params = new URLSearchParams({ [word.startsWith('w:') ? 'id' : 'w']: word })
  const response = await apiFetch(`/api/paper-dictionary/entry?${params}`, { signal })
  if (response.status === 404) return null
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<OtterEntry>(response)
}

export async function searchOtterEntry(query: string, signal: AbortSignal): Promise<{ entryId: string; alternatives: OtterEntryLink[] } | null> {
  const response = await apiFetch(`/api/paper-dictionary/search?${new URLSearchParams({ w: query })}`, { signal })
  if (response.status === 404) return null
  if (!response.ok) throw await apiErrorFromResponse(response)
  const { entryId, alternatives = [] } = await readJsonResponse<{ entryId: string; alternatives?: OtterEntryLink[] }>(response)
  return { entryId, alternatives }
}

export async function fetchPaperDictionaryStatus(
  fetchImpl: typeof fetch = apiFetch,
): Promise<PaperDictionaryStatus> {
  const response = await fetchImpl('/api/paper-dictionary/status')
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return readJsonResponse<PaperDictionaryStatus>(response)
}

export type PaperDictionarySenseMatch = {
  entryId: string
  posGroupIndex: number
  senseId: string
  gloss: string
}

export type PaperDictionarySenseResponse = {
  schemaVersion: string
  requestId: string
  sourceRevision: string
  selectedText: string
  status: 'ok' | 'none'
  match: PaperDictionarySenseMatch | null
  phrase: { text: string; gloss: string } | null
  otterSenseId?: string | null
}

export async function requestPaperDictionaryLookup(
  input: {
    paperId: string
    sourceRevision: string
    segments: Array<{ streamId: string; start: number; end: number; selectedText: string }>
  },
  fetchImpl: typeof fetch = apiFetch,
  signal?: AbortSignal,
): Promise<PaperDictionaryResponse> {
  const response = await fetchImpl('/api/paper-dictionary/lookup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      schemaVersion: 'paper-dictionary-request-v1',
      paperId: input.paperId,
      sourceRevision: input.sourceRevision,
      segments: input.segments,
    }),
    signal,
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const data = await readJsonResponse<PaperDictionaryResponse | null>(response)
  if (!data?.status) throw new ApiError(response.status, '', INVALID_RESPONSE_CODE, { retryable: true })
  return data
}

export async function requestPaperDictionarySense(
  input: {
    paperId: string
    sourceRevision: string
    segments: Array<{ streamId: string; start: number; end: number; selectedText: string }>
  },
  fetchImpl: typeof fetch = apiFetch,
  signal?: AbortSignal,
): Promise<PaperDictionarySenseResponse> {
  const response = await fetchImpl('/api/paper-dictionary/sense', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      schemaVersion: 'paper-dictionary-sense-request-v1',
      paperId: input.paperId,
      sourceRevision: input.sourceRevision,
      segments: input.segments,
    }),
    signal,
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const data = await readJsonResponse<PaperDictionarySenseResponse | null>(response)
  if (!data?.status) throw new ApiError(response.status, '', INVALID_RESPONSE_CODE, { retryable: true })
  return data
}

// 本卷词汇（獭獭第五期第一档）：一份卷里值得教的词，分六类。考点（答案派生）只给能看答案的人。
export type PaperVocabularyCategory = 'newSense' | 'cloze' | 'lowFrequency' | 'phrase' | 'outOfSyllabus' | 'grammar'

export type PaperVocabularyKeyword = {
  kind: 'cloze' | 'grammarFill' | 'grammarFillPrompt'
  number: number | null
  prompt: string | null
  surface: string
}

export type PaperVocabularyItem = {
  entryId: string
  /** 卷面上词典里没有的词（超纲词占位，还没有词条）。 */
  stray?: boolean
  headword: string
  kind: 'word' | 'phrase'
  ipa: Accents | null
  categories: PaperVocabularyCategory[]
  stage: 'high' | 'mid' | 'low' | null
  level: string | null
  /** source 'paper'：卷面括注（超纲词）。 */
  gloss: { pos: string; glossZh: string; senseId: string | null; source?: 'paper' } | null
  curriculumMeanings: string[]
  newSense: { senseId: string; pos: string; glossZh: string; counts: { gaokao: number; mock: number } } | null
  keywords: PaperVocabularyKeyword[]
  hits: number
  functionWord: boolean
  defaultSelected: boolean
  dictation: boolean
  position: number
  papers: number | null
  counts: { gaokao: number; mock: number }
  example: {
    text: string
    ranges: [start: number, end: number][]
    groupId: string
    paragraphId: string | null
    questionId: string | null
    label: string
  } | null
}

export type PaperVocabulary = {
  schema: 'paper-vocabulary-v1'
  ruleVersion: string
  answersIncluded: boolean
  paper: { paperId: string; versionName: string | null; title: string | null; shortTitle: string | null; tier: string | null; year: number | null }
  counts: Record<PaperVocabularyCategory, number>
  items: PaperVocabularyItem[]
}

export async function fetchPaperVocabulary(paperId: string, version: string | null, signal: AbortSignal): Promise<PaperVocabulary | null> {
  const params = new URLSearchParams(version ? { version } : {})
  const query = params.size ? `?${params}` : ''
  const response = await apiFetch(`/api/paper-dictionary/papers/${encodeURIComponent(paperId)}/vocabulary${query}`, { signal })
  if (response.status === 404) {
    const error = await apiErrorFromResponse(response)
    if (error.code === 'PAPER_VOCABULARY_NOT_INDEXED') return null
    throw error
  }
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<PaperVocabulary>(response)
}
