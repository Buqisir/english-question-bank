// First on purpose: it runs before every other module here (BUB-553).
import { mainMemoryAccounting } from './startMemoryAccounting.mjs'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { buildPrintHtml } from './print-renderer.mjs'
import { createDraftPaperRoutes } from './draft-paper/draftPaperRoutes.mjs'
import { createDraftPaperStore, ensureDraftPaperBlocksShape } from './draft-paper/draftPaperStore.mjs'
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
  enableServerEventLogs, inflightCount, installProcessLifecycleLogging, logError, logEvent, mainThreadUsage, observeRequest,
  routeTemplate, mainThreadReadBytes, runNamed, setHealthCondition, setRequestRoute, startEventLoopMonitor,
} from './observability.mjs'
import { boundPublicationPaths, createPublicationReader, requestPublicationActor, publishedAssetPaths, withPublicationReader, requestPublicationReader, paperHidden, groupHidden, publicationNotFound, publicationSourceRef, withBankPublicationSnapshot, requestBankPublicationSnapshot, hasPublicationRequest, runSynchronousBankRead, requireReadablePublication, requestPublicationActorIsStaff, requestStaffReadMarked, markRequestStaffRead, withBankPublicationSnapshotAsync } from './paper-canonical/visibility.mjs'
import { ensureCanonicalPublicationDatabaseShape } from './paper-canonical/publication.mjs'
import { prepareRouteCanonicalTargets } from './paper-canonical/routeCanonicalTargets.mjs'
import { completeCanonicalPrepare, configureCanonicalValidatedCache, createCanonicalConsumerRuntime, prewarmCanonicalValidatorIdentity } from './paper-canonical/consumerRuntime.mjs'
import { validatedCacheDirFromEnv } from './paper-canonical/validatedConsumptionCache.mjs'
import { startValidatedCacheSchedule } from './paper-canonical/validatedCacheSchedule.mjs'
import { startValidatedCacheWarm, warmBlockedBy } from './paper-canonical/validatedCacheWarm.mjs'
import { readPublishedAnswerCorrections } from './paper-import/sourceReferencePublication.mjs'
import { answerCorrectionsByQuestion, effectiveAnswer } from './paper-import/answerCorrections.mjs'
import { canonicalConsumptionPrintPayload } from '../scripts/import-pipeline/canonical-consumption-print-payload.mjs'
import { immutablePublicationSourceForConsumption } from './paper-canonical/publication.mjs'
import { createGroupWorkingSet } from './paper-canonical/groupWorkingSet.mjs'
import { canonicalOwnershipBinding } from './paper-canonical/groupOwnership.mjs'
import { placeholders, sqliteBatches } from './paper-canonical/sqliteBatches.mjs'
import { loadPublicationBoundSourceAssetRepresentation } from './paper-canonical/sourceAssetRepresentation.mjs'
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
import { createWordReviewRoutes } from './word-review/routes.mjs'
import { createWordReviewRuntime } from './word-review/runtime.mjs'
import { createSourceNames } from './paper-title/sourceNames.mjs'
import { ensureWorkshopDocumentsShape } from './user-data/workshopDocuments.mjs'
import { createWorkshopRoutes } from './workshop/workshopRoutes.mjs'
import { bankQuestionId, ensurePaperImportDatabaseShape } from './paper-import/publisher.mjs'
import { resolveStaticPublicationPath, sendPaperAssetStatic, sendListeningAudio } from './paper-import/paperAssetStatic.mjs'
import { configuredBlobStore, storedPlaybackSource } from './paper-import/blobStore.mjs'
import { startImportOpsPruneSchedule } from './import-review/importOpsPruneSchedule.mjs'
import { createQuestionGroupRoutes } from './question-bank/questionGroupRoutes.mjs'
import { createPaperSetRoutes } from './paper-sets/routes.mjs'
import { defineRoute, readJsonRouteBody, runRoutes } from './router/index.mjs'
import { ensureMySpaceDatabaseShape, ensureMySpaceFilesRoot } from './my-space/mySpace.mjs'
import { createMySpaceRoutes } from './my-space/mySpaceRoutes.mjs'
import { createListeningNotebookRoutes } from './listening-notebook/routes.mjs'
import { createCommunityRoutes } from './community/communityRoutes.mjs'
import { createCommunityRatingRoutes } from './community/ratingRoutes.mjs'
import { ensureCommunityRatingsShape } from './community/ratings.mjs'
import { ensureCreateRequestsShape } from './user-data/createRequests.mjs'
import { backfillCommunityUsage, ensureCommunityUsageShape } from './community/usageStore.mjs'
import { publicListeningNotebookRoutes } from './listening-notebook/sharing.mjs'
import { ensureListeningNotebookDatabaseShape } from './listening-notebook/store.mjs'
import { createListeningDictationRoutes, listeningDictationEnabled, publicListeningDictationRoutes } from './listening-dictation/routes.mjs'
import { ensureListeningDictationShape } from './user-data/listeningDictationStore.mjs'
import { ensureListeningAttemptsShape } from './listening-rec/attempts.mjs'
import { ensureMemberReportsShape } from './community/reports.mjs'
import { ensureKeepsakesShape } from './my-space/keepsakes.mjs'
import { createMemberReportRoutes } from './community/reportRoutes.mjs'
import { createListeningRecLabelStore } from './listening-rec/labelStore.mjs'
import { listeningVectorHealthCounts } from './listening-rec/listeningVectors.mjs'
import { createListeningRecRoutes, listeningTopicEngine as listeningTopicEngineSetting } from './listening-rec/routes.mjs'
import { ensureLearnerResumeShape } from './user-data/learnerResume.mjs'
import { createLearnerResumeRoutes } from './user-data/learnerResumeRoutes.mjs'
import { createListeningTodayRoutes } from './listening-today/routes.mjs'
import { createConnectedSpeechStore } from './listening-connected-speech/store.mjs'
import { createConnectedSpeechRoutes } from './listening-connected-speech/routes.mjs'
import { createReadingCardsStore } from './reading-cards/store.mjs'
import { createReadingCardsRoutes } from './reading-cards/routes.mjs'
import { createUnitPackStore } from './unit-pack/store.mjs'
import { createUnitPackRoutes, readVisibleUnitPack } from './unit-pack/routes.mjs'
import { createListeningEdgeStore, listeningEdgesDir } from './listening-edges/store.mjs'
import { createListeningRenditionStore, renditionForAssetPath } from './listening-renditions/store.mjs'
import { createListeningRenditionRoutes, isAgentRenditionUpload } from './listening-renditions/routes.mjs'
import { createGrammarSingleBlankStore } from './grammar-single-blank/store.mjs'
import { createGrammarSingleBlankRoutes, resolveGrammarItemsForRequest, grammarSingleBlankEnabled, ownerOrImportAgent as canReadGrammarQcQueue, PRINTS_DRAFT_BLOCKS, waitForGrammarRefresh } from './grammar-single-blank/routes.mjs'
import { createDraftBlockKinds } from './draft-paper/draftPaperBlocks.mjs'
import { isCapabilityKey } from '../shared/capabilities/capabilities.mjs'
import { countUsers, ensureAuthDatabaseShape, readSession, readSessionTokenFromRequest, renewSession, resolveDataUserId, sessionNeedsRenewal } from './auth/auth.mjs'
import { createAuthRoutes } from './auth/authRoutes.mjs'
import { createAgentRoutes } from './agent-api/agentRoutes.mjs'
import { createCapabilityTableRoutes } from './capabilities/capabilityTableRoutes.mjs'
import { readEffectivePacks } from './capabilities/packAdjustmentStore.mjs'
import { previewAccessFor } from './capabilities/preview.mjs'
import { createAgentAuthGate, ensureAgentTokenShape } from './agent-api/agentTokens.mjs'
import { ensureAgentSubmissionShape } from './agent-api/agentSubmissions.mjs'
import { createPaperSurfaceAnalysisAvailability } from './search/paperSurfaceAvailability.mjs'
import { canonicalPaperCatalogSteps } from './search/canonicalPaperCatalog.mjs'
import { questionGroupOrderSql } from './question-bank/questionGroupOrder.mjs'
import { createSearchSidecarStore, ensureSearchSidecarDatabaseShape } from './search/searchSidecars.mjs'
import { backgroundTurns } from './search/backgroundTurns.mjs'
import { createPaperFacetIndexes, visibleFacetIndex } from './search/paperFacetIndexes.mjs'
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
import { ensureSharedVocabularyShape, ensureUserVocabularyShape } from './vocabulary/vocabularyStore.mjs'
import { safeTruncate } from './ai-providers/jsonExtraction.mjs'
import { createCompletionRunner } from './ai-providers/completionRunner.mjs'
import { createDailyLimitCounter, resolveDailyLimit } from './ai-providers/dailyLimitCounter.mjs'
import { createReadingDifficultyNormalizer, isEntityPurposeMentionStem } from './reading-analysis/readingDifficultyNormalizer.mjs'
import { createSynonymDifficultyImplementation, loadSynonymDifficultyKnowledge, normalizeSynonymCardId, normalizeSynonymConfidence, normalizeSynonymBoolean, uniqueSynonymFlags, formatSynonymDifficultyKnowledgeForReadingPrompt } from './ai-parse/synonymDifficultyService.mjs'
import { createQuestionGroupParseImplementation } from './ai-parse/questionGroupParseService.mjs'
import { createImportReviewStore } from './import-review/importReviewStore.mjs'
import { rendererBuildId } from './import-review/promotionBootstrap.mjs'
import { rendererBuildIdWaitRoute } from './import-review/rendererBuildIdProvider.mjs'
import { createReviewCompatibilityStore } from './import-review/reviewCompatibilityStore.mjs'
import { startReviewCompatibilityWorker } from './import-review/runReviewCompatibilityWorker.mjs'
import { createAutomaticReviewSubjectBackfillStore } from './import-review/automaticReviewSubjectBackfill.mjs'
import { createImportReviewRoutes } from './import-review/importReviewRoutes.mjs'
import { heavyWorkHolder, heavyWorkWaiting } from './import-review/promotionMemoryGate.mjs'
import { createPromotionWorkerService } from './import-review/runPromotionWorker.mjs'
import { inspectPromotionReservation, acquireReviewCompatibilityLeader } from './import-review/reviewCompatibilityScheduling.mjs'
import { createSourceIntakeNotifier } from './source-intake/sourceIntakeNotifier.mjs'
import { createSourceIntakeRoutes } from './source-intake/sourceIntakeRoutes.mjs'
import { createSourceIntakeStore } from './source-intake/sourceIntakeStore.mjs'
import {
  TOPIC_LABEL_TAXONOMY,
  normalizeTopicLabelPayload,
} from '../shared/topics/topicTaxonomy.mjs'

import { displayPaperRegion, isImportNote, paperSourceLabel } from '../shared/paperRegion.mjs'
import { displayGroupSummary } from '../shared/groupSummaryPlaceholder.mjs'
import { recordServerPhase, timeServerPhase } from './serverTiming.mjs'
import { createSearchQueryLog, createSearchQueryLogRoutes } from './search/searchQueryLog.mjs'
import { createImprovementLog } from './improvement-log/improvementLog.mjs'
import { createClientLogRoutes } from './improvement-log/clientLog.mjs'
import { createQuestionGroupListCache, personalizeQuestionGroupCards } from './question-bank/questionGroupListCache.mjs'

export { normalizeTopicLabelPayload } from '../shared/topics/topicTaxonomy.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const DEPLOYED_RELEASE = /\/releases\/([0-9a-f]{40})(?:\/|$)/u.exec(rootDir)?.[1] || null
const dbPath = process.env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite')
const userDataDbPath = process.env.USER_DATA_DB || path.join(rootDir, 'data/user-data.sqlite')
const exportDir = path.join(rootDir, 'exports')
const paperAssetsDir = process.env.QUESTION_BANK_PAPER_ASSET_ROOT || path.join(rootDir, 'app/public/paper-assets')
const userSpaceFilesDir = process.env.QUESTION_BANK_USER_SPACE_ROOT || path.join(rootDir, 'data/user-space/files')
const importReviewDbPath = process.env.QUESTION_BANK_IMPORT_OPS_DB || path.join(rootDir, 'data/import-ops.sqlite')
const importReviewFilesRoot = process.env.QUESTION_BANK_IMPORT_OPS_ROOT || path.join(rootDir, 'data/import-ops/files')
const promptsDir = path.join(__dirname, 'prompts')
// Similar passages v3: uploaded vectors and the feedback log live under data/,
// which every release links to the host's shared data (deploy controller
// sealRelease: release/data → /opt/eqb/shared/data). Not derived from the
// import-ops root: on the host that root is configured elsewhere and its
// grandparent is not writable (2026-12-07: EACCES mkdir /srv/similar-vectors).
const similarVectorsDir = process.env.QUESTION_BANK_SIMILAR_VECTORS_ROOT
  || path.join(rootDir, 'data/similar-vectors')
// 导题时写的「可能的搜法」（BUB-382）：默认放在相似向量目录的子目录里，
// scripts/backup-to-r2.sh 已整目录备份 similar-vectors（D5），不用另改备份脚本。
// QUESTION_BANK_SEARCH_PHRASES_ROOT 可改位置；改到相似向量目录之外时，备份脚本不会带上它。
const searchPhrasesDir = process.env.QUESTION_BANK_SEARCH_PHRASES_ROOT
  || path.join(similarVectorsDir, 'search-phrases')
const similarFeedbackLogDir = process.env.QUESTION_BANK_SIMILAR_FEEDBACK_ROOT
  || path.join(rootDir, 'data/logs/similar-feedback')
// 找题页每次搜索的记录（BUB-631）。含老师输入的原文，只留 180 天：不进 scripts/backup-to-r2.sh，免得备份里留得更久。
const searchQueryLogDir = process.env.QUESTION_BANK_SEARCH_QUERY_LOG_ROOT
  || path.join(rootDir, 'data/logs/search-queries')
// 改进日志（BUB-639）：查词结果、草稿卷删篇、页面报错和卡顿。同样只留 180 天、不进备份。
const improvementLogDir = process.env.QUESTION_BANK_IMPROVEMENT_LOG_ROOT
  || path.join(rootDir, 'data/logs/improvement')
// BUB-384 daily vector health state (last check time, how long groups have been pending).
const vectorHealthStateFile = process.env.QUESTION_BANK_VECTOR_HEALTH_STATE
  || path.join(rootDir, 'data/logs/vector-health-state.json')
// 听力「再练同类」的离线标签（按卷上传），放 release/data（线上链到 /opt/eqb/shared/data）。
const listeningRecLabelsDir = process.env.QUESTION_BANK_LISTENING_REC_ROOT || path.join(rootDir, 'data/listening-rec')
// 听力连读标注（导题时离线算，送审后按卷上传）放在推荐标签目录的子目录里：
// scripts/backup-to-r2.sh 已整目录备份 listening-rec（D5），不用另改备份脚本。
const connectedSpeechDir = path.join(listeningRecLabelsDir, 'connected-speech')
// 阅读小卡（BUB-647）：离线写好按卷上传，含考题词句，不进 git。同在 listening-rec 下，随整目录备份。
const readingCardsDir = process.env.QUESTION_BANK_READING_CARDS_ROOT || path.join(listeningRecLabelsDir, 'reading-cards')
// 教材单元包（BUB-385）：预制好的只读文件，导题账号按单元上传；含真题原句和译文，不进 git（仓库公开）。
// 默认放在听力推荐标签目录的子目录里，scripts/backup-to-r2.sh 整目录 rclone copy listening-rec，已覆盖。
const unitPackDir = process.env.QUESTION_BANK_UNIT_PACK_ROOT || path.join(listeningRecLabelsDir, 'unit-pack')
// 听力省流量 Opus 音轨（F2）：同在 listening-rec 下，随整目录备份。开关默认关，打开要 Owner 点头。
const listeningRenditionsDir = path.join(listeningRecLabelsDir, 'renditions')
const listeningOpusEnabled = process.env.QUESTION_BANK_LISTENING_OPUS === 'on'
// 听句填词听写单（BUB-483）：开关默认关；剪好的紧凑音频落盘缓存，可删可重建，不在 R2 备份范围里。
const listeningDictationCacheDir = process.env.QUESTION_BANK_LISTENING_DICTATION_CACHE
  || path.join(rootDir, 'data/cache/listening-dictation')
// 语法单空题库：题目从发布文件切进内存索引，这里只放预制质检结果 qc-v1.json（原子写入）。放在听力推荐标签目录的子目录里，
// scripts/backup-to-r2.sh 已整目录备份 listening-rec（D5），和连读标注同一种放法，不用另改备份脚本。
const grammarSingleBlankDir = process.env.QUESTION_BANK_GRAMMAR_SINGLE_BLANK_ROOT || path.join(listeningRecLabelsDir, 'grammar-single-blank')
const similarPassagesEngine = process.env.QUESTION_BANK_SIMILAR_PASSAGES_ENGINE || 'shadow'
// BUB-475: listening 「再练同类」 topic term — rules | shadow (default) | vector.
const listeningTopicEngine = listeningTopicEngineSetting(process.env.QUESTION_BANK_LISTENING_TOPIC_ENGINE)
const port = Number(process.env.QUESTION_BANK_API_PORT || 8787)
const vocabularyAppOrigin = process.env.QUESTION_BANK_PUBLIC_ORIGIN || 'https://eqbank.cc'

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
const paperSurfaceAnalysisAvailability = createPaperSurfaceAnalysisAvailability({ paperAssetsDir })
// Same staff actor the dictionary index uses for its background reads (otterService.mjs).
const SIMILAR_VECTOR_BUILD_ACTOR = Object.freeze({ session: Object.freeze({ role: 'owner', accountKind: 'human' }) })
// Reads outside a request (background builds, health check, find-questions index) open their own
// staff reader on a read-only DB: production paper dirs hold only versions/<v>/.
const runWithStaffReader = action => withPublicationReader(SIMILAR_VECTOR_BUILD_ACTOR, () => openDatabase({ readOnly: true }), { setHeader() {} }, action)
// Teaching facets and the raw index of similar search, one read per paper, built in the background (BUB-559).
const teachingFacetIndex = createPaperFacetIndexes({ paperAssetsDir, runWithReader: runWithStaffReader })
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
const unitPackStore = createUnitPackStore({ rootDir: unitPackDir })
const listeningRenditionStore = createListeningRenditionStore({ dir: listeningRenditionsDir, enabled: listeningOpusEnabled })
// 听力每句从哪放到哪（BUB-669）：按录音里的停顿算好落盘，可删可重建，不在备份范围里。
const listeningEdges = createListeningEdgeStore({ paperAssetsDir, cacheDir: listeningEdgesDir(rootDir), blockedBy: () => listeningEdgesBlockedBy() })
// 一份约占 80 MB、大半个核；自己这一份的负载也算在里面，所以比校验缓存放宽。
const LISTENING_EDGES_LIMITS = { maxLoadPerCore: 0.75, memory: { reserveMb: 150, cacheFloorMb: 350 } }
let listeningEdgesBlockedBy = () => 'starting'
const grammarSingleBlankStore = createGrammarSingleBlankStore({ paperAssetsDir, rootDir: grammarSingleBlankDir, runWithReader: runWithStaffReader })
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
const groupTypeLabels = {
  reading: '阅读理解',
  cloze: '完形填空',
  seven_choices: '七选五',
  grammar_cloze: '语法填空',
  writing: '写作',
  continuation: '读后续写',
  listening: '听力',
  other: '其他',
}

