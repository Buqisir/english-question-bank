import { prepareBodyCanonicalTargets } from '../paper-canonical/routeCanonicalTargets.mjs'
import { paperAccess, paperHidden } from '../paper-canonical/visibility.mjs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import {
  DICTIONARY_ATTRIBUTION,
  DICTIONARY_MEMORY_CACHE_MAX_BYTES,
  DICTIONARY_MEMORY_CACHE_MAX_ENTRIES,
  DICTIONARY_REQUEST_SCHEMA,
  DICTIONARY_RESPONSE_SCHEMA,
  DICTIONARY_SCHEMA,
  DICTIONARY_STATUS_SCHEMA,
  FORM_LOOKUP_VERSION,
  MAX_DICTIONARY_BODY_BYTES,
  MAX_DICTIONARY_RESPONSE_BYTES,
  MAX_WORD_UTF16,
  DICTIONARY_LOOKUP_RPM,
  SENSE_PICK_DEFAULT_MODEL,
  SENSE_PICK_MAX_OCCURRENCE_UTF16,
  SENSE_PICK_MAX_OUTPUT_TOKENS,
  SENSE_PICK_PROMPT_VERSION,
  SENSE_PICK_RATE_VERSION,
  SENSE_PICK_REQUEST_SCHEMA,
  SENSE_PICK_RESERVED_INPUT_TOKENS,
  SENSE_PICK_RESPONSE_SCHEMA,
} from '../../shared/paper-dictionary/constants.mjs'
import { sensesByUse } from './senseUse.mjs'
import { plainSenses } from '../../shared/paper-dictionary/plainGloss.mjs'
import { neighbourWords } from '../../shared/paper-dictionary/sharedForms.mjs'
import { blankLeaks, blankSentence, leadPhrase, phraseLeaks } from './quickCard.mjs'
import { classifyCompleteEnglishWord } from '../../shared/paper-dictionary/wordToken.mjs'
import { MAX_SEGMENTS } from '../../shared/paper-selection/constants.mjs'
import {
  buildSelectionSourceFromConsumption,
  readSelection,
} from '../../shared/paper-selection/sourceProjection.mjs'
import { buildAdjacentContext } from '../../shared/paper-selection/segmentation.mjs'
import { createBoundedLru } from '../paper-translation/boundedLru.mjs'
import { createRuntimeState } from '../runtimeState.mjs'
import { createTranslationCacheStore } from '../paper-translation/cacheStore.mjs'
import { readPaperTranslationConfig } from '../paper-translation/config.mjs'
import { createTranslationScheduler } from '../paper-translation/scheduler.mjs'
import { createSingleFlight } from '../paper-translation/singleFlight.mjs'
import { createUsageLedger, unavailableLedger } from '../paper-translation/usageLedger.mjs'
import { lookupSurface, openPaperDictionary } from './store.mjs'
import { createSenseAssets, dedupeEntryAssets } from './senseAssets.mjs'
import { openOtterDictionary, openOtterDictionaryAsync, readOtterOccurrence } from './otter.mjs'
import { CLOZE_OPTION, isClozeOption, optionPhraseGloss } from '../../shared/paper-selection/clozeOption.mjs'
import { isVerbSense, pastTenseOnly, senseFitsForm } from '../../shared/paper-dictionary/formSense.mjs'
import { exampleFrom, fillSenseExamples } from './senseExamples.mjs'
import { createWordBreakdowns } from './wordBreakdown.mjs'
import { isExtraEntryId } from './extraEntryCards.mjs'
import { paperVocabularyTableSteps, paperVocabularyViewer } from './paperVocabulary.mjs'
import { enrichWithGaokao, sharedGaokaoVocabulary } from './gaokao.mjs'
import { buildSenseCandidates, createSensePickAdapter } from './sensePick.mjs'
import { createOtterFrequency, GROUP_TYPES, readLevelTables } from './frequency.mjs'
import { sharedInsightsClient } from './otterInsightsClient.mjs'
import { sectionLabel } from './otter.mjs'
import { formCounts } from './formBases.mjs'
import { PLACE_RETRY_WAIT_MS, PLACE_WAIT_MS, logPlaceRetry, matchSideRows, selectionSpans, spanArgs } from './sideLookup.mjs'
import { runStepsSync } from './steps.mjs'
import { offSyllabusLabel, preloadVocabTableSteps, sharedVocabTables } from './vocabReport.mjs'
import { runNamed, startNamed } from '../observability.mjs'
// 词条的频次徽章等 insights worker 的上限：超时就不出徽章（词条照常）。
const BADGE_WAIT_MS = 3000
// 这一处没查完时徽章也别久等：前端要么马上再查，要么已经等过一轮（BUB-765）。
const BADGE_PENDING_WAIT_MS = 300
// 卷面点词读底座出现行慢于这么多记一笔。
const LOOKUP_SLOW_MS = 100

function serviceError(code, message, status) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

function dictionaryPathFrom(rootDir, env) {
  return env.QUESTION_BANK_PAPER_DICTIONARY_PATH
    || path.join(rootDir, 'data', 'paper-dictionary', 'eqb-dictionary.sqlite')
}

function featureEnabled(env) {
  const raw = env.QUESTION_BANK_PAPER_DICTIONARY_ENABLED
  if (raw == null || raw === '') return true
  return !['0', 'false', 'off', 'no'].includes(String(raw).toLowerCase())
}

