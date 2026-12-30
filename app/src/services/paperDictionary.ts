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
  /** 选区在完形、七选五、语法选择的选项里（BUB-594）：不标「本文」、不问本文义；leadSenseId 是判过的义项，只用来排第一。 */
  optionClass?: 'cloze-option'
  leadSenseId?: string | null
  /** 这一处是人名、地名、缩写……（BUB-564）；判过本文义的、完形类选项里的不给。 */
  nameMark?: OtterNameMark | null
  /** 这个词形也是别的词条的变形（lives：life、live），卡片上写「也可能是」。 */
  alternatives?: OtterEntryLink[]
  phrases?: OtterPhraseHit[]
  /** 会把旁边的空（题号 nos）的答案写出来的义项（BUB-765）：轮到它当小卡主行时，那一题的讲评没开就不列释义。 */
  blankLeaks?: Array<{ senseId: string; nos: string[] }>
  /** 这一处没查完（服务器太忙）：给的词条只是按词形查的，不知道在不在短语里、是不是人名（BUB-765）。自动再查过一次还没查完才会到页面上。 */
  placePending?: true
}

export type OtterEntryLink = { entryId: string; headword: string }
export type OtterPhraseHit = OtterEntryLink & {
  senseId: string
  glossZh: string
  /** false：这一处没判义，或在选项里；打开词条时不标「本文」。 */
  inText?: boolean
  /** 点到的词是这条短语的词，短语在这里判过：小卡主行先给它，单词自己的本文义排第二行（BUB-765）。 */
  lead?: boolean
  /** 主行的短语里，点到的词自己没判过时第二行列哪个义；known：同一条短语里这个词在别处判过（BUB-765）。 */
  word?: { senseId: string; known: boolean }
  /** 这条短语的释义会写出句里哪几个空的答案（题号）：那一题的讲评没开，小卡不列释义（BUB-765）。 */
  leak?: string[]
  source: { groupId: string | null; paragraphId?: string; questionId?: string }
}

type WordCounts = { gaokao: number; mock: number }
export type Accents = { uk: string | null; us: string | null }