function readJsonFile(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function getPaperSurfaceAnalysisAvailabilityByGroupId() {
  return paperSurfaceAnalysisAvailability.getByGroupId()
}

function invalidatePaperSurfaceAnalysisAvailability() {
  paperSurfaceAnalysisAvailability.invalidate()
}

function getTeachingFacetIndex() {
  const index = teachingFacetIndex.getIndex()
  return visibleFacetIndex(index, (id, facets) => !groupHidden(id) && !paperHidden(facets.paperId))
}

let libraryIndexesWarmed = false
function warmLibraryIndexes() {
  if (libraryIndexesWarmed) return
  libraryIndexesWarmed = true
  teachingFacetIndex.warm()
  if (grammarSingleBlankEnabled()) setTimeout(() => void grammarSingleBlankStore.warm(), 2_000).unref()
}

function invalidateTeachingFacetIndex() {
  teachingFacetIndex.invalidate()
}

const PRINT_READY_GROUP_TYPES = new Set([
  'listening',
  'reading',
  'cloze',
  'seven_choices',
  'grammar_cloze',
  'writing',
  'continuation',
])

const OBJECTIVE_PRINT_GROUP_TYPES = new Set([
  'listening',
  'reading',
  'cloze',
  'seven_choices',
  'grammar_cloze',
])

const BLANK_IDENTIFIED_PRINT_GROUP_TYPES = new Set([
  'cloze',
  'seven_choices',
  'grammar_cloze',
])

function normalizePaperAssetGroupType(groupType) {
  const value = String(groupType || '')
  if (value === 'sevenChoices') return 'seven_choices'
  if (value === 'grammarFill') return 'grammar_cloze'
  return value
}

function paperAssetParagraphText(group) {
  const paragraphs = Array.isArray(group?.passage?.paragraphs) ? group.passage.paragraphs : []
  return paragraphs
    .map((paragraph) => String(paragraph?.text || '').trim())
    .filter(Boolean)
    .join('\n\n')
}

// A blank question is identified by its blank, falling back to its number and
// stem. When the group lists its blanks, the question's blank must be one of them.
function paperAssetBlankIdentity(group, question) {
  const blankIds = Array.isArray(group?.blankIds) ? group.blankIds.map(String) : []
  if (blankIds.length > 0) {
    const blankId = String(question.blankId ?? '').trim()
    return blankIds.includes(blankId) ? blankId : ''
  }
  return [question.blankId, question.questionNo, question.stem]
    .map((value) => String(value ?? '').trim()).find(Boolean) || ''
}

function getPaperAssetPrintReady(asset, group) {
  const groupType = normalizePaperAssetGroupType(group?.groupType)
  const questionIds = Array.isArray(group?.questionIds) ? group.questionIds.map(String) : []
  const questions = asset?.content?.questions && typeof asset.content.questions === 'object'
    ? asset.content.questions
    : {}
  // A canonical Writing Task deliberately owns its response region rather than
  // Questions. Check its source-owned material before the objective-question
  // gate so a complete same-paper draft can reach the whole-paper validator.
  if (groupType === 'writing' || groupType === 'continuation') {
    if (!paperAssetParagraphText(group)) {
      return { ok: false, reason: '题组缺少材料或提示' }
    }
    return { ok: true, reason: null }
  }
  if (questionIds.length === 0) return { ok: false, reason: '题组没有小题' }

  for (const questionId of questionIds) {
    const question = questions[questionId]
    if (!question) return { ok: false, reason: `paper-asset 引用了不存在的小题 ${questionId}` }
    // A blank in Cloze, Grammar Fill or Seven Choices is identified by its blank:
    // its number sits in the passage and Canonical materialization leaves the
    // stem empty. Other families keep the stem-first identity.
    const identity = BLANK_IDENTIFIED_PRINT_GROUP_TYPES.has(groupType)
      ? paperAssetBlankIdentity(group, question)
      : String(question.stem ?? question.blankId ?? question.questionNo ?? '').trim()
    if (!identity) return { ok: false, reason: '存在空题干' }
    if (['listening', 'reading', 'cloze'].includes(groupType)) {
      const options = Array.isArray(question.options) ? question.options : []
      if (options.length === 0 || options.some((option) => !String(option?.label || '').trim() || !String(option?.text || '').trim())) {
        return { ok: false, reason: '存在空选项' }
      }
    }
  }

  if (groupType === 'seven_choices') {
    const optionBank = Array.isArray(group?.optionBank) ? group.optionBank : []
    if (optionBank.length === 0 || optionBank.some((option) => !String(option?.label || '').trim() || !String(option?.text || '').trim())) {
      return { ok: false, reason: '存在空选项' }
    }
  }

  if (groupType === 'reading' || groupType === 'seven_choices' || groupType === 'cloze') {
    if (!paperAssetParagraphText(group)) return { ok: false, reason: '题组缺少材料或提示' }
  }
  // Grammar Fill blanks live in its passage; older assets carry it as grammarText.
  if (groupType === 'grammar_cloze') {
    if (!paperAssetParagraphText(group) && !String(group?.grammarText || '').trim()) {
      return { ok: false, reason: '题组缺少材料或提示' }
    }
  }

  return { ok: true, reason: null }
}

function computePrintReadyJudgment(group, paperAssetMatch) {
  if (!group) return { ok: false, reason: '题组不存在' }
  if (paperAssetMatch?.identityConflict) {
    return { ok: false, reason: '试卷资产身份不一致' }
  }
  if (!PRINT_READY_GROUP_TYPES.has(group.group_type)) {
    return { ok: false, reason: '题型暂不支持打印' }
  }
  if (group.group_type === 'listening' && !paperAssetMatch) {
    return { ok: false, reason: '听力题组缺少规范试卷资产' }
  }
  if (paperAssetMatch) return getPaperAssetPrintReady(paperAssetMatch.asset, paperAssetMatch.group)

  if (Number(group.question_count || 0) <= 0) return { ok: false, reason: '题组没有小题' }
  if (Number(group.missing_stem_count || 0) > 0) return { ok: false, reason: '存在空题干' }
  if (OBJECTIVE_PRINT_GROUP_TYPES.has(group.group_type) && Number(group.missing_option_count || 0) > 0) {
    return { ok: false, reason: '存在空选项' }
  }
  if ((group.group_type === 'writing' || group.group_type === 'continuation')) {
    const material = String(group.material_text || group.summary || group.instruction || '').trim()
    if (!material) return { ok: false, reason: '写作题组缺少材料或提示' }
  }

  return { ok: true, reason: null }
}

function makeGroupWorkset(db, reader) {
  return createGroupWorkingSet({
    db, reader, root: paperAssetsDir,
    useDbOnly: row => PRINT_READY_GROUP_TYPES.has(row.group_type) && row.group_type !== 'listening',
  })
}

// A caller with a bank connection borrows it. The HTTP reader is created inside
// the snapshot, even when authorization consulted an earlier request reader.
export function withQuestionGroupWorkset(db, action) {
  const current = requestBankPublicationSnapshot()
  if (current && (!db || db === current.db)) {
    current.workset ??= makeGroupWorkset(current.db, current.reader)
    return runSynchronousBankRead(action, current.workset, current.db)
  }
  const owns = !db
  db ??= openDatabase()
  try {
    return withBankPublicationSnapshot(db, snapshot => {
      const workset = makeGroupWorkset(db, snapshot?.reader)
      if (snapshot) snapshot.workset = workset
      return runSynchronousBankRead(action, workset, db)
    })
  } finally {
    if (owns) db.close()
  }
}

export function isGroupPrintReady(db, groupId) {
  return getPrintReadyByGroupId(db, [groupId]).get(groupId)
}

function getWorksetPrintReady(workset, groupIds) {
  const matches = workset.resolve(groupIds)
  const rows = workset.printRows(groupIds)
  return new Map([...new Set(groupIds)].map(id => [id, computePrintReadyJudgment(rows.get(id), matches.get(id))]))
}

export function getPrintReadyByGroupId(db, groupIds) {
  const ids = [...new Set(groupIds)]
  if (!ids.length) return new Map()
  return withQuestionGroupWorkset(db, workset => getWorksetPrintReady(workset, ids))
}

// 单句语法填空块按本次请求的发布可见性现取题（只出 ready；取不到的显示「这道题已下线」）。
const draftBlockKinds = createDraftBlockKinds({
  resolveGrammarItems: itemIds => resolveGrammarItemsForRequest({ grammarSingleBlankStore }, itemIds),
  // 单元包一键出纸（BUB-386）：按本次请求的读者现取包（staff 包只给 staff，句子按来源卷当前可见性滤过）；不在请求里取不到。
  readUnitPack: (unitKey, edition) => {
    const actor = requestPublicationActor()
    if (!actor) return null
    return readVisibleUnitPack({ unitPackStore, authMode: actor.authMode, session: actor.session }, unitKey, edition)
  },
})
const draftPaperStore = createDraftPaperStore({
  exportDir,
  getPrintReadyByGroupId,
  getQuestionGroupDetail,
  groupTypeLabels,
  isGroupPrintReady,
  openDatabase,
  openUserDatabase,
  paperAssetsDir,
  resolveCanonicalConsumption,
  loadCanonicalConsumption,
  rootDir,
  selectQuestionGroupCards,
  selectBoundedQuestionGroupCards,
  selectStoredSourceFields,
  withQuestionGroupWorkset,
  draftBlockKinds,
})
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
serverContext.wordReview = createWordReviewRuntime({ openUserDatabase, sourceNames: serverContext.sourceNames, glossOf: vocabularyNotebookRuntime.glossFor, glossesReady: vocabularyNotebookRuntime.glossesReady })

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
  ...createListeningRecRoutes(),
  ...createLearnerResumeRoutes(),
  ...createListeningTodayRoutes(),
  ...createConnectedSpeechRoutes(),
  ...createReadingCardsRoutes(),
  ...createUnitPackRoutes(),
  ...createListeningRenditionRoutes(),
  ...createMemberReportRoutes(),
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
    scopedPublicationEnabled: process.env.QUESTION_BANK_SCOPED_PUBLICATION_ENABLED === 'true',
    trustedPublicOrigin: process.env.QUESTION_BANK_IMPORT_REVIEW_OWNER_ORIGIN
      || process.env.QUESTION_BANK_PUBLIC_ORIGIN || '',
  }),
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
  ...createSenseMoveRoutes(),
  ...createPaperSentenceAnalysisRoutes(),
  ...createVocabularyNotebookRoutes(),
  ...createWordReviewRoutes(),
  ...createWorkshopRoutes(),
  // D1 (grammar-facets-v2): I16·C verb-profile sidecar + its backfill route
  // retired — tense/voice/agreementSensitive now live on the grammar-fill-
  // analysis-v2 blank entry itself (server/search/teachingFacets.mjs).
]

const EMPTY_DRAFT_CONTEXT = { currentDraftPaperId: null, groupIds: new Set() }

// Real draftContext requires a userDb connection (draft_papers / draft_paper_items live
// there after the M0-1 user-data split). Only the find-questions card-list entry points
// (listQuestionGroups, semanticSearchQuestionGroups, questionBankStewardSearch) call this;
// every other selectQuestionGroupCards caller uses the EMPTY_DRAFT_CONTEXT default — see
// plan.md "store 连接改造清单" / decision 5.
//
// M0-4 (docs/cuts/m0-4-user-scope/plan.md decision 7 / PA MF-1): required userId — this is
// the button-state seam that leaked across users in the M0-1-era bug this plan cites; the
// inner draft_paper_items query below is intentionally NOT re-scoped by user_id (PA SW-2 —
// getCurrentDraftPaperRow already gated `current` on userId, so current.id is already
// owned by this user; draft_paper_items has no user_id column to add one to).
function getDraftSearchContext(userId) {
  if (typeof userId !== 'string' || !userId) {
    throw new Error('getDraftSearchContext: userId is required')
  }
  const userDb = openUserDatabase({ readOnly: true })
  try {
    const current = draftPaperStore.getCurrentDraftPaperRow(userDb, userId)
    if (!current) return EMPTY_DRAFT_CONTEXT
    const rows = userDb
      .prepare('SELECT group_id FROM draft_paper_items WHERE draft_paper_id = ?')
      .all(current.id)
    return {
      currentDraftPaperId: current.id,
      groupIds: new Set(rows.map((row) => row.group_id)),
    }
  } finally {
    userDb.close()
  }
}

function buildDraftButtonState(printReady, draftContext, groupId) {
  if (draftContext.groupIds.has(groupId)) return 'in_current_draft'
  if (!printReady.ok) return 'disabled'
  return 'add'
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(body))
}

function openDatabase({ readOnly = true } = {}) {
  if (!existsSync(dbPath)) {
    throw new Error(`Database not found at ${dbPath}. Run scripts/init-db.sh first.`)
  }

  const db = new DatabaseSync(dbPath, { readOnly })
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout=0')
  return db
}

function withCanonicalConsumerRuntime(callback) {
  const snapshot = requestBankPublicationSnapshot()
  const db = snapshot?.db ?? openDatabase()
  try {
    return callback(createCanonicalConsumerRuntime({
      rootDir: paperAssetsDir,
      db,
    }))
  } finally {
    if (!snapshot) db.close()
  }
}

function loadCanonicalConsumption(input, onValidatedSource) {
  return withCanonicalConsumerRuntime((runtime) => runtime.load(input, onValidatedSource))
}

// BUB-503: a cold canonical validation (seconds of hashing and base64 checks on
// a large paper) runs in a worker before `action`, whose synchronous load then
// hits the validation cache. Visibility is checked first; any failure leaves the
// synchronous load to validate in full as before. Inside a request, prepare and
// action share one bank connection and read snapshot (one open per request).
async function withPreparedCanonicalConsumption(input, action, { includeScreenSource = false } = {}) {
  const plan = () => {
    try {
      return withCanonicalConsumerRuntime((runtime) => runtime.planPrepare(input, { includeSource: includeScreenSource }))
    } catch {
      return null
    }
  }
  if (!hasPublicationRequest() || requestBankPublicationSnapshot()) {
    await completeCanonicalPrepare(plan())
    return action()
  }
  // The plan reads in one short snapshot that ends before the worker wait, so no
  // read transaction (or SHARED lock in rollback-journal mode) spans the wait.
  const db = openDatabase()
  try {
    await completeCanonicalPrepare(withBankPublicationSnapshot(db, plan))
    return withBankPublicationSnapshot(db, () => action())
  } finally {
    db.close()
  }
}

// BUB-495: opening a draft validates every source paper's publication. Each cold
// one is validated in the worker first (one at a time; failures are ignored).
// All plans read in one connection and one short snapshot; the waits share a budget,
// after which the remaining papers are left to the synchronous open.
async function prepareCanonicalPapers(paperIds, consumerId, { budgetMs = 20_000 } = {}) {
  return prepareCanonicalTargets(paperIds.map(paperId => ({ paperId, consumerId })), { budgetMs })
}

// BUB-554: the same for any list of { paperId, consumerId, version?, includeSource? }
// (a route's canonicalTargets). Duplicates are prepared once.
async function prepareCanonicalTargets(targets, { budgetMs = 20_000 } = {}) {
  const deadline = Date.now() + budgetMs
  const seen = new Set()
  const unique = []
  for (const target of targets) {
    if (!target || typeof target.paperId !== 'string' || typeof target.consumerId !== 'string') continue
    const key = [target.paperId, target.consumerId, target.version || '', target.includeSource ? 'source' : ''].join('\n')
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(target)
  }
  if (!unique.length) return
  const planAll = () => withCanonicalConsumerRuntime((runtime) => unique.map(({ paperId, consumerId, version = null, includeSource = false }) => {
    try {
      return runtime.planPrepare({ paperId, consumerId, version }, { includeSource })
    } catch {
      return null
    }
  }))
  let plans
  if (!hasPublicationRequest() || requestBankPublicationSnapshot()) plans = planAll()
  else {
    const db = openDatabase()
    try {
      plans = withBankPublicationSnapshot(db, planAll)
    } finally {
      db.close()
    }
  }
  for (const plan of plans) {
    if (Date.now() > deadline) break
    if (plan) await completeCanonicalPrepare(plan)
  }
}

// BUB-481: playback bytes need only the digest-bound playback descriptor.
function loadPlaybackBinding(input) {
  return withCanonicalConsumerRuntime((runtime) => runtime.loadPlaybackBinding(input))
}

export function withReadablePaperGroupWorkset(input, action, { includeScreenSource = false } = {}) {
  return withQuestionGroupWorkset(null, (workset, db) => {
    const target = requireReadablePublication(input.paperId, input.version)
    if (target) workset.assertPublicationCoverage(input.paperId, target)
    let screenSource
    const consumption = loadCanonicalConsumption(input, includeScreenSource ? source => { screenSource = source } : undefined)
    return runSynchronousBankRead(action, { db, workset, consumption, publication: target, screenSource })
  })
}

function resolveCanonicalConsumption(input) {
  return withCanonicalConsumerRuntime((runtime) =>
    runtime.resolveForItems(input))
}

// User-data database (draft papers + My Space). Unlike the shared bank database,
// this one is self-healing: deploys never ship this file, so the shape must be
// created on demand rather than requiring scripts/init-db.sh to run first.
// Exported so scripts/create-user.mjs can open the same user database the
// server uses at runtime (plan.md decision 8 — reuse, do not duplicate the
// connection/ensure logic).
// Health check D2 (2026-12-09): the shape check (dozens of CREATE/ALTER/PRAGMA
// statements) used to run on every writable open. It now runs once per database
// file. The file is identified by device, inode and birth time (ext4 reuses an
// inode at once after a delete, birth time tells the new file apart), and any
// open that finds user_version below the shape's version runs it again, so a
// deleted-and-recreated or older file is always repaired. After restoring a backup
// in place over the same file, restart the service (required, not automatic).
// 4 (ADR-0030): users.account_type + account_grants; existing human accounts backfilled to teacher once.
const USER_DATABASE_SHAPE_VERSION = 4
let userDatabaseShapeIdentity = null

// busyTimeoutMs: command-line tools (create-user, grant-account) wait for the
// running service's lock, including during the shape migration below. The service
// itself keeps the default (fail fast, answered as a retryable 409).
export function openUserDatabase({ readOnly = false, busyTimeoutMs = 0 } = {}) {
  mkdirSync(path.dirname(userDataDbPath), { recursive: true })
  const db = new DatabaseSync(userDataDbPath, { readOnly })
  db.exec('PRAGMA foreign_keys = ON')
  if (busyTimeoutMs > 0) db.exec(`PRAGMA busy_timeout = ${Math.floor(busyTimeoutMs)}`)
  if (!readOnly) {
    try {
      const stat = statSync(userDataDbPath)
      const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
      const version = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0)
      if (userDatabaseShapeIdentity !== identity || version < USER_DATABASE_SHAPE_VERSION) {
        ensureUserDatabaseShape(db)
        userDatabaseShapeIdentity = identity
      }
    } catch (error) {
      db.close()
      throw error
    }
  }
  return db
}