export function createPaperDictionaryRuntime({
  rootDir,
  loadCanonicalConsumption,
  loadSource,
  env = process.env,
  now = () => Date.now(),
  sharedState = null,
  gaokaoVocabulary = sharedGaokaoVocabulary,
  fetchImpl = fetch,
  sensePickAdapter,
  otterLoad = 'sync',
  loadOtterAsync = openOtterDictionaryAsync,
  onOtterLoad = () => {},
  otterRetryMs = 60_000,
  buildTables = runStepsSync, // the server passes its queue (runSliced in api.mjs)
  senseAssets = createSenseAssets({ file: path.join(rootDir ?? '.', 'server', 'paper-dictionary', 'otter-data', 'sense-assets-v2.json') }),
} = {}) {
  const enabled = featureEnabled(env)
  let vocabulary
  function gaokao() {
    if (vocabulary === undefined) {
      try {
        vocabulary = typeof gaokaoVocabulary === 'function' ? gaokaoVocabulary() : gaokaoVocabulary
      } catch (error) {
        console.warn('[paper-dictionary] gaokao vocabulary unavailable:', error.message)
        vocabulary = null
      }
    }
    return vocabulary
  }
  const filePath = dictionaryPathFrom(rootDir, env)
  // BUB-491: the server loads the otter dictionary once, asynchronously (~6,200 entry files; reading them in one
  // go held the event loop 0.7 s cold at startup). Until it is loaded `otter` is null and the routes wait for
  // whenOtterReady(); a failed load is retried every OTTER_RETRY_MS while callers get DICTIONARY_UNAVAILABLE.
  // Scripts and tests keep the synchronous open (otterLoad: 'sync', the default).
  let otter = null
  let otterStatus = enabled ? 'loading' : 'disabled'
  let otterLoading = null
  let otterRetryTimer = null
  let closed = false
  // A throwing listener must not turn into an unhandled rejection or stop the retries.
  const reportOtterLoad = event => {
    try { onOtterLoad(event) } catch { /* the listener's own failure is not the dictionary's */ }
  }
  function startOtterLoad() {
    otterStatus = 'loading'
    const stats = {}
    otterLoading = Promise.resolve()
      .then(() => loadOtterAsync(rootDir, { stats }))
      .then(loaded => {
        otter = loaded
        otterStatus = 'ready'
        void senseAssets.load()
        reportOtterLoad({ status: 'ready', ms: Math.round(stats.ms ?? 0), maxSliceMs: Math.round(stats.maxSliceMs ?? 0),
          slices: stats.slices ?? 0, files: stats.files ?? 0, entries: loaded.listEntries().length })
      }, error => {
        otterStatus = 'failed'
        reportOtterLoad({ status: 'failed', error })
        if (closed) return
        otterRetryTimer = setTimeout(startOtterLoad, otterRetryMs)
        otterRetryTimer.unref?.()
      })
  }
  if (enabled) {
    if (otterLoad === 'async') {
      startOtterLoad()
      void preloadVocabTableSteps(rootDir ?? '.')
        .then(steps => buildTables((function* () { yield* steps; yield* paperVocabularyTableSteps() })())).catch(() => { /* 用到时照旧读 */ })
    }
    else {
      otter = openOtterDictionary(rootDir)
      otterStatus = 'ready'
    }
  }
  /** 'ready' | 'loading' | 'failed' | 'disabled', after waiting up to timeoutMs for a load in progress. */
  async function whenOtterReady(timeoutMs = 0) {
    if (otterStatus !== 'loading' || !otterLoading || timeoutMs <= 0) return otterStatus
    let timer
    await Promise.race([otterLoading, new Promise(resolve => { timer = setTimeout(resolve, timeoutMs) })])
    clearTimeout(timer)
    return otterStatus
  }
  function requireOtter() {
    if (!otter) throw serviceError('DICTIONARY_UNAVAILABLE', '词典暂不可用', 503)
    return otter
  }
  const publicOrigin = env.QUESTION_BANK_PUBLIC_ORIGIN || ''
  let opened = null

  // 本文义只看圈中的这一个词，不把后面的词并成短语。
  // 模型兜底借用翻译功能的开关、Key、工作区和月度额度。密钥只放行 qwen-mt-flash。
  // 账本就是翻译账本文件，rate_version 区分条目，缓存另开一个文件。
  const translationConfig = readPaperTranslationConfig(env)
  const senseModel = (env.QWEN_SENSE_MODEL || SENSE_PICK_DEFAULT_MODEL).trim() || SENSE_PICK_DEFAULT_MODEL
  const dataDir = translationConfig.dataDir || path.join(rootDir, 'data', 'paper-translation')
  let senseLedger = null
  let senseLedgerInitialized = false
  let senseCache = null
  let senseCacheInitialized = false
  const senseScheduler = createTranslationScheduler({ now })
  const senseFlight = createSingleFlight()
  const senseAdapter = sensePickAdapter || createSensePickAdapter({
    endpoint: translationConfig.endpoint,
    apiKey: translationConfig.apiKey,
    model: senseModel,
    fetchImpl,
  })

  function getSenseLedger() {
    if (senseLedgerInitialized) return senseLedger
    senseLedgerInitialized = true
    try {
      senseLedger = createUsageLedger({
        filePath: path.join(dataDir, 'translation-usage.sqlite'),
        monthlyBudgetCny: translationConfig.monthlyBudgetCny,
        rateVersion: SENSE_PICK_RATE_VERSION,
      })
    } catch {
      senseLedger = unavailableLedger()
    }
    return senseLedger
  }

  function getSenseCache() {
    if (senseCacheInitialized) return senseCache
    senseCacheInitialized = true
    try {
      senseCache = createTranslationCacheStore({
        filePath: path.join(dataDir, 'sense-cache.sqlite'),
      })
    } catch {
      senseCache = null
    }
    return senseCache
  }

  function sensePickReady() {
    return Boolean(
      enabled
      && translationConfig.enabled
      && translationConfig.keyAvailable
      && translationConfig.endpoint
      && translationConfig.configValid
    )
  }

  function sensePickReason() {
    if (!enabled) return 'disabled'
    if (!translationConfig.enabled) return 'disabled'
    if (!translationConfig.keyAvailable || !translationConfig.endpoint || !translationConfig.configValid) {
      return 'key-unavailable'
    }
    if (!getSenseLedger().available) return 'ledger-unavailable'
    if (translationConfig.monthlyBudgetCny == null) return 'budget-unconfigured'
    return 'ok'
  }

  function dictionary() {
    if (!enabled) return { available: false, reason: 'disabled', db: null, meta: null }
    if (!opened) opened = openPaperDictionary(filePath)
    return opened
  }

  const lexicalCache = createBoundedLru({
    maxEntries: DICTIONARY_MEMORY_CACHE_MAX_ENTRIES,
    maxBytes: DICTIONARY_MEMORY_CACHE_MAX_BYTES,
  })

  function status() {
    const current = dictionary()
    const senseEnabled = sensePickReady()
    return {
      schemaVersion: DICTIONARY_STATUS_SCHEMA,
      enabled,
      available: Boolean(current.available || otter?.available),
      phrasesAvailable: Boolean(otter?.phrasesAvailable),
      dictionaryVersion: current.meta?.dictionary_version || null,
      reason: enabled ? current.reason : 'disabled',
      sensePick: {
        enabled: senseEnabled,
        reason: sensePickReason(),
      },
      limits: {
        maxWordUtf16: MAX_WORD_UTF16,
        maxBodyBytes: MAX_DICTIONARY_BODY_BYTES,
        maxResponseBytes: MAX_DICTIONARY_RESPONSE_BYTES,
      },
    }
  }

  // The API passes the host-wide runtime state, so a user has one budget
  // across every API process (B4); other callers keep a private one.
  const budgets = sharedState || createRuntimeState({ filePath: ':memory:' })
  function admit(userId) {
    const { allowed } = budgets.admit('paper-dictionary-lookup', userId || 'anonymous', {
      limit: DICTIONARY_LOOKUP_RPM, windowMs: 60_000, at: now(),
    })
    if (!allowed) {
      throw serviceError('DICTIONARY_RATE_LIMITED', '查词正忙，请稍后再试', 429)
    }
  }

  function bodyPaperTargets(body) {
    return typeof body?.paperId === 'string' ? [{ paperId: body.paperId, consumerId: 'screen' }] : []
  }

  function resolveSource(paperId) {
    if (typeof loadSource === 'function') return loadSource(paperId)
    const consumption = loadCanonicalConsumption({
      paperId,
      consumerId: 'screen',
    })
    return buildSelectionSourceFromConsumption(consumption)
  }

  function requireAuth(context) {
    if (context?.authMode === 'enforced' && !context?.session?.userId) {
      throw serviceError('not_authenticated', 'not_authenticated', 401)
    }
  }

  function fitPayload(payload) {
    const clone = structuredClone(payload)
    const size = () => Buffer.byteLength(JSON.stringify(clone))
    if (size() <= MAX_DICTIONARY_RESPONSE_BYTES) return clone

    clone.truncated = true
    const senses = () => clone.entries.flatMap((entry) => entry.posGroups.flatMap((group) => group.senses))
    for (const priority of ['rare', 'common', 'core']) {
      for (const sense of senses()) {
        if (sense.priority === priority && sense.learnerExplanation) {
          sense.learnerExplanation = null
          if (size() <= MAX_DICTIONARY_RESPONSE_BYTES) return clone
        }
      }
    }
    let omitted = 0
    for (const entry of clone.entries) {
      for (const group of entry.posGroups) {
        if (group.senses.length > 1) {
          omitted += group.senses.length - 1
          group.senses = group.senses.slice(0, 1)
        }
      }
    }
    clone.omittedSenseCount = omitted
    if (size() <= MAX_DICTIONARY_RESPONSE_BYTES) return clone
    for (const sense of senses()) {
      if (typeof sense.learnerExplanation === 'string' && sense.learnerExplanation.length > 180) {
        sense.learnerExplanation = `${sense.learnerExplanation.slice(0, 180)}…`
      }
      if (typeof sense.shortGloss === 'string' && sense.shortGloss.length > 80) {
        sense.shortGloss = `${sense.shortGloss.slice(0, 80)}…`
      }
    }
    clone.truncated = true
    return clone
  }

  function lexicalEntry(surface) {
    const current = dictionary()
    if (!current.available) {
      throw serviceError('DICTIONARY_UNAVAILABLE', '词典暂不可用', 503)
    }
    const version = current.meta.dictionary_version || DICTIONARY_SCHEMA
    const cacheKey = `${version}\n${FORM_LOOKUP_VERSION}\n${surface}`
    const cached = lexicalCache.get(cacheKey)
    if (cached) return cached
    const found = lookupSurface(current.db, surface)
    const payload = {
      dictionaryVersion: version,
      status: found.status,
      entries: enrichWithGaokao(found.entries, gaokao()),
      attribution: current.meta.attribution || DICTIONARY_ATTRIBUTION,
    }
    lexicalCache.set(cacheKey, payload, JSON.stringify(payload).length)
    return payload
  }

  // lookup 与 sense 共用 schema 白名单、限流和来源校验。
  function resolveSelection({ body, context, userId, schemaVersion }) {
    requireAuth(context)
    const current = dictionary()
    if (!enabled || (!current.available && !otter?.available)) {
      throw serviceError('DICTIONARY_UNAVAILABLE', '词典暂不可用', 503)
    }
    if (!body || body.schemaVersion !== schemaVersion) {
      throw serviceError('DICTIONARY_REQUEST_INVALID', 'Unknown dictionary request schema', 400)
    }
    const allowedKeys = new Set(['schemaVersion', 'paperId', 'sourceRevision', 'segments'])
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
      throw serviceError('DICTIONARY_REQUEST_INVALID', 'Client-supplied dictionary controls are not allowed', 400)
    }
    if (typeof body.paperId !== 'string' || !body.paperId || typeof body.sourceRevision !== 'string') {
      throw serviceError('DICTIONARY_REQUEST_INVALID', 'paperId and sourceRevision are required', 400)
    }
    const maxSegments = schemaVersion === DICTIONARY_REQUEST_SCHEMA ? MAX_SEGMENTS : 1
    if (!Array.isArray(body.segments) || !body.segments.length || body.segments.length > maxSegments) {
      throw serviceError('DICTIONARY_REQUEST_INVALID', 'Invalid dictionary segment count', 400)
    }
    const segmentKeys = new Set(['streamId', 'start', 'end', 'selectedText'])
    if (body.segments.some(segment => !segment || Object.keys(segment).some(key => !segmentKeys.has(key)))) {
      throw serviceError('DICTIONARY_REQUEST_INVALID', 'Dictionary segment is malformed', 400)
    }
    admit(userId)

    let source
    try {
      source = resolveSource(body.paperId)
    } catch (error) {
      throw serviceError(error.code || 'SELECTION_SOURCE_UNAVAILABLE', 'Canonical consumption is not available', 409)
    }
    if (source.sourceRevision !== body.sourceRevision) {
      throw serviceError('SELECTION_SOURCE_MISMATCH', 'sourceRevision does not match', 409)
    }
    const slices = body.segments.map(segment => {
      try {
        return { ...readSelection(source, segment), segment }
      } catch (error) {
        const status = error.code === 'SELECTION_SOURCE_MISMATCH' ? 409 : 400
        throw serviceError(error.code || 'DICTIONARY_REQUEST_INVALID', error.message, status)
      }
    })
    return { source, slices }
  }

  // 词汇报告的判断表。没有表：标签照旧，只试一次。
  let noVocabTables = null
  const vocabTables = () => {
    if (noVocabTables) return noVocabTables
    try { return sharedVocabTables(rootDir ?? '.') } catch { return (noVocabTables = { words: new Map() }) }
  }

  function completeWord({ stream, segment }) {
    const word = classifyCompleteEnglishWord(stream.text, segment.start, segment.end)
    return word?.start === segment.start && word.end === segment.end ? word : null
  }

  async function lookup({ body, context, requestId = randomUUID(), userId, placeRetry = false }) {
    // BUB-554: the body names the paper; validate it in the worker before the synchronous open.
    // 主线程上的几段各有名字（lookup:*），卡顿日志里看得出是哪一段（BUB-653）。这一段记到第一个 await 为止。
    await runNamed('lookup:before', () => {
      requireAuth(context)
      return prepareBodyCanonicalTargets(context, bodyPaperTargets(body))
    })
    const { source, slices } = runNamed('lookup:source', () => resolveSelection({
      body, context, userId, schemaVersion: DICTIONARY_REQUEST_SCHEMA,
    }))
    const [slice] = slices
    const word = slices.length === 1 ? completeWord(slice) : null
    if (!word && slices.length === 1 && !/\S\s+\S/.test(slice.selectedText)) {
      throw serviceError('DICTIONARY_NOT_A_WORD', 'Selection is not one complete English word', 400)
    }
    // 这一处的出现行：默认读词典底座（worker 里查），QUESTION_BANK_OTTER_LOOKUP=git 或没有底座时读 git 分片（留一个发版周期）。
    const side = await sideOccurrences({ body, slices, word, context, placeRetry })
    // 没查完（不是查过没有）：前端据此先不给意思、再查一次。
    const placePending = side?.state === 'timeout' || side?.state === 'error'
    const matched = startNamed('lookup:match')
    // 缩写（10 am、LED、U. S.）按表给词条或释义，这一处的出现行挂在别的词条上（be、lead）时不用（BUB-595 收尾）。
    const short = word?.abbreviation ?? null
    const hits = side ? side.hits
      : slices.flatMap(({ stream, segment }) => (otter?.findPhrases(body.paperId, stream, segment, word) ?? [])
        .map(hit => ({ ...hit, option: isClozeOption(stream) })))
    const exact = slices.length === 1 ? hits.filter(hit => hit.exact) : []
    const primary = exact.length === 1 ? exact[0] : null
    const placed = !word ? null : side ? side.match : otter?.findOccurrence(body.paperId, slice.stream, word)
    const occurrence = short && placed?.entry?.entryId !== short.entryId ? null : placed
    // 没判义的行（senseId 为 null）照样给词条，只是不给本文义。
    const match = word && occurrence ? (occurrence.senseId ? senseFitsForm(occurrence, word.surface) : occurrence) : null
    const found = short ? otter?.entryById(short.entryId ?? '') : word ? otter?.find(word.surface) : null
    // 选中的就是一个短语本身（in front of、made up her mind），但这一处没有预制的短语出现记录：git 分片里没有这份卷
    // （新卷、软发布卷），或这一行还没判义。按选中的字面走和查词框一样的搜索（词形、物主代词、拼写变体），
    // 给词条不给本文义。选区比短语大、或两段选区都不猜。
    const literalText = !word && !primary && slices.length === 1
      ? slice.selectedText.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') : ''
    const literalId = literalText && literalText.length <= MAX_WORD_UTF16
      ? otter?.searchId?.(literalText, dictionary().db) ?? null : null
    const settled = primary?.entry ?? match?.entry ?? (found?.kind === 'phrase' ? null : found)
      ?? (literalId ? otter.entryById(literalId) : null)
    // lives、leaves 这类两个词条共用的词形：按前后的词先给一个，另一个放「也可能是」（BUB-595）。
    const shared = word && !short && !settled
      ? otter?.sharedForm?.(word.surface, neighbourWords(slice.stream.text, word.start, word.end)) ?? null : null
    const looked = settled ?? (shared ? otter.entryById(shared.entryId) : null)
    // 在判过的短语里、自己没判过：换成短语里的那个词（left behind 的 left 是 leave），并给第二行列哪个义（BUB-765）。
    const option = slices.length === 1 && isClozeOption(slice.stream)
    const inPhrase = word && !option && !short && !side?.name && looked && !match?.senseId
      ? hits.filter(hit => hit.judged !== false && !hit.option)
        .map(hit => ({ hit, headword: hit.entry.headword, inText: true, word: otter.wordInPhrase?.({ entryId: hit.entry.entryId, senseId: hit.sense.senseId }, looked, word.surface) ?? null })) : []
    const ownWord = inPhrase[leadPhrase(inPhrase, { surface: word?.surface, headword: item => item.word?.entry.headword ?? looked?.headword })]?.word ?? null
    const listed = ownWord?.entry ?? looked
    // 没有词条的词退到超纲词条（cognitive，BUB-595）：只给释义，没有本文义。
    const fallbackId = word && !short && !listed ? otter?.findFallbackId?.(word.surface, dictionary().db) ?? null : null
    const entry = listed ?? (fallbackId ? otter.entryById(fallbackId) : null)
    // 排查用（前端不显示）：词条从哪来。side-rows 底座的行、git-rows git 分片的行、literal 按选中字面、surface 按词形、extra 超纲词条。
    const lookupSource = !entry ? null
      : isExtraEntryId(entry.entryId) ? 'extra'
      : primary || match?.entry === entry ? (side ? 'side-rows' : 'git-rows')
        : literalId && entry.entryId === literalId && !word ? 'literal' : 'surface'
    // 预制短语索引没收到这一处时，现场比对紧跟着的短语（Sprang up → spring up）。
    const nearby = word && entry && !hits.length ? (otter?.nearbyPhrases?.(slice.stream, word, entry) ?? []).map(hit => ({ ...hit, judged: false })) : []
    const phrases = [...new Map([...hits, ...nearby].filter(hit => hit !== primary).map(({ entry, sense, source, glossZh, judged, option }) => [
      JSON.stringify([entry.entryId, sense.senseId, source]),
      { entryId: entry.entryId, headword: entry.headword, senseId: sense.senseId,
        glossZh: glossZh ?? (option ? optionPhraseGloss(entry, sense) : sense.glossZh), source,
        // false：没判义或在选项里，链接打开词条时不把这一条标成「本文」。
        inText: judged !== false && !option },
    ])).values()]
    const judgedSenseId = (primary ? (primary.judged === false ? null : primary.sense.senseId) : match?.senseId) ?? null
    // 小卡主行给什么（BUB-765）：点到的词在这里判过的短语里，一律先给短语，单词自己的本文义排第二行；
    // 会把旁边空的答案写出来的义、短语只给编号和记号，前端不列释义。选项卡不动。
    const plainWord = word && !option
    const leadAt = plainWord && !side?.name ? leadPhrase(phrases, { surface: word.surface, headword: entry?.headword }) : -1
    const place = option || slices.length > 1 ? null : blankSentence(slice.stream, word ?? slice.segment)
    // 单词判过、又没有短语领头：主行就是判好的本文义，不用查（判义时查过）。
    const leaks = !plainWord || (judgedSenseId && leadAt < 0) ? []
      : leakingSenses(place, entry).filter(({ senseId }) => !judgedSenseId || senseId === judgedSenseId)
    // 只在旧词典文件可用时回落查它。走到这里时 resolveSelection 已保证至少有一本词典可用，
    // 所以旧文件缺失（线上实况）时，獭獭词典没收录的词按「暂未加入」答，不报 503。
    const legacy = dictionary()
    const lexical = word && !entry && !(short && plainSenses(short.surface)) && legacy.available
      ? lexicalEntry(word.surface)
      : {
        dictionaryVersion: legacy.meta?.dictionary_version || DICTIONARY_SCHEMA,
        status: 'not-found', entries: [], attribution: '',
      }
    matched()
    const view = await withRelatedPhrases(entry, { context, surface: word?.surface, ...(placePending ? { badgeWaitMs: BADGE_PENDING_WAIT_MS } : {}) })
    return runNamed('lookup:reply', () => fitPayload({
      schemaVersion: DICTIONARY_RESPONSE_SCHEMA,
      requestId,
      sourceRevision: source.sourceRevision,
      dictionaryVersion: lexical.dictionaryVersion,
      selectedText: slice.selectedText,
      status: entry || (phrases.length && !lexical.entries.length) ? 'found' : lexical.status,
      entries: lexical.entries,
      truncated: false,
      attribution: lexical.attribution,
      otter: view,
      // 完形、七选五、语法选择的选项（cloze-option）：判过的义项只作排序（leadSenseId），本文义恒为空，前端就不会标「本文」。
      otterSenseId: option ? null : judgedSenseId,
      ...(option ? { optionClass: CLOZE_OPTION, leadSenseId: judgedSenseId ?? short?.senseId ?? null }
        : short?.senseId && !judgedSenseId ? { leadSenseId: short.senseId } : {}),
      // 人名、地名、缩写……（BUB-564）：判过本文义的以本文义为准；完形类选项不给。
      ...(side?.name && !option && !judgedSenseId ? { nameMark: side.name } : {}),
      ...(phrases.length ? { phrases: phrases.map((phrase, at) => {
        const leak = phraseLeaks(place, phrase.glossZh, otter?.lemmas?.())
        return { ...phrase, ...(at === leadAt ? { lead: true, ...(ownWord ? { word: { senseId: ownWord.senseId, known: ownWord.known } } : {}) } : {}), ...(leak ? { leak } : {}) }
      }) } : {}),
      ...(leaks.length ? { blankLeaks: leaks } : {}),
      ...(shared && listed === looked ? { alternatives: shared.alternatives } : {}),
      ...(lookupSource ? { lookupSource } : {}),
      ...(side?.state && side.state !== 'ok' ? { lookupSideState: side.state } : {}),
      ...(placePending ? { placePending: true } : {}),
    }))
  }

  const leakingSenses = (place, entry) => place && entry
    ? blankLeaks(place, entry, { base: otter?.formBase?.(entry.entryId), lemmas: otter?.lemmas?.() }) : []

  // 卷面点词、划选读底座的出现行（规划线程 12-19）。worker 在跑长任务时小请求要排队，等不过 PLACE_WAIT_MS 就先回「没查完」
  // （placePending，词条按字面、按词形给，前端再查一次），并记一笔：超时次数和 worker 当时手上的方法，上线一周后报超时占比。
  // 块哈希对不上（卷返修后底座还没重建）也记一笔，数量说明对账延迟。返回 null = 不读底座（开关 git、没有底座或 worker）。
  async function sideOccurrences({ body, slices, word, context, placeRetry }) {
    if (lookupFrom !== 'index') return null
    const side = sideReads(context)
    // worker 多次内存超限停用后（halted）不再拉起它，这一处读 git 分片（分片还在，留着的这一个周期里）。
    if (!side || !otter?.available || side.client.halted?.()) return null
    const spans = selectionSpans(slices)
    const empty = state => ({ state, match: null, hits: [] })
    if (!spans.length) return empty('noBlock')
    const started = performance.now()
    let answer
    try {
      answer = await side.client.call(side.index, 'otterAt', { paperId: body.paperId, spans: spanArgs(spans), staff: side.staff },
        { timeoutMs: placeRetry ? PLACE_RETRY_WAIT_MS : PLACE_WAIT_MS })
    } catch (error) {
      if (placeRetry) logPlaceRetry('paper', { ok: false, waitedMs: Math.round(performance.now() - started) })
      const timeout = error.code === 'OTTER_INSIGHTS_TIMEOUT'
      console.warn(`[paper-dictionary] lookup side-rows ${timeout ? 'timeout' : 'error'} ${JSON.stringify({
        paperId: body.paperId, waitedMs: Math.round(performance.now() - started), code: error.code ?? null,
        inFlight: side.client.inFlight?.() ?? null })}`)
      // 计算线程挂了（重启中）：这一处读 git 分片；超时和其他错误当没有行。
      if (error.code === 'OTTER_INSIGHTS_DOWN') return null
      return empty(timeout ? 'timeout' : 'error')
    }
    const tookMs = Math.round((performance.now() - started) * 10) / 10
    if (placeRetry) logPlaceRetry('paper', { ok: true, waitedMs: Math.round(tookMs) })
    const states = answer.state === 'ok' ? answer.spans.map(item => item.state) : [answer.state]
    if (states.includes('stale')) {
      console.info(`[paper-dictionary] lookup side-rows stale-block ${JSON.stringify({ paperId: body.paperId,
        locators: spans.filter((_, at) => answer.spans[at]?.state === 'stale').map(span => span.locator) })}`)
    }
    if (answer.state === 'ok' && answer.spans.some(item => item.via === 'parts')) {
      // 这份卷的合段还没重建进底座，按截查到了（BUB-603 过渡期）；重建完不该再出现。
      console.info(`[paper-dictionary] lookup side-rows via-parts ${JSON.stringify({ paperId: body.paperId })}`)
    }
    if (tookMs >= LOOKUP_SLOW_MS) console.info(`[paper-dictionary] lookup side-rows slow ${JSON.stringify({ paperId: body.paperId, tookMs })}`)
    if (answer.state !== 'ok') return empty(answer.state)
    const { match, hits, name } = runNamed('lookup:rows', () => matchSideRows({ spans, answers: answer.spans, word, otter }))
    const state = states.every(item => item === 'ok') ? 'ok' : states.find(item => item !== 'ok')
    return { state, match, hits, name }
  }

  function admitEntry(context, userId) {
    requireAuth(context)
    if (!enabled) throw serviceError('DICTIONARY_UNAVAILABLE', '词典暂不可用', 503)
    admit(userId)
  }

  function withAsset(senseId) {
    const asset = senseAssets.of(senseId)
    return asset ? { asset } : {}
  }

  // 同一页两个徽章单位要一样：本词条的模拟次数没有篇数（没走底座）时，原形那个也按次写。
  function baseCounts(papers, seenCounts) {
    const { mockGroups, ...counts } = formCounts(papers, id => Boolean(paperHidden(id)))
    return seenCounts.mockGroups === undefined ? counts : { ...counts, mockGroups }
  }

  // found、left、means 这类词头又是别的词的变形（BUB-561）：带上原形的几个常用义，每义一句例句，先挑用到这个词形的句子。
  // 例句和次数都只算本页这个词形（being 页不出 is、are 的句子，也不写 be 的次数，BUB-599），随 form-bases.json 走。
  // seen 是本词条的频次（真题总卷数、年份从它来）；没给就不出次数。
  function formBaseView(base, viewSenses, seen) {
    const usesForm = new RegExp(`(?<![\\p{L}\\p{M}])${base.form}(?![\\p{L}\\p{M}])`, 'iu')
    // 句里可能同时有原形的别的变形（「is there is being addressed」），加粗要落在本页这个词形上；区间按 code point 数。
    // 判过的那一处本来就是这个词形的不改（同一句出现两次时不能挪到第一处，BUB-701）。
    const markForm = example => {
      const marked = example.highlightRanges?.length === 1 && [...example.text].slice(...example.highlightRanges[0]).join('')
      if (marked && marked.toLowerCase() === base.form.toLowerCase()) return example
      const hit = usesForm.exec(example.text)
      const start = [...example.text.slice(0, hit.index)].length
      return { ...example, highlightRanges: [[start, start + [...hit[0]].length]] }
    }
    const ownExample = ({ paper, title, group, paragraph, sentence, start, end, text }) => exampleFrom({ paperId: paper, paperTitle: title,
      groupId: group, blockKey: paragraph, paragraphId: paragraph, sentence, start, end, sentenceText: text })
    // 选好的句子所在的卷撤下了，退回词条里含这个词形的例句；再没有就不出例句，不拿别的变形顶。
    const candidates = base.senses.map(sense => ({ ...sense, examples: [
      ...(base.examples?.[sense.senseId] ? [ownExample(base.examples[sense.senseId])] : []),
      ...sense.examples.filter(example => usesForm.test(example.text)).map(markForm)] }))
    const senses = dedupeEntryAssets(viewSenses(candidates)).map(sense => ({ ...sense, examples: sense.examples.slice(0, 1) }))
    return { entryId: base.entry.entryId, headword: base.entry.headword, variants: base.entry.variants, forms: base.entry.forms,
      form: base.form, label: base.label, first: base.first, senses,
      ...(seen && senses.length > 0 && base.counts && { frequency: { counts: baseCounts(base.counts, seen.counts), years: seen.years, realPapers: seen.realPapers } }) }
  }

  // forPassages：给「在卷子里」用，打不开的卷的例句保留定位（那边按题组归句子，出处链接另由 item.linkable 管）。
  async function withRelatedPhrases(entry, { forPassages = false, context = null, surface = null, badgeWaitMs = BADGE_WAIT_MS } = {}) {
    if (!entry) return null
    const label = offSyllabusLabel(vocabTables(), entry, surface) ? { offSyllabus: true } : {}
    // 超纲词条（x:）没有例句、出现行和频次，直接给。
    if (isExtraEntryId(entry.entryId)) return { ...entry, ...label }
    let viewed = startNamed('word-entry:senses')
    // 例句出处：撤下的卷不出例句；当前读者打不开的卷（生产里没有、或软发布而不是员工）例句照出，
    // 出处只给文字不给链接（linkable: false）。规划线程 2026-12-11 定（BUB-479）。
    const viewSenses = list => list.map(sense => ({
      ...sense,
      // 义项资产表（BUB-519）：能给学生看的图和它的图注，词典和背词共用。
      ...withAsset(sense.senseId),
      examples: sense.examples.flatMap(example => {
        const access = paperAccess(example.source.paperId)
        if (access === 'gone') return []
        // 打不开的卷只露句子和出处名，不给卷号、段落等定位（软发布卷对非员工不暴露 ID）。
        return [access === 'open' || forPassages ? { ...example, source: { ...example.source, linkable: access === 'open' } }
          : { ...example, source: { label: example.source.label, linkable: false } }]
      }),
    }))
    let senses = viewSenses(entry.senses)
    let byUse = null
    // 频次徽章（真题卷数 n/37 + 逐年竖条）用：词条卡、词条页不再为它多打一次 /passages。
    let frequency = null
    const base = forPassages ? null : otter.formBase(entry.entryId)
    const side = forPassages ? null : sideReads(context)
    if (side) {
      // 读路径切换后（契约 §8.3）：词典底座的计数，在 insights worker 里查。底座没就绪、这个词在更新中或 worker 出错时
      // 不给徽章（词条照常出），不回落 git 数据（两套口径不混着显示）。
      viewed()
      try {
        // 徽章可以不出：等 worker 最多 badgeWaitMs，词条照常先给（eqb-reviewer 12-15）。
        const summary = await callSide(side, 'otterSummary', { entryIds: [entry.entryId], senses: true }, { timeoutMs: badgeWaitMs })
        const { counts, senseUses } = summary.entries?.[entry.entryId] ?? {}
        byUse = senseUses ? sensesByUse(senses, senseUses.all, senseUses.own) : null
        senses = byUse ?? senses
        frequency = counts ? { counts, years: summary.years, realPapers: summary.realPapers } : null
      } catch {
        frequency = null
      }
      viewed = startNamed('word-entry:build')
    } else if (!forPassages) {
      try {
        frequency = frequencyData().summary(entry, { isHidden: id => Boolean(paperHidden(id)) })
      } catch {
        frequency = null
      }
    }
    const relatedPhraseLinks = otter.relatedPhrases(entry)
    const built = { ...entry, ...label, senses: dedupeEntryAssets(senses), ...(base && { formBase: formBaseView(base, viewSenses, side && frequency) }), ...((entry.relatedPhrases || relatedPhraseLinks.length > 0) && { relatedPhraseLinks }),
      ...(frequency && { frequency }), ...(side && { frequencySource: 'index' }), ...(byUse && { sensesByUse: true }) }
    viewed()
    return built
  }

  async function entry({ surface, entryId, context, userId }) {
    admitEntry(context, userId)
    const found = entryId
      ? entryId.length <= MAX_WORD_UTF16 && requireOtter().entryById(entryId)
      : surface && surface.length <= MAX_WORD_UTF16
        && (requireOtter().find(surface) ?? otter.entryById(otter.sharedForm?.(surface)?.entryId ?? otter.findFallbackId?.(surface, dictionary().db) ?? ''))
    return withRelatedPhrases(found, { context, surface })
  }

  // 读路径（契约 §8.3，规划 12-14「先切换」）：默认读词典底座，三处查询只在 insights worker 里跑；
  // QUESTION_BANK_OTTER_READS=git 退回旧的 git 数据读法（留一个发布周期，回滚办法见上线说明）。
  // 没有底座或 worker 的环境（脚本、只开词条接口的测试）照旧读 git 数据。
  const readsFrom = String(env.QUESTION_BANK_OTTER_READS ?? 'index').trim() === 'git' ? 'git' : 'index'
  // 卷面点词、划选的出现行另有一个开关（规划线程 12-19，留一个发版周期）：QUESTION_BANK_OTTER_LOOKUP=git 只把这一处退回 git 分片。
  const lookupFrom = readsFrom === 'git' || String(env.QUESTION_BANK_OTTER_LOOKUP ?? 'index').trim() === 'git' ? 'git' : 'index'
  function sideReads(context) {
    if (readsFrom !== 'index') return null
    const index = context?.otterIndex
    const client = index?.ready ? sharedInsightsClient(context) : null
    return client ? { index, client, staff: Boolean(paperVocabularyViewer(context)?.staff) } : null
  }
  async function callSide(side, op, args, options) {
    try {
      return await side.client.call(side.index, op, { ...args, staff: side.staff }, options)
    } catch (error) {
      throw Object.assign(new Error(error.message), { status: 503, code: error.code === 'OTTER_INSIGHTS_HALTED' ? error.code : 'DICTIONARY_UNAVAILABLE' })
    }
  }

  let frequencyIndex
  function frequencyData() {
    if (!otter?.available) throw serviceError('DICTIONARY_UNAVAILABLE', '词典暂不可用', 503)
    frequencyIndex ??= createOtterFrequency({ otter, levels: otter.curriculumLevels, levelTables: readLevelTables(rootDir) })
    return frequencyIndex
  }

  // 真题词频看板。数据源先用 git 里的出现位置；词典底座（otterIndex）补录完成后换成它的 frequencyBoard，接口不变。
  async function frequency({ query, context, userId }) {
    admitEntry(context, userId)
    const side = sideReads(context)
    if (side) return callSide(side, 'otterBoard', { query })
    return frequencyData().list({ ...query, isHidden: id => Boolean(paperHidden(id)) })
  }

  // 按词找篇章：一个词出现过的题组，一组一行，给词条页的「含这个词的篇章」。
  async function passages({ entryId, source, type, senseId, context, userId }) {
    admitEntry(context, userId)
    const found = entryId && entryId.length <= MAX_WORD_UTF16 && (requireOtter().entryById(entryId) || otter.find(entryId))
    if (!found) return null
    const side = sideReads(context)
    if (side) return sidePassages(side, found, { source, type, senseId })
    const result = await frequencyData().passages(await withRelatedPhrases(found, { forPassages: true }), {
      source: source === 'real' || source === 'mock' ? source : 'all',
      type: GROUP_TYPES.includes(type) ? type : null,
      senseId: typeof senseId === 'string' && senseId.length <= MAX_WORD_UTF16 + 8 ? senseId : null,
      isHidden: id => Boolean(paperHidden(id)),
    })
    // 生产里没有的卷照样列出（计数仍按 git 口径），只是不给回到卷子的链接。
    return { ...result, items: result.items.map(item => ({ ...item, linkable: paperAccess(item.paperId) === 'open' })) }
  }

  // 底座版「在卷子里」：worker 给题组和句子，这里补出处名、题组名、义项中文和能否打开，形状同 git 版。
  const GROUP_TYPE_LABELS = { sevenChoices: '七选五', cloze: '完形填空', grammarFill: '语法填空', listening: '听力',
    errorCorrection: '短文改错', writing: '写作' }
  // 打不开的卷照样列出、不给链接；撤下的卷底座里已经没有。
  async function sidePassages(side, found, { source, type, senseId }) {
    const result = await callSide(side, 'otterPassages', {
      entryId: found.entryId,
      source: source === 'real' || source === 'mock' ? source : 'all',
      type: GROUP_TYPES.includes(type) ? type : null,
      senseId: typeof senseId === 'string' && senseId.length <= MAX_WORD_UTF16 + 8 ? senseId : null,
    })
    const glossOf = new Map(found.senses.map(sense => [sense.senseId, sense.glossZh]))
    const items = (result.groups ?? []).map(group => ({
      groupId: group.groupId, paperId: group.paperId, source: group.source, year: group.year, type: group.groupType,
      hits: group.hits, tested: group.tested, paperLabel: requireOtter().paperLabel(group.paperId),
      // 导题的题组号是 group-2025-i-seven-choices 这种，sectionLabel 只认得阅读字母和冒号尾巴：其余按题型补上。
      sectionLabel: sectionLabel(group.groupId) ?? GROUP_TYPE_LABELS[group.groupType] ?? null,
      sentences: group.places.map(({ role: _role, ...place }) => ({ ...place, senseId: place.senseId ?? '',
        glossZh: place.senseId ? glossOf.get(place.senseId) ?? '' : '' })),
      linkable: paperAccess(group.paperId) === 'open',
    }))
    return {
      entryId: found.entryId, headword: found.headword,
      counts: result.counts ?? { real: 0, recent: 0, mock: 0, papers: 0, options: 0, byYear: {}, byType: {} },
      years: result.years ?? [], recentFrom: result.recentFrom ?? null, realPapers: result.realPapers ?? 0,
      total: result.total ?? 0, bySource: result.bySource ?? { real: 0, mock: 0 }, facets: result.facets ?? { source: { real: 0, mock: 0 }, type: {}, years: {}, senses: {} },
      items, ...(result.pending ? { pending: true } : {}), ...(result.updating ? { updating: true } : {}),
    }
  }

  // 缺例句的义项从生产词典索引补一句（BUB-479）。只认这个词条真有的、git 里一条可显示例句都没有的义项。
  async function senseExamples({ entryId, senseIds, context, userId }) {
    admitEntry(context, userId)
    const found = entryId && entryId.length <= MAX_WORD_UTF16 && requireOtter().entryById(entryId)
    if (!found) return null
    // 和词条页同一口径（撤下的卷的例句不算），但不算频次、短语，只看哪些义项没有可显示的例句。
    const missing = new Set(found.senses
      .filter(sense => !sense.examples.some(example => paperAccess(example.source.paperId) !== 'gone'))
      .map(sense => sense.senseId))
    const viewer = paperVocabularyViewer(context)
    const result = await fillSenseExamples({
      index: context.otterIndex,
      entryId: found.entryId,
      senseIds: senseIds.filter(id => missing.has(id)),
      viewer,
      access: id => paperAccess(id),
    })
    if (result.capped?.length) {
      // 翻到上限也没补到例句（BUB-479）。上线一周后数这条，学生端多就调大上限或改成先取真题。
      const requester = viewer.staff ? 'staff' : context?.agent ? 'agent' : context?.session?.userId ? 'member' : 'anonymous'
      console.info(`[paper-dictionary] sense-examples page cap ${JSON.stringify({ entryId: found.entryId, senseIds: result.capped, requester })}`)
    }
    const { capped: _capped, ...response } = result
    return response
  }

  // 拆词卡（BUB-518）：查词落空时前端再问这里。词根词条不在了（被并掉）就只给释义。
  const wordBreakdowns = createWordBreakdowns({
    entryById: id => (otter?.available ? otter.entryById(id) : null),
    find: form => (otter?.available ? otter.find(form) : null),
    findPart: form => {
      if (!otter?.available) return null
      const id = otter.findId(form) ?? otter.sharedForm?.(form)?.entryId ?? otter.findFallbackId?.(form, dictionary().db)
      return id ? otter.entryById(id) : null
    },
  })
  async function breakdown({ surface, sentence = '', context, userId }) {
    admitEntry(context, userId)
    if (!surface || surface.length > MAX_WORD_UTF16) return null
    return wordBreakdowns.lookup(surface, { context: String(sentence ?? '').slice(0, 2000) })
  }

  function search({ surface, context, userId }) {
    admitEntry(context, userId)
    return surface && surface.length <= MAX_WORD_UTF16 ? requireOtter().searchAll(surface, dictionary().db) : null
  }

  function senseRecordFromReply(reply) {
    if (reply.kind === 'sense') {
      const { candidate } = reply
      return {
        status: 'ok',
        match: {
          entryId: candidate.entryId,
          posGroupIndex: candidate.posGroupIndex,
          senseId: candidate.senseId,
          gloss: candidate.gloss,
        },
        phrase: null,
      }
    }
    if (reply.kind === 'phrase') {
      return { status: 'ok', match: null, phrase: { text: reply.phrase, gloss: reply.gloss } }
    }
    return { status: 'none', match: null, phrase: null }
  }

  async function sense({ body, context, signal, requestId = randomUUID(), userId }) {
    if (!sensePickReady()) {
      throw serviceError('SENSE_UNAVAILABLE', '本文义暂不可用', 503)
    }
    // 与翻译同一道付费闸：强制登录态要会话，开放态要显式允许。
    if (context?.authMode === 'open' && !translationConfig.allowOpenAuth) {
      throw serviceError('SENSE_UNAVAILABLE', '本文义暂不可用', 503)
    }
    // BUB-554: the body names the paper; validate it in the worker before the synchronous open.
    requireAuth(context)
    await prepareBodyCanonicalTargets(context, bodyPaperTargets(body))
    const { source, slices: [slice] } = resolveSelection({
      body, context, userId, schemaVersion: SENSE_PICK_REQUEST_SCHEMA,
    })
    const { segment } = slice
    const word = completeWord(slice)
    if (!word) throw serviceError('DICTIONARY_NOT_A_WORD', 'Selection is not one complete English word', 400)
    const respond = (record) => ({
      schemaVersion: SENSE_PICK_RESPONSE_SCHEMA,
      requestId,
      sourceRevision: source.sourceRevision,
      selectedText: word.surface,
      ...record,
    })
    // 选项里的词不判本文义（clozeOption.mjs）：前端本来就不问，这里再挡一道，也不花模型的钱。
    if (isClozeOption(slice.stream)) return respond({ status: 'none', match: null, phrase: null, otterSenseId: null })
    const match = senseFitsForm(otter?.findOccurrence(body.paperId, slice.stream, word), word.surface)
    if (match?.senseId) return respond({ status: 'ok', match: null, phrase: null, otterSenseId: match.senseId })
    const entry = otter?.find(word.surface)
    if (entry && entry.kind !== 'phrase') {
      const noMatch = { status: 'none', match: null, phrase: null, otterSenseId: null }
      const occurrence = readOtterOccurrence(slice.stream, word)
      // 只能是过去式的词形（sprang、took）只从动词义里挑；只剩一个动词义就直接给它。
      const senses = pastTenseOnly(entry, word.surface) ? entry.senses.filter(isVerbSense) : entry.senses
      if (pastTenseOnly(entry, word.surface) && senses.length === 1) {
        return respond({ status: 'ok', match: null, phrase: null, otterSenseId: senses[0].senseId })
      }
      if (!occurrence || occurrence.sentence.length > SENSE_PICK_MAX_OCCURRENCE_UTF16 || !senses.length) {
        return respond(noMatch)
      }
      const { sentence, start, end } = occurrence
      const candidates = senses.map(({ senseId, pos, glossZh }) => ({ senseId, pos, glossZh }))
      const cacheKey = createHash('sha256').update(JSON.stringify([
        SENSE_PICK_PROMPT_VERSION, senseModel, entry.entryId, entry.version,
        body.paperId, source.sourceRevision, segment.streamId, segment.start, segment.end, sentence,
      ])).digest('hex')
      try {
        const record = await pickContextSense({
          surface: word.surface, candidates, otterOccurrence: { sentence, start, end },
        }, cacheKey, signal)
        // 现场判的也不许把旁边空的答案写出来。
        if (leakingSenses(blankSentence(slice.stream, word), entry).some(({ senseId }) => senseId === record.otterSenseId)) return respond(noMatch)
        return respond(record)
      } catch {
        return respond(noMatch)
      }
    }
    const lexical = lexicalEntry(word.surface)
    const candidates = buildSenseCandidates(lexical.entries)
    if (lexical.status === 'not-found' || candidates.length === 0) {
      return respond({ status: 'none', match: null, phrase: null })
    }
    const headwords = [...new Set(lexical.entries.map((entry) => entry.headword))]
    const adjacent = buildAdjacentContext(slice.stream.text, segment.start, segment.end)
    let occurrence = adjacent.contextText.replace(/\s+/g, ' ').trim()
    if (occurrence.length > SENSE_PICK_MAX_OCCURRENCE_UTF16) {
      // 找不到句子边界的整段兜底：以选中词为中心截断，上下文仍然是原文。
      const center = occurrence.indexOf(word.surface)
      const half = Math.floor(SENSE_PICK_MAX_OCCURRENCE_UTF16 / 2)
      const from = Math.max(0, (center < 0 ? 0 : center) - half)
      occurrence = occurrence.slice(from, from + SENSE_PICK_MAX_OCCURRENCE_UTF16).trim()
    }
    const cacheKey = createHash('sha256').update([
      SENSE_PICK_PROMPT_VERSION,
      senseModel,
      lexical.dictionaryVersion,
      word.surface,
      occurrence,
    ].join('\n')).digest('hex')
    const record = await pickContextSense({ surface: word.surface, headwords, occurrence, candidates }, cacheKey, signal)
    return respond(record)
  }

  async function pickContextSense(input, cacheKey, signal) {
    const cached = getSenseCache()?.get(cacheKey)
    if (cached) return cached

    const ledger = getSenseLedger()
    if (!ledger.available || translationConfig.monthlyBudgetCny == null) {
      throw serviceError('SENSE_UNAVAILABLE', '本文义暂不可用', 503)
    }
    const reservedMicro = Math.ceil(SENSE_PICK_RESERVED_INPUT_TOKENS * 0.7)
      + Math.ceil(SENSE_PICK_MAX_OUTPUT_TOKENS * 1.95)
    if (!ledger.canReserve(reservedMicro)) {
      throw serviceError('SENSE_BUDGET_EXHAUSTED', '本月本文义额度已用完', 429)
    }

    return senseFlight.subscribe(cacheKey, async ({
      signal: flightSignal,
      markDispatched,
      hasSubscribers,
    }) => {
      const again = getSenseCache()?.get(cacheKey)
      if (again) return again
      let receipt
      try {
        receipt = ledger.reserve({
          inputTokens: SENSE_PICK_RESERVED_INPUT_TOKENS,
          outputTokens: SENSE_PICK_MAX_OUTPUT_TOKENS,
        })
      } catch {
        throw serviceError('SENSE_BUDGET_EXHAUSTED', '本月本文义额度已用完', 429)
      }
      let dispatched = false
      let settled = false
      try {
        senseScheduler.admitGlobalDispatch(SENSE_PICK_RESERVED_INPUT_TOKENS + SENSE_PICK_MAX_OUTPUT_TOKENS)
        const releaseSlot = await senseScheduler.acquireSlot()
        try {
          if (!hasSubscribers() && flightSignal.aborted) {
            ledger.release(receipt.receiptId)
            throw serviceError('SENSE_CANCELLED', 'Sense pick cancelled', { status: 499 })
          }
          ledger.markDispatched(receipt.receiptId)
          markDispatched()
          dispatched = true
          const reply = await senseAdapter.pickSense(input, flightSignal)
          ledger.settle(receipt.receiptId, reply.usage)
          settled = true
          const picked = input.otterOccurrence
            ? {
              status: reply.kind === 'otter-sense' ? 'ok' : 'none',
              match: null,
              phrase: null,
              otterSenseId: reply.kind === 'otter-sense' ? reply.senseId : null,
            }
            : senseRecordFromReply(reply)
          try {
            getSenseCache()?.set(cacheKey, picked)
          } catch {
            // 调用已结算，缓存写不进去也不能重试扣费。
          }
          return picked
        } finally {
          releaseSlot()
        }
      } catch (error) {
        if (!settled) {
          if (dispatched && error?.usage) ledger.settle(receipt.receiptId, error.usage)
          else ledger.release(receipt.receiptId)
        }
        throw error
      }
    }, signal)
  }

  return {
    config: { filePath, enabled, publicOrigin },
    // The otter dictionary this runtime already opened, shared with the vocabulary notebook (word identity).
    otterDictionary: () => otter,
    get otter() { return otter },
    whenOtterReady,
    otterStatus: () => otterStatus,
    status,
    lookup,
    entry,
    senseExamples,
    search,
    breakdown,
    sense,
    frequency,
    passages,
    close() {
      closed = true
      clearTimeout(otterRetryTimer)
      opened?.db?.close()
      opened = null
      getSenseCache()?.close()
      getSenseLedger().close()
    },
  }
}
