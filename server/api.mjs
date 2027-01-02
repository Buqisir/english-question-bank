// First on purpose: it runs before every other module here (BUB-553).
import { mainMemoryAccounting } from './startMemoryAccounting.mjs'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { buildPrintHtml } from './print-renderer.mjs'
import { createDraftPaperRoutes } from './draft-paper/draftPaperRoutes.mjs'
import { createExportImplementation } from './exports/exportImplementation.mjs'
import { alertTargetsFromEnv, createAlertDelivery, startAlertWatcher } from './monitoring/alertWatcher.mjs'
import { startVectorHealthMonitor } from './monitoring/vectorHealth.mjs'
import { createExportRoutes } from './exports/exportRoutes.mjs'
import { closeChromiumPool } from './draft-paper/chromiumPool.mjs'
import { createHealthRoutes } from './healthRoutes.mjs'
import { createLongJobsRoute, deployYield, yieldingBody } from './deployYield.mjs'
import { createSecurityEventCounter } from './securityEvents.mjs'
import { applySecurityHeaders, createCspReportRoute } from './securityHeaders.mjs'
import { publicErrorMessage } from './publicError.mjs'
import {
  enableServerEventLogs, inflightCount, installProcessLifecycleLogging, logError, logEvent, mainThreadUsage,
  observeRequest, routeTemplate, runNamed, setHealthCondition, setRequestRoute, startEventLoopMonitor,
} from './observability.mjs'
import { withPublicationReader, requestPublicationReader, publicationNotFound } from './paper-canonical/visibility.mjs'
import { ensureCanonicalPublicationDatabaseShape } from './paper-canonical/publication.mjs'
import {
  configureCanonicalValidatedCache, prewarmCanonicalValidatorIdentity,
} from './paper-canonical/consumerRuntime.mjs'
import { validatedCacheDirFromEnv } from './paper-canonical/validatedConsumptionCache.mjs'
import { startValidatedCacheSchedule } from './paper-canonical/validatedCacheSchedule.mjs'
import { startValidatedCacheWarm, warmBlockedBy } from './paper-canonical/validatedCacheWarm.mjs'
import { createPaperCanonicalConsumerRoutes } from './paper-canonical/consumerRoutes.mjs'
import { createPaperBrowseOpenRoutes, PAPER_BROWSE_OPEN_PATH } from './paper-browse/paperBrowseOpen.mjs'
import { setPaperOpenVary } from './paper-browse/paperBrowseMedia.mjs'
import { createPaperTranslationRoutes, createPaperTranslationRuntime } from './paper-translation/routes.mjs'
import { createPaperDictionaryRoutes, createPaperDictionaryRuntime } from './paper-dictionary/routes.mjs'
import { forbidMainThreadOtterWrites } from './paper-dictionary/otterIndex.mjs'
import { createOtterIndexService } from './paper-dictionary/otterService.mjs'
import { createPassageLocateService } from './search/passageLocateService.mjs'
import { createPassageLocateRoutes } from './search/passageLocateRoutes.mjs'
import { scheduleInsightsWarm } from './paper-dictionary/otterInsightRoutes.mjs'
import { createNameMarkRoutes } from './paper-dictionary/nameMarkRoutes.mjs'
import { createSenseSwitchRoutes } from './paper-dictionary/senseSwitchRoutes.mjs'
import { createSenseMisfitRoutes } from './paper-dictionary/senseMisfitRoutes.mjs'
import { createSenseMoveRoutes } from './paper-dictionary/senseMoveRoutes.mjs'
import { createSenseQueueRoutes } from './paper-dictionary/senseQueueRoutes.mjs'
import { awaitRouteLibraryIndexes, runSliced } from './search/libraryScan.mjs'
import { createSenseAssets } from './paper-dictionary/senseAssets.mjs'
import { openOtterDictionaryAsync } from './paper-dictionary/otter.mjs'
import { otterGateAnswer, otterGated } from './paper-dictionary/otterGate.mjs'
import { createPaperSentenceAnalysisRoutes, createPaperSentenceAnalysisRuntime } from './paper-sentence-analysis/routes.mjs'
import { createVocabularyNotebookRoutes } from './vocabulary-notebook/routes.mjs'
import { createVocabularyNotebookRuntime } from './vocabulary-notebook/runtime.mjs'
import { handleWordAudio } from './paper-dictionary/wordAudio.mjs'
import { createWordReviewRoutes } from './word-review/routes.mjs'
import { createWordReviewRuntime } from './word-review/runtime.mjs'
import { createSourceNames } from './paper-title/sourceNames.mjs'
import { createWorkshopRoutes } from './workshop/workshopRoutes.mjs'
import { ensurePaperImportDatabaseShape } from './paper-import/publisher.mjs'
import { resolveStaticPublicationPath, sendPaperAssetStatic, sendListeningAudio } from './paper-import/paperAssetStatic.mjs'
import { configuredBlobStore, storedPlaybackSource } from './paper-import/blobStore.mjs'
import { startImportOpsPruneSchedule } from './import-review/importOpsPruneSchedule.mjs'
import { createQuestionGroupRoutes } from './question-bank/questionGroupRoutes.mjs'
import { createPaperSetRoutes } from './paper-sets/routes.mjs'
import { defineRoute, runRoutes } from './router/index.mjs'
import { ensureMySpaceFilesRoot } from './my-space/mySpace.mjs'
import { createMySpaceRoutes } from './my-space/mySpaceRoutes.mjs'
import { createListeningNotebookRoutes } from './listening-notebook/routes.mjs'
import { createCommunityRoutes } from './community/communityRoutes.mjs'
import { createCommunityRatingRoutes } from './community/ratingRoutes.mjs'
import { backfillCommunityUsage } from './community/usageStore.mjs'
import { backfillExportedGroups } from './user-data/exportedGroupsSchema.mjs'
import { createUsedGroupRoutes } from './used-groups/usedGroupRoutes.mjs'
import { publicListeningNotebookRoutes } from './listening-notebook/sharing.mjs'
import { createListeningDictationRoutes, listeningDictationEnabled, publicListeningDictationRoutes } from './listening-dictation/routes.mjs'
import { createMemberReportRoutes } from './community/reportRoutes.mjs'
import { createSentenceWishRoutes } from './community/wishRoutes.mjs'
import { createListeningRecLabelStore } from './listening-rec/labelStore.mjs'
import { listeningVectorHealthCounts } from './listening-rec/listeningVectors.mjs'
import { createListeningRecRoutes } from './listening-rec/routes.mjs'
import { createLearnerResumeRoutes } from './user-data/learnerResumeRoutes.mjs'
import { createListeningTodayRoutes } from './listening-today/routes.mjs'
import { createConnectedSpeechStore } from './listening-connected-speech/store.mjs'
import { createConnectedSpeechRoutes } from './listening-connected-speech/routes.mjs'
import { createReadingCardsStore } from './reading-cards/store.mjs'
import { createReadingCardsRoutes } from './reading-cards/routes.mjs'
import { createLongSentencesStore } from './long-sentences/store.mjs'
import { createLongSentencesRoutes } from './long-sentences/routes.mjs'
import { createUnitPackRoutes } from './unit-pack/routes.mjs'
import { createListeningEdgeStore, listeningEdgesDir } from './listening-edges/store.mjs'
import { createListeningRenditionStore, renditionForAssetPath } from './listening-renditions/store.mjs'
import { createListeningRenditionRoutes, isAgentRenditionUpload } from './listening-renditions/routes.mjs'
import {
  createGrammarSingleBlankRoutes, grammarSingleBlankEnabled, ownerOrImportAgent as canReadGrammarQcQueue,
  PRINTS_DRAFT_BLOCKS, waitForGrammarRefresh,
} from './grammar-single-blank/routes.mjs'
import { countUsers, resolveDataUserId } from './auth/auth.mjs'
import { createAuthRoutes } from './auth/authRoutes.mjs'
import { createAgentRoutes } from './agent-api/agentRoutes.mjs'
import { createCapabilityTableRoutes } from './capabilities/capabilityTableRoutes.mjs'
import { createSearchSidecarStore, ensureSearchSidecarDatabaseShape } from './search/searchSidecars.mjs'
import { backgroundTurns } from './search/backgroundTurns.mjs'
import { createTeachingFacetRoutes } from './search/teachingFacets.mjs'
import { createSimilarQuestionsStore, createSimilarQuestionsRoutes } from './search/similarQuestions.mjs'
import { createSearchPhraseRoutes, createSearchPhraseStore, searchPhraseHealthCounts } from './search/searchPhrases.mjs'
import { createGroupSearchIndexStore, createGroupSearchRateLimiter, createGroupSearchRoutes } from './search/groupSearchIndex.mjs'
import { createSimilarVectorStore, vectorHealthCounts } from './search/similarVectors.mjs'
import { createSimilarFeedbackLog } from './search/similarFeedbackLog.mjs'
import { EMBEDDING_VERSION } from '../shared/similar/profile.mjs'
import { createListeningMaterialProjectionRoutes } from './search/listeningMaterialProjection.mjs'
import { createVocabularyRoutes } from './vocabulary/vocabularyRoutes.mjs'
import { runtimeState } from './runtimeState.mjs'
import { renderVocabularySetPdf } from './vocabulary/vocabularyPdfRenderer.mjs'
import { ensureSharedVocabularyShape } from './vocabulary/vocabularyStore.mjs'
import { createImportReviewStore } from './import-review/importReviewStore.mjs'
import { rendererBuildId } from './import-review/promotionBootstrap.mjs'
import { rendererBuildIdWaitRoute } from './import-review/rendererBuildIdProvider.mjs'
import { createReviewCompatibilityStore } from './import-review/reviewCompatibilityStore.mjs'
import { startReviewCompatibilityWorker } from './import-review/runReviewCompatibilityWorker.mjs'
import { createAutomaticReviewSubjectBackfillStore } from './import-review/automaticReviewSubjectBackfill.mjs'
import { createImportReviewRoutes } from './import-review/importReviewRoutes.mjs'
import { createServerPublishQueue } from './import-review/publishQueueServer.mjs'
import { currentPdfFollow, startPdfFollow, stopPdfFollow } from './import-review/pdfFollow.mjs'
import { createPublishQueueRoutes } from './import-review/publishQueueRoutes.mjs'
import { heavyWorkHolder, heavyWorkWaiting } from './import-review/promotionMemoryGate.mjs'
import { createPromotionWorkerService } from './import-review/runPromotionWorker.mjs'
import { inspectPromotionReservation, acquireReviewCompatibilityLeader } from './import-review/reviewCompatibilityScheduling.mjs'
import { createSourceIntakeNotifier } from './source-intake/sourceIntakeNotifier.mjs'
import { createSourceIntakeRoutes } from './source-intake/sourceIntakeRoutes.mjs'
import { createSourceIntakeStore } from './source-intake/sourceIntakeStore.mjs'
import { createSearchQueryLog, createSearchQueryLogRoutes } from './search/searchQueryLog.mjs'
import { createImprovementLog } from './improvement-log/improvementLog.mjs'
import { createClientLogRoutes } from './improvement-log/clientLog.mjs'
import {
  rootDir, DEPLOYED_RELEASE, exportDir, paperAssetsDir, userSpaceFilesDir, importReviewFilesRoot, similarVectorsDir,
  searchPhrasesDir, similarFeedbackLogDir, searchQueryLogDir, improvementLogDir, vectorHealthStateFile,
  wordAudioDir, listeningRecLabelsDir, connectedSpeechDir, readingCardsDir, longSentencesDir, listeningRenditionsDir, listeningOpusEnabled,
  listeningDictationCacheDir, similarPassagesEngine, listeningTopicEngine, vocabularyAppOrigin,
} from './config.mjs'
import { sendJson, readJsonBody } from './http.mjs'
import { dbPath, userDataDbPath, importReviewDbPath, openDatabase } from './user-data/bankDatabase.mjs'
import { openUserDatabase, warnIfSharedDatabaseStillHasUserTables } from './user-data/userDatabase.mjs'
import {
  paperSurfaceAnalysisAvailability, SIMILAR_VECTOR_BUILD_ACTOR, runWithStaffReader, teachingFacetIndex,
  unitPackStore, grammarSingleBlankStore, getPaperSurfaceAnalysisAvailabilityByGroupId,
  invalidatePaperSurfaceAnalysisAvailability, getTeachingFacetIndex, invalidateTeachingFacetIndex,
} from './search/libraryStores.mjs'
import { withQuestionGroupWorkset, getPrintReadyByGroupId } from './question-bank/printReady.mjs'
import {
  saveClozeParseResult, saveGrammarParseResult, saveSevenChoicesParseResult,
} from './question-bank/savedAnalysis.mjs'
import { selectBoundedQuestionGroupCards, projectPaperBrowseGroupCards } from './question-bank/questionGroupCards.mjs'
import { getQuestionGroupDetail } from './question-bank/questionGroupDetail.mjs'
import {
  loadCanonicalConsumption, withPreparedCanonicalConsumption, prepareCanonicalPapers, prepareCanonicalTargets,
  loadPlaybackBinding, withReadablePaperGroupWorkset, resolveCanonicalConsumption,
} from './paper-canonical/consumptionAccess.mjs'
import { canonicalValidationWorkerState } from './paper-canonical/runCanonicalValidationWorker.mjs'
import { draftPaperStore } from './draft-paper/currentDraftStore.mjs'
import {
  questionGroupListCache, listQuestionGroups, scheduleQuestionGroupListPrewarm,
} from './question-bank/questionGroupList.mjs'
import { createPaperSet, listPaperSets, getPaperSet } from './paper-sets/paperSetStore.mjs'
import {
  saveQuestionDifficultyRating, createQuestionGroup, updateQuestionGroup, deleteQuestionGroup,
} from './question-bank/questionGroupWrite.mjs'
import {
  aiDailyLimitCounter, generateSynonymDifficultyByQuestionGroup, saveReadingParseResult,
  parseReadingByQuestionGroup, parseClozeByQuestionGroup, parseGrammarByQuestionGroup,
  parseSevenChoicesByQuestionGroup,
} from './ai-parse/questionGroupAi.mjs'
import { generateQuestionGroupSummary } from './ai-parse/topicSummary.mjs'
import {
  AUTH_OPEN_MODE_ALLOWED, authReadiness, applyAuthGate, importAgentAccountRouteAllowed, serverRouteBeforeHandle,
  assertRouteCapabilitiesKnown,
} from './auth/authGate.mjs'