// Exported so scripts/migrate-user-data-split.mjs can build/ensure the user database
// shape without duplicating the schema (single source of truth — plan.md decision 2).
//
// M0-4 user data isolation (docs/cuts/m0-4-user-scope/plan.md decisions 4-6 /
// ADR-0014 decision 5): three-phase shape.
//   1. Main CREATE TABLE IF NOT EXISTS block — always new-form (user_id columns +
//      UNIQUE(user_id, name) on folders). The old global "keep only the latest
//      current marker" dedup UPDATE is NOT here anymore — it is destructive across
//      users and must run at most once, inside the migration branch below.
//   2. Migration branch (`user_version < 3`, never `=== 3` — ADR-0012 §5): column
//      existence guards via PRAGMA table_info because a FRESH database also has
//      user_version 0 before this function ever runs (the version pragma is only
//      written at the end), so version alone can't tell "old db, needs migrating"
//      from "brand new db, already new-form".
//   3. Unconditional post-migration block — (re)creates the per-user current-draft
//      index and the two new secondary indexes, then bumps user_version to 3.
export function ensureUserDatabaseShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS draft_papers (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'local',
      title TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT 'english',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
      current_marker INTEGER NOT NULL DEFAULT 0 CHECK (current_marker IN (0, 1)),
      last_printed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS draft_paper_items (
      id TEXT PRIMARY KEY,
      draft_paper_id TEXT NOT NULL REFERENCES draft_papers(id) ON DELETE CASCADE,
      group_id TEXT NOT NULL,
      source_paper_id TEXT NOT NULL DEFAULT '',
      order_index INTEGER NOT NULL DEFAULT 0,
      page_break_before INTEGER NOT NULL DEFAULT 0 CHECK (page_break_before IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(draft_paper_id, group_id)
    );
    CREATE INDEX IF NOT EXISTS idx_draft_paper_items_draft ON draft_paper_items(draft_paper_id, order_index);
    CREATE INDEX IF NOT EXISTS idx_draft_paper_items_group ON draft_paper_items(group_id);
  `)
  // 草稿卷内容块（单句语法填空等），和题组同级；CREATE IF NOT EXISTS，老库下次写打开时补上。
  ensureDraftPaperBlocksShape(db)
  ensureMySpaceDatabaseShape(db)
  ensureAuthDatabaseShape(db)
  ensureAgentTokenShape(db)
  ensureAgentSubmissionShape(db)
  ensureUserVocabularyShape(db)
  ensureListeningNotebookDatabaseShape(db)
  ensureListeningDictationShape(db)
  ensureListeningAttemptsShape(db)
  ensureLearnerResumeShape(db)
  ensureMemberReportsShape(db)
  ensureKeepsakesShape(db)
  ensureCommunityUsageShape(db)
  ensureWorkshopDocumentsShape(db)
  ensureCommunityRatingsShape(db)
  ensureCreateRequestsShape(db)

  const userVersionRow = db.prepare('PRAGMA user_version').get()
  const userVersion = Number(userVersionRow?.user_version || 0)

  if (userVersion < 3) {
    const hasColumn = (table, column) =>
      db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column)

    // my_space_folders is handled separately below (full table rebuild, because its
    // UNIQUE constraint also needs to change from global to per-user) — captured
    // BEFORE any ALTER TABLE runs against it, and excluded from this simple
    // add-column loop so the rebuild-vs-already-new-form check stays accurate.
    const foldersHadUserIdBeforeRebuild = hasColumn('my_space_folders', 'user_id')

    for (const table of ['draft_papers', 'my_space_artifacts']) {
      if (!hasColumn(table, 'user_id')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT NOT NULL DEFAULT 'local'`)
      }
    }

    // One-time global dedup: at this point in a real upgrade every row is still
    // 'local' (single-user history), so "keep only the latest current draft
    // globally" and "keep only the latest current draft per user" are the same
    // operation. This must never run again after the version bump below — doing
    // so on every boot (the pre-M0-4 behavior) would wipe other users' current
    // markers in a multi-user world.
    db.exec(`
      UPDATE draft_papers
      SET current_marker = 0
      WHERE current_marker = 1
        AND id NOT IN (
          SELECT id
          FROM draft_papers
          WHERE current_marker = 1
          ORDER BY updated_at DESC, created_at DESC
          LIMIT 1
        );
    `)

    db.exec('DROP INDEX IF EXISTS idx_draft_papers_current_one')

    // my_space_folders.name was an inline UNIQUE (global) column; SQLite cannot
    // ALTER an inline constraint, so a real pre-M0-4 table (no user_id column yet
    // at the top of this branch) must be rebuilt. PA MF-2 hard constraint (plan.md
    // decision 5): PRAGMA foreign_keys OFF/ON must run OUTSIDE any transaction —
    // node:sqlite silently no-ops that PRAGMA inside an active transaction, which
    // would leave the FK check disabled-in-appearance-only during the rebuild.
    // The rebuild body itself (create temp table -> copy -> drop -> rename) is
    // wrapped in exactly one BEGIN...COMMIT so a crash mid-rebuild can never leave
    // a half-migrated (old table dropped, new table not yet renamed) database on
    // disk — SQLite's CREATE TABLE IF NOT EXISTS on next boot would otherwise
    // silently recreate an empty new-form table and the old folder rows would be
    // gone for good.
    if (!foldersHadUserIdBeforeRebuild) {
      db.exec('PRAGMA foreign_keys = OFF')
      db.exec('BEGIN')
      try {
        db.exec(`
          CREATE TABLE my_space_folders__m04_new (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL DEFAULT 'local',
            name TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(user_id, name)
          );
        `)
        db.exec(`
          INSERT INTO my_space_folders__m04_new (id, user_id, name, created_at, updated_at)
          SELECT id, 'local', name, created_at, updated_at FROM my_space_folders;
        `)
        db.exec('DROP TABLE my_space_folders')
        db.exec('ALTER TABLE my_space_folders__m04_new RENAME TO my_space_folders')
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      } finally {
        db.exec('PRAGMA foreign_keys = ON')
      }
      const fkViolations = db.prepare('PRAGMA foreign_key_check').all()
      if (fkViolations.length > 0) {
        throw new Error(`ensureUserDatabaseShape: foreign_key_check found ${fkViolations.length} violation(s) after my_space_folders rebuild`)
      }
    }
  }

  // Unconditional (idempotent): the per-user current-draft index and the two
  // user-scoped secondary indexes must exist regardless of whether the migration
  // branch above ran this boot.
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_draft_papers_current_one
    ON draft_papers(user_id, current_marker)
    WHERE current_marker = 1;
    CREATE INDEX IF NOT EXISTS idx_draft_papers_current ON draft_papers(current_marker, updated_at);
    CREATE INDEX IF NOT EXISTS idx_draft_papers_user_status ON draft_papers(user_id, status, updated_at);
    CREATE INDEX IF NOT EXISTS idx_my_space_artifacts_user ON my_space_artifacts(user_id, generated_at);
  `)

  if (userVersion < USER_DATABASE_SHAPE_VERSION) {
    db.exec('BEGIN IMMEDIATE')
    try {
      // Re-read inside the write lock: another process (create-user.mjs while the
      // service boots) may have migrated and then created a student meanwhile.
      const lockedVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0)
      // ADR-0030: 迁移当天所有真人账号（Owner 和成员）归老师包，能力和今天一样。
      // 只在第一次升到版本 4 时跑一次；之后新建的学生账号不会被改回老师。
      // 导题 Agent 账号留默认值（它们的能力一律为空）。
      if (lockedVersion < 4) {
        db.exec("UPDATE users SET account_type = 'teacher' WHERE account_kind = 'human'")
      }
      if (lockedVersion < USER_DATABASE_SHAPE_VERSION) db.exec(`PRAGMA user_version = ${USER_DATABASE_SHAPE_VERSION}`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

function warnIfSharedDatabaseStillHasUserTables() {
  if (!existsSync(dbPath)) return
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'draft_papers'")
      .get()
    if (row) {
      console.warn(
        '[warn] question-bank.sqlite 仍带有用户数据表（draft_papers 等）。' +
          '请运行一次性迁移: node scripts/migrate-user-data-split.mjs',
      )
    }
  } finally {
    db.close()
  }
}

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

  const db = new DatabaseSync(dbPath, { readOnly: false })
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

function parseSavedJson(rawText) {
  try {
    return JSON.parse(String(rawText || '{}'))
  } catch {
    return null
  }
}

function readPromptFile(fileName, fallback) {
  try {
    const text = readFileSync(path.join(promptsDir, fileName), 'utf8').trim()
    return text || fallback
  } catch {
    return fallback
  }
}

function getSavedReadingParseResult(db, questionGroupId) {
  const row = db
    .prepare(
      `
      SELECT
        id,
        question_group_id,
        payload_json,
        provider,
        model,
        thinking_mode,
        request_id,
        created_at,
        updated_at
      FROM reading_parse_results
      WHERE question_group_id = ?
      `,
    )
    .get(questionGroupId)

  if (!row) return null

  const payload = parseSavedJson(row.payload_json)
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.questions) || payload.questions.length === 0) return null
  // S9: saved results never echo a key fragment back, even ones stored before the fix.
  const { keyFingerprint: _keyFingerprint, keyMask: _keyMask, ...normalizedPayload } = payload

  return {
    ...normalizedPayload,
    questionGroupId: row.question_group_id,
    provider: row.provider || payload.provider || 'deepseek',
    model: row.model || payload.model || '',
    requestId: row.request_id || payload.requestId || '',
    thinkingMode: Boolean(row.thinking_mode),
    savedAt: row.updated_at,
    savedResultId: row.id,
  }
}

function getSavedReadingVerifyResult(db, questionGroupId) {
  const row = db
    .prepare(
      `
      SELECT
        question_group_id,
        verify_payload_json,
        updated_at
      FROM reading_parse_results
      WHERE question_group_id = ?
      `,
    )
    .get(questionGroupId)

  if (!row) return null

  const payload = parseSavedJson(row.verify_payload_json)
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.results)) return null
  // S9: saved results never echo a key fragment back, even ones stored before the fix.
  const { keyFingerprint: _keyFingerprint, keyMask: _keyMask, ...normalizedPayload } = payload

  return {
    ...normalizedPayload,
    questionGroupId: row.question_group_id,
    savedAt: row.updated_at,
  }
}

function getSavedGrammarParseResult(db, questionGroupId) {
  const row = db
    .prepare('SELECT grammar_payload_json, updated_at FROM reading_parse_results WHERE question_group_id = ?')
    .get(questionGroupId)
  if (!row) return null
  const payload = parseSavedJson(row.grammar_payload_json)
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.questions) || payload.questions.length === 0) return null
  const { keyFingerprint: _keyFingerprint, keyMask: _keyMask, ...rest } = payload
  return {
    ...rest,
    savedAt: row.updated_at,
  }
}

function getSavedClozeParseResult(db, questionGroupId) {
  const row = db
    .prepare('SELECT cloze_payload_json, updated_at FROM reading_parse_results WHERE question_group_id = ?')
    .get(questionGroupId)
  if (!row) return null
  const payload = parseSavedJson(row.cloze_payload_json)
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.questions) || payload.questions.length === 0) return null
  const { keyFingerprint: _keyFingerprint, keyMask: _keyMask, ...rest } = payload
  return {
    ...rest,
    savedAt: row.updated_at,
  }
}

function getSavedSevenChoicesParseResult(db, questionGroupId) {
  const row = db
    .prepare('SELECT seven_choices_payload_json, updated_at FROM reading_parse_results WHERE question_group_id = ?')
    .get(questionGroupId)
  if (!row) return null
  const payload = parseSavedJson(row.seven_choices_payload_json)
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.questions) || payload.questions.length === 0) return null
  const { keyFingerprint: _keyFingerprint, keyMask: _keyMask, ...rest } = payload
  return {
    ...rest,
    savedAt: row.updated_at,
  }
}

function getTopicLabelsForQuestionGroups(db, questionGroupIds) {
  const ids = Array.from(new Set((questionGroupIds || []).map((id) => optionalString(id)).filter(Boolean)))
  const labelsByGroupId = new Map(ids.map((id) => [id, []]))
  if (ids.length === 0) return labelsByGroupId

  const placeholders = ids.map(() => '?').join(', ')
  const rows = db
    .prepare(
      `
      SELECT
        id,
        question_group_id,
        label,
        theme,
        theme_group,
        subtopic,
        source,
        reason,
        confidence,
        created_at,
        updated_at
      FROM question_group_topic_labels
      WHERE question_group_id IN (${placeholders})
      ORDER BY theme, theme_group, subtopic, label
      `,
    )
    .all(...ids)

  const seenLabelsByGroupId = new Map(ids.map((id) => [id, new Set()]))
  rows.forEach((row) => {
    const labels = labelsByGroupId.get(row.question_group_id) || []
    const seenLabels = seenLabelsByGroupId.get(row.question_group_id) || new Set()
    const normalizedLabels = normalizeTopicLabelPayload([{
      label: row.label,
      theme: row.theme,
      themeGroup: row.theme_group,
      subtopic: row.subtopic,
      source: row.source,
      reason: row.reason,
      confidence: row.confidence,
    }])
    normalizedLabels.forEach((label, index) => {
      if (seenLabels.has(label.label)) return
      seenLabels.add(label.label)
      labels.push({
        ...label,
        id: index === 0 ? row.id : `${row.id}-${index + 1}`,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })
    })
    labelsByGroupId.set(row.question_group_id, labels)
    seenLabelsByGroupId.set(row.question_group_id, seenLabels)
  })

  return labelsByGroupId
}

function getTopicLabelsForQuestionGroup(db, questionGroupId) {
  return getTopicLabelsForQuestionGroups(db, [questionGroupId]).get(questionGroupId) || []
}

function replaceQuestionGroupTopicLabels(db, questionGroupId, labels) {
  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM question_group_topic_labels WHERE question_group_id = ?').run(questionGroupId)
    const insert = db.prepare(
      `
      INSERT INTO question_group_topic_labels (
        id,
        question_group_id,
        label,
        theme,
        theme_group,
        subtopic,
        source,
        reason,
        confidence,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
      `,
    )
    labels.forEach((label) => {
      insert.run(
        `qgtl-${randomUUID()}`,
        questionGroupId,
        label.label,
        label.theme,
        label.themeGroup,
        label.subtopic,
        label.source || 'ai',
        label.reason || '',
        clampConfidence(label.confidence),
      )
    })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function normalizeSevenChoicesParseQuestion(item) {
  if (!item || typeof item !== 'object') return null
  const questionNo = optionalString(item.questionNo)
  if (!questionNo) return null
  const answer = normalizeAnswerValue(item.answer)
  const optionText = optionalString(item.optionText || item.sentence || item.option)
  const optionTranslation = optionalString(item.optionTranslation || item.translation)
  const positionContext = optionalString(item.positionContext || item.context || item.locationContext)
  const analysis = optionalString(item.analysis || item.explanation)
  if (!answer && !optionText && !analysis) return null
  return {
    questionNo,
    answer,
    optionText,
    optionTranslation,
    positionContext,
    analysis,
  }
}

function normalizeClozeDistractor(item) {
  if (!item || typeof item !== 'object') return null
  const option = optionalString(item.option).toUpperCase()
  const text = optionalString(item.text)
  const reason = optionalString(item.reason)
  if (!option && !text && !reason) return null
  return { option, text, reason }
}

function normalizeClozeParseQuestion(item) {
  if (!item || typeof item !== 'object') return null
  const questionNo = optionalString(item.questionNo)
  if (!questionNo) return null
  const answer = normalizeAnswerValue(item.answer)
  const answerText = optionalString(item.answerText)
  const answerMeaning = optionalString(item.answerMeaning)
  const analysis = optionalString(item.analysis)
  if (!answer && !answerText && !analysis) return null
  const distractorAnalysis = Array.isArray(item.distractorAnalysis)
    ? item.distractorAnalysis.map(normalizeClozeDistractor).filter(Boolean)
    : []
  return {
    questionNo,
    answer,
    answerText,
    answerMeaning,
    analysis,
    distractorAnalysis,
  }
}

function saveClozeParseResult(questionGroupId, input) {
  const db = openDatabase({ readOnly: false })
  try {
    const payload = input?.clozeParseResult && typeof input.clozeParseResult === 'object'
      ? input.clozeParseResult
      : {}
    const questions = Array.isArray(payload?.questions)
      ? payload.questions.map((item) => normalizeClozeParseQuestion(item)).filter(Boolean)
      : []
    if (questions.length === 0) {
      throw new Error('AI 完形填空解析没有有效小题内容，无法保存。')
    }
    const normalizedPayload = {
      questionGroupId,
      title: optionalString(payload.title),
      questionCount: Number(payload.questionCount || questions.length),
      parsedCount: questions.length,
      answerLine: optionalString(payload.answerLine),
      storyTitle: optionalString(payload.storyTitle),
      storySummary: optionalString(payload.storySummary),
      condensedStory: optionalString(payload.condensedStory),
      questions,
      requestId: optionalString(payload.requestId),
      provider: optionalString(payload.provider) || 'deepseek',
      model: optionalString(payload.model),
      keySource: optionalString(payload.keySource),
      thinkingMode: payload.thinkingMode === true,
      totalLatencyMs: Number(payload.totalLatencyMs || 0) || undefined,
    }
    const json = JSON.stringify(normalizedPayload)
    const existing = db.prepare('SELECT id FROM reading_parse_results WHERE question_group_id = ?').get(questionGroupId)
    if (existing) {
      db.prepare('UPDATE reading_parse_results SET cloze_payload_json = ?, updated_at = datetime(\'now\') WHERE question_group_id = ?')
        .run(json, questionGroupId)
    } else {
      db.prepare('INSERT INTO reading_parse_results (id, question_group_id, cloze_payload_json, provider, model) VALUES (?, ?, ?, \'deepseek\', ?)')
        .run(`rpr-${randomUUID()}`, questionGroupId, json, normalizedPayload.model || '')
    }
    return {
      clozeParseResult: getSavedClozeParseResult(db, questionGroupId),
      questionGroupId,
    }
  } finally {
    db.close()
  }
}

function saveGrammarParseResult(questionGroupId, input) {
  const db = openDatabase({ readOnly: false })
  try {
    const payload = input?.grammarParseResult && typeof input.grammarParseResult === 'object'
      ? input.grammarParseResult
      : {}
    const json = JSON.stringify(payload)
    const existing = db.prepare('SELECT id FROM reading_parse_results WHERE question_group_id = ?').get(questionGroupId)
    if (existing) {
      db.prepare('UPDATE reading_parse_results SET grammar_payload_json = ?, updated_at = datetime(\'now\') WHERE question_group_id = ?')
        .run(json, questionGroupId)
    } else {
      db.prepare('INSERT INTO reading_parse_results (id, question_group_id, grammar_payload_json, provider, model) VALUES (?, ?, ?, \'deepseek\', ?)')
        .run(`rpr-${randomUUID()}`, questionGroupId, json, payload.model || '')
    }
    return {
      grammarParseResult: getSavedGrammarParseResult(db, questionGroupId),
      questionGroupId,
    }
  } finally {
    db.close()
  }
}

function saveSevenChoicesParseResult(questionGroupId, input) {
  const db = openDatabase({ readOnly: false })
  try {
    const payload = input?.sevenChoicesParseResult && typeof input.sevenChoicesParseResult === 'object'
      ? input.sevenChoicesParseResult
      : {}
    const questions = Array.isArray(payload?.questions)
      ? payload.questions.map((item) => normalizeSevenChoicesParseQuestion(item)).filter(Boolean)
      : []
    if (questions.length === 0) {
      throw new Error('AI 七选五解析没有有效小题内容，无法保存。')
    }
    const normalizedPayload = {
      questionGroupId,
      title: optionalString(payload.title),
      questionCount: Number(payload.questionCount || questions.length),
      parsedCount: questions.length,
      answerLine: optionalString(payload.answerLine),
      articleSummary: optionalString(payload.articleSummary),
      questions,
      requestId: optionalString(payload.requestId),
      provider: optionalString(payload.provider) || 'deepseek',
      model: optionalString(payload.model),
      keySource: optionalString(payload.keySource),
      thinkingMode: payload.thinkingMode === true,
      totalLatencyMs: Number(payload.totalLatencyMs || 0) || undefined,
    }
    const json = JSON.stringify(normalizedPayload)
    const existing = db.prepare('SELECT id FROM reading_parse_results WHERE question_group_id = ?').get(questionGroupId)
    if (existing) {
      db.prepare('UPDATE reading_parse_results SET seven_choices_payload_json = ?, updated_at = datetime(\'now\') WHERE question_group_id = ?')
        .run(json, questionGroupId)
    } else {
      db.prepare('INSERT INTO reading_parse_results (id, question_group_id, seven_choices_payload_json, provider, model) VALUES (?, ?, ?, \'deepseek\', ?)')
        .run(`rpr-${randomUUID()}`, questionGroupId, json, normalizedPayload.model || '')
    }
    return {
      sevenChoicesParseResult: getSavedSevenChoicesParseResult(db, questionGroupId),
      questionGroupId,
    }
  } finally {
    db.close()
  }
}

function rowToQuestionGroupCard(
  row,
  paperSurfaceAnalysisAvailabilityByGroupId = new Map(),
  draftContext = EMPTY_DRAFT_CONTEXT,
  printReadyOverride = null,
) {
  const paperSurfaceAnalysis = paperSurfaceAnalysisAvailabilityByGroupId.get(row.id)
  const printReady = printReadyOverride || { ok: false, reason: '未验证打印状态' }
  const draftPaperButtonState = buildDraftButtonState(printReady, draftContext, row.id)
  // sources.region can hold an import note instead of a place (see
  // shared/paperRegion.mjs); teachers and search only ever see the clean value.
  const region = displayPaperRegion(row.region)
  return {
    id: row.id,
    title: row.title,
    source: paperSourceLabel({ year: row.year, region: row.region, paperName: row.paper_name }),
    sourceType: row.source_type,
    year: row.year,
    region,
    paperName: row.paper_name,
    section: row.section,
    passageTitle: row.passage_title,
    summary: displayGroupSummary(row.summary),
    groupType: row.group_type,
    questionCount: row.question_count,
    difficulty: row.difficulty,
    tags: row.tags ? String(row.tags).split(',').filter(Boolean) : [],
    topicLabels: Array.isArray(row.topicLabels) ? row.topicLabels : [],
    hit: row.hit,
    answerPreview: row.answer_preview,
    defaultScore: row.default_score,
    hasPaperSurfaceAnalysis: Boolean(paperSurfaceAnalysis?.href),
    paperSurfaceHref: paperSurfaceAnalysis?.href || null,
    paperSurfaceLabel: paperSurfaceAnalysis?.label || null,
    canAddToDraftPaper: printReady.ok && draftPaperButtonState === 'add',
    draftPaperButtonState,
    currentDraftPaperId: draftContext.currentDraftPaperId,
    printUnavailableReason: printReady.ok ? null : printReady.reason,
  }
}

// The raw sources row behind a question group. Only the draft item's stored
// source_paper_id key reads it; teacher-facing cards use the cleaned region.
export function selectStoredSourceFields(db, groupId) {
  const snapshot = requestBankPublicationSnapshot()
  const row = snapshot?.db === db && snapshot.workset
    ? snapshot.workset.sources([groupId]).get(groupId)
    : db.prepare(`
      SELECT s.year, s.region, s.paper_name
      FROM question_groups qg JOIN passages p ON p.id = qg.passage_id
      JOIN sources s ON s.id = p.source_id WHERE qg.id = ?
    `).get(groupId)
  return row ? { year: row.year, region: row.region, paperName: row.paper_name } : null
}

function paperAssetExamYear(asset) {
  const text = [asset?.paper?.paperId, asset?.paper?.title, asset?.paper?.source].join(' ')
  const match = text.match(/\b(20\d{2})\b/)
  return match ? Number(match[1]) : new Date().getFullYear()
}

function paperAssetRegion(asset) {
  const source = String(asset?.paper?.source || '')
  if (source.includes('九省')) return '九省联考'
  if (source.includes('新课标')) return '新课标'
  return '未标地区'
}

function paperAssetGroupSection(asset, group) {
  // Preserve the same hierarchy used by paper-import/publisher.mjs.
  for (const part of asset.layoutTree?.parts || []) {
    for (const section of part.sections || []) {
      if ((section.groups || []).some((entry) => entry.groupId === group.groupId)) {
        return `${part.title} / ${section.title}`
      }
    }
  }
  const groupType = normalizePaperAssetGroupType(group?.groupType)
  const title = String(group?.title || '').trim()
  const readingMatch = title.match(/Reading\s*([A-G])/i)
  if (groupType === 'reading' && readingMatch) return `阅读理解 ${readingMatch[1].toUpperCase()}`
  if (groupType === 'seven_choices') return '七选五'
  return title || groupTypeLabels[groupType] || '题组'
}

function paperAssetFirstQuestionHit(asset, group) {
  const questionId = Array.isArray(group?.questionIds) ? String(group.questionIds[0] || '') : ''
  const question = questionId ? asset?.content?.questions?.[questionId] : null
  return String(question?.stem ?? question?.blankId ?? question?.questionNo ?? '').trim()
}

function paperAssetAnswerPreview(asset, group) {
  const questionId = Array.isArray(group?.questionIds) ? String(group.questionIds[0] || '') : ''
  const answer = questionId ? asset?.answerKey?.answers?.[questionId] : null
  return String(answer?.answer || '').trim()
}

function buildPaperAssetQuestionGroupCard(asset, group, paperSurfaceAnalysis, draftContext, options = {}) {
  const groupId = options.groupId ?? String(group?.groupId || '')
  const groupType = normalizePaperAssetGroupType(group?.groupType) || 'other'
  let importMeta = options.importMeta
  if (importMeta === undefined) {
    try {
      const baseDir = options.baseDir ?? publishedAssetPaths(paperAssetsDir, asset.paper.paperId)?.baseDir
      importMeta = baseDir && readJsonFile(path.join(baseDir, 'import-meta.json'))
    } catch {
      // Missing editorial metadata stays empty; source text is not a summary.
    }
  }
  const groupMeta = importMeta?.paperId === asset.paper.paperId ? importMeta.groups?.[groupId] : null
  // The add-to-draft seam (draftPaperStore.addGroupToDraftPaper) re-validates the
  // groupId against the bank's question_groups table via selectQuestionGroupCards
  // with a WHERE clause — a path that does not inject paper-asset-only cards
  // (injection is gated on the empty-whereClause listing path), so an un-promoted
  // paper-asset-only groupId is structurally rejected with "questionGroupId not
  // found". Advertising such a card as addable ("add") would let the UI show an
  // enabled "+加入草稿卷" button whose click always 400s. Gate the PA card's
  // draft button on the group being promoted into the bank (has a question_groups
  // row); un-promoted PA cards render as "disabled" with a reason instead. This
  // keeps the listing's advertisement honest with the add seam's bank-ownership
  // gate (convention-alternative Fix B to the bug report; bank-ownership is the
  // codebase's universal mutation contract for question groups).
  const printReady = options.promoted
    ? getPaperAssetPrintReady(asset, group)
    : { ok: false, reason: options.printUnavailableReason ?? '题组尚未入库，暂不可加入草稿卷' }
  const draftPaperButtonState = buildDraftButtonState(printReady, draftContext, groupId)
  const section = paperAssetGroupSection(asset, group)
  const passageTitle = String(groupMeta?.displayTitleOverride || group.title || '篇章题组').trim()
  const paperTitle = String(asset?.paper?.title || 'paper-asset 试卷').trim()
  // Review-published assets copy provenance.source (an import note) into
  // paper.source; such a note falls back to the paper title on the card.
  const rawSource = String(asset?.paper?.source || '').trim()
  const source = isImportNote(rawSource) ? '' : rawSource
  const questionIds = Array.isArray(group?.questionIds) ? group.questionIds.map(String) : []

  return {
    id: groupId,
    title: `${source || paperTitle} ${section}`.trim(),
    source: source || paperTitle,
    sourceType: 'real_exam',
    year: paperAssetExamYear(asset),
    region: paperAssetRegion(asset),
    paperName: paperTitle,
    section,
    passageTitle,
    summary: displayGroupSummary(groupMeta?.summary),
    groupType,
    questionCount: questionIds.length,
    difficulty: 'medium',
    tags: [],
    topicLabels: [],
    hit: paperAssetFirstQuestionHit(asset, group),
    answerPreview: options.answerPreview ?? paperAssetAnswerPreview(asset, group),
    defaultScore: groupType === 'seven_choices' ? 2.5 : 2.5,
    hasPaperSurfaceAnalysis: Boolean(paperSurfaceAnalysis?.href),
    paperSurfaceHref: paperSurfaceAnalysis?.href || null,
    paperSurfaceLabel: paperSurfaceAnalysis?.label || null,
    canAddToDraftPaper: printReady.ok && draftPaperButtonState === 'add',
    draftPaperButtonState,
    currentDraftPaperId: draftContext.currentDraftPaperId,
    printUnavailableReason: printReady.ok ? null : printReady.reason,
  }
}

function* paperAssetAnalysisGroupCardSteps(paperSurfaceAnalysisAvailabilityByGroupId, draftContext, existingGroupIds = new Set()) {
  if (!existsSync(paperAssetsDir)) return []
  const cards = []
  for (const entry of readdirSync(paperAssetsDir, { withFileTypes: true })) {
    yield 'analysis-cards-dir'
    if (!entry.isDirectory() || paperHidden(entry.name)) continue
    const paths = publishedAssetPaths(paperAssetsDir, entry.name)
    if (!paths) continue
    const { assetPath } = paths
    if (!existsSync(assetPath)) continue
    try {
      const asset = readJsonFile(assetPath)
      if (paperHidden(asset?.paper?.paperId)) continue
      const groups = asset?.content?.groups && typeof asset.content.groups === 'object'
        ? Object.values(asset.content.groups)
        : []
      for (const group of groups) {
        const groupId = String(group?.groupId || '')
        if (!groupId || existingGroupIds.has(groupId)) continue
        const paperSurfaceAnalysis = paperSurfaceAnalysisAvailabilityByGroupId.get(groupId)
        if (!paperSurfaceAnalysis?.href || !paperSurfaceAnalysis?.label) continue
        cards.push(buildPaperAssetQuestionGroupCard(asset, group, paperSurfaceAnalysis, draftContext, { promoted: existingGroupIds.has(groupId) }))
      }
    } catch {
      // Invalid paper assets are ignored here; import validation owns data errors.
    }
  }
  return cards
}

function selectQuestionGroupCards(db, whereClause = '', params = [], draftContext = EMPTY_DRAFT_CONTEXT) {
  return withQuestionGroupWorkset(db, workset => readQuestionGroupCards(db, workset, whereClause, params, draftContext))
}

function selectBoundedQuestionGroupCards(db, ids, draftContext = EMPTY_DRAFT_CONTEXT) {
  if (!ids.length) return []
  return withQuestionGroupWorkset(db, workset => projectQuestionGroupCards(
    db, workset, workset.cardRows(ids), draftContext, { scoped: true },
  ))
}

export function projectPaperBrowseGroupCards({ db, workset, asset, consumption, publication, groupIds, draftContext, read }) {
  const { paperId } = asset.paper
  const targetBinding = canonicalOwnershipBinding(publication)
  const sources = workset.sources(groupIds)
  const claims = workset.resolve(groupIds)
  const unavailable = new Map()
  const dbIds = groupIds.filter(id => {
    const source = sources.get(id)
    const claim = claims.get(id)
    const sourcePaperId = publicationSourceRef(source?.file_ref)?.[1]
    const binding = claim?.evidence?.binding
    // Draft writes resolve this ID against the actor's current paper, not the
    // archive the teacher is reading. Never attach that card or its membership
    // unless both the bank row and the exact current publication belong here.
    if (claim?.identityConflict) unavailable.set(id, '试卷资产身份不一致')
    else if (source && (workset.hidden(id) || (sourcePaperId && sourcePaperId !== paperId))) {
      unavailable.set(id, '题组暂不可加入草稿卷')
    } else if (claim?.paperId !== paperId || !binding || !targetBinding.every((key, index) => key === binding[index])) {
      unavailable.set(id, '题组的当前试卷版本与本卷不一致')
    } else if (source) return true
    return false
  })
  const paperAnalysis = publication.is_current === 1
    ? paperSurfaceAnalysisAvailability.getForRepresentations([
      { sourceAsset: asset, baseDir: path.join(paperAssetsDir, paperId, 'versions', publication.version_name) },
    ]) : new Map()
  const cards = new Map(projectQuestionGroupCards(db, workset, workset.cardRows(dbIds), draftContext,
    { scoped: true, paperAnalysis }).map(card => [card.id, card]))
  const importMeta = cards.size < groupIds.length ? read('import-meta.json') : null
  const { officialAnswers } = immutablePublicationSourceForConsumption(consumption)
  const canonicalFirstQuestions = new Map(consumption.selections
    .filter(selection => selection.mode === 'canonical')
    .flatMap(selection => selection.projectedOccurrences.map(occurrence => [
      occurrence.groupId,
      occurrence.numbering[0]?.questionId ?? occurrence.errorCorrectionQuestions?.[0]?.questionId,
    ])))
  let corrections
  return groupIds.flatMap(id => {
    const group = asset.content.groups?.[id]
    if (!group) return []
    const firstQuestionId = group.questionIds?.[0]
    // The sealed Source Capture carries official answers even when the Screen
    // occurrence or compatibility asset omits them.
    let answerPreview = paperAssetAnswerPreview(asset, group)
    if (firstQuestionId && canonicalFirstQuestions.get(id) === firstQuestionId
      && Object.hasOwn(officialAnswers, firstQuestionId)) {
      const officialAnswer = officialAnswers[firstQuestionId]
      answerPreview = officialAnswer.trim()
      // Universal writes this marker for effective answers. Use it only to
      // trigger one exact-publication lookup of the approved correction.
      if (typeof asset.answerKey?.answers?.[firstQuestionId]?.officialAnswer === 'string') {
        corrections ??= answerCorrectionsByQuestion(readPublishedAnswerCorrections({ db, consumption }))
        if (corrections.get(firstQuestionId)?.officialAnswer === officialAnswer) {
          answerPreview = effectiveAnswer(corrections, firstQuestionId, officialAnswer).trim()
        }
      }
    }
    const card = cards.get(id)
    if (card) {
      // A current claim allows the bank-backed draft controls and editorial
      // metadata. Direct Canonical publication can advance the questions
      // without rewriting those bank rows.
      return [{
        ...card,
        canonicalPaperId: paperId,
        groupType: normalizePaperAssetGroupType(group.groupType) || 'other',
        questionCount: group.questionIds?.length ?? 0,
        hit: paperAssetFirstQuestionHit(asset, group),
        answerPreview,
      }]
    }
    return [{ ...buildPaperAssetQuestionGroupCard(asset, group, paperAnalysis.get(id), EMPTY_DRAFT_CONTEXT,
      { groupId: id, importMeta, answerPreview, printUnavailableReason: unavailable.get(id) }), canonicalPaperId: paperId }]
  })
}

function projectQuestionGroupCards(db, workset, rows, draftContext, { scoped, paperAnalysis }) {
  const ids = rows.map(row => row.id)
  const matches = workset.resolve(ids)
  const printReady = getWorksetPrintReady(workset, ids)
  const topics = new Map()
  for (const batch of sqliteBatches(ids, workset.batchSize)) {
    for (const [id, labels] of getTopicLabelsForQuestionGroups(db, batch)) topics.set(id, labels)
  }
  if (paperAnalysis === undefined) {
    const representations = [...new Set(ids.map(id => matches.get(id)?.evidence).filter(Boolean))]
    paperAnalysis = scoped && hasPublicationRequest()
      ? paperSurfaceAnalysisAvailability.getForRepresentations(representations)
      : getPaperSurfaceAnalysisAvailabilityByGroupId()
  }
  const sources = workset.sources(ids)
  return rows.map(row => {
    const card = rowToQuestionGroupCard({ ...row, topicLabels: topics.get(row.id) || [] },
      paperAnalysis, draftContext, printReady.get(row.id))
    const source = sources.get(row.id)
    // BUB-325: the draft workbench draws each group from its Canonical paper.
    const owner = matches.get(row.id)
    return { ...card, ...(source?.created_at && { importedAt: source.created_at }), month: source?.month ?? null,
      ...(typeof owner?.paperId === 'string' && { canonicalPaperId: owner.paperId }) }
  })
}

function readQuestionGroupCards(db, workset, whereClause, params, draftContext) {
  return drainSteps(questionGroupCardSteps(db, workset, whereClause, params, draftContext))
}

// Yields between bounded pieces of work so the full list can be built in slices (BUB-487).
// Cards are projected per chunk of rows; the workset caches per id, so the result is the
// same as projecting all rows at once.
// `paperAnalysis`: the analysis scan the caller already did in steps. A publish during the build empties its
// cache, and asking for it again here reads every paper in one go (1.2 s on 12-23, BUB-554).
function* questionGroupCardSteps(db, workset, whereClause, params, draftContext, paperAnalysis) {
  // BUB-487: the card view aggregates questions and tags per group, so one sorted query
  // over all of it (~3.5k groups) took ~200 ms warm and 2.4 s cold in production before
  // its first row. Order the ids on the plain tables first (~20 ms), then read the view
  // a batch of ids at a time (≤18 ms each). Same rows, same order (checked on production).
  // BUB-488: the order reads covering indexes; see questionGroupOrder.mjs.
  const orderedIds = db.prepare(questionGroupOrderSql(whereClause)).all(...params).map(row => row.id)
  yield 'order-ids'
  const rows = []
  for (const batch of sqliteBatches(orderedIds, Math.min(workset.batchSize, QUESTION_GROUP_STEP_ROWS))) {
    const byId = new Map(db.prepare(`
      SELECT id, title, source_type, year, region, paper_name, section, passage_title, summary,
        group_type, default_score, difficulty, question_count, hit, answer_preview, tags
      FROM v_question_group_cards WHERE id IN (${batch.map(() => '?').join(', ')})
    `).all(...batch).map(row => [row.id, row]))
    for (const id of batch) if (byId.has(id)) rows.push(byId.get(id))
    yield 'view-batch'
  }
  const ids = rows.map(row => row.id)
  for (let start = 0; start < ids.length; start += QUESTION_GROUP_STEP_ROWS) {
    workset.sources(ids.slice(start, start + QUESTION_GROUP_STEP_ROWS))
    yield 'sources'
  }
  const visibleRows = rows.filter(row => !workset.hidden(row.id))

  // Without a publication request, ownership is the offline scan of every paper per call:
  // project in one piece there.
  const chunk = hasPublicationRequest() ? QUESTION_GROUP_STEP_ROWS : Math.max(visibleRows.length, 1)
  const cards = []
  for (let start = 0; start < visibleRows.length || start === 0; start += chunk) {
    cards.push(...projectQuestionGroupCards(db, workset, visibleRows.slice(start, start + chunk),
      draftContext, { scoped: Boolean(whereClause), paperAnalysis }))
    yield 'project'
  }
  if (!whereClause) {
    cards.push(...yield* paperAssetAnalysisGroupCardSteps(
      paperAnalysis ?? getPaperSurfaceAnalysisAvailabilityByGroupId(),
      draftContext,
      new Set(cards.map((card) => card.id)),
    ))
  }
  return cards
}

const QUESTION_GROUP_STEP_ROWS = 50

function drainSteps(steps) {
  for (;;) {
    const { done, value } = steps.next()
    if (done) return value
  }
}

function attachCanonicalPaperAvailability(db, cards, draftContext = EMPTY_DRAFT_CONTEXT, includeAssetOnly = false, paperId = null, evidence = null) {
  return drainSteps(canonicalPaperAvailabilitySteps(db, cards, draftContext, includeAssetOnly, paperId, evidence))
}

function* canonicalPaperAvailabilitySteps(db, cards, draftContext = EMPTY_DRAFT_CONTEXT, includeAssetOnly = false, paperId = null, evidence = null, paperAnalysis = null) {
  const byId = new Map(cards.map((card) => [card.id, card]))
  const available = new Map()
  const catalog = yield* canonicalPaperCatalogSteps({ db, rootDir: paperAssetsDir, paperId, evidence })
  for (const paper of catalog) {
    if (includeAssetOnly) yield 'asset-only-paper'
    for (const id of paper.groupIds) {
      if (includeAssetOnly && !byId.has(id)) {
        const card = buildPaperAssetQuestionGroupCard(
          paper.asset, paper.asset.content.groups[id],
          (paperAnalysis ?? getPaperSurfaceAnalysisAvailabilityByGroupId()).get(id), draftContext,
        )
        cards.push(card)
        byId.set(id, card)
      }
      available.set(id, paper)
    }
  }
  return cards.map((card) => {
    const paper = available.get(card.id)
    return {
      ...card,
      canonicalPaperId: paper?.paperId || null,
      canonicalPublishedAt: paper?.publishedAt || null,
      paperUnavailableReason: paper ? null : '完整卷面尚未就绪',
    }
  })
}

// BUB-477: the full list is built once per bank state and visibility class (see the module).
const questionGroupListCache = createQuestionGroupListCache({ files: [dbPath, `${dbPath}-wal`] })

// Needs a publication-request context: the actor picks the class, the response gets the staff mark.
// A miss builds in slices (BUB-487); a request that arrives during that build waits for it.
async function readCachedQuestionGroupList(stats = {}, { urgent = false } = {}) {
  const staff = requestPublicationActorIsStaff()
  const result = await questionGroupListCache.readAsync(staff ? 'staff' : 'reader', async () => {
    let cards
    // A sliced build that runs past the limit gives up and releases its read transaction.
    // A busy event loop is the usual cause, so try slicing once more before the one-piece build.
    for (let attempt = 1; !cards; attempt++) {
      try {
        cards = attempt <= 2 ? await buildFullQuestionGroupListSliced(stats, { urgent }) : buildQuestionGroupList(EMPTY_DRAFT_CONTEXT, {})
      } catch (error) {
        if (error?.code !== 'QUESTION_GROUP_BUILD_TIMEOUT') throw error
        logEvent('question-groups-sliced-timeout', { attempt, slices: stats.slices, maxSliceMs: Math.round(stats.maxSliceMs) })
      }
    }
    return { value: cards, meta: { staffRead: requestStaffReadMarked() } }
  })
  if (!result.built && result.meta?.staffRead) markRequestStaffRead()
  return result
}

async function listQuestionGroups(userId, { year, month } = {}) {
  const draftContext = timeServerPhase('qg_draft', () => getDraftSearchContext(userId))
  // Filtered lists are a different, smaller product: bank rows of that date only, no
  // paper-asset-only cards. No app page asks for them; they stay uncached.
  if (year !== undefined || month !== undefined) return buildQuestionGroupList(draftContext, { year, month })
  const reading = readCachedQuestionGroupList({}, { urgent: true })
  backgroundTurns.hurry('question-groups', { onlyRunning: true }) // or it waits for a build already under way
  const { value, hit, built } = await reading
  recordServerPhase(hit ? 'qg_cache_hit' : built ? 'qg_cache_miss' : 'qg_cache_wait', 0)
  return personalizeQuestionGroupCards(value, draftContext)
}

// After a publish (and at startup), both lists are rebuilt once things go quiet, so the
// first visitor does not pay for it. The log line carries each build's wall time and its
// longest slice on the main thread.
const QUESTION_GROUP_PREWARM_QUIET_MS = 30_000
const QUESTION_GROUP_READER_ACTOR = Object.freeze({ session: Object.freeze({ role: 'member', accountKind: 'human' }) })
let questionGroupPrewarmTimer = null
function scheduleQuestionGroupListPrewarm(delayMs = QUESTION_GROUP_PREWARM_QUIET_MS) {
  clearTimeout(questionGroupPrewarmTimer)
  questionGroupPrewarmTimer = setTimeout(async () => {
    questionGroupPrewarmTimer = null
    const report = {}
    for (const [name, actor] of [['staff', SIMILAR_VECTOR_BUILD_ACTOR], ['reader', QUESTION_GROUP_READER_ACTOR]]) {
      const response = { value: undefined, setHeader(_name, value) { this.value = value }, getHeader() { return this.value } }
      const started = performance.now()
      const stats = {}
      try {
        const { hit } = await withPublicationReader(actor, () => openDatabase({ readOnly: true }), response,
          () => readCachedQuestionGroupList(stats))
        report[name] = hit ? 'hit' : { ms: Math.round(performance.now() - started), maxSliceMs: Math.round(stats.maxSliceMs ?? 0),
          slices: stats.slices ?? 0, maxStep: stats.maxStep, ...(stats.unsliced && { unsliced: 'journal_mode is not wal' }) }
      } catch (error) {
        report[name] = `failed: ${error?.message || error}`
      }
    }
    logEvent('question-groups-prewarm', report)
  }, delayMs)
  questionGroupPrewarmTimer.unref?.()
}

// Longest stretch the full-list build holds the event loop before yielding.
const QUESTION_GROUP_BUILD_LIMIT_MS = 30_000
const QUESTION_GROUP_SLICE_MS = process.env.QUESTION_BANK_QUESTION_GROUPS_SLICE_MS === undefined
  ? 8 : Number(process.env.QUESTION_BANK_QUESTION_GROUPS_SLICE_MS) // tests set 0: yield at every step

function questionGroupListWhere({ year, month }) {
  const clauses = []
  const params = []
  if (year !== undefined) { clauses.push('s.year = ?'); params.push(year) }
  if (month !== undefined) { clauses.push('s.month = ?'); params.push(month) }
  const where = clauses.length ? `WHERE id IN (
    SELECT qg.id FROM question_groups qg
    JOIN passages p ON p.id = qg.passage_id JOIN sources s ON s.id = p.source_id
    WHERE ${clauses.join(' AND ')})` : ''
  return { where, params }
}

// The list as one sequence of steps; the synchronous and the sliced build both run it.
// Phases (BUB-481) count only the time spent in each part, not the yields in between.
function* questionGroupListSteps(db, workset, draftContext, { where, params }) {
  const spent = { qg_select: 0, qg_availability: 0 }
  function* timed(phase, steps) {
    let started = performance.now()
    for (;;) {
      const { done, value } = steps.next()
      spent[phase] += performance.now() - started
      if (done) return value
      yield value
      started = performance.now()
    }
  }
  // Warm the paper-analysis scan in steps first; after a publish it reads every paper.
  // This build keeps that one result: a publish meanwhile clears the list cache, so the next list is built anew.
  const paperAnalysis = where ? undefined : yield* timed('qg_select', paperSurfaceAnalysisAvailability.getByGroupIdSteps())
  const cards = yield* timed('qg_select', questionGroupCardSteps(db, workset, where, params, draftContext, paperAnalysis))
  const listed = yield* timed('qg_availability', canonicalPaperAvailabilitySteps(db, cards, draftContext, !where, null, null, paperAnalysis))
  for (const [phase, ms] of Object.entries(spent)) recordServerPhase(phase, ms)
  return listed.sort((a, b) => (b.year - a.year) || ((b.month ?? 0) - (a.month ?? 0)))
}

function buildQuestionGroupList(draftContext, date) {
  const db = openDatabase()
  try {
    return withQuestionGroupWorkset(db, workset => drainSteps(questionGroupListSteps(db, workset, draftContext, questionGroupListWhere(date))))
  } finally {
    db.close()
  }
}

// Same steps under one read transaction that stays open across the yields, so every
// slice sees the same bank state.
async function buildFullQuestionGroupListSliced(stats = {}, { urgent = false } = {}) {
  stats.slices = 0
  stats.maxSliceMs = 0
  // Wait for the turn before the read transaction opens (BUB-559).
  const ticket = backgroundTurns.enter('question-groups', { urgent })
  let db = null
  try {
    await ticket.turn()
    db = openDatabase()
    // The read transaction stays open across yields. Under a rollback journal that
    // shared lock would make this process's own bank writes fail (busy_timeout=0), so
    // only a WAL bank builds in slices.
    if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'wal') {
      stats.slices = 1
      stats.unsliced = true
      return withQuestionGroupWorkset(db, workset =>
        drainSteps(questionGroupListSteps(db, workset, EMPTY_DRAFT_CONTEXT, questionGroupListWhere({}))))
    }
    return await withBankPublicationSnapshotAsync(db, async snapshot => {
      const buildStarted = performance.now()
      let sliceStarted = performance.now()
      const workset = makeGroupWorkset(db, snapshot?.reader)
      if (snapshot) snapshot.workset = workset
      const steps = questionGroupListSteps(db, workset, EMPTY_DRAFT_CONTEXT, questionGroupListWhere({}))
      for (;;) {
        const stepStarted = performance.now()
        const readBefore = mainThreadReadBytes()
        const { done, value } = steps.next()
        const stepMs = performance.now() - stepStarted
        if (stepMs > (stats.maxStep?.ms ?? -1)) {
          const readAfter = mainThreadReadBytes()
          stats.maxStep = { step: done ? 'finish' : String(value ?? 'step'), ms: Math.round(stepMs),
            ...(readBefore !== null && readAfter !== null && { readKb: Math.round((readAfter - readBefore) / 1024) }) }
        }
        const elapsed = performance.now() - sliceStarted
        if (done || elapsed >= QUESTION_GROUP_SLICE_MS) {
          stats.slices += 1
          stats.maxSliceMs = Math.max(stats.maxSliceMs, elapsed)
        }
        if (done) return value
        if (elapsed >= QUESTION_GROUP_SLICE_MS) {
          // An open read transaction holds back WAL checkpoints: never hold it for long.
          if (performance.now() - buildStarted > QUESTION_GROUP_BUILD_LIMIT_MS) {
            throw Object.assign(new Error('question-group list build took too long'), { code: 'QUESTION_GROUP_BUILD_TIMEOUT' })
          }
          await ticket.turn()
          sliceStarted = performance.now()
        }
      }
    })
  } finally {
    db?.close()
    ticket.leave()
  }
}

export function buildQuestionDetailsFromPaperAsset(asset, group, dbQuestions) {
  const dbQuestionById = new Map(dbQuestions.map((question) => [question.id, question]))
  const answerById = asset?.answerKey?.answers && typeof asset.answerKey.answers === 'object'
    ? asset.answerKey.answers
    : {}
  const assetQuestions = asset?.content?.questions && typeof asset.content.questions === 'object'
    ? asset.content.questions
    : {}
  const sharedOptionBank = Array.isArray(group?.optionBank) ? group.optionBank : []
  const questionIds = Array.isArray(group?.questionIds) ? group.questionIds.map(String) : []
  const paperId = String(asset?.paper?.paperId || '')

  return questionIds.map((questionId, index) => {
    const assetQuestion = assetQuestions[questionId] || {}
    // ids stay canonical for Print identity checks; rows may be paper-scoped
    // (bankQuestionId) or legacy unscoped, and dbQuestions is this group only.
    const dbQuestion = dbQuestionById.get(bankQuestionId(paperId, questionId)) || dbQuestionById.get(questionId) || {}
    const answer = answerById[questionId] || {}
    const options = Array.isArray(assetQuestion.options) && assetQuestion.options.length > 0
      ? assetQuestion.options
      : sharedOptionBank

    return {
      id: questionId,
      questionNo: String(assetQuestion.questionNo ?? answer.questionNo ?? dbQuestion.question_no ?? index + 1),
      questionType: dbQuestion.question_type || '',
      stem: String(assetQuestion.stem ?? assetQuestion.blankId ?? dbQuestion.stem ?? '').trim(),
      answer: String(answer.answer ?? dbQuestion.answer ?? '').trim(),
      explanation: dbQuestion.explanation || '',
      difficulty: dbQuestion.difficulty || '',
      aiDifficultyScore: dbQuestion.ai_difficulty_score ?? null,
      teacherDifficulty: dbQuestion.teacher_difficulty ?? null,
      difficultyOverrideReason: dbQuestion.difficulty_override_reason || '',
      difficultyOverrideNote: dbQuestion.difficulty_override_note || '',
      difficultyTaggedAt: dbQuestion.difficulty_tagged_at || '',
      score: Number(answer.score ?? dbQuestion.score ?? 0),
      displayOrder: index + 1,
      note: dbQuestion.note || '',
      options: options.map((option, optionIndex) => ({
        id: `${questionId}-${String(option?.label || optionIndex + 1).toLowerCase()}`,
        label: String(option?.label || '').trim(),
        content: String(option?.text || option?.content || '').trim(),
        displayOrder: optionIndex + 1,
      })).filter((option) => option.label && option.content),
    }
  })
}

// writing-box-starters (owner 拍板 2026-07-16, Locked Decision 1): expose the
// group's own writing task (taskType + continuationStarters) as a read-only,
// additive `detail.writingTask` field — sourced from the asset's existing
// `content.writingTasks` map, no schema/DB change. Only attached when the
// group carries a `writingTaskId` AND that id resolves in the asset; every
// consumer keeps using optional chaining, so groups without a hit (e.g.
// non-writing groups, or an asset missing the task) are unaffected.
function applyPaperAssetToQuestionGroupDetail(baseDetail, asset, group, dbQuestions) {
  const materialText = paperAssetParagraphText(group)
  const groupType = normalizePaperAssetGroupType(group?.groupType) || baseDetail.groupType
  const writingTaskId = group?.writingTaskId
  const writingTask = writingTaskId ? asset?.content?.writingTasks?.[writingTaskId] : null
  return {
    ...baseDetail,
    paperId: String(asset?.paper?.paperId || '').trim() || null,
    groupType,
    passage: {
      ...baseDetail.passage,
      materialText: materialText || baseDetail.passage.materialText,
      title: String(group?.title || baseDetail.passage.title || '').trim(),
    },
    questions: buildQuestionDetailsFromPaperAsset(asset, group, dbQuestions),
    ...(writingTask
      ? { writingTask: { taskType: writingTask.taskType, continuationStarters: writingTask.continuationStarters } }
      : {}),
  }
}

// Paper-asset-only question-group detail: a group whose canonical asset lives in
// app/public/paper-assets/ but has no question_groups DB row. The listing path
// (selectQuestionGroupCards with no WHERE clause) injects such groups as browse
// cards; before this branch existed, GET /api/question-groups/:id returned 404
// for them because the PA-blind `WHERE id = ?` card lookup was empty and
// `findPaperAssetGroup` was only consulted AFTER the DB-backed baseDetail was
// built (unreachable when no DB row exists). This mirrors the listing's PA card
// for the detail's card fields (so draftPaperButtonState/printUnavailableReason
// stay in sync with the listing — "disabled" for un-promoted PA groups) and
// reuses applyPaperAssetToQuestionGroupDetail to source passage/questions/
// groupType/paperId/writingTask from the asset. DB-only fields(instruction/note/
// sourceDetail/parse-results) default to empty because the group has no bank row.
function buildPaperAssetOnlyQuestionGroupDetail(asset, group, {
  groupId = String(group?.groupId || ''), baseDir, analysis = null,
} = {}) {
  const card = buildPaperAssetQuestionGroupCard(
    asset,
    group,
    (analysis ?? getPaperSurfaceAnalysisAvailabilityByGroupId()).get(groupId),
    EMPTY_DRAFT_CONTEXT,
    { promoted: false, groupId, baseDir },
  )
  const baseDetail = {
    ...card,
    canEdit: false,
    instruction: '',
    note: '',
    sourceDetail: {
      id: null,
      publisher: String(asset?.paper?.source || '').trim(),
      originalUrl: '',
      fileRef: '',
      note: '',
    },
    passage: {
      id: null,
      title: card.passageTitle,
      materialText: '',
      summary: card.summary,
      theme: '',
      discourseType: '',
      wordCount: null,
      note: '',
    },
    questions: [],
    readingParseResult: null,
    readingVerifyResult: null,
    clozeParseResult: null,
    grammarParseResult: null,
    sevenChoicesParseResult: null,
  }
  return applyPaperAssetToQuestionGroupDetail(baseDetail, asset, group, [])
}

export function getOfflineQuestionGroupDetail(id) {
  if (hasPublicationRequest()) throw new Error('Offline group resolution cannot run in a request')
  return getQuestionGroupDetail(id)
}

export function getQuestionGroupDetail(id, boundSource = null) {
  return withQuestionGroupWorkset(null, (workset, db) => readQuestionGroupDetail(id, boundSource, workset, db))
}

function readQuestionGroupDetail(id, boundSource, workset, db) {
  if (boundSource) {
    const { paperId } = boundSource
    const { sealed, row } = boundPublicationPaths(paperAssetsDir, boundSource, requestPublicationReader() || createPublicationReader(db))
    workset.assertPublicationCoverage(paperId, row)
    const publicationSource = immutablePublicationSourceForConsumption(boundSource)
    if (!publicationSource) throw publicationNotFound()
    const representation = loadPublicationBoundSourceAssetRepresentation({
      versionDir: sealed.baseDir, publicationSource,
      allowMaterialization: true, sealedDocxOnly: true,
      label: 'Canonical teacher group source', reject(message) { throw new Error(message) },
    })
    let detail
    if (representation.kind === 'docx_source' || representation.kind === 'source_materialization') {
      detail = canonicalConsumptionPrintPayload(boundSource, paperId, new Map(Object.entries(publicationSource.answers))).details.get(id)
    } else {
      const asset = representation.asset
      const group = asset?.content?.groups?.[id]
      if (asset?.paper?.paperId !== paperId || !group) throw publicationNotFound()
      const analysis = hasPublicationRequest()
        ? paperSurfaceAnalysisAvailability.getForRepresentations([{ sourceAsset: asset, baseDir: sealed.baseDir }]) : null
      detail = buildPaperAssetOnlyQuestionGroupDetail(asset, group, { groupId: id, baseDir: sealed.baseDir, analysis })
    }
    if (!detail) throw publicationNotFound()
    const corrections = answerCorrectionsByQuestion(readPublishedAnswerCorrections({ db, consumption: boundSource }))
    for (const question of detail.questions) {
      question.answer = effectiveAnswer(corrections, question.id, Object.hasOwn(publicationSource.answers, question.id) ? publicationSource.answers[question.id] : '')
      if (OBJECTIVE_PRINT_GROUP_TYPES.has(detail.groupType) && !question.answer?.trim()) {
        throw new Error(`绑定版本缺少题目答案：${question.id}`)
      }
    }
    return detail
  }
  const detail = workset.sources([id]).get(id)
  if (workset.hidden(id)) return null
  const paperAssetMatch = workset.resolve([id]).get(id)
  if (paperAssetMatch?.identityConflict) return null
  if (!detail) {
    if (!paperAssetMatch) return null
    const analysis = hasPublicationRequest()
      ? paperSurfaceAnalysisAvailability.getForRepresentations([paperAssetMatch.evidence]) : null
    return attachCanonicalPaperAvailability(db, [
      buildPaperAssetOnlyQuestionGroupDetail(paperAssetMatch.asset, paperAssetMatch.group,
        { groupId: id, baseDir: paperAssetMatch.evidence.baseDir, analysis }),
    ], EMPTY_DRAFT_CONTEXT, false, paperAssetMatch.paperId, paperAssetMatch.evidence)[0]
  }
  const [card] = projectQuestionGroupCards(db, workset, workset.cardRows([id]), EMPTY_DRAFT_CONTEXT, { scoped: true })

  const questions = db
    .prepare(
      `
      SELECT
        id,
        question_no,
        question_type,
        stem,
        answer,
        explanation,
        difficulty,
        ai_difficulty_score,
        teacher_difficulty,
        difficulty_override_reason,
        difficulty_override_note,
        difficulty_tagged_at,
        score,
        display_order,
        note
      FROM questions
      WHERE group_id = ?
      ORDER BY display_order, question_no
      `,
    )
    .all(id)

  const optionsByQuestion = new Map()
  if (!paperAssetMatch) {
    for (const batch of sqliteBatches(questions.map(question => question.id), workset.batchSize)) {
      const options = db.prepare(`
        SELECT id, question_id, label, content, display_order
        FROM options WHERE question_id IN (${placeholders(batch)})
        ORDER BY display_order, label
      `).all(...batch)
      for (const option of options) {
        if (!optionsByQuestion.has(option.question_id)) optionsByQuestion.set(option.question_id, [])
        optionsByQuestion.get(option.question_id).push(option)
      }
    }
  }
  const readingParseResult = getSavedReadingParseResult(db, id)
  const readingVerifyResult = getSavedReadingVerifyResult(db, id)
  const grammarParseResult = getSavedGrammarParseResult(db, id)
  const clozeParseResult = getSavedClozeParseResult(db, id)
  const sevenChoicesParseResult = getSavedSevenChoicesParseResult(db, id)

  const baseDetail = {
    ...card,
    canEdit: true,
    instruction: detail.instruction,
    note: detail.group_note || '',
    sourceDetail: {
      id: detail.source_id,
      publisher: detail.publisher || '',
      originalUrl: detail.original_url || '',
      fileRef: detail.file_ref || '',
      note: detail.source_note || '',
    },
    passage: {
      id: detail.passage_id,
      title: card.passageTitle,
      materialText: detail.material_text || '',
      summary: card.summary,
      theme: detail.theme || '',
      discourseType: detail.discourse_type || '',
      wordCount: detail.word_count || null,
      note: detail.passage_note || '',
    },
    questions: paperAssetMatch ? [] : questions.map(question => rowToQuestionDetail(question, optionsByQuestion.get(question.id))),
    readingParseResult,
    readingVerifyResult,
    clozeParseResult,
    grammarParseResult,
    sevenChoicesParseResult,
  }
  if (paperAssetMatch) {
    return attachCanonicalPaperAvailability(db, [
      applyPaperAssetToQuestionGroupDetail(baseDetail, paperAssetMatch.asset, paperAssetMatch.group, questions),
    ], EMPTY_DRAFT_CONTEXT, false, paperAssetMatch.paperId, paperAssetMatch.evidence)[0]
  }
  return { ...baseDetail, canonicalPaperId: null, canonicalPublishedAt: null, paperUnavailableReason: '完整卷面尚未就绪' }
}

function rowToQuestionDetail(question, options = []) {
  return {
    id: question.id,
    questionNo: question.question_no,
    questionType: question.question_type,
    stem: question.stem,
    answer: question.answer,
    explanation: question.explanation,
    difficulty: question.difficulty,
    aiDifficultyScore: question.ai_difficulty_score ?? null,
    teacherDifficulty: question.teacher_difficulty ?? null,
    difficultyOverrideReason: question.difficulty_override_reason || '',
    difficultyOverrideNote: question.difficulty_override_note || '',
    difficultyTaggedAt: question.difficulty_tagged_at || '',
    score: question.score,
    displayOrder: question.display_order,
    note: question.note || '',
    options: options.map((option) => ({
      id: option.id,
      label: option.label,
      content: option.content,
      displayOrder: option.display_order,
    })),
  }
}

function getQuestionDetailById(db, questionId) {
  const question = db
    .prepare(
      `
      SELECT
        id,
        question_no,
        question_type,
        stem,
        answer,
        explanation,
        difficulty,
        ai_difficulty_score,
        teacher_difficulty,
        difficulty_override_reason,
        difficulty_override_note,
        difficulty_tagged_at,
        score,
        display_order,
        note
      FROM questions
      WHERE id = ?
      `,
    )
    .get(questionId)
  if (!question) return null

  const options = db
    .prepare(
      `
      SELECT id, label, content, display_order
      FROM options
      WHERE question_id = ?
      ORDER BY display_order, label
      `,
    )
    .all(questionId)

  return rowToQuestionDetail(question, options)
}

export function saveQuestionDifficultyRating(questionId, input) {
  // Paper-local listening IDs repeat across papers; only a paper-scoped bank ID names one row.
  if (String(questionId).startsWith('question:listening:')) {
    throw new Error('Listening questions need the paper-scoped bank question ID')
  }
  const db = openDatabase({ readOnly: false })
  try {
    const question = db
      .prepare(
        `
        SELECT id, ai_difficulty_score
        FROM questions
        WHERE id = ?
        `,
      )
      .get(questionId)
    if (!question) return null

    const inputAiDifficultyScore = normalizeAiDifficultyScore(input?.aiDifficultyScore || input?.ai_difficulty_score)
    const validationQuestion = {
      ...question,
      ai_difficulty_score: question.ai_difficulty_score ?? inputAiDifficultyScore,
    }
    const payload = normalizeTeacherDifficultyPayload(input, validationQuestion)
    db.prepare(
      `
      UPDATE questions
      SET
        ai_difficulty_score = COALESCE(ai_difficulty_score, ?),
        teacher_difficulty = ?,
        difficulty_override_reason = ?,
        difficulty_override_note = ?,
        difficulty_tagged_at = CASE WHEN ? IS NULL THEN NULL ELSE datetime('now') END
      WHERE id = ?
      `,
    ).run(
      inputAiDifficultyScore,
      payload.teacherDifficulty,
      payload.difficultyOverrideReason,
      payload.difficultyOverrideNote,
      payload.teacherDifficulty,
      questionId,
    )

    return getQuestionDetailById(db, questionId)
  } finally {
    db.close()
  }
}

function readJsonBody(request, { maxBytes = 1_000_000 } = {}) {
  return readJsonRouteBody(request, { maxBytes })
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required`)
  }

  return value.trim()
}