export type OtterExample = {
  exampleId: string
  text: string
  highlightRanges?: [start: number, end: number][]
  /** 例句比卷面那一句句首少掉的字数（题号空格、圆点）；跳回卷面的位置要加上它。没少就没有这个字段（BUB-701）。 */
  textOffset?: number
  zh?: string
  source: {
    paperId: string
    label: string
    groupId: string
    locator: { paragraphId?: string; questionId?: string; paragraph?: number; sentence?: number }
    /** false：这份卷当前读者打不开（生产里还没有，或软发布而不是员工），出处只给文字。缺省当能打开。 */
    linkable?: boolean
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
  /** 只用于某个词形的义项（分词形容词义，如 experienced「有经验的」挂在 w:experience 下，BUB-518）；小写表面形式。 */
  form?: string | null
  examples: OtterExample[]
  /** 义项配图和图注（义项资产表，BUB-519）；只有能给学生看的图才有。 */
  asset?: OtterSenseAsset
}

export type OtterSenseAsset = {
  image: { src: string; width: number | null; height: number | null; mode: string; alt: string | null }
  caption: { english: string; chinese: string; highlight: string | null } | null
  /** 派生词借的词根的图（BUB-545）：图和图注例句都是词根的，页面要标「词根 X + -后缀」。 */
  borrowed?: { root: string; affixes: string[] }
}

/** 频次徽章用到的几项。 */
export type OtterFrequencyBadge = {
  counts: Pick<OtterFrequencyCounts, 'real' | 'mock' | 'mockGroups' | 'papers' | 'byYear'>
  years: number[]
  realPapers: number
}

/** 卷面这一处是哪种专名（按处存，不按词形；BUB-564）。text：整个名字（Gary Fuller）或缩写在原文里的全称；只有这一个词、和卷面写法一样、缩写全称没有依据时都不给。 */
export type OtterNameMark = {
  kind: 'person' | 'animal' | 'place' | 'shop' | 'org' | 'work' | 'brand' | 'dynasty' | 'abbr' | 'other'
  text?: string
}

export type OtterEntry = {
  entryId: string
  version: number
  headword: string
  lists: string[]
  /** 课标只收了派生词的词根（contribute ← contribution）：算已知，不标超纲。 */
  curriculumRoot?: boolean
  /** 由课标词派生、合成的常用词升的词条（carefully、wildlife；opaque 是拆了看不出意思的 participant）：算已知，不挂标签。 */
  indexTier?: 'derived' | 'compound' | 'opaque' | 'offSyllabus'
  /** 「超纲」标签（BUB-634）：服务器按词汇报告的归类定，点词和词条页同一个函数；页面不自己看 indexTier。 */
  offSyllabus?: true
  /** 国名、地名、语言名：不算超纲词（BUB-596）。 */
  properName?: true
  /** 构词行（BUB-518）：派生/合成的拆法，或课标词根的相关词。 */
  morphology?: {
    kind: 'derivation' | 'compound' | 'rootOf'
    parts?: { text: string; kind: 'prefix' | 'base' | 'suffix' | 'part'; entryId?: string }[]
    phrase?: OtterEntryLink
    related?: OtterEntryLink
  }
  variants: string[]
  forms: { form: string; tags?: string[] }[]
  /** 短语、只有一种读音的词：整条的录音；几种读音的在每条读音里（BUB-785）。 */
  audio?: Accents | null
  pronunciations: { pronunciationId: string; ipa: Accents; audio: Accents | null; label?: string; surfaces?: string[] }[]
  counts: WordCounts
  senses: OtterSense[]
  kind?: 'word' | 'phrase'
  relatedPhraseLinks?: OtterEntryLink[]
  /** 频次徽章数据（真题卷数 n/realPapers + 逐年竖条）。服务器刚启动、还没聚好时没有这个字段。 */
  frequency?: { counts: OtterFrequencyCounts; years: number[]; realPapers: number }
  /** 'index'：计数来自词典底座；没有 frequency 时（更新中、出错）不拿词条文件里的旧计数顶上。 */
  frequencySource?: 'index'
  /** 义项的 origin、folded、counts 和先后已按已判次数给好（BUB-552）；没有时照词条文件，页面自己按次数排。 */
  sensesByUse?: true
  /** 查的是被并掉的旧词条 id 时，服务器给保留词条，这里是旧 id（BUB-512）。 */
  redirectedFrom?: string
  /** 词头又是别的词的变形（found 是 find 的过去式，BUB-561）：原形的几个常用义；first = 卷子里判给原形的更多，排在前面。 */
  formBase?: OtterEntryLink & Pick<OtterEntry, 'variants' | 'forms' | 'senses'> & { form: string; label: string; first: boolean
    /** 只数写成本页词形的原形（being 页不写 be 的次数，BUB-599）。 */
    frequency?: OtterFrequencyBadge }
  /** 并进这个词条的旧词条的词头，词头下面写「也写作」。 */
  mergedHeadwords?: string[]
}

// 服务器刚启动、词典还没载完时点词接口回 503 + Retry-After（最多 2 秒）。这里静默等一下再试一次，
// 第二次还失败才交给调用方报错；只认 503，其他错误照旧。
// 再试那次带 x-eqb-retry，服务器记查词结果时不把一次查词算成两次失败（BUB-639）。
export async function retryOnceWhenWarming(send: (retry?: Record<string, string>) => Promise<Response>, signal?: AbortSignal | null): Promise<Response> {
  const response = await send()
  if (response.status !== 503) return response
  const seconds = Number(response.headers.get('retry-after'))
  const waitMs = Math.min(2000, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000)
  await sleep(waitMs, signal)
  return send({ 'x-eqb-retry': '1' })
}

/** 等一会儿；中途取消（换词、关卡）就按取消抛出。 */
function sleep(waitMs: number, signal?: AbortSignal | null) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, waitMs)
    function onAbort() { clearTimeout(timer); reject(signal?.reason) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const PLACE_RETRY_MS = 500
/** 点词那一处没查完（placePending，BUB-765）：隔半秒再查一次，只查这一次，服务器那次等得久一点。调用方只等最后的结果，
 *  中间不显示词条，免得先闪一个别的意思。再查又没成就给头一次的，页面按「单独用时」列。 */
export async function placeSettled<T extends { placePending?: true }>(send: (again?: Record<string, string>) => Promise<T>, signal?: AbortSignal | null): Promise<T> {
  const first = await send()
  if (!first.placePending) return first
  await sleep(PLACE_RETRY_MS, signal)
  try {
    return await send({ 'x-eqb-retry': 'place' })
  } catch (error) {
    if (signal?.aborted) throw error
    return first
  }
}

/** 是词条编号（w: 正式词条、x: 超纲词条），不是单词本身。 */
export const isEntryId = (word: string) => /^[wx]:/u.test(word)
/** 超纲词条（BUB-595）：只有音标和释义，没有例句、出处、频次。 */
export const isExtraEntry = (entry: Pick<OtterEntry, 'entryId'>) => entry.entryId.startsWith('x:')

export async function fetchOtterEntry(word: string, signal: AbortSignal): Promise<OtterEntry | null> {
  const params = new URLSearchParams({ [isEntryId(word) ? 'id' : 'w']: word })
  const response = await retryOnceWhenWarming(() => apiFetch(`/api/paper-dictionary/entry?${params}`, { signal }), signal)
  if (response.status === 404) return null
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<OtterEntry>(response)
}

export async function searchOtterEntry(query: string, signal: AbortSignal): Promise<{ entryId: string; alternatives: OtterEntryLink[] } | null> {
  const response = await retryOnceWhenWarming(
    (retry) => apiFetch(`/api/paper-dictionary/search?${new URLSearchParams({ w: query })}`, { signal, headers: retry }), signal)
  if (response.status === 404) return null
  if (!response.ok) throw await apiErrorFromResponse(response)
  const { entryId, alternatives = [] } = await readJsonResponse<{ entryId: string; alternatives?: OtterEntryLink[] }>(response)
  return { entryId, alternatives }
}

/** 听力原文里点的词是不是人名、地名（BUB-564），或在这里判过的短语里（BUB-765，只给编号，sense 是单词自己判过的义）：没有卷面坐标，给词和前后文，服务器在这个题组的录音稿里找。 */
export async function fetchNameNear(place: { paperId: string; groupId: string; word: string; before: string; after: string },
  signal: AbortSignal): Promise<{ placePending?: true; nameMark: OtterNameMark | null; phrase: { entryId: string; senseId: string } | null; sense?: { entryId: string; senseId: string }; word?: { entryId: string; senseId: string; known: boolean } }> {
  const params = new URLSearchParams({ paper: place.paperId, group: place.groupId, w: place.word, before: place.before, after: place.after })
  return placeSettled(async (again) => {
    const response = await apiFetch(`/api/paper-dictionary/name-near?${params}`, { signal, headers: again })
    if (!response.ok) throw await apiErrorFromResponse(response)
    return readJsonResponse<Awaited<ReturnType<typeof fetchNameNear>>>(response)
  }, signal)
}

/** 拆词卡（BUB-518）：獭獭词典没有词条的派生词。parts 只在拆法可信时给；base 是能点过去的课标词条。 */
export type WordBreakdown = {
  word: string
  /** rootOf：课标只收了派生词的词根（contribute ← contribution），只给释义和相关词；gloss：只有侧表原文义；
   * contraction：缩写（don't → do + not）；possessive：代词所有格（everyone's）。 */
  kind: 'derivation' | 'compound' | 'rootOf' | 'gloss' | 'contraction' | 'possessive'
  /** 表里没有、按构词现场拆的（superteams）：没有整词释义，部件各带常用义。 */
  guessed?: boolean
  base: OtterEntryLink | null
  /** 合成词对应的短语词条（breakthrough → break through）。 */
  phrase: OtterEntryLink | null
  /** fixed：合成词开头、结尾固定是另一个意思的部件（student-led 的 led），zh 是人工定的，列得出来。 */
  parts: { text: string; kind: 'prefix' | 'base' | 'suffix' | 'part' | 'ending'; entryId?: string; zh?: string; examples?: string[]; fixed?: 'head' | 'tail' }[] | null
  /** 缩写的其他读法（it's = it + has）。 */
  alsoParts?: NonNullable<WordBreakdown['parts']>[]
  /** rootOf 的相关词（contribution）。 */
  related?: OtterEntryLink | null
  /** inContext：侧表原文义里锚点原句就是点词这一段的那条（排在最前）。 */
  senses: { pos: string; zh: string; inContext?: boolean }[]
  attribution: string
}

/** context：点词所在段落的文字（可选），侧表原文义按它排序。 */
export async function fetchWordBreakdown(word: string, signal: AbortSignal, context = ''): Promise<WordBreakdown | null> {
  const params = new URLSearchParams({ w: word })
  if (context) params.set('c', context.slice(0, 1500))
  const response = await retryOnceWhenWarming(() => apiFetch(`/api/paper-dictionary/breakdown?${params}`, { signal }), signal)
  if (response.status === 404) return null
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<WordBreakdown>(response)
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
  const body = JSON.stringify({
    schemaVersion: 'paper-dictionary-request-v1',
    paperId: input.paperId,
    sourceRevision: input.sourceRevision,
    segments: input.segments,
  })
  return placeSettled(async (again) => {
    const response = await retryOnceWhenWarming((retry) => fetchImpl('/api/paper-dictionary/lookup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...retry, ...again },
      body,
      signal,
    }), signal)
    if (!response.ok) throw await apiErrorFromResponse(response)
    const data = await readJsonResponse<PaperDictionaryResponse | null>(response)
    if (!data?.status) throw new ApiError(response.status, '', INVALID_RESPONSE_CODE, { retryable: true })
    return data
  }, signal)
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
  /** 写出来的那种口音的录音地址。旧缓存里没有这个字段。 */
  audio?: string | null
  /** 这份卷里有几种意思、读音又不同的词（record）：每种读音、它的标注和这种读音的一条释义。 */
  readings?: { ipa: Accents; label?: string; audio?: string | null; gloss?: { pos: string; glossZh: string; senseId: string } }[]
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
  /** text 为空：这个词只在短文改错里出现，错句不当例句，只给出处。 */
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

/** null：还没整理到；'out-of-scope'：这份卷不收词汇，以后也不会有。 */
export async function fetchPaperVocabulary(paperId: string, version: string | null, signal: AbortSignal): Promise<PaperVocabulary | 'out-of-scope' | null> {
  const params = new URLSearchParams(version ? { version } : {})
  const query = params.size ? `?${params}` : ''
  const response = await apiFetch(`/api/paper-dictionary/papers/${encodeURIComponent(paperId)}/vocabulary${query}`, { signal })
  if (response.status === 404) {
    const error = await apiErrorFromResponse(response)
    if (error.code === 'PAPER_VOCABULARY_NOT_INDEXED') return null
    if (error.code === 'PAPER_VOCABULARY_OUT_OF_SCOPE') return 'out-of-scope'
    throw error
  }
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<PaperVocabulary>(response)
}

// 词汇报告（BUB-634，契约第 9 节）：归类比例、标色、句长、熟词生义。
export type VocabReportClass = 'junior' | 'senior' | 'derived' | 'explained' | 'off' | 'pending'
/** 位置：第几段、段内码位；sentence、sentenceStart 是第几句和这句从段内哪里起，跳回卷面用。 */
export type VocabReportSpot = { block: number; start: number; end: number; word: string; nth: number | null; sentence?: number; sentenceStart?: number }
export type VocabReportStat = {
  counted: number
  counts: Record<VocabReportClass, number>
  pct: Record<VocabReportClass, number>
  /** 超纲词有几个：同一家的只算 1 个，出现几次也只算 1 个。 */
  offWords: number
  yellow: number
  pendingWords: number
  pendingSenses: number
  sentences: number
  avgSentence: number | null
  longest: number | null
  fk: number | null
  unfamiliar: number
  /** 英文词数，人名也算（counted 是归了类的词，两个数不一样）。整卷没有这一项。 */
  words?: number
  /** 阅读、七选五的选项；没录全是 null。 */
  choices?: { count: number; words: number; average: number } | null
  /** 只有整卷有：四篇阅读的正文、题干、选项一共多少词。 */
  readingLoad?: number | null
}
/** 一个数和同题位真题比（server/paper-dictionary/vocabReference.mjs 定界线和分档）。 */
export type VocabCompareItem = { value: number; min: number; p10: number; p90: number; max: number; papers: number
  /** 只有超纲词：多于百分之几的真题（多于每一份才是 100），和每份真题各几个（从少到多）。 */
  above?: number; values?: number[] }
  & ({ side: 'in' } | { side: 'over' | 'under'; gap: number; clear: boolean })
export type VocabMetric = 'words' | 'choices' | 'sentence' | 'derived' | 'offWords'
export type VocabReportCompare = {
  basis: { from: number; to: number; papers: number; self: boolean }
  total: number
  inside: number
  /** 真题互相比，同样这几项通常几项在区间内。 */
  peers: { low: number; high: number; least: number; papers: number } | null
  paper: Partial<Record<'load' | 'sentence' | 'derived' | 'offWords', VocabCompareItem>>
  slots: Record<string, Partial<Record<VocabMetric, VocabCompareItem>>>
  /** 正文没录全的篇（family），只比选项。 */
  incomplete: string[]
  /** 真题平均几处熟词生义；这份卷还有不少词没判义时不给。 */
  senses?: number
}
export type VocabReportStatus = 'ready' | 'partial' | 'none'
export type VocabReportPassage = {
  groupId: string
  /** reading-a、seven-choices、cloze……，和 compare.slots 的键一样。 */
  family: string
  status: VocabReportStatus
  stat: VocabReportStat
  blocks: { paragraphId: string }[]
  tokens: (VocabReportSpot & { class: VocabReportClass | 'excluded'; why: string; base?: string; /** 是哪一家的：超纲词是家里的头一个词；只在 3100 的是让它标黄的那个 3100 词（scaling、small-scale 都是 scale）。 */ kin?: string; colour?: 'red' | 'yellow'; asked?: boolean })[]
  senses: (VocabReportSpot & { senseId: string; by: string; here: string | null; taught: string | null; quote?: [string, string] })[]
  /** 每道阅读题四个选项各几个词。 */
  questions?: { number: number | null; lengths: number[] }[]
}
/** 听力的标色（BUB-776）：不进 passages，整卷的数和真题比较都不算它。没判完时只有 status。 */
export type ListeningVocabReport = {
  status: VocabReportStatus
  blocks: ({ groupId: string; question: number | null; option?: string } | { groupId: string; segmentId: string; sentenceId: string })[]
  /** 只有上色的词；senseId 是这一处判过的本文义。 */
  tokens: (VocabReportPassage['tokens'][number] & { senseId?: string })[]
  senses: VocabReportPassage['senses']
}
export type PaperVocabReport = {
  paperId: string
  versionName: string
  /** 卷名跟着报告来：词表那份大，常常晚到。 */
  shortTitle?: string | null
  paper: { status: VocabReportStatus; stat: VocabReportStat }
  passages: VocabReportPassage[]
  /** 没有听力的卷不给。 */
  listening?: ListeningVocabReport
  /** 没有同类真题可比时为 null。 */
  compare: VocabReportCompare | null
}

/** 没登录、没建索引、版本对不上都当没有报告（null）：标色和身份行只是不出现。 */
export async function fetchPaperVocabReport(paperId: string, version: string | null, signal?: AbortSignal): Promise<PaperVocabReport | null> {
  const query = version ? `?${new URLSearchParams({ version })}` : ''
  const response = await apiFetch(`/api/paper-dictionary/papers/${encodeURIComponent(paperId)}/vocab-report${query}`, { signal })
  if (response.status === 401 || response.status === 404) return null
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<PaperVocabReport>(response)
}

// —— 真题词频看板、按词找篇章（獭獭词典第一档，2026-12-10）——

export type OtterGroupType = 'reading' | 'sevenChoices' | 'cloze' | 'grammarFill' | 'listening' | 'writing' | 'errorCorrection' | 'other'
export type OtterLevel = 'required' | 'elective' | 'initial' | 'beyond' | 'phrase' | 'root' | 'derived' | 'late' | 'lateDerived' | 'other'
export type OtterLevelFilter = 'senior' | 'required' | 'elective' | 'initial' | 'beyond' | 'phrase' | 'all'
export type OtterFrequencySort = 'recent' | 'real' | 'mock' | 'papers' | 'alpha'

export type OtterFrequencyCounts = {
  real: number
  recent: number
  mock: number
  /** 模拟卷里出现过的篇数，和「在卷子里」的「模拟 N」同一个数；只有词条徽章带。 */
  mockGroups?: number
  papers: number
  /** 真题选项、选项库里的命中（考点）。 */
  options: number
  byYear: Record<string, number>
  byType: Partial<Record<OtterGroupType, number>>
}

export type OtterFrequencyItem = {
  rank: number
  entryId: string
  headword: string
  kind: 'word' | 'phrase'
  level: OtterLevel
  counts: OtterFrequencyCounts
}

export type OtterFrequencyPage = {
  /** 生产词典索引还没就绪或正在更新（读侧库后才有）：total 为 0，界面显示「更新中」。 */
  pending?: boolean
  updating?: boolean
  total: number
  sort: OtterFrequencySort
  level: OtterLevelFilter
  levels: Partial<Record<OtterLevel, number>>
  years: number[]
  realPapers: number
  items: OtterFrequencyItem[]
}

export async function fetchOtterFrequency(
  query: { sort?: OtterFrequencySort; level?: OtterLevelFilter; type?: OtterGroupType | null; q?: string; offset?: number; limit?: number },
  signal?: AbortSignal,
): Promise<OtterFrequencyPage> {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
  const response = await apiFetch(`/api/paper-dictionary/frequency?${params}`, { signal })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<OtterFrequencyPage>(response)
}

export type OtterPassageSentence = {
  sentenceText: string
  highlightRanges: [start: number, end: number][] | null
  senseId: string
  glossZh: string
  paragraphId: string | null
  questionId: string | null
  sentence: number | null
  /** 底座全量位置接上后才有值。 */
  sentenceStart: number | null
  blockHash: string | null
  /** 完形选项只有一个词：它那一空所在的原句，空写成「____」；ranges 是空的区间（code point）。 */
  blank?: { text: string; ranges: [start: number, end: number][] } | null
}

/** 词条页「在卷子里」：一篇（题组）一行。界面由点词线程写，数据接口在这里（2026-12-10 两线程定）。 */
export type OtterPassage = {
  groupId: string
  paperId: string
  source: 'real' | 'mock'
  year: number | null
  type: OtterGroupType
  hits: number
  /** 这篇里在选项或选项库出现过（考点）。 */
  tested: boolean
  paperLabel: string
  sectionLabel: string | null
  sentences: OtterPassageSentence[]
  /** false：这份卷当前读者打不开，出处只给文字。缺省当能打开。 */
  linkable?: boolean
}

export type OtterPassagesResponse = {
  entryId: string
  headword: string
  counts: OtterFrequencyCounts
  /** 库里有真题的全部年份（从早到晚）。 */
  years: number[]
  recentFrom: number | null
  /** 真题卷总数（看得到的），徽章「n/37」的分母。 */
  realPapers: number
  total: number
  /** 筛选之后真题、模拟各几篇（facets.source 不随题型、意思变）。 */
  bySource: { real: number; mock: number }
  /** 底座还没就绪：先别当成「没有出处」。 */
  pending?: boolean
  /** 这个词正在更新（批量写、对账前），通常几十秒：items 为空，显示「更新中，稍后刷新」。 */
  updating?: boolean
  facets: {
    source: { real: number; mock: number }
    type: Partial<Record<OtterGroupType, number>>
    years: Record<string, number>
    senses: Record<string, number>
  }
  items: OtterPassage[]
}

export async function fetchOtterPassages(
  entryId: string,
  query: { source?: 'real' | 'mock' | 'all'; type?: OtterGroupType | null; senseId?: string | null },
  signal?: AbortSignal,
): Promise<OtterPassagesResponse | null> {
  const params = new URLSearchParams()
  if (query.source && query.source !== 'all') params.set('source', query.source)
  if (query.type) params.set('type', query.type)
  if (query.senseId) params.set('senseId', query.senseId)
  const response = await apiFetch(`/api/paper-dictionary/entries/${encodeURIComponent(entryId)}/passages?${params}`, { signal })
  if (response.status === 404) return null
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<OtterPassagesResponse>(response)
}

/** 缺例句的义项从生产词典索引补一句（BUB-479）。索引没就绪时 pending=true、examples 为空。 */
export async function fetchOtterSenseExamples(
  entryId: string,
  senseIds: string[],
  signal?: AbortSignal,
): Promise<{ pending: boolean; examples: Record<string, OtterExample> } | null> {
  const params = new URLSearchParams({ senses: senseIds.join(',') })
  const response = await apiFetch(`/api/paper-dictionary/entries/${encodeURIComponent(entryId)}/sense-examples?${params}`, { signal })
  if (response.status === 404) return null
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<{ pending: boolean; examples: Record<string, OtterExample> }>(response)
}

// 词典第二档（词条页）：听录音里怎么读、真题里常一起出现、完形常同组选项。索引没启用（503）时返回 null，词条页不显示这几节。
export type OtterHeardMark = { type: string; from: number; to: number; heard?: string }
export type OtterHeardItem = {
  paperId: string; groupId: string; label: string; tier: string; year: number | null
  sentenceId: string; text: string; target: [number, number]; start: number; end: number
  audioUrl: string | null; accent: string | null; marks: OtterHeardMark[]
}
export type OtterCollocationExample = {
  paperId: string; groupId: string; label: string; text: string | null; highlights: [number, number][]
}
export type OtterCollocation = {
  entryId: string; headword: string | null; form: string; count: number; articles: number; score: number; examples: OtterCollocationExample[]
}
export type OtterCoOption = {
  entryId: string; headword: string | null; times: number; articles: number
  example: { paperId: string; groupId: string; questionId: string; label: string } | null
}

async function fetchInsight<T>(entryId: string, part: string, signal: AbortSignal): Promise<T | null> {
  const response = await apiFetch(`/api/paper-dictionary/entries/${encodeURIComponent(entryId)}/${part}`, { signal })
  if (response.status === 503 || response.status === 404) {
    // 读完正文再放手，不然浏览器一直算它在途（页面等不到 networkidle）。
    await response.text().catch(() => '')
    return null
  }
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<T>(response)
}

export const fetchEntryHeard = (entryId: string, signal: AbortSignal) =>
  fetchInsight<{ items: OtterHeardItem[] }>(entryId, 'heard', signal)
export const fetchEntryCollocations = (entryId: string, signal: AbortSignal) =>
  fetchInsight<{ before: OtterCollocation[]; after: OtterCollocation[] }>(entryId, 'collocations', signal)
export const fetchEntryCoOptions = (entryId: string, signal: AbortSignal) =>
  fetchInsight<{ items: OtterCoOption[] }>(entryId, 'co-options', signal)