// 搬到各自文件里的函数，仍从这里转出：脚本和检查一直从 api.mjs 引用它们。
export { openUserDatabase, ensureUserDatabaseShape } from './user-data/userDatabase.mjs'
export { withQuestionGroupWorkset, isGroupPrintReady, getPrintReadyByGroupId } from './question-bank/printReady.mjs'
export { selectStoredSourceFields, projectPaperBrowseGroupCards } from './question-bank/questionGroupCards.mjs'
export {
  buildQuestionDetailsFromPaperAsset, getOfflineQuestionGroupDetail, getQuestionGroupDetail,
} from './question-bank/questionGroupDetail.mjs'
export { withReadablePaperGroupWorkset } from './paper-canonical/consumptionAccess.mjs'
export { saveQuestionDifficultyRating } from './question-bank/questionGroupWrite.mjs'
export { buildTopicLabelMessages, bindTopicLabelsToQuestionGroup } from './ai-parse/topicSummary.mjs'
export { ownerGateBeforeHandle, serverRouteBeforeHandle, assertRouteCapabilitiesKnown } from './auth/authGate.mjs'

export { normalizeTopicLabelPayload } from '../shared/topics/topicTaxonomy.mjs'

const port = Number(process.env.QUESTION_BANK_API_PORT || 8787)