function optionalString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function requiredEnum(value, allowed, label) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`${label} is invalid`)
  }

  return value
}

function nullableIntegerInRange(value, min, max, label) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${label} is invalid`)
  }
  return number
}

function mapAiDifficultyScoreToFive(value) {
  const score = nullableIntegerInRange(value, 1, 10, 'AI difficulty score')
  if (score === null) return null
  if (score <= 2) return 1
  if (score <= 3) return 2
  if (score <= 6) return 3
  if (score <= 8) return 4
  return 5
}

function normalizeAiDifficultyScore(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1 || number > 10) return null
  return number
}

const TEACHER_DIFFICULTY_REASONS = new Set([
  'vocab',
  'syntax',
  'location',
  'abstractness',
  'distractor',
  'topic',
  'other',
])

function normalizeTeacherDifficultyPayload(input, question) {
  const teacherDifficulty = nullableIntegerInRange(input?.teacherDifficulty, 1, 5, 'teacherDifficulty')
  const rawReason = optionalString(input?.difficultyOverrideReason || input?.reason)
  const difficultyOverrideReason = rawReason && TEACHER_DIFFICULTY_REASONS.has(rawReason) ? rawReason : ''
  const difficultyOverrideNote = safeTruncate(optionalString(input?.difficultyOverrideNote || input?.note), 500)

  if (rawReason && !difficultyOverrideReason) {
    throw new Error('difficultyOverrideReason is invalid')
  }

  if (teacherDifficulty === null) {
    return {
      teacherDifficulty: null,
      difficultyOverrideReason: '',
      difficultyOverrideNote: '',
    }
  }

  const aiBucket = mapAiDifficultyScoreToFive(question?.ai_difficulty_score)
  if (aiBucket !== null && aiBucket !== teacherDifficulty && !difficultyOverrideReason) {
    throw new Error('老师确认难度偏离 AI 建议档位时，需要选择偏差原因。')
  }

  return {
    teacherDifficulty,
    difficultyOverrideReason,
    difficultyOverrideNote,
  }
}

function normalizeTags(value) {
  const rawTags = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，、\n]/)
      : []

  return Array.from(new Set(rawTags.map((tag) => String(tag).trim()).filter(Boolean))).slice(0, 12)
}

function normalizeDraftText(text) {
  return String(text || '')
    .replace(/\\n/g, '\n')
    .replace(/\r\n?/g, '\n')
    .replace(/<\/?w:[^>]*>/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t]+/g, ' ')
    .replace(/[ ]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function cleanDraftText(text) {
  return normalizeDraftText(text).replace(/[^\S\u3000]+\n/g, '\n').replace(/\n[^\S\u3000]+/g, '\n').trim()
}

function normalizeAnswerValue(value) {
  return cleanDraftText(value)
    .replace(/^[：:，,。．.\s]+/, '')
    .replace(/[。．.\s]+$/, '')
    .trim()
}

function normalizeOptions(value) {
  const rawOptions = Array.isArray(value) ? value : []

  return rawOptions
    .map((option, index) => {
      const optionInput = option && typeof option === 'object' ? option : {}
      return {
        label: optionalString(optionInput.label) || String.fromCharCode(65 + index),
        content: optionalString(optionInput.content),
      }
    })
    .filter((option) => option.content)
    .slice(0, 12)
}

function normalizeQuestions(input, fallbackDifficulty, fallbackScore) {
  const rawQuestions = Array.isArray(input.questions) ? input.questions : []
  const questions = rawQuestions
    .map((question, index) => {
      const questionInput = question && typeof question === 'object' ? question : {}

      return {
        questionNo: optionalString(questionInput.questionNo) || String(index + 1),
        questionType: optionalString(questionInput.questionType) || optionalString(input.questionType) || '待分类',
        stem: optionalString(questionInput.stem),
        answer: optionalString(questionInput.answer),
        explanation: optionalString(questionInput.explanation),
        difficulty: requiredEnum(questionInput.difficulty || fallbackDifficulty, ['low', 'medium', 'high'], 'question difficulty'),
        score: Math.max(0, Number.isFinite(Number(questionInput.score)) ? Number(questionInput.score) : fallbackScore),
        note: optionalString(questionInput.note),
        options: normalizeOptions(questionInput.options),
      }
    })
    .filter((question) => question.stem)
    .slice(0, 99)

  if (questions.length > 0) return questions

  return [
    {
      questionNo: '1',
      questionType: optionalString(input.questionType) || '待分类',
      stem: requiredString(input.questionStem, 'questionStem'),
      answer: optionalString(input.answer),
      explanation: optionalString(input.explanation),
      difficulty: fallbackDifficulty,
      score: fallbackScore,
      note: '',
      options: normalizeOptions(input.options),
    },
  ]
}

function upsertQuestionGroupTags(db, groupId, tags, input = {}) {
  db.prepare("DELETE FROM tag_links WHERE target_type = 'question_group' AND target_id = ?").run(groupId)

  for (const tagName of tags) {
    let tag = db.prepare('SELECT id FROM tags WHERE name = ?').get(tagName)

    if (!tag) {
      const tagId = `tag-${randomUUID()}`
      db.prepare(
        `
        INSERT INTO tags (id, name, category, description, is_active)
        VALUES (?, ?, ?, ?, 1)
        `,
      ).run(tagId, tagName, optionalString(input.tagCategory) || '教师标签', '')
      tag = { id: tagId }
    }

    db.prepare(
      `
      INSERT OR IGNORE INTO tag_links (id, tag_id, target_type, target_id)
      VALUES (?, ?, 'question_group', ?)
      `,
    ).run(`tl-${randomUUID()}`, tag.id, groupId)
  }
}

function insertQuestionRows(db, groupId, questions, requestedQuestionCount, difficulty, defaultScore) {
  const insertQuestion = db.prepare(
    `
    INSERT INTO questions (id, group_id, question_no, question_type, stem, answer, explanation, difficulty, score, display_order, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  )
  const insertOption = db.prepare(
    `
    INSERT INTO options (id, question_id, label, content, display_order)
    VALUES (?, ?, ?, ?, ?)
    `,
  )

  questions.forEach((question, index) => {
    const questionId = `q-${randomUUID()}`
    insertQuestion.run(
      questionId,
      groupId,
      question.questionNo,
      question.questionType,
      question.stem,
      question.answer,
      question.explanation,
      question.difficulty,
      question.score,
      index + 1,
      question.note,
    )

    question.options.forEach((option, optionIndex) => {
      insertOption.run(`opt-${randomUUID()}`, questionId, option.label, option.content, optionIndex + 1)
    })
  })

  for (let index = questions.length + 1; index <= requestedQuestionCount; index += 1) {
    insertQuestion.run(
      `q-${randomUUID()}`,
      groupId,
      String(index),
      '待录入',
      `待录入题干 ${index}`,
      '',
      '',
      difficulty,
      defaultScore,
      index,
      '录题页自动生成的占位小题。',
    )
  }
}

function normalizeQuestionGroupPayload(input) {
  const sourceType = requiredEnum(input.sourceType, ['real_exam', 'mock_exam', 'self_made', 'other'], 'sourceType')
  const groupType = requiredEnum(
    input.groupType,
    ['reading', 'cloze', 'seven_choices', 'grammar_cloze', 'writing', 'continuation', 'listening', 'other'],
    'groupType',
  )
  const difficulty = requiredEnum(input.difficulty, ['low', 'medium', 'high'], 'difficulty')
  const year = Number(input.year)

  if (!Number.isInteger(year) || year < 1900 || year > 2100) {
    throw new Error('year is invalid')
  }

  const defaultScore = Math.max(0, Number(input.defaultScore || 0))
  const questions = normalizeQuestions(input, difficulty, defaultScore)
  const parsedQuestionCount = Number(input.questionCount)
  const requestedQuestionCount = Math.max(
    questions.length,
    Number.isFinite(parsedQuestionCount) ? Math.max(1, Math.min(99, Math.trunc(parsedQuestionCount))) : questions.length,
  )

  return {
    sourceType,
    groupType,
    difficulty,
    year,
    defaultScore,
    questions,
    requestedQuestionCount,
    tags: normalizeTags(input.tags),
  }
}

function createQuestionGroup(input) {
  const { sourceType, groupType, difficulty, year, defaultScore, questions, requestedQuestionCount, tags } =
    normalizeQuestionGroupPayload(input)
  const sourceId = `src-${randomUUID()}`
  const passageId = `passage-${randomUUID()}`
  const groupId = `g-${randomUUID()}`
  const db = openDatabase({ readOnly: false })

  try {
    db.exec('BEGIN')

    db.prepare(
      `
      INSERT INTO sources (id, source_type, year, region, paper_name, section, note)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      sourceId,
      sourceType,
      year,
      requiredString(input.region, 'region'),
      requiredString(input.paperName, 'paperName'),
      requiredString(input.section, 'section'),
      optionalString(input.sourceNote),
    )

    db.prepare(
      `
      INSERT INTO passages (id, source_id, title, material_text, summary, theme, discourse_type, difficulty, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      passageId,
      sourceId,
      requiredString(input.passageTitle, 'passageTitle'),
      optionalString(input.materialText),
      requiredString(input.summary, 'summary'),
      optionalString(input.theme),
      optionalString(input.discourseType),
      difficulty,
      optionalString(input.passageNote),
    )

    db.prepare(
      `
      INSERT INTO question_groups (id, passage_id, group_type, title, instruction, display_order, default_score, difficulty, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      groupId,
      passageId,
      groupType,
      requiredString(input.groupTitle, 'groupTitle'),
      optionalString(input.instruction),
      1,
      defaultScore,
      difficulty,
      optionalString(input.groupNote),
    )

    insertQuestionRows(db, groupId, questions, requestedQuestionCount, difficulty, defaultScore)
    upsertQuestionGroupTags(db, groupId, tags, input)

    const [created] = selectQuestionGroupCards(db, 'WHERE id = ?', [groupId])
    db.exec('COMMIT')
    return created
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // Ignore rollback failures so the original error can be reported.
    }
    throw error
  } finally {
    db.close()
  }
}

function updateQuestionGroup(id, input) {
  const { sourceType, groupType, difficulty, year, defaultScore, questions, requestedQuestionCount, tags } =
    normalizeQuestionGroupPayload(input)
  const db = openDatabase({ readOnly: false })

  try {
    const existing = db
      .prepare(
        `
        SELECT
          qg.id AS group_id,
          qg.passage_id,
          qg.note AS group_note,
          p.source_id,
          p.note AS passage_note,
          s.region AS source_region,
          s.note AS source_note
        FROM question_groups qg
        JOIN passages p ON p.id = qg.passage_id
        JOIN sources s ON s.id = p.source_id
        WHERE qg.id = ?
        `,
      )
      .get(id)

    if (!existing) return null

    db.exec('BEGIN')

    db.prepare(
      `
      UPDATE sources
      SET source_type = ?, year = ?, region = ?, paper_name = ?, section = ?, note = ?, updated_at = datetime('now')
      WHERE id = ?
      `,
    ).run(
      sourceType,
      year,
      // The editor shows the region through displayPaperRegion, so a stored
      // import note reaches it as ''. It then leaves region out, and the
      // stored value stays byte-for-byte as it was.
      input.region === undefined ? existing.source_region : requiredString(input.region, 'region'),
      requiredString(input.paperName, 'paperName'),
      requiredString(input.section, 'section'),
      input.sourceNote === undefined ? existing.source_note || '' : optionalString(input.sourceNote),
      existing.source_id,
    )

    db.prepare(
      `
      UPDATE passages
      SET title = ?, material_text = ?, summary = ?, theme = ?, discourse_type = ?, difficulty = ?, note = ?, updated_at = datetime('now')
      WHERE id = ?
      `,
    ).run(
      requiredString(input.passageTitle, 'passageTitle'),
      optionalString(input.materialText),
      requiredString(input.summary, 'summary'),
      optionalString(input.theme),
      optionalString(input.discourseType),
      difficulty,
      input.passageNote === undefined ? existing.passage_note || '' : optionalString(input.passageNote),
      existing.passage_id,
    )

    db.prepare(
      `
      UPDATE question_groups
      SET group_type = ?, title = ?, instruction = ?, default_score = ?, difficulty = ?, note = ?, updated_at = datetime('now')
      WHERE id = ?
      `,
    ).run(
      groupType,
      requiredString(input.groupTitle, 'groupTitle'),
      optionalString(input.instruction),
      defaultScore,
      difficulty,
      input.groupNote === undefined ? existing.group_note || '' : optionalString(input.groupNote),
      id,
    )

    db.prepare('DELETE FROM questions WHERE group_id = ?').run(id)
    insertQuestionRows(db, id, questions, requestedQuestionCount, difficulty, defaultScore)
    upsertQuestionGroupTags(db, id, tags, input)

    const [updated] = selectQuestionGroupCards(db, 'WHERE id = ?', [id])
    db.exec('COMMIT')
    return updated
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // Ignore rollback failures so the original error can be reported.
    }
    throw error
  } finally {
    db.close()
  }
}

function deleteQuestionGroup(id) {
  const db = openDatabase({ readOnly: false })

  try {
    const [group] = db
      .prepare(
        `
        SELECT qg.id, p.source_id
        FROM question_groups qg
        JOIN passages p ON p.id = qg.passage_id
        WHERE qg.id = ?
        `,
      )
      .all(id)

    if (!group) return null

    db.exec('PRAGMA foreign_keys = ON')
    db.exec('BEGIN')
    db.prepare("DELETE FROM tag_links WHERE target_type = 'question_group' AND target_id = ?").run(id)
    db.prepare('DELETE FROM paper_items WHERE item_type = ? AND item_id = ?').run('question_group', id)
    db.prepare('DELETE FROM sources WHERE id = ?').run(group.source_id)
    db.exec('COMMIT')
    return { id }
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw error
  } finally {
    db.close()
  }
}

function createPaperSet(input) {
  const title = requiredString(input.title, 'title')
  const items = Array.isArray(input.items) ? input.items : []
  const existingId = optionalString(input.id) || null

  if (items.length === 0) {
    throw new Error('items are required')
  }

  const db = openDatabase({ readOnly: false })
  const paperSetId = existingId || `paper-${randomUUID()}`
  let totalQuestions = 0
  let totalScore = 0

  try {
    db.exec('BEGIN')

    if (existingId) {
      const [existing] = db.prepare('SELECT id FROM paper_sets WHERE id = ?').all(existingId)
      if (!existing) {
        throw new Error(`Paper set not found: ${existingId}`)
      }

      db.prepare('DELETE FROM paper_items WHERE paper_set_id = ?').run(existingId)

      db.prepare(
        `
        UPDATE paper_sets
        SET title = ?, student_version_title = ?, teacher_version_title = ?, description = ?, updated_at = datetime('now')
        WHERE id = ?
        `,
      ).run(title, `${title}（学生版）`, `${title}（教师版）`, optionalString(input.description), existingId)
    } else {
      db.prepare(
        `
        INSERT INTO paper_sets (id, title, set_type, student_version_title, teacher_version_title, description)
        VALUES (?, ?, 'training', ?, ?, ?)
        `,
      ).run(paperSetId, title, `${title}（学生版）`, `${title}（教师版）`, optionalString(input.description))
    }

    const insertItem = db.prepare(
      `
      INSERT INTO paper_items (id, paper_set_id, item_type, item_id, display_order, score_override, section_title, note)
      VALUES (?, ?, 'question_group', ?, ?, ?, ?, ?)
      `,
    )

    items.forEach((item, index) => {
      const itemInput = item && typeof item === 'object' ? item : {}
      const questionGroupId = requiredString(itemInput.questionGroupId, 'questionGroupId')
      const [card] = selectQuestionGroupCards(db, 'WHERE id = ?', [questionGroupId])

      if (!card) {
        throw new Error(`questionGroupId not found: ${questionGroupId}`)
      }

      const score = Math.max(0, Number.isFinite(Number(itemInput.score)) ? Number(itemInput.score) : card.defaultScore)
      totalQuestions += card.questionCount
      totalScore += score * card.questionCount

      insertItem.run(
        `paper-item-${randomUUID()}`,
        paperSetId,
        questionGroupId,
        index + 1,
        score,
        optionalString(itemInput.sectionTitle),
        optionalString(itemInput.note),
      )
    })

    // Write layout_json only if explicitly provided in input
    if (Object.prototype.hasOwnProperty.call(input, 'layout')) {
      const layoutJson = input.layout ? JSON.stringify(input.layout) : null
      db.prepare('UPDATE paper_sets SET layout_json = ? WHERE id = ?').run(layoutJson, paperSetId)
    }

    db.exec('COMMIT')

    return {
      id: paperSetId,
      title,
      itemCount: items.length,
      totalQuestions,
      totalScore,
    }
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // Ignore rollback failures so the original error can be reported.
    }
    throw error
  } finally {
    db.close()
  }
}

function rowToPaperSetSummary(row) {
  return {
    id: row.id,
    title: row.title,
    itemCount: row.item_count,
    totalQuestions: row.total_questions,
    totalScore: row.total_score,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function selectPaperSetSummaries(db, whereClause = '', params = []) {
  const hiddenGroups = [...(requestPublicationReader()?.hiddenGroups || [])]
  return db
    .prepare(
      `
      SELECT
        ps.id,
        ps.title,
        ps.created_at,
        ps.updated_at,
        COUNT(pi.id) AS item_count,
        COALESCE(SUM(
          CASE
            WHEN pi.item_type = 'question_group' THEN card.question_count
            ELSE 1
          END
        ), 0) AS total_questions,
        COALESCE(SUM(
          CASE
            WHEN pi.item_type = 'question_group' THEN card.question_count * COALESCE(pi.score_override, card.default_score)
            ELSE COALESCE(pi.score_override, 0)
          END
        ), 0) AS total_score
      FROM paper_sets ps
      LEFT JOIN paper_items pi ON pi.paper_set_id = ps.id
      LEFT JOIN v_question_group_cards card ON card.id = pi.item_id AND pi.item_type = 'question_group'
      ${whereClause}
      ${whereClause ? 'AND' : 'WHERE'} NOT EXISTS (
        SELECT 1 FROM paper_items pi2 LEFT JOIN questions q ON pi2.item_type = 'question' AND q.id = pi2.item_id
        WHERE pi2.paper_set_id = ps.id AND COALESCE(q.group_id, pi2.item_id) IN (SELECT value FROM json_each(?))
      )
      GROUP BY ps.id, ps.title, ps.created_at, ps.updated_at
      ORDER BY ps.updated_at DESC, ps.created_at DESC
      `,
    )
    .all(...params, JSON.stringify(hiddenGroups))
    .map(rowToPaperSetSummary)
}

function listPaperSets() {
  const db = openDatabase()

  try {
    return selectPaperSetSummaries(db)
  } finally {
    db.close()
  }
}

function getPaperSet(id) {
  const db = openDatabase()

  try {
    const [summary] = selectPaperSetSummaries(db, 'WHERE ps.id = ?', [id])
    if (!summary) return null

    // Read layout_json
    const [psRow] = db.prepare('SELECT layout_json FROM paper_sets WHERE id = ?').all(id)
    const rawLayoutJson = psRow?.layout_json || null

    const rows = db
      .prepare(
        `
        SELECT
          id,
          item_type,
          item_id,
          display_order,
          score_override,
          section_title,
          note
        FROM paper_items
        WHERE paper_set_id = ?
        ORDER BY display_order
        `,
      )
      .all(id)

    const items = rows.map((item) => {
      const [questionGroup] = selectQuestionGroupCards(db, 'WHERE id = ?', [item.item_id])

      return {
        id: item.id,
        itemType: item.item_type,
        itemId: item.item_id,
        displayOrder: item.display_order,
        score: Number.isFinite(Number(item.score_override))
          ? Number(item.score_override)
          : questionGroup?.defaultScore || 0,
        sectionTitle: item.section_title || '',
        note: item.note || '',
        questionGroup,
      }
    })

    // Sanitize layout against paper_items
    const { layout, layoutWarnings } = sanitizePaperSetLayout(rawLayoutJson, items)

    return {
      ...summary,
      items,
      layout,
      layoutWarnings,
    }
  } finally {
    db.close()
  }
}

function sanitizePaperSetLayout(rawLayoutJson, items) {
  const warnings = []
  if (!rawLayoutJson) return { layout: null, layoutWarnings: [] }

  let parsed
  try {
    parsed = JSON.parse(rawLayoutJson)
  } catch {
    return { layout: null, layoutWarnings: ['布局数据解析失败，已忽略'] }
  }

  if (!parsed || !Array.isArray(parsed.blocks)) {
    return { layout: null, layoutWarnings: [] }
  }

  // paper_items is authoritative for valid groups and scores
  const itemByGroupId = new Map(
    items.filter((i) => i.questionGroup).map((i) => [i.itemId, i])
  )

  // Filter blocks: keep section_header/page_break, keep valid question_group (first occurrence only), remove invalid/duplicate
  const sanitizedBlocks = []
  const seenGroupIds = new Set()

  for (const block of parsed.blocks) {
    if (block.type === 'section_header' || block.type === 'page_break') {
      sanitizedBlocks.push({
        ...block,
        id: block.id || `layout-block-${sanitizedBlocks.length + 1}`,
      })
    } else if (block.type === 'question_group' && block.questionGroupId) {
      if (seenGroupIds.has(block.questionGroupId)) {
        warnings.push(`布局中题组 ${block.questionGroupId} 重复出现，已移除多余块`)
        continue
      }
      const item = itemByGroupId.get(block.questionGroupId)
      if (item) {
        // Use paper_items score as authority, not layout_json stale score
        sanitizedBlocks.push({ ...block, id: block.id || `block-${item.itemId}`, score: item.score })
        seenGroupIds.add(block.questionGroupId)
      } else {
        warnings.push(`布局中题组 ${block.questionGroupId} 已不存在，已移除`)
      }
    }
  }

  // Append missing groups from paper_items
  for (const item of items) {
    if (item.questionGroup && !seenGroupIds.has(item.itemId)) {
      sanitizedBlocks.push({
        id: `block-${item.itemId}`,
        type: 'question_group',
        questionGroupId: item.itemId,
        score: item.score,
      })
      warnings.push(`题组「${item.questionGroup.title || item.itemId}」不在布局中，已追加到末尾`)
    }
  }

  return {
    layout: {
      blocks: sanitizedBlocks,
      questionNumberStart: Number.isInteger(parsed.questionNumberStart) && parsed.questionNumberStart >= 1
        ? parsed.questionNumberStart
        : 1,
      printStyle: parsed.printStyle === 'handout' ? 'handout' : 'exam',
    },
    layoutWarnings: warnings,
  }
}

// Health check S9 (Owner 2026-12-09): the server never holds a model key. AI question
// search, AI verify and the server-key fallback are gone; the owner-only curation tools
// run only with a key the owner pastes in for that request. Never read DEEPSEEK_API_KEY.
const DEEPSEEK_API_KEY = ''
// cut m0-5-ai-daily-limit: override hook so verify scripts can spawn the real server
// and point its DeepSeek out-station at a local mock HTTP server instead of the real
// DeepSeek endpoint (mirrors the existing LOCAL_QWEN_CHAT_API_URL env-override
// convention below). Production always uses the real URL — no env var is set outside tests.
const DEEPSEEK_API_URL = process.env.DEEPSEEK_API_URL || 'https://api.deepseek.com/chat/completions'
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4-flash'
const DEEPSEEK_HTTP_RETRY_COUNT = Number(process.env.DEEPSEEK_HTTP_RETRY_COUNT || 1)
const DEEPSEEK_HTTP_RETRY_DELAY_MS = Number(process.env.DEEPSEEK_HTTP_RETRY_DELAY_MS || 800)
const LOCAL_QWEN_CHAT_API_URL = process.env.LOCAL_QWEN_CHAT_API_URL || 'http://127.0.0.1:8791/v1/chat/completions'
const LOCAL_QWEN_CHAT_MODEL = process.env.LOCAL_QWEN_CHAT_MODEL || 'qwen3-8b-local'
const LOCAL_QWEN_CHAT_TIMEOUT_MS = Number(process.env.LOCAL_QWEN_CHAT_TIMEOUT_MS || 90000)
const LOCAL_QWEN_PROVIDER = 'qwen-local'
const QUESTION_BANK_ENABLE_LOCAL_QWEN = process.env.QUESTION_BANK_ENABLE_LOCAL_QWEN === '1'
const SYNONYM_DIFFICULTY_KNOWLEDGE_PATH = path.join(
  rootDir,
  'knowledge',
  'synonym-difficulty',
  'synonym_difficulty_cards.v1.json',
)
const DEEPSEEK_MODEL_ALIASES = {
  'deepseek-v4-pro': 'deepseek-v4-pro',
  'deepseek-v4-flash': 'deepseek-v4-flash',
}

// cut m0-5-ai-daily-limit (C9): snapshot path is env-overridable so verify scripts can
// point it at a throwaway temp file (same hermeticity convention as QUESTION_BANK_DB /
// USER_DATA_DB above). Production always uses server/logs/ai-daily-usage.json.
const aiDailyUsageSnapshotPath =
  process.env.AI_DAILY_USAGE_SNAPSHOT_PATH || path.join(rootDir, 'server', 'logs', 'ai-daily-usage.json')
const aiDailyLimitCounter = createDailyLimitCounter({
  limit: resolveDailyLimit(process.env.AI_DAILY_REQUEST_LIMIT),
  snapshotPath: aiDailyUsageSnapshotPath,
})

const completionRunner = createCompletionRunner({
  elapsedMs,
  DEEPSEEK_API_URL,
  DEFAULT_DEEPSEEK_MODEL,
  DEEPSEEK_HTTP_RETRY_COUNT,
  DEEPSEEK_HTTP_RETRY_DELAY_MS,
  DEEPSEEK_MODEL_ALIASES,
  LOCAL_QWEN_CHAT_API_URL,
  LOCAL_QWEN_CHAT_MODEL,
  LOCAL_QWEN_CHAT_TIMEOUT_MS,
  LOCAL_QWEN_PROVIDER,
  DEEPSEEK_API_KEY,
  dailyLimitCounter: aiDailyLimitCounter,
})
const {
  normalizeDeepSeekModel,
  describeKeySource,
  callLocalQwenCompletion,
  callDeepSeekWithFallback,
} = completionRunner
const synonymDifficultyImplementation = createSynonymDifficultyImplementation({
  optionalString,
  clamp01,
  normalizeAnswerValue,
  isEntityPurposeMentionStem,
  callLocalQwenCompletion,
  getQuestionGroupDetail,
  elapsedMs,
  knowledgePath: SYNONYM_DIFFICULTY_KNOWLEDGE_PATH,
  LOCAL_QWEN_CHAT_MODEL,
  LOCAL_QWEN_PROVIDER,
  QUESTION_BANK_ENABLE_LOCAL_QWEN,
})
const { generateSynonymDifficultyByQuestionGroup: generateSynonymDifficultyByQuestionGroupImpl } =
  synonymDifficultyImplementation
// Hoisted forwarding wrapper: serverContext (defined at module top, before this factory call)
// references generateSynonymDifficultyByQuestionGroup via property shorthand, and the sibling
// question-group handlers it lists are all hoisted `async function` declarations. Keeping this a
// hoisted wrapper (delegating to the H5-K factory impl) preserves that shape and avoids a TDZ on
// the serverContext literal, while the heavy classifier logic now lives in the extracted module.
async function generateSynonymDifficultyByQuestionGroup(questionGroupId, input = {}) {
  return generateSynonymDifficultyByQuestionGroupImpl(questionGroupId, input)
}
const DEEPSEEK_READING_PARSE_PROMPT = `你是英语阅读题教学与阅卷助理。按以下结构化流程输出，不要 markdown 代码块：

定义：
1. 同义替换：意思一样，形式和句式不一样的表述。
2. 关键词：题目与原文语义一致或形式一致的核心词。
3. 定位句：原文中含有“关键词最多”、最能回答题设的句子。
4. 答案句：直接可用于解答该题的原文句子。
5. 重要词块：有助于理解题目和对比选项的词汇/短语。
6. 大多数题为细节理解题。

1) 先判断每道题的三轴标签（优先）：
- surfaceQuestion：题面题型，说明题干在问什么。
  枚举只能从以下选择：
  single_detail_normal（单细节普通类）；
  multi_detail_learn_from（learn from / 多细节选项回文验证）；
  why_did（问人物/机构为什么做某事）；
  word_meaning（猜词/短语/指代含义）；
  paragraph_main_idea（段落主旨）；
  passage_main_idea（文章主旨/标题）；
  writing_technique（写作手法/作者如何展开）；
  paragraph_function（段落功能）；
  author_purpose（作者写作目的）；
  attitude_tone（态度语气）；
  inference_general（普通推断）；
  example_function（例子/引用/人物/地点/数字的功能）；
  adjective_summary（一个或两个形容词压缩一段描述）；
  abstract_phrase_summary（抽象名词短语概括具体描述，如 low barrier to entry）。
- answeringMove：学生实际做题动作，枚举只能从以下选择：
  direct_locating（直接定位）；
  option_backtracking（用选项回原文验证）；
  context_guessing（上下文猜词/指代）；
  coverage_test（段落/全文覆盖度检验）；
  function_to_argument（例子/段落服务哪个论点）；
  rhetorical_method_identification（识别举例、对比、类比、引用、数据等手法）；
  minimal_inference（从文本做最小逻辑推断）；
  description_to_adjective（把描述压缩为形容词）；
  multi_point_matching（多点细节整合匹配）；
  elimination（逐项排除）。
- synonymDifficulty：SOLO/T卡难点机制，说明这题真正难在哪里。

2) 逐题产出解析：
- 题号
- 题型
- 题目翻译
- 做题策略
- 定位句 + 定位句翻译
- 答案句（如与定位句不完全重合）
- 选项对比（需给出中英说明）
- 干扰项分类（每个选项都要标注）：
  0. 正确项：正确答案选项必须标0，不得标1/2/3
  1. 细节词误导：与关键词相关但偏离题意
  2. 无中生有：原文未提及
  3. 常识干扰：符合常识但与文本冲突
- 干扰项分析后给同义替换：原文表达 = 选项同义替换
- 同义替换难度评级：以 SOLO 层级为主轴，先判 SOLO，再在对应层级内选择 T1-T10，并给难度、学生卡点和讲评动作
- 六维难度画像：词汇负荷、语法负荷、信息跨度、推理/抽象跨度、干扰项迷惑性、话题抽象度
- 语言特征分析（1句）
- 答案

同义替换难度判断规则：
1. 必须先判 SOLO 层级，不要先按高阶思维分类；higherOrderThinking 只是副标签。
   - 单点类：一处原文证据即可支撑答案。
   - 多点类：两处及以上信息需要拼合，但不需要逻辑跳跃。
   - 关联类：需要判断信息之间的因果、功能、态度、主旨、论证关系。
   - 抽象拓展类：需要从具体事实或细节上升到抽象概念标签。
2. 在 SOLO 层级内选择 T1-T10：
   - 单点类：T1 直接词汇复现；T2 单句同义改写；T3 语境词义推断。
   - 多点类：T4 多点信息拼合。
   - 关联类：T5 主旨覆盖归纳；T6 隐含逻辑推断；T7 举例引用意图推断；T8 段落修辞功能判断；T9 态度立场判断。
   - 抽象拓展类：T10 抽象概念标签。
3. 高风险边界必须优先检查：
   - T2_T6：先问“原文说了没有？”原文已经说了这件事，只是换词/换句式，判 T2；原文没有直接说这件事，但给了足够信息让学生推出未说出的结论，判 T6。口诀：说了→T2；没说但能推→T6。
   - why difficult / why hard 边界：若题干问为什么困难/很难，而原文只是给出现象或例子，正确选项概括其底层原因（如 rooted in people's mind），必须判 T6，不得判纯 T2。
   - T5_T10：概括文章讲什么，T5；从具体内容上升到抽象概念标签，T10。
   - 标题题补充：surfaceQuestion 仍可为 passage_main_idea；但若正确标题是 “Why the Rush?” 这类省略式/反讽式疑问标题，把全文具体批评压缩成抽象标题，则 synonymDifficulty 判 T10，并标 T5_T10。
   - T3_T6：目标是重定义词义本身，T3；目标是推出词义之外的结论，T6。
   - word_meaning 强制口径：只要 surfaceQuestion.type=word_meaning，synonymDifficulty 默认必须判 T3 语境词义推断；不要因为目标词与选项可以同义替换就判 T2。只有选项与原文目标词完全原词复现时，才可判 T1。
   - writing_technique / paragraph_function 强制口径：只要题干问作者如何展开、如何呈现问题、段落如何组织或段落功能，synonymDifficulty 默认必须判 T8 段落修辞功能判断；不要因为正确选项是 "By giving examples"、"By comparison" 等短语就判 T2。
   - example_function 只用于题干问作者为什么提及/引用/举出某个例子、数字、人物、地点，或问该例子说明什么。若题干问某人/某群体 trying to do / intended to do / purpose / aim / goal，属于人物目的或行为目的，优先标 why_did 或 single_detail_normal，不得标 example_function。
   - coverage_test 强制口径：若 answeringMove=coverage_test，scope=paragraph/passage，则 surfaceQuestion.type 必须对应 paragraph_main_idea/passage_main_idea，不得标 single_detail_normal。
   - adjective_summary 强制口径：只要 surfaceQuestion.type=adjective_summary，不得判 T2/T3/T4。默认判 T10 抽象概念标签；只有当形容词为低抽象、客观性质，且证据集中在连续1-2句时，才可降为 T6，并必须加 T6_T10 与 reviewNeeded=true。
   - T4_T6：只是多处信息拼合，T4；拼合后还需建立逻辑关系，T6。
   - T7_T8：问具体例子/引用目的，T7；问整段展开方式或修辞功能，T8。
   - T6_T9：推断事实结论，T6；判断态度立场，T9。
   - T6_T10：从具体描述推出一个隐含事实结论，T6；把具体描述压缩成抽象类别、性质标签或概念短语，T10。若正确选项是 low barrier to entry 这类抽象名词短语，优先检查 T10。
   - T1_T2：原词复现，T1；同义改写，T2。
   - T2_T4：如果正确选项的两个并列概括词分别对应原文两句或两处信息，必须判 T4 多点信息拼合；不得因“无需推断”而判 T2。T2 只允许单句内同义改写。
4. 输出要求：
   - sourceExpression 必须完整照抄原文证据，不得缩写。
   - optionExpression 必须完整照抄正确选项，不得缩写。
   - reason 格式必须为：“{soloLevel} {cardId}：{证据说明}，因此是{name}。”
   - boundaryCheck 必须说明为什么不是最相近的另一个类型。
   - boundaryFlags 只能从以下枚举中选择：T1_T2, T2_T4, T2_T6, T3_T6, T4_T6, T5_T10, T6_T10, T7_T8, T6_T9。
   - reviewNeeded 规则：T9/T10 默认 true；T6/T8 且 confidence < 0.78 时 true；其他类型 confidence < 0.72 时 true。

六维难度画像规则：
1. finalScore 固定为 1-10 的整数；1-3=low，4-6=medium，7-10=high。
2. mainBlockers 只能从以下枚举中选择：vocab, syntax, distractor, abstraction, info_span, topic。
3. vocabLoad 关注“答案路径星词/高中词”，不是全文词频。高中星词越集中在答案证据、正确选项和同义替换桥梁，词汇负荷越高。
4. vocabLoad.blockerWords 的 role 只能从以下枚举选择：
   - semantic_bridge：连接原文和选项的同义替换桥梁词；
   - answer_key：正确选项核心词。只有抽象、低频且必须理解时才构成 high；
   - distractor_trap：干扰项中迷惑学生的词；
   - context_clue：看似难但上下文可猜，降低实际阻断。
5. vocabLoad.blockerWords 的 position 只能从以下枚举选择：answer_path, correct_option, distractor, question_stem, passage_background。
6. vocabLoad.level 判断：
   - high：有 semantic_bridge，或 answer_key 是抽象/低频且必须理解；
   - medium：只有普通 answer_key、distractor_trap 或 context_clue；
   - low：无 blockerWords。
   如果 passage 星词密度高，但 answerPath 和 options 都低，则 vocabLoad.level 不得高于 medium。
   若 vocabLoad.level=low，mainBlockers 不得包含 vocab。
   若 blockerWords 中有 semantic_bridge，vocabLoad.level 不得为 low。
   position=question_stem 的词优先考虑 context_clue，除非该词本身是答案判断的核心障碍。
   word_meaning（猜词题）中，题干划线目标词/目标短语本身不得作为 blockerWords，也不得因为目标词本身生而提高 vocabLoad.level；词汇负荷只评估上下文线索词、选项词和干扰项词。
7. adjective_summary 与 abstract_phrase_summary 边界：
   - adjective_summary：正确选项是一个或两个形容词，压缩人物/事件/经历/做法的性质。
   - abstract_phrase_summary：正确选项是抽象名词短语或概念短语，压缩一段具体描述。
   - adjective_summary 默认属于抽象评价压缩，不是普通同义替换；不得判 T2。若选项为 Tasteful/Revolutionary/Pragmatic 等评价性形容词，优先判 T10，并标 T6_T10。
   - adjective_summary 只有在形容词非常具体、客观，且证据集中在连续1-2句时，才允许判 T6；不得低于 T6。
   - 抽象标题压缩：正确选项若是省略式/反讽式疑问标题（如 Why the Rush?），且需要把全文多处具体内容压缩为标题含义，surfaceQuestion.type 用 passage_main_idea，但 synonymDifficulty.cardId 用 T10。
   - abstract_phrase_summary 默认优先检查 T10；只有当选项只是原文可直接推出的事实性结论，而非概念标签时，才降为 T6。
8. infoSpan 必须输出 level、source、evidence：
   - level 只能是 single_point, multi_point, cross_paragraph；
   - source 只能是 derived_from_t_card 或 overridden_by_evidence；
   - T卡可作为默认推导，但必须用原文证据确认；T6 不一定跨段，T5 段落主旨也不一定跨全文。
9. 多点细节整合规则：
   - 若正确选项包含两个并列概括词，且分别由原文两句或两处信息支撑，answeringMove 必须为 multi_point_matching，infoSpan 必须为 multi_point，synonymDifficulty 必须优先考虑 T4。
   - 若 locationSentence 或 answerSentence 中实际引用了两句，不能判 T2；T2 只适用于单句内同义改写。
   - 若原文目的句很明确，但正确选项用更高层表达概括该目的（如 share what would stick/rock/leaf → reflect on the journey），可保持 T2，但必须加 boundaryFlags: ["T2_T6"]，并在 boundaryCheck 说明存在轻微抽象跳跃。
10. evidence / evidenceSentence / sourceExpression / optionExpression 必须完整照抄原文或选项，不得缩写。

3) 全文脉络分析：
- 提炼核心框架（背景-问题-方法-结果-结论）；
- 输出可讲评的总分/过渡句。
- 同时输出 passageSummary：80字以内中文简介，用于题库卡片摘要；只概括篇章对象、核心内容和主题意义，不逐题解析。

最终只返回 JSON 对象：
{
  "passageSummary": "80字以内中文篇章简介",
  "articleAnalysis": {
    "framework": "背景-问题-方法-结果",
    "summary": "一句中文总结",
    "keyChunks": [
      { "chunk": "核心词块", "pos": "词性", "phonetic": "音标", "reason": "用途说明" }
    ]
  },
  "questions": [
    {
      "questionNo": "题号",
      "questionType": "细节理解题/主旨大意题/推理题/猜词题",
      "surfaceQuestion": {
        "type": "single_detail_normal/multi_detail_learn_from/why_did/word_meaning/paragraph_main_idea/passage_main_idea/writing_technique/paragraph_function/author_purpose/attitude_tone/inference_general/example_function/adjective_summary/abstract_phrase_summary",
        "scope": "word_or_phrase/sentence/paragraph/passage/example",
        "answeringMove": "direct_locating/option_backtracking/context_guessing/coverage_test/function_to_argument/rhetorical_method_identification/minimal_inference/description_to_adjective/multi_point_matching/elimination",
        "reason": "一句话说明为什么这样分类"
      },
      "questionTranslation": "中文翻译",
      "strategy": "对应题型策略简述",
      "locationSentence": "定位句（原文）",
      "locationSentenceTranslation": "定位句翻译",
      "answerSentence": "答案句（原文）",
      "answer": "A/B/C/D/E/F/G",
      "explanation": "中文完整解析（含题目翻译、定位、选项对比）",
      "distractorAnalysis": [
        { "option": "A", "type": "0/1/2/3", "reason": "含中英对照的解释；正确答案必须type=0" }
      ],
      "synonymMappings": [
        { "text": "原文表达", "replacement": "选项同义替换" }
      ],
      "synonymDifficulty": {
        "soloLevel": "单点类/多点类/关联类/抽象拓展类",
        "cardId": "T1/T2/T3/T4/T5/T6/T7/T8/T9/T10",
        "name": "类型名称",
        "higherOrderThinking": "不明显/分析推断/归纳建构/态度评价",
        "difficultyDefault": 1,
        "confidence": 0.86,
        "sourceExpression": "完整原文证据，不得缩写",
        "optionExpression": "完整正确选项，不得缩写",
        "reason": "{soloLevel} {cardId}：{证据说明}，因此是{name}。",
        "boundaryCheck": "为什么不是最相近类型",
        "studentBlocker": "学生会卡在哪里",
        "teachingMove": "讲评时怎么教",
        "reviewNeeded": false,
        "boundaryFlags": ["T2_T6"]
      },
      "difficultyProfile": {
        "vocabLoad": {
          "starWordDensity": {
            "passage": "low/medium/high",
            "answerPath": "low/medium/high",
            "options": "low/medium/high"
          },
          "blockerWords": [
            {
              "word": "关键高中词或词组",
              "position": "answer_path/correct_option/distractor/question_stem/passage_background",
              "role": "semantic_bridge/distractor_trap/answer_key/context_clue",
              "reason": "说明这个词为什么影响或不影响作答"
            }
          ],
          "level": "low/medium/high"
        },
        "syntaxLoad": {
          "level": "low/medium/high",
          "evidenceSentence": "完整照抄最影响理解的原文句子",
          "reason": "说明为什么这句语法负荷高/中/低"
        },
        "infoSpan": {
          "level": "single_point/multi_point/cross_paragraph",
          "source": "derived_from_t_card/overridden_by_evidence",
          "evidence": "完整照抄支撑位置或说明证据分布"
        },
        "reasoningAbstraction": "low/medium/high/very_high",
        "distractorStrength": "low/medium/high",
        "topicAbstractness": "low/medium/high",
        "mainBlockers": ["vocab", "abstraction"],
        "finalScore": 6,
        "finalLabel": "low/medium/high",
        "reason": "一句话说明总难度来源"
      },
      "languageFeatures": "一句语言特征分析"
    }
  ]
}`

const DEEPSEEK_GRAMMAR_PARSE_PROMPT = `你是高考英语语法填空教学助理。按以下格式对每个题目进行最详尽的解析，最后给出全文翻译。

格式模板（每个题目单独输出）：
**题号. 答案: 填入词**
*   **提示词意思**: \`提示词\` 词性，在此意为"中文释义"。
*   **解析**: 分析空格前后语法结构、固定搭配、时态语态等，给出填空依据。
*   **挖空句翻译**: 将包含该空的完整句子翻译成中文。

最后给出全文翻译。

返回 JSON 对象（不要 markdown 代码块）：
{
  "questions": [
    {
      "questionNo": "题号，如56",
      "answer": "填入的单词",
      "hintMeaning": "提示词的词性和中文释义，如：line 名词，在此意为（产品的）系列",
      "analysis": "详细语法和句意解析",
      "sentenceTranslation": "挖空句的中文翻译"
    }
  ],
  "fullTranslation": "全文中文翻译"
}`

const DEEPSEEK_CLOZE_PARSE_PROMPT = readPromptFile(
  'cloze-parse-prompt.txt',
  `你是高考英语完形填空教学助理。先给出选项答案、故事大意，再按照故事脉络逐题解释答案，最后串词成篇。只返回 JSON 对象，包含 answerLine、storyTitle、storySummary、questions、condensedStory。`,
)

const DEEPSEEK_SEVEN_CHOICES_PARSE_PROMPT = readPromptFile(
  'seven-choices-parse-prompt.txt',
  `你是高考英语七选五教学助理。先给出文章主旨和答案，再逐空说明位置与上下文、选项翻译和解析。`,
)

const DEEPSEEK_TOPIC_LABEL_PROMPT = `你是高中英语篇章主题标签助手。你只能从给定清单中为一个题组/篇章选择话题标签。

要求：
1. 标签对象必须针对整篇文章/整组题，不要逐小题贴标签。
2. 每个标签必须完整使用“主题-主题群-子主题”格式。
3. 可以选择多个标签，通常 1-3 个；只有材料确实覆盖多个主题时才多选。
4. 只能使用给定清单中的原文标签，不得改写、增删、合并或自造标签。
5. reason 用一句中文说明文本证据，confidence 为 0-1 的数字。

最终只返回 JSON 对象：
{
  "topicLabels": [
    {
      "label": "主题-主题群-子主题",
      "reason": "一句中文证据说明",
      "confidence": 0.9
    }
  ]
}`

const DEEPSEEK_PASSAGE_SUMMARY_PROMPT = `你是高中英语题库篇章简介助手。请根据题组原文、题目和答案信息，生成适合题库列表检索与教师快速判断的中文篇章简介。

要求：
1. 只概括篇章内容和主题意义，不逐题解析。
2. 用 1 句话或 2 个短句，80-140 个中文字符。
3. 写清文本主要人物/对象、核心事件或信息、主题价值。
4. 不要使用“本文主要讲了”这类空泛开头。
5. 最终只返回 JSON 对象：
{
  "summary": "中文篇章简介"
}`

function normalizeSynonymMapping(item) {
  if (!item || typeof item !== 'object') return null
  const text = optionalString(item.text)
  const replacement = optionalString(item.replacement)
  if (!text && !replacement) return null
  return { text, replacement }
}

function objectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

// reading-difficulty domain normalizers (surfaceQuestion / synonymDifficulty / difficultyProfile)
// live in server/reading-analysis/readingDifficultyNormalizer.mjs (cut H5-J). The factory injects
// the helpers that still live here; the 3 public normalizers are consumed only by
// normalizeReadingParseQuestion below. All injected deps are hoisted function declarations.
const { normalizeReadingSurfaceQuestion, normalizeReadingSynonymDifficulty, normalizeReadingDifficultyProfile } =
  createReadingDifficultyNormalizer({
    optionalString,
    normalizeAnswerValue,
    cleanDraftText,
    objectValue,
    loadSynonymDifficultyKnowledge,
    normalizeSynonymCardId,
    normalizeSynonymConfidence,
    normalizeSynonymBoolean,
    uniqueSynonymFlags,
  })

function normalizeReadingParseQuestion(item, context = {}) {
  if (!item || typeof item !== 'object') return null

  const questionNo = optionalString(item.questionNo)
  if (!questionNo) return null

  const questionType = optionalString(item.questionType) || '阅读理解'
  const answer = normalizeAnswerValue(item.answer)
  const questionTranslation = optionalString(item.questionTranslation)
  const strategy = optionalString(item.strategy)
  const locationSentence = optionalString(item.locationSentence)
  const locationSentenceTranslation = optionalString(item.locationSentenceTranslation)
  const answerSentence = optionalString(item.answerSentence)
  const languageFeatures = optionalString(item.languageFeatures)
  const explanation = optionalString(item.explanation)
  if (!answer && !explanation) return null

  const surfaceQuestion = normalizeReadingSurfaceQuestion(item, context)
  const distractorAnalysis = Array.isArray(item.distractorAnalysis)
    ? item.distractorAnalysis
        .map((entry) =>
          entry && typeof entry === 'object'
            ? {
                option: optionalString(entry.option).toUpperCase(),
                type:
                  optionalString(entry.option).toUpperCase() === answer
                    ? '0'
                    : ['1', '2', '3'].includes(optionalString(entry.type))
                      ? optionalString(entry.type)
                      : '2',
                reason: optionalString(entry.reason),
              }
            : null,
        )
        .filter(Boolean)
    : []

  const synonymMappings = Array.isArray(item.synonymMappings)
    ? item.synonymMappings.map(normalizeSynonymMapping).filter(Boolean)
    : []
  const synonymDifficulty = normalizeReadingSynonymDifficulty(item.synonymDifficulty, {
    surfaceQuestion,
    originalQuestion: context.originalQuestion,
  })
  const difficultyProfile = normalizeReadingDifficultyProfile(item, { synonymDifficulty, surfaceQuestion })

  return {
    questionNo,
    questionType,
    surfaceQuestion,
    questionTranslation,
    strategy,
    locationSentence,
    locationSentenceTranslation,
    answerSentence,
    answer,
    explanation,
    distractorAnalysis,
    synonymMappings,
    synonymDifficulty,
    difficultyProfile,
    languageFeatures,
    confidence: 0.95,
  }
}

function normalizeReadingParseArticle(payload) {
  if (!payload || typeof payload !== 'object') return null
  const framework = optionalString(payload.framework)
  const summary = optionalString(payload.summary)
  const keyChunks = Array.isArray(payload.keyChunks)
    ? payload.keyChunks
        .map((item) => {
          if (!item || typeof item !== 'object') return null
          const chunk = optionalString(item.chunk)
          if (!chunk) return null
          return {
            chunk,
            pos: optionalString(item.pos),
            phonetic: optionalString(item.phonetic),
            reason: optionalString(item.reason),
          }
        })
        .filter(Boolean)
    : []
  if (!framework && !summary && keyChunks.length === 0) return null
  return {
    framework,
    summary,
    keyChunks,
  }
}

function normalizeSavedVerifyResult(questionGroupId, group, payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.results)) return null

  const allowedVerdicts = new Set(['correct', 'answer_wrong', 'explanation_wrong', 'both_wrong', 'uncertain', 'skipped'])
  const results = payload.results
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const questionNo = optionalString(item.questionNo)
      if (!questionNo) return null
      const rawVerdict = optionalString(item.verdict)
      return {
        questionId: optionalString(item.questionId),
        questionNo,
        verdict: allowedVerdicts.has(rawVerdict) ? rawVerdict : 'uncertain',
        reason: optionalString(item.reason),
        correctAnswer: optionalString(item.correctAnswer),
        apiCall: item.apiCall === true,
        apiLatencyMs: Number(item.apiLatencyMs || 0) || undefined,
      }
    })
    .filter(Boolean)

  if (results.length === 0) return null

  return {
    questionGroupId,
    title: optionalString(payload.title) || group.title || '',
    questionCount: Number(group.question_count || payload.questionCount || results.length),
    verifiedCount: results.filter((item) => item.verdict !== 'skipped').length,
    results,
    requestId: optionalString(payload.requestId),
    provider: optionalString(payload.provider) || 'deepseek',
    model: optionalString(payload.model),
    keySource: optionalString(payload.keySource),
    calledCount: Number(payload.calledCount || 0) || results.filter((item) => item.apiCall).length || undefined,
    thinkingMode: payload.thinkingMode === true,
    allApiCalled: payload.allApiCalled === true,
    totalLatencyMs: Number(payload.totalLatencyMs || 0) || undefined,
  }
}