let importReviewStore = null
function getImportReviewStore() {
  if (!importReviewStore) {
    importReviewStore = createImportReviewStore({
      dbPath: importReviewDbPath,
      filesRoot: importReviewFilesRoot,
      rendererBuildId,
      deduplicateSealedFiles: true,
      busyTimeoutMs: 0,
      // An accepted executor can outlive this API. Its Review transaction must
      // not be blocked by re-running DDL during restart.
      initializeSchema: () => inspectPromotionReservation().state === 'missing',
    })
  }
  return importReviewStore
}
let sourceIntakeStore = null
function getSourceIntakeStore() {
  if (!sourceIntakeStore) {
    sourceIntakeStore = createSourceIntakeStore({
      dbPath: importReviewDbPath,
      filesRoot: importReviewFilesRoot,
    })
  }
  return sourceIntakeStore
}
const sourceIntakeNotifier = createSourceIntakeNotifier()
// BUB-755: set when the server starts; the routes answer 503 until then.
let publishQueue = null
const singlePaperPromotionService = createPromotionWorkerService({
  getStore: getImportReviewStore,
  // Runs on the main thread before the API acknowledges the supervisor (5 s deadline,
  // else API_ACK_LOST). BUB-477: log each step's time so a slow one shows in the journal.
  afterPublish() {
    const steps = {}
    const mainThread = {} // BUB-492: each step's own main-thread CPU and disk reads
    const step = (name, action) => {
      const started = performance.now()
      const before = mainThreadUsage()
      try { runNamed(`after-publish:${name}`, action) } finally {
        steps[name] = Math.round(performance.now() - started)
        const after = mainThreadUsage()
        if (before && after) {
          mainThread[name] = { cpuMs: after.cpuMs - before.cpuMs,
            readKb: Number.isFinite(before.readBytes) && Number.isFinite(after.readBytes)
              ? Math.round((after.readBytes - before.readBytes) / 1024) : null }
        }
      }
    }
    try {
      step('otter', () => otterIndexService.schedule())
      step('passageLocate', () => passageLocateService.schedule())
      step('similar', () => similarQuestionsStore.invalidate()) // also drops the vector snapshot
      step('vectors', () => similarVectorStore.rewarm())
      // 新卷 / 改过概要的卷进听力推荐和向量待补（BUB-475）：后台分片重建，旧快照先照用。
      // 待补接口自己每次重建，所以补算不受这一步快慢影响。
      step('listening', () => void listeningRecLabelStore.refresh())
      // Search phrases are re-checked against the newly published profiles (BUB-382).
      step('phrases', () => searchPhraseStore.invalidate())
      step('groupSearch', () => groupSearchIndexStore.rewarm())
      step('facets', () => teachingFacetIndex.rewarm())
      step('analysis', () => paperSurfaceAnalysisAvailability.invalidate())
      step('grammarSingleBlank', () => void grammarSingleBlankStore.refresh())
      step('groups', () => { // bank token covers it; also drops paper-asset-only changes
        questionGroupListCache.clear()
        scheduleQuestionGroupListPrewarm()
      })
    } finally { logEvent('after-publish', { ...steps, mainThread }) }
  },
})
const similarVectorStore = createSimilarVectorStore({
  paperAssetsDir, vectorsDir: similarVectorsDir, autoWarm: similarPassagesEngine !== 'rules',
  runWithReader: runWithStaffReader,
})
const listeningRecLabelStore = createListeningRecLabelStore({
  paperAssetsDir, labelsDir: listeningRecLabelsDir,
  // Listening topic vectors share the similar-vectors root under their own kind directory (BUB-475).
  vectorsDir: path.join(similarVectorsDir, 'listening'),
  runWithReader: runWithStaffReader,
})
const searchPhraseStore = createSearchPhraseStore({
  paperAssetsDir, phrasesDir: searchPhrasesDir, runWithReader: runWithStaffReader,
  onWrite: () => groupSearchIndexStore.rewarm(),
})
// 找题检索第一期词面索引（BUB-502）：后台在自己的只读读者里分片建，请求里只查。
const groupSearchIndexStore = createGroupSearchIndexStore({ paperAssetsDir, searchPhraseStore, runWithReader: runWithStaffReader })
const groupSearchRateLimiter = createGroupSearchRateLimiter({ perMinute: 60 })
const connectedSpeechStore = createConnectedSpeechStore({ paperAssetsDir, dir: connectedSpeechDir })
const readingCardsStore = createReadingCardsStore({ paperAssetsDir, dir: readingCardsDir })
const longSentencesStore = createLongSentencesStore({ paperAssetsDir, dir: longSentencesDir })
const listeningRenditionStore = createListeningRenditionStore({ dir: listeningRenditionsDir, enabled: listeningOpusEnabled })
// 听力每句从哪放到哪（BUB-669）：按录音里的停顿算好落盘，可删可重建，不在备份范围里。
const listeningEdges = createListeningEdgeStore({ paperAssetsDir, cacheDir: listeningEdgesDir(rootDir), blockedBy: () => listeningEdgesBlockedBy() })
// 一份约占 80 MB、大半个核；自己这一份的负载也算在里面，所以比校验缓存放宽。
const LISTENING_EDGES_LIMITS = { maxLoadPerCore: 0.75, memory: { reserveMb: 150, cacheFloorMb: 350 } }
let listeningEdgesBlockedBy = () => 'starting'
const searchQueryLog = createSearchQueryLog({ dir: searchQueryLogDir })
searchQueryLog.startRetention()
const improvementLog = createImprovementLog({ dir: improvementLogDir, enabled: process.env.QUESTION_BANK_IMPROVEMENT_LOG !== 'off' })
void improvementLog.startRetention()
const searchQueryLogRateLimiter = createGroupSearchRateLimiter({ perMinute: 120 })
// BUB-554: requests that read one of these whole-library stores wait at the door while it is cold.
// The grammar bank is off by default: then only the QC queue reads it, and nothing warmed it at start.
const LIBRARY_STORE_ROUTES = [
  [/^GET$/, /^\/api\/grammar-single-blank\/qc-queue$/, auth => (canReadGrammarQcQueue(auth) ? grammarSingleBlankStore.libraryIndex : null)],
  [/^(?:GET|POST)$/, /^\/api\/grammar-single-blank\/(?!qc-queue$)/, () => (grammarSingleBlankEnabled() ? grammarSingleBlankStore.libraryIndex : null)],
  [/./, PRINTS_DRAFT_BLOCKS, () => (grammarSingleBlankEnabled() ? grammarSingleBlankStore.libraryIndex : null)],
  // Not the ones that read no labels: one mistake's material, the attempted list, and one notebook (only the list shows progress).
  [/^GET$/, /^\/api\/(?:listening-(?:recommendations|materials|notebooks$|mistakes(?!\/material$)|progress|skills|today|replay(?!\/attempted$))|my-space\/overview)(?:\/|$)/, () => listeningRecLabelStore.libraryIndex],
  [/^POST$/, /^\/api\/listening-(?:attempts|sessions|dictation-results)$/, () => listeningRecLabelStore.libraryIndex],
]
const similarFeedbackLog = createSimilarFeedbackLog({ dir: similarFeedbackLogDir, embeddingVersion: EMBEDDING_VERSION })
const similarQuestionsStore = createSimilarQuestionsStore({
  getTeachingFacetIndex, paperAssetsDir, facetIndexes: teachingFacetIndex, vectorStore: similarVectorStore, engineMode: similarPassagesEngine,
})
const exportImplementation = createExportImplementation({
  rootDir,
  exportDir,
  getQuestionGroupDetail,
  buildPrintHtml,
  paperAssetsDir,
  resolveCanonicalConsumption,
})
const serverContext = {
  rootDir,
  dbPath,
  exportDir,
  paperAssetsDir,
  userSpaceFilesDir,
  localQwenEnabled: process.env.QUESTION_BANK_ENABLE_LOCAL_QWEN === '1',
  openDatabase,
  openUserDatabase,
  readJsonBody,
  loadCanonicalConsumption,
  withPreparedCanonicalConsumption,
  prepareCanonicalPapers,
  prepareCanonicalTargets,
  canonicalPreparationBusy: () => canonicalValidationWorkerState().inflight > 0,
  withQuestionGroupWorkset,
  withReadablePaperGroupWorkset,
  getPrintReadyByGroupId,
  sendPdf: exportImplementation.sendPdf,
  renderVocabularySetPdf: (input) => renderVocabularySetPdf({ ...input, origin: vocabularyAppOrigin }),
  sendJson,
  createPaperSet,
  createQuestionGroup,
  deleteQuestionGroup,
  generateQuestionGroupSummary,
  generateSynonymDifficultyByQuestionGroup,
  getPaperSet,
  getQuestionGroupDetail,
  getPaperSurfaceAnalysisAvailabilityByGroupId,
  getTeachingFacetIndex,
  paperFacetIndexes: teachingFacetIndex,
  invalidatePaperSurfaceAnalysisAvailability,
  invalidateTeachingFacetIndex,
  similarQuestionsStore,
  similarVectorStore,
  similarFeedbackLog,
  groupSearchIndex: groupSearchIndexStore,
  groupSearchRateLimiter,
  searchQueryLog,
  searchQueryLogRateLimiter,
  improvementLog,
  logEvent,
  listPaperSets,
  listQuestionGroups,
  parseClozeByQuestionGroup,
  parseGrammarByQuestionGroup,
  parseReadingByQuestionGroup,
  parseSevenChoicesByQuestionGroup,
  saveClozeParseResult,
  saveGrammarParseResult,
  saveQuestionDifficultyRating,
  saveReadingParseResult,
  saveSevenChoicesParseResult,
  updateQuestionGroup,
}
const h1Routes = [
  defineRoute('GET', /^\/api\/health$/, ({ response, context }) => {
    // Health check S4: no storage paths in a public response. `release` is the
    // deployed commit (from /opt/eqb/releases/<sha>/), which batch-run.mjs reads.
    context.sendJson(response, 200, { ok: true, release: DEPLOYED_RELEASE })
  }),
]