function syncReadingAiDifficultyScores(db, questionGroupId, questions) {
  const rows = db
    .prepare(
      `
      SELECT id, question_no, display_order
      FROM questions
      WHERE group_id = ?
      ORDER BY display_order, question_no
      `,
    )
    .all(questionGroupId)
  if (!rows.length || !Array.isArray(questions) || !questions.length) return []

  const warnings = []
  const rowsByNo = new Map(rows.map((row) => [String(row.question_no || '').trim(), row]))
  const usedQuestionIds = new Set()
  const update = db.prepare(
    `
    UPDATE questions
    SET ai_difficulty_score = ?
    WHERE id = ?
    `,
  )

  questions.forEach((item, index) => {
    const score = normalizeAiDifficultyScore(item?.difficultyProfile?.finalScore)
    if (score === null) return

    const questionNo = String(item?.questionNo || '').trim()
    let row = questionNo ? rowsByNo.get(questionNo) : null
    if (!row && rows[index] && !usedQuestionIds.has(rows[index].id)) {
      row = rows[index]
    }
    if (!row || usedQuestionIds.has(row.id)) {
      warnings.push(`第 ${questionNo || index + 1} 题 AI 难度分无法匹配数据库小题，已跳过。`)
      return
    }

    usedQuestionIds.add(row.id)
    update.run(score, row.id)
  })

  return warnings
}

function writeQuestionGroupResponse(questionGroupId, action) {
  const db = openDatabase({ readOnly: false })
  try {
    db.exec('BEGIN IMMEDIATE')
    const response = withBankPublicationSnapshot(db, snapshot => {
      if (snapshot?.reader.groupHidden(questionGroupId)) throw publicationNotFound()
      return action(db)
    })
    db.exec('COMMIT')
    return response
  } finally {
    try { if (db.isTransaction) db.exec('ROLLBACK') } finally { db.close() }
  }
}

function saveReadingParseResult(questionGroupId, input) {
  const payload = input?.readingParseResult && typeof input.readingParseResult === 'object'
    ? input.readingParseResult
    : input
  const verifyPayload = input?.verifyResult && typeof input.verifyResult === 'object'
    ? input.verifyResult
    : null

  return writeQuestionGroupResponse(questionGroupId, db => {
    const group = db
      .prepare(
        `
        SELECT
          qg.id,
          qg.passage_id,
          qg.title,
          COUNT(q.id) AS question_count,
          GROUP_CONCAT(q.question_no) AS question_nos
        FROM question_groups qg
        LEFT JOIN questions q ON q.group_id = qg.id
        WHERE qg.id = ?
        GROUP BY qg.id
        `,
      )
      .get(questionGroupId)

    if (!group) {
      throw new Error('题组未找到，无法保存 AI 阅读解析。')
    }

    if (payload?.questionGroupId && String(payload.questionGroupId) !== String(questionGroupId)) {
      throw new Error('AI 阅读解析所属题组不一致，已停止保存。')
    }

    const originalQuestionByNo = new Map(
      db
        .prepare('SELECT question_no, stem FROM questions WHERE group_id = ?')
        .all(questionGroupId)
        .map((question) => [String(question.question_no || '').trim(), { stem: question.stem || '' }]),
    )
    const questions = Array.isArray(payload?.questions)
      ? payload.questions
          .map((item) =>
            normalizeReadingParseQuestion(item, {
              originalQuestion: originalQuestionByNo.get(optionalString(item?.questionNo)),
            }),
          )
          .filter(Boolean)
      : []

    if (questions.length === 0) {
      throw new Error('AI 阅读解析没有有效小题内容，无法保存。')
    }

    const questionNoList = String(group.question_nos || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    const parsedByNo = new Map(questions.map((item) => [String(item.questionNo), item]))
    const normalizedPayload = {
      questionGroupId,
      title: optionalString(payload?.title) || group.title || '',
      questionCount: Number(group.question_count || payload?.questionCount || questions.length),
      parsedCount: questions.length,
      matchedCount: questionNoList.filter((questionNo) => parsedByNo.has(questionNo)).length,
      unmatchedQuestionNos: questionNoList.filter((questionNo) => !parsedByNo.has(questionNo)),
      passageSummary:
        optionalString(payload?.passageSummary || payload?.passage_summary) ||
        optionalString(payload?.articleAnalysis?.summary),
      articleAnalysis: payload?.articleAnalysis ? normalizeReadingParseArticle(payload.articleAnalysis) : null,
      requestId: optionalString(payload?.requestId),
      provider: optionalString(payload?.provider) || 'deepseek',
      model: optionalString(payload?.model),
      keySource: optionalString(payload?.keySource),
      requestMs: Number(payload?.requestMs || 0) || undefined,
      thinkingMode: payload?.thinkingMode === true,
      totalLatencyMs: Number(payload?.totalLatencyMs || 0) || undefined,
      questions,
    }
    const normalizedVerifyPayload = normalizeSavedVerifyResult(questionGroupId, group, verifyPayload)
    const id = optionalString(input?.id) || optionalString(payload?.savedResultId) || randomUUID()

    db.prepare(
      `
      INSERT INTO reading_parse_results (
        id,
        question_group_id,
        payload_json,
        verify_payload_json,
        provider,
        model,
        thinking_mode,
        request_id,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
      ON CONFLICT(question_group_id) DO UPDATE SET
        payload_json = excluded.payload_json,
        verify_payload_json = excluded.verify_payload_json,
        provider = excluded.provider,
        model = excluded.model,
        thinking_mode = excluded.thinking_mode,
        request_id = excluded.request_id,
        updated_at = datetime('now')
      `,
    ).run(
      id,
      questionGroupId,
      JSON.stringify(normalizedPayload),
      JSON.stringify(normalizedVerifyPayload || {}),
      normalizedPayload.provider,
      normalizedPayload.model || '',
      normalizedPayload.thinkingMode ? 1 : 0,
      normalizedPayload.requestId || '',
    )

    if (normalizedPayload.passageSummary) {
      db.prepare('UPDATE passages SET summary = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
        safeTruncate(normalizedPayload.passageSummary, 240),
        group.passage_id,
      )
    }

    const difficultySyncWarnings = syncReadingAiDifficultyScores(db, questionGroupId, normalizedPayload.questions)
    const [questionGroup] = selectQuestionGroupCards(db, 'WHERE id = ?', [questionGroupId])

    return {
      readingParseResult: getSavedReadingParseResult(db, questionGroupId),
      verifyResult: getSavedReadingVerifyResult(db, questionGroupId),
      questionGroup: questionGroup || null,
      difficultySyncWarnings,
    }
  })
}

// S9: report only whether a key was supplied — never any part of it or its length,
// in responses or in logs.
function maskApiKey(apiKey) {
  return String(apiKey || '').trim() ? 'provided' : 'missing'
}

function elapsedMs(startAt) {
  return Date.now() - startAt
}

// The 4 DeepSeek per-type parse owners (reading / cloze / grammar-fill / seven-choices) now live in
// ./ai-parse/questionGroupParseService.mjs (cut H5-L). The 4 frozen system prompts above
// (DEEPSEEK_*_PROMPT) stay defined HERE and are INJECTED into the factory under the SAME names, so the
// moved owner bodies are byte-identical to before the extraction. The factory must run after those
// const prompts are defined (above) and after the function declarations it injects are in scope.
const questionGroupParseImplementation = createQuestionGroupParseImplementation({
  callDeepSeekWithFallback,
  getQuestionGroupDetail,
  describeKeySource,
  normalizeDeepSeekModel,
  maskApiKey,
  elapsedMs,
  optionalString,
  formatSynonymDifficultyKnowledgeForReadingPrompt,
  normalizeReadingParseQuestion,
  normalizeReadingParseArticle,
  normalizeClozeParseQuestion,
  normalizeSevenChoicesParseQuestion,
  DEEPSEEK_API_KEY,
  DEEPSEEK_READING_PARSE_PROMPT,
  DEEPSEEK_GRAMMAR_PARSE_PROMPT,
  DEEPSEEK_CLOZE_PARSE_PROMPT,
  DEEPSEEK_SEVEN_CHOICES_PARSE_PROMPT,
})
const {
  parseReadingByQuestionGroup: parseReadingByQuestionGroupImpl,
  parseClozeByQuestionGroup: parseClozeByQuestionGroupImpl,
  parseGrammarByQuestionGroup: parseGrammarByQuestionGroupImpl,
  parseSevenChoicesByQuestionGroup: parseSevenChoicesByQuestionGroupImpl,
} = questionGroupParseImplementation
// Hoisted forwarding wrappers: the serverContext object literal (defined at module top, before this
// factory call) references these 4 owners via property shorthand. Keeping each a hoisted `async function`
// declaration (delegating to the H5-L factory impl, with the exact original signature + default)
// preserves the serverContext call site and avoids a TDZ on the serverContext literal.
async function parseReadingByQuestionGroup(questionGroupId, apiKey, model, parseRequestId, thinkingMode = false) {
  return parseReadingByQuestionGroupImpl(questionGroupId, apiKey, model, parseRequestId, thinkingMode)
}
async function parseClozeByQuestionGroup(questionGroupId, apiKey, model, parseRequestId, thinkingMode = false) {
  return parseClozeByQuestionGroupImpl(questionGroupId, apiKey, model, parseRequestId, thinkingMode)
}
async function parseGrammarByQuestionGroup(questionGroupId, apiKey, model, parseRequestId, thinkingMode = false) {
  return parseGrammarByQuestionGroupImpl(questionGroupId, apiKey, model, parseRequestId, thinkingMode)
}
async function parseSevenChoicesByQuestionGroup(questionGroupId, apiKey, model, parseRequestId, thinkingMode = false) {
  return parseSevenChoicesByQuestionGroupImpl(questionGroupId, apiKey, model, parseRequestId, thinkingMode)
}

function formatQuestionGroupForTopicLabel(detail) {
  const questionText = (detail.questions || [])
    .slice(0, 8)
    .map((question) =>
      [
        `题号：${question.questionNo}`,
        question.stem ? `题干：${question.stem}` : '',
        question.answer ? `答案：${question.answer}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n')

  return [
    `题组类型：${groupTypeLabels[detail.groupType] || detail.groupType}`,
    `题组标题：${detail.title}`,
    `篇章标题：${detail.passage?.title || detail.passageTitle || ''}`,
    detail.summary ? `摘要：${detail.summary}` : '',
    detail.instruction ? `题组说明：${detail.instruction}` : '',
    `原文：\n${detail.passage?.materialText?.slice(0, 3600) || '（无完整原文）'}`,
    questionText ? `题目信息：\n${questionText}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

function formatQuestionGroupForSummary(detail) {
  const questionText = (detail.questions || [])
    .slice(0, 10)
    .map((question) =>
      [
        `题号：${question.questionNo}`,
        question.stem ? `题干：${question.stem}` : '',
        question.answer ? `答案：${question.answer}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n')

  return [
    `题组类型：${groupTypeLabels[detail.groupType] || detail.groupType}`,
    `题组标题：${detail.title}`,
    `篇章标题：${detail.passage?.title || detail.passageTitle || ''}`,
    detail.instruction ? `题组说明：${detail.instruction}` : '',
    `原文：\n${detail.passage?.materialText?.slice(0, 4200) || detail.summary || '（无完整原文）'}`,
    questionText ? `题目信息：\n${questionText}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

function normalizeSummaryPayload(payload) {
  if (!payload) return ''
  if (typeof payload === 'string') return safeTruncate(payload, 240)
  if (typeof payload !== 'object') return ''

  const candidates = [
    payload.summary,
    payload.articleSummary,
    payload.passageSummary,
    payload.introduction,
    payload.description,
    payload['篇章简介'],
    payload['摘要'],
  ]

  for (const candidate of candidates) {
    const summary = optionalString(candidate)
    if (summary) return safeTruncate(summary, 240)
  }

  return ''
}

async function callDeepSeekPassageSummary(context) {
  const result = await callDeepSeekWithFallback({
    apiKey: context.apiKey,
    model: context.model,
    provider: context.provider,
    messages: [
      {
        role: 'system',
        content: DEEPSEEK_PASSAGE_SUMMARY_PROMPT,
      },
      {
        role: 'user',
        content: `请为以下题组生成篇章简介。\n\n${formatQuestionGroupForSummary(context.detail)}`,
      },
    ],
    temperature: 0.2,
    maxTokens: context.thinkingMode ? 2048 : 1000,
    thinkingMode: context.provider === LOCAL_QWEN_PROVIDER ? false : context.thinkingMode,
  })

  return result.parsed
}

function saveQuestionGroupSummary(questionGroupId, summary) {
  return writeQuestionGroupResponse(questionGroupId, db => {
    const row = db
      .prepare(
        `
        SELECT qg.id, qg.passage_id
        FROM question_groups qg
        WHERE qg.id = ?
        `,
      )
      .get(questionGroupId)

    if (!row) {
      throw new Error('题组未找到。')
    }

    db.prepare('UPDATE passages SET summary = ?, updated_at = datetime(\'now\') WHERE id = ?').run(summary, row.passage_id)
    const [questionGroup] = selectQuestionGroupCards(db, 'WHERE id = ?', [questionGroupId])
    return questionGroup
  })
}

async function generateQuestionGroupSummary(questionGroupId, apiKey, model, requestId, thinkingMode = false) {
  const resolvedRequestId = requestId || randomUUID()
  const startedAt = Date.now()
  const detail = getQuestionGroupDetail(questionGroupId)
  if (!detail) {
    throw new Error('题组未找到。')
  }

  const selectedModel = normalizeDeepSeekModel(model)
  const keySource = describeKeySource(apiKey)
  const key = String(apiKey || DEEPSEEK_API_KEY).trim()
  console.log(
    `AI summary trace=${resolvedRequestId} group=${questionGroupId} model=${selectedModel} provider=deepseek thinking=off`,
  )

  const parsed = await callDeepSeekPassageSummary({
    apiKey: key,
    model: selectedModel,
    provider: 'deepseek',
    detail,
    thinkingMode: false,
  })
  const summary = normalizeSummaryPayload(parsed)
  if (!summary) {
    throw new Error('DeepSeek 未返回有效篇章简介。')
  }

  const questionGroup = saveQuestionGroupSummary(questionGroupId, summary)
  return {
    questionGroupId,
    title: detail.title,
    summary,
    questionGroup,
    provider: 'deepseek',
    model: selectedModel,
    thinkingMode: false,
    keySource: keySource.source,
    requestId: resolvedRequestId,
    totalLatencyMs: elapsedMs(startedAt),
  }
}

export function buildTopicLabelMessages(detail) {
  const allowedLabels = TOPIC_LABEL_TAXONOMY.map((entry, index) => `${index + 1}. ${entry.label}`).join('\n')
  return [
    {
      role: 'system',
      content: `${DEEPSEEK_TOPIC_LABEL_PROMPT}\n\n可选标签清单：\n${allowedLabels}`,
    },
    {
      role: 'user',
      content: `请为以下题组/篇章推荐话题标签，并严格只从清单中选择。\n\n${formatQuestionGroupForTopicLabel(detail)}`,
    },
  ]
}

export function bindTopicLabelsToQuestionGroup(questionGroupId, input) {
  const db = openDatabase({ readOnly: false })
  try {
    const exists = db.prepare('SELECT id FROM question_groups WHERE id = ?').get(questionGroupId)
    if (!exists) {
      throw new Error('题组未找到。')
    }
    const topicLabels = normalizeTopicLabelPayload(input)
    if (topicLabels.length === 0) {
      throw new Error('没有可绑定的话题标签。')
    }
    replaceQuestionGroupTopicLabels(db, questionGroupId, topicLabels)
    return {
      questionGroupId,
      topicLabels: getTopicLabelsForQuestionGroup(db, questionGroupId),
    }
  } finally {
    db.close()
  }
}

// Public paths that stay reachable even in forced-auth mode (plan.md decision 1 /
// ADR-0012 decision 2). Everything else — including /paper-assets/ static files
// and the /user-space/*.pdf route inside mySpaceRoutes — is gated because this
// check runs before both the static special-case and runRoutes.
const AUTH_PUBLIC_ROUTES = [
  { method: 'POST', pattern: /^\/api\/auth\/login$/ },
  { method: 'GET', pattern: /^\/api\/auth\/me$/ },
  { method: 'GET', pattern: /^\/api\/health$/ },
  { method: 'GET', pattern: /^\/api\/health\/deep$/ },
  { method: 'GET', pattern: /^\/api\/health\/ready$/ },
  { method: 'GET', pattern: /^\/api\/health\/long-jobs$/ }, // answers this host only (BUB-677)
  // Health check S3: browsers post CSP Report-Only violations without a session.
  { method: 'POST', pattern: /^\/api\/csp-report$/ },
  // BUB-639: page errors and stalls, also from the student QR pages that have no login (improvement-log/clientLog.mjs).
  { method: 'POST', pattern: /^\/api\/client-log$/ },
  { method: 'GET', pattern: /^\/api\/public\/vocabulary\/listen\/[^/]+$/ },
  { method: 'GET', pattern: /^\/api\/public\/vocabulary\/dictation\/[^/]+$/ },
  ...publicListeningNotebookRoutes,
  ...publicListeningDictationRoutes,
  { method: 'GET', pattern: /^\/api\/import-agent-reviews(?:\/.*)?$/ },
  { method: 'POST', pattern: /^\/api\/import-agent-reviews(?:\/.*)?$/ },
  { method: 'PUT', pattern: /^\/api\/import-agent-reviews(?:\/.*)?$/ },
  { method: 'DELETE', pattern: /^\/api\/import-agent-reviews(?:\/.*)?$/ },
  { method: 'GET', pattern: /^\/api\/import-agent-source-intakes(?:\/.*)?$/ },
  { method: 'POST', pattern: /^\/api\/import-agent-source-intakes(?:\/.*)?$/ },
]

function isAuthPublicRoute(method, pathname) {
  return AUTH_PUBLIC_ROUTES.some((route) => route.method === method && route.pattern.test(pathname))
}

// Single-point auth gate (plan.md decision 2 / ADR-0012 decision 2). Bootstrap-open
// mode (empty users table) never blocks anything — this keeps every existing
// smoke/verify script (each spawning its own temp empty database) green with zero
// changes. Once the first user exists, every non-whitelisted request needs a valid,
// non-expired session for an active user; a session close to expiry is renewed
// (sliding TTL) on a short-lived write connection.
//
// GET /api/auth/me is whitelisted (never 401s here) but still needs the resolved
// session attached to context so its own handler can report authRequired/user —
// so the whitelist only suppresses the "write 401 and stop" behavior below, it
// does not skip session resolution.
//
// Returns `{ session, authMode }` (session is null when unauthenticated/open-mode)
// when the request should proceed, or `null` when this function has already
// written the response and the caller must return without doing anything else.
//
// `authMode` ('open' | 'enforced') is the M0-3 role-gate's positive signal
// (docs/cuts/m0-3-role-gate/plan.md 1a / ADR-0013): it is returned explicitly in
// every branch below (including the whitelist-route-with-no-session branch) so the
// owner-only route gate in server/router/index.mjs never has to infer "open mode"
// from an absent session — a whitelisted auth route with no cookie also has a null
// session, and that must NOT read as bootstrap-open.
const agentAuthGate = createAgentAuthGate({ openUserDatabase, sendJson })

// Health check S1 (Owner 2026-12-09): bootstrap-open mode (no users -> no login,
// owner routes open) exists only for local development and the verify scripts.
// In production a missing, empty or unreadable user database refuses every
// request except the two health probes, instead of silently opening the site.
const AUTH_OPEN_MODE_ALLOWED = process.env.NODE_ENV !== 'production'
const AUTH_HEALTH_PATHS = new Set(['/api/health', '/api/health/deep'])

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

// 'ready' (users exist) | 'empty' (no users) | 'unavailable' (cannot be read).
// Health check D2: the auth gate passes its own read connection so one request opens
// the user database once for both the store state and the session lookup.
function readAuthStoreState(sharedDb = null) {
  let readDb
  try {
    readDb = sharedDb ?? openUserDatabase({ readOnly: true })
    return countUsers(readDb) > 0 ? 'ready' : 'empty'
  } catch (error) {
    // A busy database is transient: let the request's normal 409 path answer it.
    if (AUTH_OPEN_MODE_ALLOWED || error?.errcode === 5 || error?.errcode === 6 || /database (table )?is (locked|busy)/.test(String(error?.message))) throw error
    logError('auth-store-unavailable', error)
    return 'unavailable'
  } finally {
    if (!sharedDb) try { readDb?.close() } catch { /* open failed */ }
  }
}

// Deep health reports auth readiness so a probe catches a production server
// that would refuse every login.
function authReadiness() {
  try {
    return { ok: AUTH_OPEN_MODE_ALLOWED || readAuthStoreState() === 'ready' }
  } catch {
    return { ok: false }
  }
}

function applyAuthGate(request, response, pathname) {
  if (pathname.startsWith('/api/agent/v1/')) return agentAuthGate(request, response, pathname)
  const isPublic = isAuthPublicRoute(request.method, pathname)

  // One read connection serves the store state and the session lookup. An open that
  // fails is handled by readAuthStoreState exactly as before (it opens on its own).
  let readDb = null
  try { readDb = openUserDatabase({ readOnly: true }) } catch { readDb = null }
  let authState
  let session
  let preview = null
  try {
    authState = readAuthStoreState(readDb)
    if (authState === 'ready') session = readSession(readDb, readSessionTokenFromRequest(request))
    // 管理台「按某一档看网站」：只有真人 Owner 会话认预览 cookie，这次请求的能力按那一档算。
    if (session) preview = previewAccessFor(session, request, readEffectivePacks(readDb))
  } finally {
    try { readDb?.close() } catch { /* already closed */ }
  }
  if (authState !== 'ready') {
    if (AUTH_OPEN_MODE_ALLOWED) {
      // Bootstrap-open mode (development only): behave like the pre-M0-2 server.
      return { session: null, authMode: 'open' }
    }
    // Routes that are public at this gate (health, login, CSP reports, the
    // import-agent routes that check their own bearer token) behave exactly as
    // they do for a visitor without a session; only session-only routes refuse.
    if (isPublic || (request.method === 'GET' && AUTH_HEALTH_PATHS.has(pathname))) return { session: null, authMode: 'enforced' }
    sendJson(response, 503, { error: 'auth_not_ready', retryable: true })
    return null
  }

  if (!session) {
    if (isPublic) return { session: null, authMode: 'enforced' }
    sendJson(response, 401, { error: 'not_authenticated' })
    return null
  }

  if (sessionNeedsRenewal(session)) {
    const writeDb = openUserDatabase({ readOnly: false })
    try {
      renewSession(writeDb, session.tokenHash)
    } finally {
      writeDb.close()
    }
  }

  return {
    session: {
      userId: session.userId,
      username: session.username,
      role: session.role,
      accountKind: session.accountKind || 'human',
      // ADR-0030: computed for this request by readSession; never cached across requests.
      accountType: session.accountType,
      capabilities: preview ? preview.capabilities : session.capabilities,
      limits: preview ? preview.limits : session.limits,
      preview: preview ? preview.tier : null,
    },
    authMode: 'enforced',
  }
}

function importAgentAccountRouteAllowed(method, pathname) {
  return (
    (pathname === '/api/auth/me' && method === 'GET')
    || (pathname === '/api/auth/logout' && method === 'POST')
    || pathname.startsWith('/api/import-agent-reviews')
    || pathname.startsWith('/api/import-agent-source-intakes')
    || (method === 'GET' && pathname.startsWith('/api/import-review-preview/'))
    // Similar passages v3: the import agent uploads offline-computed vectors.
    || (method === 'PUT' && /^\/api\/similar-vectors\/[^/]+$/.test(pathname))
    // BUB-384: read which groups still need a vector (profile text + hashes only).
    || (method === 'GET' && pathname === '/api/similar-vectors/pending')
    // 导题时写的「可能的搜法」（BUB-382），按卷上传侧库、读回核对。
    || ((method === 'PUT' || method === 'GET') && /^\/api\/search-phrases\/[^/]+$/.test(pathname))
    // Connected-speech marks computed offline at import (连读标注).
    || (method === 'PUT' && /^\/api\/listening-connected-speech\/[^/]+$/.test(pathname))
    // Reading cards written offline (阅读小卡, BUB-647); read back as stored (BUB-694).
    || ((method === 'PUT' || method === 'GET') && /^\/api\/reading-cards\/[^/]+$/.test(pathname))
    || (method === 'GET' && /^\/api\/reading-cards\/pictures\/[0-9a-f]{32}\.svg$/.test(pathname))
    // Listening Opus renditions transcoded on the import machine (省流量音轨).
    || (method === 'PUT' && /^\/api\/listening-renditions\/[^/]+\/[^/]+$/.test(pathname))
    // Listening recommendation labels v2 (traps + evidence pairs, bound by content fingerprint).
    || ((method === 'PUT' || method === 'GET') && /^\/api\/listening-rec-labels\/[^/]+$/.test(pathname))
    // Grammar single-blank bank: blind-QC queue and verdict write-back (语法单空题库预制质检).
    || (method === 'GET' && pathname === '/api/grammar-single-blank/qc-queue')
    || (method === 'PUT' && pathname === '/api/grammar-single-blank/qc')
    // Textbook unit packs (教材单元包, BUB-385): prebuilt per unit, uploaded after Owner approval.
    || (method === 'PUT' && /^\/api\/unit-packs\/[^/]+$/.test(pathname))
    // Otter dictionary sense judging (獭獭词典判义队列): read the pending list, write senses back.
    || (method === 'GET' && /^\/api\/paper-dictionary\/sense-queue(?:\/[^/]+)?$/.test(pathname))
    || (method === 'POST' && pathname === '/api/paper-dictionary/sense-annotations')
    // Member reports (成员纠错): the walk/repair flow reads the inbox and closes reports.
    || (method === 'GET' && pathname === '/api/import-agent-member-reports')
    || (method === 'POST' && pathname === '/api/import-agent-member-reports/resolve')
  )
}

// M0-3 owner/member route gate (docs/cuts/m0-3-role-gate/plan.md 1a, PM revision
// 2026-07-03): the runRoutes `beforeHandle` hook — this is where the 403 policy
// actually lives (router/index.mjs stays a pure dispatch skeleton with no auth
// vocabulary; see verify-h1-router-skeleton.mjs's forbidden-term guard).
//
// Uses a POSITIVE check (`authMode === 'enforced'`) rather than `!== 'open'` on
// purpose (PA MF-3): any future authMode value, or a context that forgot to set
// authMode at all, must fail OPEN here (no gate) rather than accidentally 403-ing
// bootstrap-open mode. `applyAuthGate` above is responsible for making sure
// authMode is always one of the two known strings in every reachable branch —
// this function only trusts what it's given.
//
// ADR-0030: the same hook also checks a route's `requires` capability, in the
// same place and with the same positive authMode check (open mode = Owner view,
// every capability). ownerOnly is checked first and keeps its exact 403 body.
// A missing capability answers 403 { error: 'capability_required', capability }
// so the frontend can tell which one is missing.
export function ownerGateBeforeHandle(route, { response, context }) {
  if (context?.authMode !== 'enforced') return false
  if (route.ownerOnly && context?.session?.role !== 'owner') {
    sendJson(response, 403, { error: 'forbidden' })
    return true
  }
  if (route.requires && !context?.session?.capabilities?.includes(route.requires)) {
    sendJson(response, 403, { error: 'capability_required', capability: route.requires })
    return true
  }
  return false
}

// BUB-554: the gate first (a refused caller never starts a validation), then the
// route's canonical papers are prepared off the main thread.
export async function serverRouteBeforeHandle(route, input) {
  if (ownerGateBeforeHandle(route, input)) return true
  await prepareRouteCanonicalTargets(route, input)
  return false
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

// ADR-0030: a typo in `requires` must fail at boot, not silently 403 every caller.
export function assertRouteCapabilitiesKnown(routes) {
  for (const route of routes) {
    if (route.requires !== null && !isCapabilityKey(route.requires)) {
      throw new Error(`route ${route.method} ${route.pattern} requires unknown capability: ${route.requires}`)
    }
  }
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
      db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE')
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
  openUserDatabase({ readOnly: false }).close()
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
  // 测试设 off：机器再忙也马上算。
  listeningEdgesBlockedBy = process.env.QUESTION_BANK_LISTENING_EDGES_WAIT === 'off' ? () => null : () => warmBlockedBy({ busy: () => backgroundBusy('listening-edges'), limits: LISTENING_EDGES_LIMITS })
  server.once('close', () => { validatedCacheWarm.stop(); singlePaperPromotionService.stop(); void compatibilityWorker.stop(); importOpsPrune.stop(); validatedCachePass.stop() })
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