let libraryIndexesWarmed = false
function warmLibraryIndexes() {
  if (libraryIndexesWarmed) return
  libraryIndexesWarmed = true
  teachingFacetIndex.warm()
  if (grammarSingleBlankEnabled()) setTimeout(() => void grammarSingleBlankStore.warm(), 2_000).unref()
}
serverContext.draftPaperStore = draftPaperStore
serverContext.selectBoundedQuestionGroupCards = selectBoundedQuestionGroupCards
// M0-4 (docs/cuts/m0-4-user-scope/plan.md decision 2): the single userId translation
// point, exposed on context so route handlers can call context.resolveDataUserId(context)
// without importing auth.mjs directly (same post-hoc pattern as draftPaperStore above,
// since resolveDataUserId is destructured/used before serverContext's later fields exist).
serverContext.resolveDataUserId = resolveDataUserId
serverContext.listeningRecLabelStore = listeningRecLabelStore
serverContext.searchPhraseStore = searchPhraseStore
serverContext.listeningTopicEngine = listeningTopicEngine
serverContext.connectedSpeechStore = connectedSpeechStore
serverContext.readingCardsStore = readingCardsStore
serverContext.longSentencesStore = longSentencesStore
serverContext.unitPackStore = unitPackStore
serverContext.listeningRenditionStore = listeningRenditionStore
serverContext.listeningEdges = listeningEdges
serverContext.grammarSingleBlankStore = grammarSingleBlankStore
const paperTranslationRuntime = createPaperTranslationRuntime({
  rootDir,
  loadCanonicalConsumption,
})
serverContext.paperTranslation = paperTranslationRuntime
const OTTER_WAIT_MS = 2_000
const paperDictionaryRuntime = createPaperDictionaryRuntime({
  rootDir,
  loadCanonicalConsumption,
  sharedState: runtimeState(),
  // BUB-491: load the otter dictionary in the background; dictionary routes wait for it (see OTTER_WAIT_MS).
  otterLoad: 'async',
  senseAssets: createSenseAssets({ build: steps => runSliced(steps, { task: 'sense-assets' }) }),
  buildTables: steps => runSliced(steps, { task: 'paper-vocabulary-tables' }),
  // BUB-559: the load takes turns with the index builds, first in line; a lookup that waits hurries it.
  loadOtterAsync: async (dictionaryRoot, options) => {
    const ticket = backgroundTurns.enter('otter-dictionary')
    try {
      return await openOtterDictionaryAsync(dictionaryRoot, { ...options, pause: ticket.turn, rest: ticket.rest })
    } finally { ticket.leave() }
  },
  onOtterLoad: ({ status, error, ...stats }) => {
    if (status === 'ready') {
      logEvent('otter-dictionary-load', { ...stats, upS: Number(process.uptime().toFixed(1)) })
      setHealthCondition('otter-dictionary', null)
    } else {
      logError('otter-dictionary-load-failed', error)
      setHealthCondition('otter-dictionary', { text: '獭獭词典没加载上：查词和判义回 503，每 60 秒重试一次' })
    }
  },
})
serverContext.paperDictionary = paperDictionaryRuntime
// 獭獭词典出现索引：发布后对账（otter.sqlite 补录并启用之前不做任何事）。写库都在写入线程里，本线程只读。
forbidMainThreadOtterWrites()
const otterIndexService = createOtterIndexService({ rootDir, openDatabase, paperAssetsDir, bankDbPath: dbPath })
serverContext.otterIndex = otterIndexService.index
otterIndexService.start()
// 贴一段英文找原卷（F1）：发布后对账的片段指纹侧库，QUESTION_BANK_PASSAGE_LOCATE_ENABLED=1 才启用。
const passageLocateService = createPassageLocateService({ rootDir, openDatabase, paperAssetsDir, bankDbPath: dbPath })
passageLocateService.start()
serverContext.paperSentenceAnalysis = createPaperSentenceAnalysisRuntime({
  rootDir,
  loadCanonicalConsumption,
  dailyLimitCounter: {
    isExceeded: () => aiDailyLimitCounter.isExceeded(),
    increment: () => aiDailyLimitCounter.increment(),
  },
})
// BUB-646: words, review cards and the home page keep paper ids only; the name is read when it is shown.
serverContext.sourceNames = createSourceNames({
  titleOf: paperId => serverContext.otterIndex?.paperTitle?.(paperId) ?? paperDictionaryRuntime.otterDictionary?.()?.paperTitle(paperId) ?? null,
})
const vocabularyNotebookRuntime = createVocabularyNotebookRuntime({
  sourceNames: serverContext.sourceNames,
  rootDir,
  openUserDatabase,
  loadCanonicalConsumption,
  // BUB-554: papers named by a request are validated in the worker before loadPaper opens them.
  preparePapers: paperIds => prepareCanonicalPapers(paperIds, 'screen'),
  translate: (input) => paperTranslationRuntime.translate(input),
  // Word identity: the otter occurrence index when it is installed and ready, else the bundled otter dictionary.
  getOtterIndex: () => serverContext.otterIndex ?? null,
  getOtterDictionary: () => paperDictionaryRuntime.otterDictionary?.() ?? null,
  // 掌握状态只存在复习侧（线程「做学生复习和多语言释义」）：键 = 獭獭 entryId，词典外的词用 word_key。
  masteryReader: (userId, keys) => serverContext.wordReview?.masteryByEntryIds(userId, keys) ?? null,
  // BUB-497: the notebook paper list asks the request's publication reader, not each paper's files.
  paperAccess: paperIds => {
    const reader = requestPublicationReader()
    if (!reader) return null
    reader.preloadCurrent(paperIds, 200)
    // Same rule as opening it (requireReadablePublication): a readable current canonical publication.
    return new Map(paperIds.map(paperId => [paperId, reader.resolveReadablePublication(paperId) ? 'open' : 'closed']))
  },
})
serverContext.vocabularyNotebook = vocabularyNotebookRuntime
serverContext.wordReview = createWordReviewRuntime({ openUserDatabase, sourceNames: serverContext.sourceNames, glossOf: vocabularyNotebookRuntime.glossFor, pronunciationsOf: vocabularyNotebookRuntime.pronunciationsOf, glossesReady: vocabularyNotebookRuntime.glossesReady })

export const serverRoutes = [
  ...h1Routes,
  ...createHealthRoutes({
    openDatabase, openUserDatabase, authReadiness: () => authReadiness(),
    importOpsDbPath: importReviewDbPath, blobStore: configuredBlobStore, paperAssetsDir,
    onReady: warmLibraryIndexes, // BUB-559: after the deploy's readiness probe, not during the start
  }),
  createLongJobsRoute({ publicationRunning: () => singlePaperPromotionService.running() }),
  createCspReportRoute({ defineRoute, noteSecurityEvent: name => serverContext.noteSecurityEvent?.(name) }),
  ...createAuthRoutes(),
  ...createAgentRoutes({ getReviewStore: getImportReviewStore }),
  ...createCapabilityTableRoutes(),
  ...createMySpaceRoutes(),
  ...createListeningNotebookRoutes(),
  ...createListeningDictationRoutes({ enabled: listeningDictationEnabled(), cacheDir: listeningDictationCacheDir }),
  ...createCommunityRoutes({ openUserDatabase }),
  ...createCommunityRatingRoutes(),
  ...createUsedGroupRoutes(),
  ...createListeningRecRoutes(),
  ...createLearnerResumeRoutes(),
  ...createListeningTodayRoutes(),
  ...createConnectedSpeechRoutes(),
  ...createReadingCardsRoutes(),
  ...createLongSentencesRoutes(),
  ...createUnitPackRoutes(),
  ...createListeningRenditionRoutes(),
  ...createMemberReportRoutes(),
  ...createSentenceWishRoutes(),
  ...createGrammarSingleBlankRoutes(),
  ...createDraftPaperRoutes(),
  ...createExportRoutes(exportImplementation),
  ...createPaperCanonicalConsumerRoutes(),
  ...createPaperBrowseOpenRoutes({ getReviewStore: getImportReviewStore, projectPaperBrowseGroupCards }),
  ...createImportReviewRoutes({
    getStore: getImportReviewStore,
    openDatabase,
    searchSidecars: createSearchSidecarStore({ openDatabase }),
    getBlobStore: configuredBlobStore,
    agentToken: process.env.QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN || '',
    shipToken: process.env.QUESTION_BANK_IMPORT_OPS_SHIP_TOKEN || '',
    buildPrintHtml,
    promotionService: singlePaperPromotionService,
    getPdfFollow: currentPdfFollow,
    scopedPublicationEnabled: process.env.QUESTION_BANK_SCOPED_PUBLICATION_ENABLED === 'true',
    trustedPublicOrigin: process.env.QUESTION_BANK_IMPORT_REVIEW_OWNER_ORIGIN
      || process.env.QUESTION_BANK_PUBLIC_ORIGIN || '',
  }),
  ...createPublishQueueRoutes({ getStore: getImportReviewStore,
    getQueue: () => publishQueue?.queue ?? null, getQueueStore: () => publishQueue.store, getSheets: () => publishQueue.sheets, getPdfFollow: currentPdfFollow }),
  ...createSourceIntakeRoutes({
    getStore: getSourceIntakeStore,
    notifier: sourceIntakeNotifier,
    agentToken: process.env.QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN || '',
  }),
  ...createQuestionGroupRoutes(),
  ...createPaperSetRoutes(),
  ...createTeachingFacetRoutes(),
  ...createSimilarQuestionsRoutes(),
  ...createSearchPhraseRoutes(),
  ...createGroupSearchRoutes(),
  ...createSearchQueryLogRoutes(),
  ...createClientLogRoutes({ listRoutes: () => serverRoutes }),
  ...createListeningMaterialProjectionRoutes(),
  ...createVocabularyRoutes(),
  ...createPaperTranslationRoutes(),
  ...createPaperDictionaryRoutes(),
  ...createPassageLocateRoutes({ getService: () => passageLocateService, sharedState: runtimeState() }),
  ...createSenseQueueRoutes({ rootDir }),
  ...createSenseMisfitRoutes(),
  ...createNameMarkRoutes(),
  ...createSenseSwitchRoutes(),
  ...createSenseMoveRoutes(),
  ...createPaperSentenceAnalysisRoutes(),
  ...createVocabularyNotebookRoutes(),
  ...createWordReviewRoutes(),
  ...createWorkshopRoutes(),
  // D1 (grammar-facets-v2): I16·C verb-profile sidecar + its backfill route
  // retired — tense/voice/agreementSensitive now live on the grammar-fill-
  // analysis-v2 blank entry itself (server/search/teachingFacets.mjs).
]

const QUESTION_GROUP_ORDER_INDEX_COLUMNS = {
  passages: ['id', 'source_id'],
  question_groups: ['passage_id', 'display_order', 'title', 'id'],
  sources: ['id', 'year', 'region', 'paper_name'],
}

// Created when the bank has those columns (some test banks carry only a stub table). The
// first start writes them once (sub-second); wait for a concurrent writer instead of failing.
function ensureQuestionGroupOrderIndexes(db) {
  for (const [table, needed] of Object.entries(QUESTION_GROUP_ORDER_INDEX_COLUMNS)) {
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name))
    if (needed.some(name => !columns.has(name))) return
  }
  db.exec(`
    PRAGMA busy_timeout = 10000;
    CREATE INDEX IF NOT EXISTS idx_passages_id_source ON passages(id, source_id);
    CREATE INDEX IF NOT EXISTS idx_question_groups_list_order
      ON question_groups(passage_id, display_order, title, id);
    CREATE INDEX IF NOT EXISTS idx_sources_list_order ON sources(id, year, region, paper_name);
  `)
}

function ensureDatabaseShape() {
  if (!existsSync(dbPath)) return

  // A publish or a script may be writing at this very moment; without a wait the server would not start (BUB-764).
  const db = new DatabaseSync(dbPath, { readOnly: false, timeout: 10_000 })
  try {
    db.exec('PRAGMA foreign_keys = ON')
    ensureSharedVocabularyShape(db)
    db.exec(`
      CREATE TABLE IF NOT EXISTS reading_parse_results (
        id TEXT PRIMARY KEY,
        question_group_id TEXT NOT NULL UNIQUE REFERENCES question_groups(id) ON DELETE CASCADE,
        payload_json TEXT NOT NULL DEFAULT '{}',
        verify_payload_json TEXT NOT NULL DEFAULT '{}',
        provider TEXT NOT NULL DEFAULT 'deepseek',
        model TEXT NOT NULL DEFAULT '',
        thinking_mode INTEGER NOT NULL DEFAULT 0 CHECK (thinking_mode IN (0, 1)),
        request_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_reading_parse_results_group ON reading_parse_results(question_group_id);
      CREATE TABLE IF NOT EXISTS question_group_topic_labels (
        id TEXT PRIMARY KEY,
        question_group_id TEXT NOT NULL REFERENCES question_groups(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        theme TEXT NOT NULL,
        theme_group TEXT NOT NULL,
        subtopic TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'ai',
        reason TEXT NOT NULL DEFAULT '',
        confidence REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(question_group_id, label)
      );
      CREATE INDEX IF NOT EXISTS idx_question_group_topic_labels_group
        ON question_group_topic_labels(question_group_id);
    `)
    // BUB-488: covering indexes for the question-group list order (questionGroupOrder.mjs).
    ensureQuestionGroupOrderIndexes(db)
    const columns = db
      .prepare('PRAGMA table_info(reading_parse_results)')
      .all()
      .map((column) => column.name)
    if (!columns.includes('verify_payload_json')) {
      db.exec("ALTER TABLE reading_parse_results ADD COLUMN verify_payload_json TEXT NOT NULL DEFAULT '{}'")
    }
    if (!columns.includes('grammar_payload_json')) {
      db.exec("ALTER TABLE reading_parse_results ADD COLUMN grammar_payload_json TEXT NOT NULL DEFAULT '{}'")
    }
    if (!columns.includes('cloze_payload_json')) {
      db.exec("ALTER TABLE reading_parse_results ADD COLUMN cloze_payload_json TEXT NOT NULL DEFAULT '{}'")
    }
    if (!columns.includes('seven_choices_payload_json')) {
      db.exec("ALTER TABLE reading_parse_results ADD COLUMN seven_choices_payload_json TEXT NOT NULL DEFAULT '{}'")
    }
    const questionColumns = db
      .prepare('PRAGMA table_info(questions)')
      .all()
      .map((column) => column.name)
    if (questionColumns.length > 0) {
      if (!questionColumns.includes('ai_difficulty_score')) {
        db.exec('ALTER TABLE questions ADD COLUMN ai_difficulty_score INTEGER')
      }
      if (!questionColumns.includes('teacher_difficulty')) {
        db.exec('ALTER TABLE questions ADD COLUMN teacher_difficulty INTEGER')
      }
      if (!questionColumns.includes('difficulty_override_reason')) {
        db.exec("ALTER TABLE questions ADD COLUMN difficulty_override_reason TEXT NOT NULL DEFAULT ''")
      }
      if (!questionColumns.includes('difficulty_override_note')) {
        db.exec("ALTER TABLE questions ADD COLUMN difficulty_override_note TEXT NOT NULL DEFAULT ''")
      }
      if (!questionColumns.includes('difficulty_tagged_at')) {
        db.exec('ALTER TABLE questions ADD COLUMN difficulty_tagged_at TEXT')
      }
    }
    // paper_sets layout_json migration
    const paperSetColumns = db
      .prepare('PRAGMA table_info(paper_sets)')
      .all()
      .map((column) => column.name)
    if (paperSetColumns.length > 0 && !paperSetColumns.includes('layout_json')) {
      db.exec('ALTER TABLE paper_sets ADD COLUMN layout_json TEXT')
    }
    ensurePaperImportDatabaseShape(db)
    ensureSearchSidecarDatabaseShape(db)
  } finally {
    db.close()
  }
  warnIfSharedDatabaseStillHasUserTables()
}

// Health check D1 (2026-12-09): QUESTION_BANK_SQLITE_JOURNAL=wal switches the three
// server databases to WAL at startup (readers no longer wait on a writer such as a
// publish), =delete switches them back; unset leaves each file as it is. The mode is
// stored in the file, so it is set once here, before any request, and every later
// connection inherits it. A failure is logged and the server keeps the current mode.
// Removing the variable does NOT revert a file: roll back with =delete and a restart.
export function applyConfiguredJournalMode(env = process.env) {
  const wanted = String(env.QUESTION_BANK_SQLITE_JOURNAL || '').trim().toLowerCase()
  if (!wanted) return
  if (!['wal', 'delete'].includes(wanted)) {
    logError('sqlite-journal-mode-invalid', new Error('QUESTION_BANK_SQLITE_JOURNAL must be wal or delete'))
    return
  }
  for (const [name, file] of [['questionBankDb', dbPath], ['userDb', userDataDbPath], ['importOpsDb', importReviewDbPath]]) {
    if (!existsSync(file)) continue
    let db
    try {
      db = new DatabaseSync(file)
      db.exec('PRAGMA busy_timeout = 5000')
      const before = db.prepare('PRAGMA journal_mode').get().journal_mode
      if (before !== wanted) {
        const after = db.prepare(`PRAGMA journal_mode = ${wanted}`).get().journal_mode
        if (after !== wanted) throw new Error(`journal_mode stayed ${after}`)
        console.log(JSON.stringify({ t: new Date().toISOString(), ev: 'sqlite-journal-mode', db: name, from: before, to: after }))
      }
    } catch (error) {
      logError('sqlite-journal-mode-failed', error, { db: name })
    } finally {
      try { db?.close() } catch { /* open failed */ }
    }
  }
}

// BUB-677: runs a request through the routes. A route marked `longJob` is registered until its handler
// ends (also when the client has gone), or refused before its body is read while a deploy waits to restart.
async function runRoutesWithLongJobs(input) {
  let endJob = null
  try {
    return await runRoutes(serverRoutes, input, {
      onMatch: noteMatchedRoute,
      async beforeHandle(route, matched) {
        if (await serverRouteBeforeHandle(route, matched)) return true
        if (!route.longJob) return false
        endJob = deployYield.begin(route.longJob)
        if (endJob) return false
        matched.response.setHeader('retry-after', '15')
        sendJson(matched.response, 503, yieldingBody())
        return true
      },
    })
  } finally { endJob?.() }
}

// BUB-476: renderer build id readiness (see rendererBuildIdProvider.mjs). Waiting is
// bounded; on timeout or failure the request falls back to the synchronous getter.
const RENDERER_BUILD_ID_WAIT_MS = 60_000
let rendererBuildIdStart = null
function startRendererBuildId() {
  if (typeof rendererBuildId?.ready !== 'function') return null
  rendererBuildIdStart ??= (() => {
    const started = performance.now()
    return rendererBuildId.ready().then(() => {
      logEvent('renderer-build-id', { ms: Math.round(performance.now() - started) })
    }, error => {
      rendererBuildIdStart = null
      logError('renderer-build-id-failed', error)
    })
  })()
  return rendererBuildIdStart
}
function rendererBuildIdPending() {
  return typeof rendererBuildId?.isReady === 'function' && !rendererBuildId.isReady()
}
async function waitForRendererBuildId() {
  const work = startRendererBuildId()
  if (!work) return
  let timer
  await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, RENDERER_BUILD_ID_WAIT_MS); timer.unref() })])
  clearTimeout(timer)
}

// BUB-323: route templates for the request log, one per route object.
const routeTemplates = new WeakMap()
function templateOf(route) {
  let template = routeTemplates.get(route)
  if (!template) {
    template = routeTemplate(route.pattern)
    routeTemplates.set(route, template)
  }
  return template
}
function noteMatchedRoute(route) {
  setRequestRoute(templateOf(route))
}
// For a request that is answered before runRoutes (restarting, sign-in store not ready, dictionary still loading).
function findRequestRoute(request) {
  const { pathname } = new URL(request.url, 'http://127.0.0.1')
  const route = serverRoutes.find(({ method, pattern }) => method === request.method && pattern.test(pathname))
  return route ? templateOf(route) : null
}

// BUB-323 B4: set once SIGTERM/SIGINT arrives. New requests on still-open
// keep-alive connections get a retryable 503 instead of starting work the
// process will not finish; in-flight requests run to completion.
let draining = false
const SERVER_RESTARTING_BODY = { error: '服务正在重启，请稍后再试', code: 'SERVER_RESTARTING', retryable: true }

// Health check S7: aggregate 401/403/429 and login outcomes per minute.
const securityEvents = createSecurityEventCounter()
serverContext.noteSecurityEvent = name => securityEvents.note(name)

const server = createServer((request, response) => {
  applySecurityHeaders(response)
  response.once('finish', () => securityEvents.noteResponseStatus(response.statusCode))
  observeRequest(request, response, () => handleRequest(request, response), { findRoute: () => findRequestRoute(request) }).catch((error) => {
    // The error path itself failed (e.g. a write after headers were sent).
    // Log and cut the connection instead of letting the rejection crash the process.
    logError('request-error', error, {
      reqId: response.getHeader('x-request-id'), status: response.headersSent ? response.statusCode : 500, phase: 'error-handler',
    })
    response.destroy()
  })
})

// BUB-323 B1: keep idle upstream connections open longer than Caddy does
// (reverse_proxy keepalive default 2m), so Caddy never reuses a connection
// Node has just closed — a POST/PATCH/DELETE sent on it is not retried and
// becomes a 502. headersTimeout must stay above keepAliveTimeout.
server.keepAliveTimeout = 130_000
server.headersTimeout = 131_000

async function handleRequest(request, response) {
  if (draining) {
    response.setHeader('connection', 'close')
    sendJson(response, 503, SERVER_RESTARTING_BODY)
    return
  }
  if (!request.url) {
    sendJson(response, 400, { error: 'Missing URL' })
    return
  }

  if (request.method === 'OPTIONS' && !request.url.split('?')[0].startsWith('/api/agent/v1/')) {
    sendJson(response, 204, {})
    return
  }

  const url = new URL(request.url, `http://${request.headers.host || '127.0.0.1'}`)
  if (url.pathname === PAPER_BROWSE_OPEN_PATH) setPaperOpenVary(response)
  const isDraftSummaryRequest = request.method === 'GET' && url.pathname === '/api/draft-papers/current'
    && url.searchParams.has('summary')
  if (url.pathname === PAPER_BROWSE_OPEN_PATH || isDraftSummaryRequest
    || publicListeningNotebookRoutes.some(route => route.method === request.method && route.pattern.test(url.pathname))
    || publicListeningDictationRoutes.some(route => route.method === request.method && route.pattern.test(url.pathname))) {
    response.setHeader('cache-control', 'private, no-store')
  }

  try {
    const authResult = applyAuthGate(request, response, url.pathname)
    if (!authResult) {
      return
    }
    if (handleWordAudio(request, response, url.pathname, wordAudioDir)) return

    if (
      authResult.session?.accountKind === 'import_agent'
      && !importAgentAccountRouteAllowed(request.method, url.pathname)
    ) {
      sendJson(response, 403, { error: 'agent_account_scope_forbidden' })
      return
    }
    // BUB-476: staff and Review requests read the renderer build id. Right after a restart
    // it is still being hashed off-thread; wait for it here instead of hashing ~250 MB
    // synchronously inside the request (10–11 s event-loop stalls for every user).
    // Only routes that read the Review store wait (2026-12-15: Owner's draft page waited 13 s after a restart).
    if (rendererBuildIdPending() && rendererBuildIdWaitRoute(url.pathname, authResult.session)) {
      await waitForRendererBuildId()
    }

    const publicationActor = url.pathname.startsWith('/api/public/') ? null
      : isAgentRenditionUpload(request.method, url.pathname, authResult.session) ? SIMILAR_VECTOR_BUILD_ACTOR : authResult
    const handled = await withPublicationReader(publicationActor, openDatabase, response, async () => {
      if (['GET', 'HEAD'].includes(request.method) && url.pathname.startsWith('/paper-assets/')) {
        const resolved = resolveStaticPublicationPath(url.pathname, requestPublicationReader(), paperAssetsDir)
        if (!resolved) throw publicationNotFound()
        const opus = renditionForAssetPath(resolved.urlPath)
        if (opus) {
          // 省流量音轨：按这一版的 playback sha 找侧库文件；没有（或开关关着）就 404，前端退回 MP3。
          const consumption = !resolved.legacy && listeningRenditionStore.enabled
            ? loadPlaybackBinding({ paperId: opus.paperId, version: resolved.version })
            : null
          const meta = consumption?.listeningAudio ? listeningRenditionStore.read(consumption.listeningAudio.sha256, opus.rendition.id) : null
          if (!meta) throw publicationNotFound()
          await sendListeningAudio(request, response, listeningRenditionStore.source(meta), {
            cacheControl: resolved.cacheControl, contentType: opus.rendition.mediaType,
          })
          return true
        }
        const audio = /^\/paper-assets\/([a-z0-9][a-z0-9._-]{0,127})\/(?:versions\/v[1-9]\d*|latest)\/listening\/playback\.mp3$/.exec(resolved.urlPath)
        if (audio && !resolved.legacy) {
          const consumption = loadPlaybackBinding({ paperId: audio[1], version: resolved.version })
          const db = openDatabase({ readOnly: true })
          let source
          try { source = storedPlaybackSource({ db, consumption }) } finally { db.close() }
          if (source) {
            // B1: byte-range streaming; the visibility gate above is unchanged.
            await sendListeningAudio(request, response, source, { cacheControl: resolved.cacheControl })
            return true
          }
          // Versions without stored playback bytes are served from the version directory below.
          // Keep the full validation for them: it checks those bytes against the bound sha256.
          // BUB-554: in the worker first, so it is not done cold on the main thread.
          // A failed prepare (e.g. the bank cannot be opened) leaves the load below to validate as before.
          await prepareCanonicalTargets([{ paperId: audio[1], consumerId: 'screen', ...(resolved.version ? { version: resolved.version } : {}) }]).catch(() => {})
          loadCanonicalConsumption({ paperId: audio[1], version: resolved.version, consumerId: 'screen' })
        }
        await sendPaperAssetStatic(request, response, resolved.urlPath, paperAssetsDir, resolved.cacheControl, { listeningEdges })
        return true
      }

      // BUB-491: right after a start the otter dictionary is still loading; its routes wait up to OTTER_WAIT_MS
      // for it rather than answer without it, then ask the client to retry (a failed load answers at once).
      if (paperDictionaryRuntime.otterStatus() === 'loading' && otterGated(request.method, url.pathname)) {
        backgroundTurns.hurry('otter-dictionary', { onlyRunning: true })
      }
      const otterBusy = await otterGateAnswer(paperDictionaryRuntime, request.method, url.pathname, OTTER_WAIT_MS)
      if (otterBusy) {
        response.setHeader('retry-after', '1')
        sendJson(response, 503, otterBusy)
        return true
      }
      await awaitRouteLibraryIndexes(LIBRARY_STORE_ROUTES, request.method, url.pathname, { session: authResult.session, authMode: authResult.authMode })
      await waitForGrammarRefresh(grammarSingleBlankStore, url.pathname)
      if (await runRoutesWithLongJobs({
        request,
        response,
        url,
        context: authResult.session
          ? { ...serverContext, session: authResult.session, authMode: authResult.authMode }
          : { ...serverContext, authMode: authResult.authMode, ...(authResult.agent ? { agent: authResult.agent } : {}) },
      })) return true

      return false
    })
    if (handled) return

    sendJson(response, 404, { error: 'Not found' })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (error.code === 'PUBLICATION_NOT_FOUND') return sendJson(response, 404, { error: error.message })
    if (error.code === 'PAPER_GROUP_OWNERSHIP_UNAVAILABLE') {
      return sendJson(response, 503, { error: error.message, code: error.code })
    }
    if (error.errcode === 5 || error.code === 'SQLITE_BUSY' || /database is locked|database is busy/.test(message)) {
      sendJson(response, 409, { error: '数据库正忙，稍后重试。', code: 'DATABASE_BUSY', retryable: true })
      return
    }
    // BUB-323 A2: keep the original error server-side; the request id in the
    // body and the x-request-id header finds it in the log.
    logError('request-error', error, { status: 500, method: request.method })
    if (response.headersSent) {
      // A handler failed mid-stream: the status is already sent. Cut the
      // response so the client sees a failure instead of a truncated success.
      response.destroy()
      return
    }
    sendJson(response, 500, { error: publicErrorMessage(error), requestId: response.getHeader('x-request-id') })
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  // BUB-476: hash the renderer tree in a worker now, before any Review request needs it.
  startRendererBuildId()
  if (existsSync(dbPath)) {
    const db = openDatabase({ readOnly: false })
    try {
      db.exec('PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE')
      ensureCanonicalPublicationDatabaseShape(db)
      db.exec('COMMIT')
    } finally { db.close() }
  }
  const migrationLeader = acquireReviewCompatibilityLeader()
  try {
    if (migrationLeader) ensureDatabaseShape()
    getImportReviewStore()
  } finally { migrationLeader?.release() }
  // Also brings the user database to the current shape (ADR-0030 account_type,
  // account_grants) before the first request reads a session read-only.
  openUserDatabase({ readOnly: false, busyTimeoutMs: 10_000 }).close()
  ensureMySpaceFilesRoot(userSpaceFilesDir)
  getImportReviewStore()
  void singlePaperPromotionService.ready().catch(error => console.error('[promotion-recovery]', error.code || 'RECOVERY_BLOCKED'))
  // Both stores share the executing identity worker/cache. The scheduler awaits
  // initialization; requests remain available and report pending meanwhile.
  const compatibilityStore = createReviewCompatibilityStore({
    dbPath: importReviewDbPath, filesRoot: importReviewFilesRoot,
  })
  const compatibilityWorker = startReviewCompatibilityWorker(compatibilityStore, {
    backfillStore: createAutomaticReviewSubjectBackfillStore({ dbPath: importReviewDbPath, filesRoot: importReviewFilesRoot }),
    onError(error) { console.error('[review-compatibility]', error.code || 'WORKER_FAILED') },
  })
  // BUB-378: daily prune pass in a child process; dry-run until the Owner enables it.
  const importOpsPrune = startImportOpsPruneSchedule({ rootDir })
  // BUB-504: cold paper opens reuse validated consumptions stored on this host's
  // disk (derived data, outside backups; deleting it only means full validation).
  configureCanonicalValidatedCache({ dir: validatedCacheDirFromEnv(rootDir) })
  // The validator identity (~0.5 s of file hashing) is computed in the worker after startup settles.
  // It takes a whole core: on the two-core host it waits for the renderer build id (another worker)
  // and for the index builds, which it used to slow down. 20 s at most for both together: until the
  // identity is known, a cold paper open can neither read nor fill the disk cache.
  setTimeout(() => {
    const othersDone = Promise.resolve(rendererBuildIdStart).catch(() => {}).then(() => backgroundTurns.idle({ maxWaitMs: 20_000 }))
    const waitedEnough = new Promise(resolve => { setTimeout(resolve, 20_000).unref() })
    void Promise.race([othersDone, waitedEnough]).then(() => prewarmCanonicalValidatorIdentity()).catch(() => {})
  }, 20_000).unref()
  const validatedCachePass = startValidatedCacheSchedule({
    rootDir,
    onMismatch(audit) {
      logError('canonical-validated-cache-mismatch', Object.assign(new Error('cached canonical consumption differs from a full validation'),
        { code: 'CANONICAL_VALIDATED_CACHE_MISMATCH' }), { mismatched: audit.mismatched, entries: audit.mismatchedEntries })
      const targets = alertTargetsFromEnv()
      if (targets?.ntfyTopic) {
        void createAlertDelivery(targets).notify({ title: 'EQB 开卷校验缓存抽检不符',
          text: `${audit.mismatched} 条缓存和完整校验结果不一致，已删除；开卷会重新完整校验。请查服务日志 canonical-validated-cache-mismatch。` })
      }
    },
  })
  // BUB-577: the papers readers open most lately are validated ahead of them, one low-priority child process at a time.
  const backgroundBusy = (self = null) => (draining && 'stopping') || (backgroundTurns.active() !== self && backgroundTurns.active())
    || (singlePaperPromotionService.busy() && 'publication') || heavyWorkHolder() || (heavyWorkWaiting() && 'heavy-waiting')
    || (deployYield.current() && 'deploying')
    || (serverContext.otterIndex?.writerState?.()?.reconciling && 'dictionary') || null
  const validatedCacheWarm = startValidatedCacheWarm({ rootDir, log: logEvent, busy: backgroundBusy })
  startPdfFollow({ importOpsPath: importReviewDbPath, openDatabase })
  publishQueue = createServerPublishQueue({
    importOpsPath: importReviewDbPath, paperAssetsDir, filesRoot: importReviewFilesRoot, getBlobStore: configuredBlobStore, getStore: getImportReviewStore, openDatabase, service: singlePaperPromotionService,
    busy: () => (draining && 'stopping') || heavyWorkHolder() || (heavyWorkWaiting() && 'heavy-waiting')
      || (singlePaperPromotionService.busy() && 'publication') || null,
    indexing: () => Boolean(serverContext.otterIndex?.writerState?.()?.reconciling),
  })
  // 测试设 off：机器再忙也马上算。
  listeningEdgesBlockedBy = process.env.QUESTION_BANK_LISTENING_EDGES_WAIT === 'off' ? () => null : () => warmBlockedBy({ busy: () => backgroundBusy('listening-edges'), limits: LISTENING_EDGES_LIMITS })
  server.once('close', () => { validatedCacheWarm.stop(); publishQueue?.stop(); stopPdfFollow(); singlePaperPromotionService.stop(); void compatibilityWorker.stop(); importOpsPrune.stop(); validatedCachePass.stop() })
  // BUB-323 B4: on SIGTERM (every deploy's `systemctl restart`), stop
  // accepting, let in-flight requests (renders included) finish within
  // SHUTDOWN_DRAIN_MS, then close Chromium ourselves and exit. Must stay below
  // systemd's TimeoutStopSec (default 90 s), after which it sends SIGKILL.
  const SHUTDOWN_DRAIN_MS = 60_000
  const shutdown = async (signal) => {
    lifecycle.noteSignal(signal)
    // SIGINT after SIGTERM (or the reverse) does not start a second drain. The
    // handlers are registered with once, so a repeat of the same signal falls
    // back to Node's default and exits at once (a forced stop, e.g. Ctrl-C twice).
    if (draining) return
    draining = true
    const closed = new Promise(resolve => server.close(resolve))
    server.closeIdleConnections()
    const deadline = Date.now() + SHUTDOWN_DRAIN_MS
    while (inflightCount() > 0 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    server.closeAllConnections()
    // A failed cleanup step is logged, not left as an unhandled rejection that
    // would read as a crash; the exit stays a clean signal exit.
    const steps = await Promise.allSettled([closed, compatibilityWorker.stop(), closeChromiumPool(), otterIndexService.stop(), passageLocateService.stop()])
    for (const step of steps) if (step.status === 'rejected') logError('shutdown-step-failed', step.reason, { signal })
    securityEvents.stop()
    process.exit(0)
  }
  process.once('SIGTERM', () => { void shutdown('SIGTERM') })
  process.once('SIGINT', () => { void shutdown('SIGINT') })
  enableServerEventLogs()
  securityEvents.start()
  const lifecycle = installProcessLifecycleLogging()
  applyConfiguredJournalMode()
  // Stalls from 100 ms get a log line naming the requests and background stages (otter reconcile) running then.
  startEventLoopMonitor({ logThresholdMs: 100 })
  // 体检 B2/S7/D7: heartbeat + rule alerts (disabled unless EQB_ALERT_* is set).
  startAlertWatcher({
    dirs: [
      { label: '数据库所在盘', dir: path.dirname(dbPath) },
      { label: '试卷资源所在盘', dir: paperAssetsDir },
      { label: '导题文件所在盘', dir: importReviewFilesRoot },
      { label: '用户文件所在盘', dir: userSpaceFilesDir },
    ],
  })
  if (mainMemoryAccounting) logEvent('main-memory-accounting', mainMemoryAccounting)
  // BUB-384: daily vector health (counts in the log; ntfy note only when the filler is overdue).
  {
    const targets = alertTargetsFromEnv()
    const firstDelayMs = Number(process.env.QUESTION_BANK_VECTOR_HEALTH_FIRST_DELAY_MS)
    startVectorHealthMonitor({
      stateFile: vectorHealthStateFile,
      ...(Number.isFinite(firstDelayMs) && firstDelayMs >= 0 && process.env.QUESTION_BANK_VECTOR_HEALTH_FIRST_DELAY_MS !== '' ? { firstDelayMs } : {}),
      // Notes go to ntfy only; with no topic the check just logs (state still advances).
      delivery: targets?.ntfyTopic ? createAlertDelivery(targets) : null,
      // Same snapshot the similar-passages API uses, built through the store's own publication reader.
      collect: async () => {
        const snapshot = await similarVectorStore.buildInBackground()
        if (!snapshot) throw new Error('similar vector snapshot unavailable (no publication reader)')
        // 搜法（BUB-382）走自己的只读发布读者建快照，和请求无关；它出错不拖累向量的计数。
        let phrases = null
        try {
          phrases = await searchPhraseStore.readSnapshot().then(value => runNamed('vector-health:phrases', () => searchPhraseHealthCounts(value)))
        } catch (error) {
          console.warn(`[vector-health] 搜法计数失败：${error?.message || error}`)
        }
        // 听力话题向量（BUB-475）同样在自己的只读读者里建；出错也不拖累别的计数。
        let listening = null
        try {
          const listeningSnapshot = await listeningRecLabelStore.buildInBackground()
          if (listeningSnapshot) listening = runNamed('vector-health:listening', () => listeningVectorHealthCounts(listeningSnapshot))
        } catch (error) {
          console.warn(`[vector-health] 听力向量计数失败：${error?.message || error}`)
        }
        return {
          passage: runNamed('vector-health:passage', () => vectorHealthCounts(snapshot)),
          ...(phrases ? { 'search-phrases': phrases } : {}),
          ...(listening ? { listening } : {}),
        }
      },
    })
  }

  assertRouteCapabilitiesKnown(serverRoutes)
  {
    const db = openUserDatabase({ readOnly: true })
    try {
      if (countUsers(db) === 0) {
        console.warn(AUTH_OPEN_MODE_ALLOWED
          ? '[auth] users 表为空，登录未启用 — 运行 node scripts/create-user.mjs 创建账号（上线部署前必须先建号，见 ADR-0012 决策 1）'
          : '[auth] users 表为空：生产环境除健康检查外一律 503 auth_not_ready，先运行 node scripts/create-user.mjs 建号')
      }
    } finally {
      db.close()
    }
  }

  // 社区「N 人用过」（ADR-0029）：把上线前的草稿卷和听力题本补进 community_usage，补过就跳过。
  // 失败只记警告：人数晚补不影响任何主功能。
  try {
    const userDb = openUserDatabase()
    try {
      const bankDb = existsSync(dbPath) ? openDatabase() : null
      try {
        const result = backfillCommunityUsage(userDb, bankDb)
        if (!result.skipped) console.log(`[community] usage backfill inserted ${result.inserted} rows`)
        if (result.deferred) console.warn('[community] usage backfill deferred: group ownership index not ready, will retry on next start')
      } finally {
        bankDb?.close()
      }
    } finally {
      userDb.close()
    }
  } catch (error) {
    console.warn(`[community] usage backfill failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  // 找题「不看用过的」（BUB-807）：补上线前导出过的草稿卷。失败只记警告，下次启动再补。
  try {
    const userDb = openUserDatabase()
    try {
      const inserted = backfillExportedGroups(userDb)
      if (inserted) console.log(`[used-groups] backfill inserted ${inserted} rows`)
    } finally {
      userDb.close()
    }
  } catch (error) {
    console.warn(`[used-groups] backfill failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  server.listen(port, '127.0.0.1', () => {
    console.log(`Question bank API listening on http://127.0.0.1:${port}`)
    console.log(`SQLite database: ${dbPath}`)
    console.log(`User-data database: ${userDataDbPath}`)
    // Similar passages: build the vector snapshot now, not on the first request.
    if (similarPassagesEngine !== 'rules') similarVectorStore.warm({ delayMs: 2000 })
    // 找题检索的词面索引，排在向量之后（BUB-502）。
    groupSearchIndexStore.warm({ delayMs: 4000 })
    // BUB-559: normally started by the first green /api/health/ready; this covers a server nobody probes.
    setTimeout(warmLibraryIndexes, 60_000).unref()
    // BUB-506: build the listening-rec label snapshot in the background (sliced) so the first
    // my-space/overview after a restart does not build it on the main thread (3.6 s stall).
    setTimeout(() => {
      void listeningRecLabelStore.warm().then(snapshot => {
        if (snapshot) logEvent('listening-rec-labels-prewarm', { ...listeningRecLabelStore.lastBuild(), papers: snapshot.stats.indexed })
      })
    }, 8000).unref()
    // BUB-563: word difficulty of every passage in the dictionary insights worker, once the index is ready,
    // instead of when the first reader opens a page (they got "still computing" for over a minute). Tests set 0.
    const insightsWarmMs = Number(process.env.QUESTION_BANK_OTTER_INSIGHTS_WARM_MS ?? 20_000)
    if (insightsWarmMs > 0) scheduleInsightsWarm(serverContext, { delayMs: insightsWarmMs })
    // BUB-669：每句的起止，后台一份一份补算（首次约三百份），之后只算新发布的。测试设 0。
    const edgesDelayMs = Number(process.env.QUESTION_BANK_LISTENING_EDGES_DELAY_MS ?? 90_000)
    if (edgesDelayMs > 0) listeningEdges.start(edgesDelayMs)
    // BUB-477: the full question-group list too, after the vector warm-up. Tests set 0.
    const prewarmMs = process.env.QUESTION_BANK_QUESTION_GROUPS_PREWARM_MS
    scheduleQuestionGroupListPrewarm(prewarmMs === undefined ? 10_000 : Number(prewarmMs))
  })
}
