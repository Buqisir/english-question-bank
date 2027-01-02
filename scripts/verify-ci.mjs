#!/usr/bin/env node
import { setMaxListeners } from 'node:events'
import {
  appendFileSync,
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { retryAnnotation, retryFlakyFailures } from './lib/verificationRetry.mjs'
import {
  changedFiles,
  touchesAny,
} from './lib/verifyScope.mjs'
import {
  runVerificationCommand,
} from './lib/verificationCommandRunner.mjs'
import {
  createOrderedResultFlusher,
  createVerificationProgress,
  runVerificationSchedule,
  verificationLaneScripts,
  verificationSchedulingPolicy,
} from './lib/verificationScheduler.mjs'

import {
  createVerificationShards,
  verificationShardCounts,
  verificationShardScripts,
} from './lib/verificationShards.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

// Storage/Review checks are independent registry entries so Full can shard them.
const storageScripts = [
  'scripts/verify-published-products-storage.mjs',
  'scripts/verify-listening-stored-playback-stream.mjs',
  'scripts/verify-import-review-upload-reuse.mjs',
  'server/import-ops/reviewFileParts.test.mjs',
  'server/paper-canonical/sourceCaptureAtRest.test.mjs',
  'server/paper-canonical/playbackBinding.test.mjs',
  'server/paper-canonical/canonicalValidationWorker.test.mjs',
  'server/paper-import/answerSourceWorker.test.mjs',
  'server/import-review/promotionMemoryGate.test.mjs',
  'server/import-review/publishQueue.test.mjs',
  'server/import-review/changeSheets.test.mjs',
  'scripts/import-pipeline/publish-queue.test.mjs',
  'scripts/loose-leaf/loose-leaf.test.mjs',
  'scripts/loose-leaf/frozen.test.mjs',
  'scripts/loose-leaf/background.test.mjs',
  'scripts/change-sheet/change-sheet.test.mjs',
  'server/slowSegments.test.mjs',
  'server/deployYield.test.mjs',
  'server/startupLocks.test.mjs',
  'server/import-review/reviewProcessTree.test.mjs',
  'server/draft-paper/draftCanonicalPrepare.test.mjs',
  'server/paper-canonical/routeCanonicalTargets.test.mjs',
  'scripts/verify-route-canonical-targets.mjs',
  'scripts/verify-heavy-routes-main-thread.mjs',
  'scripts/verify-library-scans.mjs',
  'scripts/verify-review-revision-list.mjs',
  'scripts/verify-startup-turns.mjs',
  'server/search/paperFacetIndexes.test.mjs',
  'server/search/backgroundTurns.test.mjs',
  'server/paper-canonical/validatedConsumptionCache.test.mjs',
  'server/paper-canonical/validatedCacheWarm.test.mjs',
  'server/import-review/rendererBuildIdProvider.test.mjs',
  'server/import-review/reviewUploadMetrics.test.mjs',
  'server/question-bank/questionGroupListCache.test.mjs',
  'server/question-bank/questionGroupOrder.test.mjs',
  'server/question-bank/topicLabels.test.mjs',
  'shared/import-storage/reviewFileRegistry.test.mjs',
  'server/paper-import/sourceReferenceFigureFiles.test.mjs',
  'server/paper-import/sharedVersionFiles.test.mjs',
  'scripts/maintenance/share-version-files.test.mjs',
  'scripts/backup-r2-content.test.mjs',
  'scripts/import-pipeline/review-upload.test.mjs',
  'scripts/import-pipeline/lib-review-file-cache.test.mjs',
  'scripts/import-pipeline/review-soft-publish.test.mjs',
  'scripts/import-pipeline/repair.test.mjs',
  'scripts/import-pipeline/lecture-render.test.mjs',
  'scripts/import-pipeline/lib-clean-picture.test.mjs',
  'scripts/import-pipeline/lib-heading-role.test.mjs',
  'scripts/import-pipeline/lib-figure-block.test.mjs',
  'scripts/import-pipeline/lib-stray-underline.test.mjs',
  'scripts/import-pipeline/lib-source-marks.test.mjs',
  'scripts/import-pipeline/lib-figure-text-check.test.mjs',
  'scripts/import-pipeline/lib-line-restore.test.mjs',
  'scripts/import-pipeline/lib-unmarked-headings.test.mjs',
  'scripts/import-pipeline/lib-stray-text.test.mjs',
  'scripts/import-pipeline/lib-misplaced-essay.test.mjs',
  'scripts/import-pipeline/lib-transcript-tail.test.mjs',
  'scripts/import-pipeline/lib-grammar-label.test.mjs',
  'scripts/import-pipeline/lib-table-image.test.mjs',
  'scripts/import-pipeline/lib-text-table.test.mjs',
  'scripts/import-pipeline/repair-from-walk.test.mjs',
  'scripts/import-pipeline/repair-from-walk-whole.test.mjs',
  'scripts/import-pipeline/repair-from-walk-whole-source.test.mjs',
  'scripts/import-pipeline/repair-from-walk-whole-pictures.test.mjs',
  'scripts/import-pipeline/repair-from-walk-whole-listening.test.mjs',
  'scripts/import-pipeline/lib-repair-finish.test.mjs',
  'scripts/import-pipeline/pdf-follow.test.mjs',
  'scripts/import-pipeline/repair-commands-whole.test.mjs',
  'scripts/import-pipeline/repair-commands-whole-listening.test.mjs',
  'scripts/import-pipeline/lib-lecture-quotes.test.mjs',
  'scripts/import-pipeline/lib-structure-repair.test.mjs',
  'scripts/import-pipeline/lib-reviewed-note.test.mjs',
  'scripts/import-pipeline/lib-line-order.test.mjs',
  'scripts/import-pipeline/lib-recapture-essays.test.mjs',
  'scripts/import-pipeline/lib-spliced-text.test.mjs',
  'scripts/import-pipeline/lib-listening-repair.test.mjs',
  'scripts/import-pipeline/lib-listening-text-edits.test.mjs',
  'scripts/import-pipeline/lib-listening-sentence-times.test.mjs',
  'scripts/import-pipeline/lib-listening-words-under-speakers.test.mjs',
  'scripts/import-pipeline/lib-listening-lost-reading.test.mjs',
  'scripts/import-pipeline/lib-listening-owner-heard.test.mjs',
  'scripts/import-pipeline/lib-listening-new-clip.test.mjs',
  'scripts/import-pipeline/backfill-listening-speakers.test.mjs',
  'scripts/import-pipeline/repair-listening-transcript.test.mjs',
  'server/import-review/agentHardPublish.test.mjs',
  'server/import-review/verifiedReviewFile.test.mjs',
  'scripts/verify-import-review-finalize-worker.mjs',
  'scripts/verify-import-review-finalize-write.mjs',
  'scripts/verify-import-review-detail-memory.mjs',
  'scripts/verify-import-review-list-worker.mjs',
  'scripts/verify-review-evidence.mjs',
  'scripts/verify-preview-cells.mjs',
  'scripts/verify-import-review-bundle-reuse.mjs',
  'scripts/verify-import-review-file-hash.mjs',
  'scripts/verify-review-compatibility.mjs',
  'scripts/verify-review-build-identity.mjs',
  'scripts/verify-review-compatibility-store.mjs',
  'scripts/verify-review-subject-backfill.mjs',
  'scripts/verify-review-subject-backfill-automatic.mjs',
  'scripts/verify-review-eligibility.mjs',
  'scripts/verify-review-recovery.mjs',
  'scripts/verify-review-process-isolation.mjs',
  'scripts/verify-review-memory.mjs',
  'scripts/verify-review-publication-content.mjs',
  'scripts/verify-import-ops-prune.mjs',
]

// BUB-589: these ran nowhere, so stale ones went unseen. New checks are registered here or listed
// in scripts/lib/manualChecks.json; verify-architecture-housekeeping enforces it.
const importPipelineUnitChecks = [
  'scripts/import-pipeline/answer-only-coverage.test.mjs',
  'scripts/import-pipeline/batch-agent-isolation.test.mjs',
  'scripts/import-pipeline/batch-no-listening.test.mjs',
  'scripts/import-pipeline/batch-rework.test.mjs',
  'scripts/import-pipeline/blind-solve.test.mjs',
  'scripts/import-pipeline/dual-answers.test.mjs',
  'scripts/import-pipeline/lecture-short.test.mjs',
  'scripts/import-pipeline/lecture-go.test.mjs',
  'scripts/import-pipeline/fast-import-whole.test.mjs',
  'scripts/import-pipeline/fast-import-whole-faults.test.mjs',
  'scripts/import-pipeline/fast-products.test.mjs',
  'scripts/import-pipeline/finish-owner-listening.test.mjs',
  'scripts/import-pipeline/inline-blank-gloss.test.mjs',
  'scripts/import-pipeline/asr-slot.test.mjs',
  'scripts/import-pipeline/lib-figure-recut.test.mjs',
  'scripts/import-pipeline/lib-figure-drawing.test.mjs',
  'scripts/import-pipeline/lib-text-gate.test.mjs',
  'scripts/import-pipeline/lib-listening-cut-snap.test.mjs',
  'scripts/import-pipeline/lib-listening-speakers.test.mjs',
  'scripts/import-pipeline/listening-cut-padding.test.mjs',
  'scripts/import-pipeline/listening-draft-cuts.test.mjs',
  'scripts/import-pipeline/listening-equivalences.test.mjs',
  'scripts/import-pipeline/listening-verdict.test.mjs',
  'scripts/import-pipeline/writing-givens-replay.test.mjs',
  'scripts/import-pipeline/batch-agent-timeout.test.mjs',
  'scripts/import-pipeline/listening-owner-review-pack.test.mjs',
  'scripts/import-pipeline/listening-page-join.test.mjs',
  'scripts/import-pipeline/listening-recut.test.mjs',
  'scripts/import-pipeline/listening-replay.test.mjs',
  'scripts/import-pipeline/listening-evidence.test.mjs',
  'scripts/import-pipeline/listening-segment-rule.test.mjs',
  'scripts/import-pipeline/listening-silence-replay.test.mjs',
  'scripts/import-pipeline/listening-segment-pipeline.test.mjs',
  'scripts/import-pipeline/listening-transcribe-routing.test.mjs',
  'scripts/import-pipeline/listening-transcript-check.test.mjs',
  'scripts/import-pipeline/lib-listening-recording-check.test.mjs',
  'scripts/import-pipeline/listening-window.test.mjs',
  'scripts/import-pipeline/local-review.test.mjs',
  'scripts/import-pipeline/listening-submit-numbering.test.mjs',
  'scripts/import-pipeline/mark-redo.test.mjs',
  'scripts/import-pipeline/nck1-producer-version-cache.test.mjs',
  'scripts/import-pipeline/next-queue.test.mjs',
  'scripts/import-pipeline/ocr-figure-crosscheck.test.mjs',
  'scripts/import-pipeline/ocr-join-decisions.test.mjs',
  'scripts/import-pipeline/ocr-line-roles.test.mjs',
  'scripts/import-pipeline/lecture-redo.test.mjs',
  'scripts/import-pipeline/lib-lecture-install.test.mjs',
  'scripts/import-pipeline/lib-lecture-review.test.mjs',
  'scripts/import-pipeline/lib-lecture-mark-quotes.test.mjs',
  'scripts/import-pipeline/lib-lecture-wide-marks.test.mjs',
  'scripts/import-pipeline/lib-listening-lecture-review.test.mjs',
  'scripts/import-pipeline/lib-done-sheet.test.mjs',
  'scripts/import-pipeline/lib-takes-apart.test.mjs',
  'scripts/paper-dictionary/vocab-report/pending.test.mjs',
  'scripts/import-pipeline/lib-source-compare.test.mjs',
  'scripts/import-pipeline/lib-source-headings.test.mjs',
  'scripts/paper-walk/look.test.mjs',
  'scripts/paper-walk/block-pdf.test.mjs',
  'scripts/paper-walk/check-pack.test.mjs',
  'scripts/import-pipeline/lib-pdf-upgrade-pack.test.mjs',
  'scripts/import-pipeline/ocr-reference-continuation.test.mjs',
  'scripts/import-pipeline/ocr-reference-figures.test.mjs',
  'scripts/import-pipeline/materialization-presentation.test.mjs',
  'scripts/import-pipeline/page-limit-tiers.test.mjs',
  'scripts/import-pipeline/pagination-timing.test.mjs',
  'scripts/import-pipeline/proofread-ocr.test.mjs',
  'scripts/import-pipeline/recording-transcript.test.mjs',
  'scripts/import-pipeline/ocr-region-reobserve.test.mjs',
  'scripts/import-pipeline/roster.test.mjs',
  'scripts/import-pipeline/search-metadata-redo.test.mjs',
  'scripts/import-pipeline/source-reference-roles.test.mjs',
  'scripts/import-pipeline/lib-essay-absence.test.mjs',
  'scripts/import-pipeline/timing-report.test.mjs',
  'scripts/import-pipeline/listening-boundary-safety.test.mjs',
  'scripts/import-pipeline/listening-fuzzy-anchor.test.mjs',
  'scripts/import-pipeline/listening-owner-edge-rule.test.mjs',
  'scripts/import-pipeline/listening-spoken-projection.test.mjs',
  'scripts/import-pipeline/ocr-proofread.test.mjs',
]
const lateRegisteredChecks = [
  'scripts/import-pipeline/verify-national-format.mjs',
  'scripts/paper-dictionary/dict-update/verify.mjs',
  'scripts/verify-python-units.mjs',
  'scripts/verify-agent-token-admin-browser.mjs',
  'scripts/verify-analysis-text-ranges.mjs',
  'scripts/verify-analyzed-package.mjs',
  'scripts/verify-application-review-card-v2.mjs',
  'scripts/verify-draft-pagination-renderer-falsepositive.mjs',
  'scripts/verify-draft-paper-blocks.mjs',
  'scripts/verify-eqb-icons.mjs',
  'scripts/verify-friendly-bank-rendered.mjs',
  'scripts/verify-historical-listening-playback-source-binding.mjs',
  'scripts/verify-i0c-seven-choices-analysis-v1.mjs',
  'scripts/verify-i0d-seven-choices-surface.mjs',
  'scripts/verify-inline-figure-enoent-classification.mjs',
  'scripts/verify-listening-golden-layout.mjs',
  'scripts/verify-objective-preparation.mjs',
  'scripts/verify-paper-blocks-numbering.mjs',
  'scripts/verify-pa-only-add-detail-consistency.mjs',
  'scripts/verify-paper-browse-prefetch.mjs',
  'scripts/verify-paper-canonical-mixed-table-media.mjs',
  'scripts/verify-paper-canonical-ticket-33-docx-print-source-binding.mjs',
  'scripts/verify-paper-cover-v56.mjs',
  'scripts/verify-paper-directory-metadata.mjs',
  'scripts/verify-paper-export-payload.mjs',
  'scripts/verify-paper-format-authority-v54.mjs',
  'scripts/verify-question-marks.mjs',
  'scripts/verify-reading-stem-figures.mjs',
  'scripts/verify-source-reference-answer-booklet.mjs',
  'scripts/verify-trailing-heading-guard.mjs',
  'server/import-review/tableCellEvidence.test.mjs',
  'server/paper-import/nck1ErrorCorrectionAnswers.test.mjs',
  'server/paper-import/sourceReferenceAlternateAnswerScope.test.mjs',
  'server/improvement-log/improvementLog.test.mjs',
  'server/search/groupLexicalSearch.test.mjs',
  'server/search/groupMeaningSearch.test.mjs',
  'server/search/groupSearchIndex.test.mjs',
  'server/search/searchQueryLog.test.mjs',
  'server/search/searchSidecars.test.mjs',
  'scripts/verify-unit-pack.mjs',
  'shared/groupSummaryPlaceholder.test.mjs',
  'scripts/verify-analyzed-package-producer-kit.mjs',
  'scripts/verify-analyzed-package-review-e2e.mjs',
  'scripts/verify-error-handling-unified.mjs',
  'scripts/verify-friendly-fixed-page-planner.mjs',
  'scripts/verify-improvement-log-browser.mjs',
  'scripts/verify-icon-motion.mjs',
  'scripts/verify-lecture-otter-board.mjs',
  'scripts/verify-listening-analysis-v1.mjs',
  'scripts/verify-ocr-figure-guard.mjs',
  'scripts/verify-paper-browse-bootstrap.mjs',
  'scripts/verify-paper-browse-projector-similar.mjs',
  'scripts/verify-paper-dock-marks.mjs',
  'scripts/verify-paper-export-flow.mjs',
  'scripts/verify-paper-format-authority-v55.mjs',
  'scripts/verify-paper-surface-tokens.mjs',
  'scripts/verify-pdf-behind-line.mjs',
  'scripts/verify-pdf-behind.mjs',
]

const registry = {
  preflight: [
    { command: 'git', args: ['diff', '--check'], label: 'git diff --check' },
    { command: 'npm', args: ['run', 'build', '--prefix', 'app'], label: 'app build/typecheck' },
  ],
  scripts: [
  // Run the exclusive wall-clock guard before long jobs can occupy the queue.
  'scripts/verify-import-review-ocr-worker.mjs',
  'scripts/verify-paper-asset-v1.mjs',
  'scripts/verify-paper-canonical-foundation.mjs',
  'scripts/verify-paper-browser-contracts.mjs',
  'scripts/verify-paper-canonical-publication.mjs',
  'scripts/verify-canonical-validation-cache.mjs',
  'scripts/verify-paper-canonical-import-admission.mjs',
  'scripts/verify-paper-canonical-registered-confirmation-admission.mjs',
  'scripts/verify-paper-canonical-import-recovery.mjs',
  'scripts/verify-paper-group-ownership.mjs',
  'scripts/verify-import-pagination-qa.mjs',
  'scripts/verify-student-product-pdf.mjs',
  'server/draft-paper/blockStudentPdf.test.mjs',
  'server/paper-import/pdfUpgradePack.test.mjs',
  'server/startMemoryAccounting.test.mjs',
  'server/paper-import/pdfBehind.test.mjs',
  'server/import-review/pdfFollow.test.mjs',
  'shared/paperPdfProducts.test.mjs',
  'scripts/verify-paper-font-assets.mjs',
  'scripts/verify-paper-font-subset.mjs',
  'scripts/verify-paper-font-request-race.mjs',
  'scripts/verify-paper-open-validation.mjs',
  ...storageScripts,
  'scripts/verify-import-pagination-ui.mjs',
  'scripts/verify-publication-outcome-notices.mjs',
  'scripts/verify-create-once-ui.mjs',
  'scripts/verify-copybook-autosave-ui.mjs',
  'scripts/verify-copybook-header-browser.mjs',
  'scripts/verify-universal-nck1-publish.mjs',
  'scripts/verify-paper-header-title.mjs',
  'scripts/verify-paper-cover-name.mjs',
  'scripts/verify-nck1-analyzed-package-candidate.mjs',
  'scripts/verify-scoped-publication.mjs',
  'scripts/verify-agent-soft-publish.mjs',
  'scripts/verify-publish-queue.mjs',
  'scripts/verify-change-sheet-queue.mjs',
  'scripts/verify-soft-publication-reads.mjs',
  'scripts/verify-promotion-worker.mjs',
  'scripts/verify-listening-audio-intake.mjs',
  'scripts/verify-listening-signal.mjs',
  'scripts/verify-listening-audio-serving.mjs',
  'scripts/verify-nck1-docx-materialization-producer.mjs',
  'scripts/verify-nck1-pdf-materialization-producer.mjs',
  'scripts/verify-nck1-answer-source-shapes.mjs',
  'scripts/verify-nck1-reading-figure-options.mjs',
  'scripts/verify-nck1-ocr-source-evidence.mjs',
  'server/paper-import/nck1ListeningBroadcast.test.mjs',
  'server/paper-import/nck1FigureOptions.test.mjs',
  'server/paper-import/ocrPageRasterCache.test.mjs',
  'server/paper-import/paragraphJoinReview.test.mjs',
  'server/import-review/carriedFiles.test.mjs',
  'server/paper-import/writingGivensReview.test.mjs',
  'server/paper-import/publisherGroupType.test.mjs',
  'scripts/import-pipeline/derive-option-figures.test.mjs',
  'scripts/import-pipeline/ocr-semantic-tables.test.mjs',
  'scripts/verify-universal-nck1-image-source-bundle.mjs',
  'scripts/verify-universal-nck1-source-only-intake.mjs',
  'scripts/verify-universal-nck1-source-only-boundaries.mjs',
  'scripts/verify-import-review-ocr-confirmation.mjs',
  'scripts/import-pipeline/ocr-generation.test.mjs',
  'scripts/import-pipeline/sealed-ocr-resume.test.mjs',
  // 小海湾花田：种花和添肥规则、花不换种（shared/keepsakes/coveField.mjs）。
  'scripts/verify-cove-scene.mjs',
  'scripts/verify-import-environment-preflight.mjs',
  'scripts/verify-import-review-target.mjs',
  'scripts/verify-nck1-source-materialization.mjs',
  'scripts/verify-source-reference-scoring-v4.mjs',
  'scripts/verify-nck1-writing-notice-numbering.mjs',
  'scripts/verify-nck1-pdf-crop-recipe-replay.mjs',
  'scripts/verify-paper-canonical-nck1-materialization-candidate.mjs',
  'scripts/verify-import-paper-routing.mjs',
  'scripts/verify-production-canonical-publication-backfill.mjs',
  'scripts/verify-paper-canonical-import-pilot-fixes.mjs',
  'scripts/verify-paper-canonical-docx-source-adapter.mjs',
  'scripts/verify-paper-canonical-trusted-docx-request.mjs',
  'scripts/verify-paper-canonical-docx-pair-request.mjs',
  'scripts/verify-paper-canonical-legacy-source-capture-adapter.mjs',
  'scripts/verify-paper-canonical-legacy-opaque-application.mjs',
  'scripts/verify-paper-canonical-legacy-opaque-continuation.mjs',
  'scripts/verify-paper-canonical-legacy-opaque-writing-rendered-behavior.mjs',
  'scripts/verify-paper-canonical-cloze-grammar-publication.mjs',
  'scripts/verify-paper-canonical-seven-choices-publication.mjs',
  'scripts/verify-paper-canonical-reading-publication.mjs',
  'scripts/verify-paper-canonical-framed-columns.mjs',
  'scripts/verify-paper-canonical-framed-columns-rendered.mjs',
  'scripts/verify-paper-canonical-application-writing-publication.mjs',
  'scripts/verify-paper-canonical-continuation-writing-publication.mjs',
  'scripts/verify-paper-canonical-listening-inactive-closure.mjs',
  'scripts/verify-paper-canonical-listening-zero-occurrence.mjs',
  'scripts/verify-paper-canonical-listening-first-section-playback-slot-gating.mjs',
  'scripts/verify-paper-canonical-continuation-writing-rendered-behavior.mjs',
  'scripts/verify-paper-canonical-seven-choices-rendered-behavior.mjs',
  'scripts/verify-paper-canonical-reading-rendered-behavior.mjs',
  'scripts/verify-paper-canonical-application-writing-rendered-behavior.mjs',
  'scripts/verify-paper-canonical-cloze-grammar-consumption.mjs',
  'scripts/verify-paper-canonical-abcd-layout.mjs',
  'scripts/verify-paper-font-advance-table.mjs',
  'scripts/verify-paper-normalization-cloze.mjs',
  'scripts/verify-paper-normalization-grammar-fill.mjs',
  'scripts/verify-paper-normalization-cloze-surface.mjs',
  'scripts/verify-paper-normalization-cloze-analysis.mjs',
  'scripts/verify-paper-normalization-grammar-fill-surface.mjs',
  'scripts/verify-paper-normalization-import-gate.mjs',
  'scripts/import-pipeline/verify-source-doc-types.mjs',
  'scripts/verify-import-ops.mjs',
  'scripts/verify-source-intake.mjs',
  'scripts/verify-source-intake-frontend.mjs',
  'scripts/verify-source-intake-webhook.mjs',
  'scripts/verify-nck1-analysis-agent-plugin.mjs',
  'scripts/verify-ship-check-watcher.mjs',
  'scripts/verify-ci-pr-plan.mjs',
  'scripts/verify-amp-orb-ci.mjs',
  'scripts/verify-amp-orb-deploy.mjs',
  'scripts/verify-import-review-source-pairing.mjs',
  'scripts/verify-import-review-media-derivation.mjs',
  'scripts/verify-docx-source-media-input.mjs',
  'scripts/verify-canonical-paper-group-surface-adapter-declaration-parity.mjs',
  'scripts/verify-paper-surface-mjs-declaration-parity.mjs',
  'scripts/verify-c7-paper-import-contracts.mjs',
  'scripts/verify-c7-paper-import-publish.mjs',
  'scripts/verify-paper-draft.mjs',
  'scripts/verify-basket-persistence.mjs',
  'scripts/verify-concierge-desk.mjs',
  'scripts/verify-c8-draft-paper-contracts.mjs',
  'scripts/verify-c8-draft-paper-render-model.mjs',
  'scripts/verify-draft-paper-numbering.mjs',
  'scripts/verify-draft-paper-copy-new.mjs',
  'scripts/verify-draft-history.mjs',
  'scripts/verify-draft-session.mjs',
  'scripts/verify-draft-preview-history.mjs',
  'scripts/verify-draft-pagination-cache-trigger.mjs',
  'scripts/verify-draft-chromium-pool-lifecycle.mjs',
  'scripts/verify-chromium-queue-limits.mjs',
  'scripts/verify-runtime-state.mjs',
  'scripts/verify-print-pdf-error-classification.mjs',
  'scripts/verify-server-observability.mjs',
  'scripts/verify-server-timers.mjs',
  'scripts/verify-deploy-yield.mjs',
  'scripts/verify-alert-watcher.mjs',
  'scripts/verify-dependency-audit-judge.mjs',
  'scripts/verify-c8-print-ready-gate.mjs',
  'scripts/verify-print-form.mjs',
  'scripts/verify-print-renderer.mjs',
  'scripts/verify-companion-analysis-export.mjs',
  'scripts/verify-companion-analysis-snapshots.mjs',
  'scripts/verify-figure-block.mjs',
  'scripts/verify-figure-render.mjs',
  'scripts/verify-cloud-env.mjs',
  'scripts/verify-verification-command-runner.mjs',
  'scripts/verify-verification-scheduler.mjs',
  'scripts/verify-ship-main-selection.mjs',
  'scripts/verify-ship-main-queue.mjs',
  'scripts/verify-ship-main-failures.mjs',
  'scripts/verify-ship-main-preflight.mjs',
  'scripts/verify-ensure-deps.mjs',
  'scripts/verify-verification-retry.mjs',
  'scripts/verify-architecture-housekeeping.mjs',
  'scripts/verify-motion-tokens.mjs',
  'scripts/verify-lecture-panel-css.mjs',
  'scripts/verify-unused-css.mjs',
  'scripts/verify-undefined-names.mjs',
  'scripts/verify-solid-button-hover.mjs',
  'scripts/verify-radius-family.mjs',
  'scripts/verify-ipa-font.mjs',
  'scripts/verify-page-width.mjs',
  'scripts/verify-no-ui-emoji.mjs',
  'scripts/verify-h1-router-skeleton.mjs',
  'scripts/verify-h1d-analysis-availability.mjs',
  'scripts/verify-i0e-seven-choices-entry.mjs',
  'scripts/verify-h1e-export-routes.mjs',
  'scripts/verify-h5a-export-implementation.mjs',
  'scripts/verify-h5c-json-extraction.mjs',
  'scripts/verify-h5d-completion-runner.mjs',
  'scripts/verify-h5j-reading-difficulty.mjs',
  'scripts/verify-h5k-synonym-difficulty.mjs',
  'scripts/verify-h5l-question-group-parse.mjs',
  'scripts/verify-h1g-question-group-routes.mjs',
  'scripts/verify-h10a-paper-set-routes.mjs',
  'scripts/verify-i1-paper-import-analysis.mjs',
  'scripts/verify-reading-locate.mjs',
  'scripts/verify-trap-name-tail.mjs',
  'scripts/verify-i2-seven-choices-ai-import.mjs',
  'scripts/verify-i3-cloze-ai-import.mjs',
  'scripts/verify-i4-grammar-fill-ai-import.mjs',
  'scripts/verify-i5-writing-ai-import.mjs',
  'scripts/verify-application-model-answer-prompt.mjs',
  'scripts/verify-paragraph-summaries-v1.mjs',
  'scripts/verify-public-search-metadata-v1.mjs',
  'scripts/verify-public-paper-review-consumer.mjs',
  'scripts/verify-continuation-analysis-v1.mjs',
  'scripts/verify-application-analysis-v4.mjs',
  'scripts/verify-continuation-analysis-v3.mjs',
  'scripts/verify-teaching-analysis-style.mjs',
  'scripts/verify-nck1-new-paper-locks.mjs',
  'scripts/verify-i6-writing-render.mjs',
  'scripts/verify-i7-application-given.mjs',
  'scripts/verify-i8-cloze-analysis.mjs',
  'scripts/verify-i9-cloze-analysis-surface.mjs',
  'scripts/verify-i10-blank-rendering.mjs',
  'scripts/verify-relay-json-format.mjs',
  'scripts/verify-i11-symbol-normalization.mjs',
  'scripts/verify-i13-grammar-fill-analysis.mjs',
  'scripts/verify-i14-grammar-fill-analysis-surface.mjs',
  'scripts/verify-i15-grammar-fill-blank-focus.mjs',
  // I16-A's gitignored corpus and list-groups-perf's real local DB are manual
  // audits, not reproducible daily checks. Prerequisites: scripts/README.md.
  'scripts/verify-grammar-facets-v2.mjs',
  'scripts/verify-similar-v2.mjs',
  'scripts/verify-similar-vectors.mjs',
  'scripts/verify-listening-rec.mjs',
  'scripts/verify-learner-resume.mjs',
  'scripts/verify-listening-today.mjs',
  'scripts/verify-connected-speech.mjs',
  'scripts/verify-listening-dictation.mjs',
  'scripts/verify-clip-player.mjs',
  'scripts/verify-dictionary-clip.mjs',
  'scripts/verify-listening-edges.mjs',
  'scripts/verify-unit-pack-store.mjs',
  'scripts/verify-release-data-paths.mjs',
  'scripts/verify-listening-renditions.mjs',
  'scripts/verify-member-reports.mjs',
  'scripts/verify-deck.mjs',
  'scripts/verify-deck-browser.mjs',
  'scripts/verify-deck-workbench.mjs',
  'scripts/verify-deck-bundle.mjs',
  'scripts/verify-community-usage.mjs',
  'scripts/verify-used-groups.mjs',
  'scripts/verify-concierge-url.mjs',
  'scripts/verify-word-breakdown.mjs',
  'scripts/verify-grammar-single-blank.mjs',
  'scripts/verify-unit-practice.mjs',
  'scripts/verify-similar-workbench-swap.mjs',
  'scripts/verify-draft-optimistic-remove.mjs',
  'scripts/verify-draft-workbench-selection.mjs',
  'scripts/verify-draft-workbench-motion.mjs',
  'scripts/verify-draft-form-flip.mjs',
  'scripts/verify-draft-page-rail.mjs',
  'scripts/verify-draft-block-only.mjs',
  'scripts/verify-draft-save-reconcile.mjs',
  'scripts/verify-h11a-http-client.mjs',
  'scripts/verify-h12a-entry-modal.mjs',
  'scripts/verify-restart1-local-search-intent.mjs',
  'scripts/verify-restart3-teacher-analysis.mjs',
  'scripts/verify-home-default-feed.mjs',
  'scripts/verify-concierge-filters.mjs',
  'scripts/verify-otter-3000-program.mjs',
  'scripts/verify-otter-phrases-program.mjs',
  'scripts/verify-paper-series.mjs',
  'scripts/verify-paper-region-raw-roundtrip.mjs',
  'scripts/verify-error-copy-mainline.mjs',
  'scripts/verify-write-outcome.mjs',
  'scripts/verify-create-requests.mjs',
  'scripts/verify-autosave.mjs',
  'scripts/verify-auth-gate.mjs',
  'scripts/verify-account-capabilities.mjs',
  'scripts/verify-capability-table.mjs',
  'scripts/verify-login-throttle.mjs',
  'scripts/verify-security-headers.mjs',
  'scripts/verify-render-session-isolation.mjs',
  'scripts/verify-agent-api.mjs',
  'scripts/verify-ops-mcp.mjs',
  'scripts/verify-owner-gate.mjs',
  'scripts/verify-user-scope.mjs',
  'scripts/verify-classic-retire-2.mjs',
  'scripts/verify-classic-retire-3.mjs',
  'scripts/verify-launch-deploy.mjs',
  'scripts/verify-paper-assets-consistency.mjs',
  'scripts/verify-paper-browse.mjs',
  'scripts/verify-answer-sheet.mjs',
  'scripts/verify-copybook-layout.mjs',
  'scripts/verify-copybook-bank-text.mjs',
  'scripts/verify-paper-selection-source.mjs',
  'scripts/verify-paper-translation-cache.mjs',
  'scripts/verify-paper-translation-routes.mjs',
  'scripts/verify-paper-selection-browser.mjs',
  'scripts/verify-reading-cards.mjs',
  'scripts/verify-long-sentences.mjs',
  'scripts/verify-sentence-wishes.mjs',
  'scripts/verify-listening-vocab.mjs',
  'scripts/verify-sentence-analysis-contract.mjs',
  'scripts/verify-sentence-analysis-server.mjs',
  'scripts/verify-sentence-analysis-interaction.mjs',
  'scripts/verify-sentence-analysis-browser.mjs',
  'scripts/verify-paper-dictionary.mjs',
  'scripts/verify-otter-blank-lookup.mjs',
  'scripts/verify-otter-joined-paragraphs.mjs',
  'scripts/verify-otter-reworded.mjs',
  'scripts/verify-otter-entry-sources.mjs',
  'scripts/verify-otter-index.mjs',
  'scripts/verify-otter-phrase-recall.mjs',
  'scripts/verify-otter-incremental.mjs',
  'scripts/verify-otter-stat-deltas.mjs',
  'scripts/verify-passage-locate.mjs',
  'scripts/verify-paper-vocabulary.mjs',
  'scripts/verify-otter-sense-queue.mjs',
  'scripts/verify-otter-sense-misfits.mjs',
  'scripts/verify-otter-name-marks.mjs',
  'scripts/verify-otter-sense-switches.mjs',
  'scripts/verify-shared-form-review.mjs',
  'scripts/verify-otter-sense-moves.mjs',
  'server/paper-dictionary/otterAsyncLoad.test.mjs',
  'server/paper-dictionary/wordAudio.test.mjs',
  'scripts/verify-sense-assets.mjs',
  'scripts/verify-teaching-example-senses.mjs',
  'scripts/sense-assets/verify-image-batches.mjs',
  'scripts/verify-stray-word.mjs',
  'scripts/verify-off-syllabus-stable.mjs',
  'scripts/verify-otter-frozen-bands.mjs',
  'scripts/verify-otter-insights.mjs',
  'scripts/verify-otter-insights-worker.mjs',
  'scripts/verify-vocab-report.mjs',
  'scripts/verify-vocab-report-page.mjs',
  'scripts/verify-vocabulary-notebook.mjs',
  'scripts/verify-word-review.mjs',
  'scripts/verify-word-review-client.mjs',
  'scripts/verify-word-review-senses.mjs',
  'scripts/verify-word-review-session.mjs',
  'scripts/verify-study-outbox.mjs',
  'scripts/verify-study-outbox-pages.mjs',
  'scripts/verify-listening-republish.mjs',
  'scripts/verify-publication-reuse.mjs',
  'scripts/verify-content-reuse.mjs',
  'scripts/verify-server-routes-reachable.mjs',
  'scripts/verify-workshop-documents.mjs',
  'scripts/verify-docked-sheet-mobile.mjs',
  'scripts/verify-listening-precision.mjs',
  'scripts/verify-listening-line-wraps.mjs',
  'scripts/verify-listening-printed-marks.mjs',
  'scripts/verify-essay-paragraphs.mjs',
  'scripts/verify-listening-share-page.mjs',
  'scripts/verify-material-practice-machine.mjs',
  'scripts/verify-listening-mistakes-route.mjs',
  'scripts/verify-listening-notebook-progress.mjs',
  'scripts/verify-listening-phone.mjs',
  'scripts/verify-add-to-draft-feel.mjs',
  'scripts/verify-draft-workbench-visual-unify.mjs',
  'scripts/verify-my-space-shelf.mjs',
  'scripts/verify-my-space-overview.mjs',
  'scripts/verify-topbar-back.mjs',
  'scripts/verify-site-basics.mjs',
  'scripts/verify-c8-my-space-contracts.mjs',
  'scripts/smoke-c8-my-space.mjs',
  'scripts/verify-site-transitions.mjs',
  'scripts/verify-shared-menu-scroll.mjs',
  'scripts/verify-shared-checkbox-action-bar.mjs',
  'scripts/verify-shared-workbench-primitives.mjs',
  'scripts/verify-draft-shell-primitives.mjs',
  'scripts/verify-docked-sheet-snaps.mjs',
  'scripts/verify-draft-phone.mjs',
  'scripts/verify-draft-student-field.mjs',
  'scripts/verify-genre-truth.mjs',
  'scripts/verify-generated-docx-disconnected.mjs',
  'scripts/verify-generated-docx-output-deleted.mjs',
  'scripts/verify-file-save-as.mjs',
  'scripts/verify-detail-redesign.mjs',
  // Owner-only vocabulary is frozen: its dedicated verifiers are manual-only.
  // Keep shared build/auth/isolation checks and the independent E2E job intact.
  'scripts/verify-paper-canonical-detail-screen-consumption.mjs',
  'scripts/verify-reading-analysis-retire.mjs',
  'scripts/verify-r2-trap-audit.mjs',
  ...importPipelineUnitChecks,
  ...lateRegisteredChecks,
  ],
}

const uiScripts = [
  'scripts/verify-architecture-housekeeping.mjs',
  'scripts/verify-motion-tokens.mjs',
  'scripts/verify-lecture-panel-css.mjs',
  'scripts/verify-unused-css.mjs',
  'scripts/verify-solid-button-hover.mjs',
  'scripts/verify-radius-family.mjs',
  'scripts/verify-ipa-font.mjs',
  'scripts/verify-page-width.mjs',
  'scripts/verify-no-ui-emoji.mjs',
]
const paperScriptPattern = /(?:paper|canonical|print|draft|export|docx|figure|cloze|grammar|seven-choices|writing|genre)/u
const paperDataScripts = [
  'scripts/verify-paper-asset-v1.mjs',
  'scripts/verify-paper-canonical-foundation.mjs',
  'scripts/verify-paper-canonical-publication.mjs',
  'scripts/verify-canonical-validation-cache.mjs',
  'scripts/verify-paper-canonical-import-admission.mjs',
  'scripts/verify-paper-canonical-registered-confirmation-admission.mjs',
  'scripts/verify-paper-canonical-import-recovery.mjs',
  'scripts/verify-paper-group-ownership.mjs',
  'scripts/verify-import-pagination-qa.mjs',
  'scripts/verify-paper-canonical-import-pilot-fixes.mjs',
  'scripts/verify-undefined-names.mjs',
]
const securityScripts = [
  'scripts/verify-paper-group-ownership.mjs',
  'scripts/verify-agent-api.mjs',
  ...storageScripts,
  'scripts/verify-auth-gate.mjs',
  'scripts/verify-account-capabilities.mjs',
  'scripts/verify-capability-table.mjs',
  'scripts/verify-login-throttle.mjs',
  'scripts/verify-security-headers.mjs',
  'scripts/verify-render-session-isolation.mjs',
  'scripts/verify-scoped-publication.mjs',
  'scripts/verify-agent-soft-publish.mjs',
  'scripts/verify-publish-queue.mjs',
  'scripts/verify-change-sheet-queue.mjs',
  'scripts/verify-soft-publication-reads.mjs',
  'scripts/verify-promotion-worker.mjs',
  'scripts/verify-ops-mcp.mjs',
  'scripts/verify-source-intake.mjs',
  'scripts/verify-source-intake-webhook.mjs',
  'scripts/verify-amp-orb-ci.mjs',
  'scripts/verify-amp-orb-deploy.mjs',
  'scripts/verify-owner-gate.mjs',
  'scripts/verify-user-scope.mjs',
  'scripts/verify-launch-deploy.mjs',
  'scripts/verify-h11a-http-client.mjs',
  'scripts/verify-paper-translation-cache.mjs',
  'scripts/verify-paper-translation-routes.mjs',
  'scripts/verify-unused-css.mjs',
  'scripts/verify-undefined-names.mjs',
]
const uniqueRegistered = (scripts) => [...new Set(scripts)].filter(
  (script) => registry.scripts.includes(script),
)
const paperScripts = uniqueRegistered(
  [
    ...registry.scripts.filter((script) => paperScriptPattern.test(script) && !storageScripts.includes(script)),
    'scripts/verify-source-reference-scoring-v4.mjs',
    'scripts/verify-nck1-pdf-crop-recipe-replay.mjs',
    'scripts/verify-universal-nck1-publish.mjs',
    'scripts/verify-listening-audio-intake.mjs',
    'scripts/verify-listening-signal.mjs',
    'scripts/verify-listening-audio-serving.mjs',
    'scripts/verify-universal-nck1-image-source-bundle.mjs',
    'scripts/verify-universal-nck1-source-only-intake.mjs',
    'scripts/verify-universal-nck1-source-only-boundaries.mjs',
    'scripts/verify-import-review-ocr-confirmation.mjs',
    'scripts/verify-import-review-source-pairing.mjs',
    'scripts/verify-import-review-media-derivation.mjs',
    'scripts/verify-paragraph-summaries-v1.mjs',
    'scripts/verify-public-search-metadata-v1.mjs',
    'scripts/verify-public-paper-review-consumer.mjs',
  ],
)
// Sentence analysis spans paper-browse/selection (a paper change) and
// shared/server modules (feature changes); its verifier names match neither
// rule, so both packs carry them explicitly.
const sentenceAnalysisScripts = uniqueRegistered([
  'scripts/verify-sentence-analysis-contract.mjs',
  'scripts/verify-sentence-analysis-server.mjs',
  'scripts/verify-sentence-analysis-interaction.mjs',
  'scripts/verify-sentence-analysis-browser.mjs',
])
// 删组件留下的样式在哪一档都可能出现（讲评面板算 paper 档），这条只要约 2 秒，两档都带上（BUB-670）。
paperScripts.push('scripts/verify-unused-css.mjs')
// 点词小卡、连读说明都算 paper 档，音标漏标或另定字体在这一档也可能出现，约 1 秒（BUB-790）。
paperScripts.push('scripts/verify-ipa-font.mjs')
// 没定义的名字在哪一档改代码都可能出现，除界面档外都带上，约 20 到 30 秒（BUB-711）。
paperScripts.push('scripts/verify-undefined-names.mjs')
paperScripts.push(...sentenceAnalysisScripts.filter((script) => !paperScripts.includes(script)))
// Full retains process/scheduler/policy metatests and the OCR responsiveness
// diagnostic; ordinary feature work excludes them from the derived set, rather
// than only omitting an explicit list entry that the registry would add back.
const fullOnlyScripts = new Set([
  'scripts/verify-verification-command-runner.mjs',
  'scripts/verify-verification-scheduler.mjs',
  'scripts/verify-ship-main-selection.mjs',
  'scripts/verify-ship-main-queue.mjs',
  'scripts/verify-ship-main-failures.mjs',
  'scripts/verify-ship-main-preflight.mjs',
  'scripts/verify-verification-retry.mjs',
  'scripts/verify-ci-pr-plan.mjs',
  'scripts/verify-import-review-ocr-worker.mjs',
])
const featureScripts = uniqueRegistered([
  ...registry.scripts.filter(
    (script) => !fullOnlyScripts.has(script)
      && (sentenceAnalysisScripts.includes(script)
        || (!paperScripts.includes(script) && !securityScripts.includes(script))),
  ),
  // Screen-only workbench styles still exercise their existing page guards.
  'scripts/verify-paper-browse.mjs',
  'scripts/verify-draft-workbench-visual-unify.mjs',
  // Signal staging is an import-pipeline feature as well as a Paper input.
  'scripts/verify-listening-signal.mjs',
  // The shared HTTP client also remains covered for ordinary feature changes.
  'scripts/verify-h11a-http-client.mjs',
  // 界面档有的这一档都要有（verify-ci-pr-plan 查），paper 档也带着它，所以这里写明（BUB-790）。
  'scripts/verify-ipa-font.mjs',
  // Explicit because paper and security carry them too (BUB-670, BUB-711).
  'scripts/verify-unused-css.mjs',
  'scripts/verify-undefined-names.mjs',
])
const importPaperScripts = uniqueRegistered([
  'scripts/verify-import-pagination-qa.mjs',
  'scripts/verify-import-pagination-ui.mjs',
  'scripts/verify-listening-signal.mjs',
  'scripts/verify-nck1-docx-materialization-producer.mjs',
  'scripts/verify-nck1-pdf-materialization-producer.mjs',
  'scripts/verify-nck1-answer-source-shapes.mjs',
  'scripts/verify-nck1-ocr-source-evidence.mjs',
  'scripts/verify-universal-nck1-image-source-bundle.mjs',
  'scripts/verify-universal-nck1-source-only-intake.mjs',
  'scripts/verify-universal-nck1-source-only-boundaries.mjs',
  'scripts/verify-import-review-ocr-confirmation.mjs',
  'scripts/verify-import-environment-preflight.mjs',
  'scripts/verify-import-review-target.mjs',
  'scripts/verify-nck1-source-materialization.mjs',
  'scripts/verify-nck1-pdf-crop-recipe-replay.mjs',
  'scripts/verify-paper-canonical-docx-source-adapter.mjs',
  'scripts/verify-paper-canonical-nck1-materialization-candidate.mjs',
  'scripts/verify-paper-canonical-import-admission.mjs',
  'scripts/verify-paper-canonical-registered-confirmation-admission.mjs',
  'scripts/verify-paper-canonical-publication.mjs',
  'scripts/verify-paper-canonical-import-recovery.mjs',
  'scripts/verify-paper-group-ownership.mjs',
  'scripts/verify-paper-canonical-listening-first-section-playback-slot-gating.mjs',
  'scripts/verify-universal-nck1-publish.mjs',
  'scripts/verify-import-review-source-pairing.mjs',
  'scripts/verify-import-review-media-derivation.mjs',
  'scripts/verify-paragraph-summaries-v1.mjs',
  'scripts/verify-public-search-metadata-v1.mjs',
  'scripts/verify-public-paper-review-consumer.mjs',
  'scripts/verify-paper-canonical-detail-screen-consumption.mjs',
  'scripts/verify-print-renderer.mjs',
  'scripts/verify-figure-render.mjs',
  'scripts/verify-import-paper-routing.mjs',
  'scripts/verify-undefined-names.mjs',
])
// Owner 2026-12-06 (CI split across runners): a long check runs as several
// registered entries so the parts can land on different runners. Packs and
// change classification are written against the original check; every pack
// that selects it runs all of its parts. A parent listed among its own parts
// still runs; otherwise only the parts run.
const splitChecks = Object.freeze({
  'scripts/verify-promotion-worker.mjs': Object.freeze([
    'scripts/verify-promotion-worker-pre.mjs',
    'scripts/verify-promotion-worker-faults-1.mjs',
    'scripts/verify-promotion-worker-faults-2.mjs',
    'scripts/verify-promotion-worker-faults-3.mjs',
    'scripts/verify-promotion-worker-faults-4.mjs',
    'scripts/verify-promotion-worker-faults-5.mjs',
    'scripts/verify-promotion-worker-faults-6.mjs',
  ]),
  'scripts/verify-universal-nck1-publish.mjs': Object.freeze([
    'scripts/verify-universal-nck1-publish-analyses.mjs',
    'scripts/verify-universal-nck1-publish-fixtures.mjs',
    'scripts/verify-universal-nck1-publish-publication.mjs',
  ]),
  'scripts/verify-review-publication-content.mjs': Object.freeze([
    'scripts/verify-review-publication-content-main.mjs',
    'scripts/verify-review-publication-content-v2.mjs',
    'scripts/verify-review-publication-content-v3.mjs',
    'scripts/verify-review-publication-content-v4.mjs',
  ]),
  // 2026-12-14 weekly shard check: 402 s in one piece, the longest single check on the critical path.
  'scripts/verify-otter-stat-deltas.mjs': Object.freeze([
    'scripts/verify-otter-stat-deltas-random.mjs',
    'scripts/verify-otter-stat-deltas-rest.mjs',
  ]),
  'scripts/verify-nck1-ocr-source-evidence.mjs': Object.freeze([
    'scripts/verify-nck1-ocr-source-evidence.mjs',
    // Previously run inside verify-nck1-ocr-source-evidence with --test-concurrency=1.
    'scripts/import-pipeline/ocr-page-top-figures.test.mjs',
    'scripts/import-pipeline/materialization-paragraph-joins-public.test.mjs',
    'scripts/import-pipeline/materialization-listening-source.test.mjs',
    'scripts/import-pipeline/in-image-option-labels.test.mjs',
    'scripts/import-pipeline/ocr-option-emphasis.test.mjs',
  ]),
})
const expandSplitChecks = scripts => [...new Set(scripts.flatMap(script => splitChecks[script] ?? [script]))]
const splitParentOf = file => Object.keys(splitChecks).find(parent => splitChecks[parent].includes(file))
const unsplitRegistryScripts = Object.freeze([...registry.scripts])
const unsplitPacks = Object.freeze({
  ui: uniqueRegistered(uiScripts),
  'paper-data': uniqueRegistered(paperDataScripts),
  'import-paper': importPaperScripts,
  feature: featureScripts,
  paper: paperScripts,
  security: uniqueRegistered(securityScripts),
  all: [...registry.scripts],
})
const packs = Object.freeze(Object.fromEntries(Object.entries(unsplitPacks)
  .map(([name, scripts]) => [name, expandSplitChecks(scripts)])))
registry.scripts = expandSplitChecks(registry.scripts)

function argumentValues(flag) {
  const values = []
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] === flag && process.argv[index + 1]) {
      values.push(process.argv[index + 1])
    }
  }
  return values
}

function verificationConcurrency() {
  const raw = argumentValues('--jobs').at(-1) || process.env.VERIFY_CONCURRENCY
  if (raw === undefined) {
    return Math.min(8, Math.max(1, Math.ceil(availableParallelism() / 2)))
  }
  if (!/^\d+$/u.test(raw)) throw new Error(`Invalid verify concurrency: ${raw}`)
  const concurrency = Number(raw)
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 64) {
    throw new Error(`Invalid verify concurrency: ${raw}`)
  }
  return concurrency
}

function changedPlan(files) {
  if (files.length === 0) {
    return { risk: 'no-changes', pack: 'ui', scripts: [] }
  }
  const paperDataPatterns = [
    'app/public/paper-assets/',
    'test-fixtures/paper-canonical/publications/',
    'test-fixtures/paper-import/',
  ]
  // A registered verification script or test changes no production seam
  // directly, so it resolves to the domain of the pack tier that already covers
  // it; a script covered only by Full keeps the existing fallback behavior.
  const verificationDomain = (changed) => {
    // The runner is the CI toolchain itself: it keeps the Full escalation.
    if (changed === 'scripts/verify-ci.mjs') return 'unknown'
    // A split part classifies as the check it was split from.
    const file = splitParentOf(changed) ?? changed
    if (!unsplitRegistryScripts.includes(file)) return null
    if (unsplitPacks['paper-data'].includes(file)) return 'paper-data'
    if (unsplitPacks.security.includes(file)) return 'security'
    if (unsplitPacks['import-paper'].includes(file)) return 'import-paper'
    if (unsplitPacks.paper.includes(file)) return 'paper'
    if (unsplitPacks.feature.includes(file)) return 'feature'
    if (unsplitPacks.ui.includes(file)) return 'ui'
    return 'unknown'
  }
  // Unregistered test/verification helpers do not escalate a PR on their own:
  // they change no production seam, so they contribute no domain (like .md).
  const testHelperPattern = /(?:^|\/)[^/]*(?:\.test|Fixture)\.mjs$/u
  const isTestHelper = (file) => !registry.scripts.includes(file) && !unsplitRegistryScripts.includes(file)
    && (testHelperPattern.test(file)
      || /^scripts\/verify-[^/]*\.mjs$/u.test(file)
      || (file.startsWith('test-fixtures/') && !touchesAny([file], paperDataPatterns)))
  const paperPatterns = [
    'shared/paper-canonical/',
    'shared/paper-normalization/',
    'shared/papersurface/',
    'server/paper-canonical/',
    'server/print-renderer.mjs',
    'server/vocabulary/vocabularyPdfRenderer.mjs',
    'server/draft-paper/',
    'app/src/shared-ui/papersurface/',
    'app/src/features/draft-paper/',
    'app/src/features/paper-browse/',
    'app/src/features/paper-intelligence/',
    'standards/paper-canonical/',
  ]
  const uiMicroPatterns = [
    'app/src/shared-ui/tokens.css',
  ]
  const securityPatterns = [
    '.agents/setup',
    '.amp/plugins/github-ci-wakeup.js',
    '.amp/plugins/source-intake-wakeup.js',
    'data/sql/',
    'deploy/',
    'ops-mcp/',
    'scripts/verify-ops-mcp.mjs',
    'scripts/amp-orb-ci-sandbox.mjs',
    'scripts/amp-orb-ci.mjs',
    'scripts/amp-orb-deploy.mjs',
    'scripts/lib/ampOrbCI.mjs',
    'scripts/lib/ampOrbCICoordination.mjs',
    'scripts/lib/ampOrbDeploy.mjs',
    'scripts/lib/tencentTat.mjs',
    'scripts/verify-amp-orb-ci.mjs',
    'scripts/verify-amp-orb-ci-coordination.mjs',
    'scripts/verify-amp-orb-deploy.mjs',
    'app/src/auth/',
    'app/src/domain/',
    'server/package.json',
    'server/package-lock.json',
    'server/auth/',
    'server/import-ops/',
    'server/source-intake/',
    'server/user-data/',
    'server/my-space/',
    'server/import-review/',
    // Review eligibility/publication checks also consume these entrypoints.
    'import-ops/lib/probe.mjs',
    'import-ops/public/owner-review.js',
    'scripts/import-pipeline/canonical-consumption-print-payload.mjs',
    'scripts/import-pipeline/ocr-source-references-version.mjs',
    'server/paper-import-ai/paragraphSummaries.mjs',
    'server/router/index.mjs',
    'scripts/import-pipeline/review.mjs',
    'server/answer-renderer.mjs',
    'server/paper-import/analyzedPackage.mjs',
    'server/paper-import/sourceReferences.mjs',
    'server/paper-import/sourceReferencePublication.mjs',
    'server/paper-import/verifiedAnswerSource.mjs',
    'server/paper-import/answerSourceWorker.mjs',
    'server/paper-import/runAnswerSourceWorker.mjs',
    'server/paper-import/sourceReferenceSemantics.mjs',
    'server/paper-import/pdfProductSet.mjs',
    'server/paper-import/spellingReview.mjs',
    'server/paper-import/blobStore.mjs',
    'server/paper-import/frozenProducts.mjs',
    'server/paper-import/paperStorageMount.mjs',
    'server/paper-import/publisher.mjs',
    'server/paper-import/storage.mjs',
    'server/ai-daily-limit.mjs',
    'server/vocabulary/vocabularyStore.mjs',
    'server/vocabulary/vocabularyRoutes.mjs',
    'server/vocabulary/vocabularyPrintJobs.mjs',
    'server/paper-translation/',
  ]
  if (files.every((file) => touchesAny([file], paperDataPatterns))) {
    return { risk: 'known-shape-paper-data', pack: 'paper-data' }
  }

  const domains = new Set(files.flatMap((file) => {
    if (file.endsWith('.md')) return []
    if (touchesAny([file], securityPatterns)) return ['security']
    const verification = verificationDomain(file)
    if (verification) return [verification]
    if (isTestHelper(file)) return []
    if (file === 'server/api.mjs') return ['unknown']
    if (file.startsWith('import-ops/')) return ['feature']
    if (/^scripts\/import-pipeline\/papers\/[^/]+\//u.test(file)) {
      return ['import-paper']
    }
    if ([
      'scripts/import-pipeline/universal-nck1.mjs',
      'scripts/import-pipeline/nck1-source-only.mjs',
      'scripts/import-pipeline/nck1-docx-materialize.mjs',
      'scripts/import-pipeline/import-environment-preflight.mjs',
      'server/paper-import/nck1DocxMaterializationProducer.mjs',
      'server/paper-import/nck1PdfMaterializationProducer.mjs',
      'server/paper-import/nck1PdfTextSourceAdapter.mjs',
      'server/paper-import/nck1OcrMaterializationProducer.mjs',
      'server/paper-import/nck1OcrSourceEvidence.mjs',
      'server/paper-import/nck1ImageSourceBundle.mjs',
      'server/paper-import/storage.mjs',
    ].includes(file)) return ['unknown']
    if (file.startsWith('scripts/import-pipeline/')) {
      return [/\/verify-/.test(file) ? 'paper' : 'feature']
    }
    if (touchesAny([file], securityPatterns)) return ['security']
    // These page styles are screen chrome; shared PaperSurface/print styles
    // and all rendering/data modules below retain the Paper boundary.
    if ([
      'app/src/features/paper-browse/paperBrowsePage.css',
      'app/src/features/draft-paper/DraftPaperWorkbench.css',
    ].includes(file)) return ['feature']
    if (touchesAny([file], paperPatterns)) return ['paper']
    if (touchesAny([file], paperDataPatterns)) return ['paper-data']
    if (touchesAny([file], uiMicroPatterns)) return ['ui']
    if ([
      'app/src/',
      'server/',
      'shared/',
    ].some((prefix) => file.startsWith(prefix))) return ['feature']
    return ['unknown']
  }))
  if (domains.size === 0) {
    const onlyHelpers = files.some((file) => isTestHelper(file))
    return onlyHelpers
      ? { risk: 'ordinary-local-feature', pack: 'feature' }
      : { risk: 'no-changes', pack: 'ui', scripts: [] }
  }

  if (domains.has('unknown')) {
    return { risk: 'unknown-fallback', pack: 'all' }
  }
  if (domains.has('import-paper') && domains.size > 1) {
    return { risk: 'mixed-high-risk-fallback', pack: 'all' }
  }
  if (domains.has('paper-data')) {
    return { risk: 'mixed-high-risk-fallback', pack: 'all' }
  }
  if (domains.has('security') && domains.size > 1) {
    return { risk: 'mixed-high-risk-fallback', pack: 'all' }
  }
  if (domains.has('paper') && domains.size > 1) {
    return { risk: 'mixed-high-risk-fallback', pack: 'all' }
  }
  if (domains.has('security')) {
    return { risk: 'auth-persistence-migration', pack: 'security' }
  }
  if (domains.has('import-paper')) {
    return { risk: 'single-paper-import', pack: 'import-paper' }
  }
  if (domains.has('paper')) {
    return { risk: 'shared-renderer-contract', pack: 'paper' }
  }
  if (domains.has('feature')) {
    return { risk: 'ordinary-local-feature', pack: 'feature' }
  }
  return { risk: 'ui-micro', pack: 'ui' }
}

function verificationPlan() {
  const explicitPack = argumentValues('--pack').at(-1)
  const explicitFiles = argumentValues('--changed-file')
  if (explicitPack) {
    if (!Object.hasOwn(packs, explicitPack)) {
      throw new Error(`Unknown verify pack: ${explicitPack}`)
    }
    return {
      mode: explicitPack,
      risk: explicitPack === 'paper' ? 'shared-renderer-contract' : explicitPack,
      files: [],
      pack: explicitPack,
      preflight: registry.preflight,
      scripts: packs[explicitPack],
    }
  }
  if (process.argv.includes('--changed') || explicitFiles.length > 0) {
    const baseRef = argumentValues('--base-ref').at(-1) || 'main'
    if (!/^[A-Za-z0-9_./-]+$/u.test(baseRef)) {
      throw new Error(`Invalid verify base ref: ${baseRef}`)
    }
    let files
    let detectionError = null
    if (explicitFiles.length > 0) {
      files = [...new Set(explicitFiles)].sort()
    } else {
      try {
        files = changedFiles(rootDir, { baseRef })
      } catch (error) {
        files = []
        detectionError = error instanceof Error ? error.message : String(error)
      }
    }
    if (detectionError) {
      return {
        mode: 'changed',
        risk: 'git-diff-fallback',
        files: [],
        pack: 'all',
        detectionError,
        preflight: registry.preflight,
        scripts: packs.all,
      }
    }
    const selected = changedPlan(files)
    return {
      mode: 'changed',
      risk: selected.risk,
      files,
      pack: selected.pack,
      preflight: selected.pack === 'paper-data'
        ? registry.preflight.filter((step) => step.label === 'git diff --check')
        : registry.preflight,
      scripts: selected.scripts ?? packs[selected.pack],
    }
  }
  return {
    mode: 'all',
    risk: 'release-or-fallback',
    files: [],
    pack: 'all',
    preflight: registry.preflight,
    scripts: packs.all,
  }
}

let plan
let concurrency
try {
  const policyOf = (script) => {
    const policy = verificationSchedulingPolicy(script, readFileSync(path.join(rootDir, script), 'utf8'))
    return { serial: policy.resourceKeys.includes('browser-render'), exclusive: policy.exclusive }
  }
  const shardAllocations = Object.fromEntries(['verify', 'e2e'].map(lane => [lane, createVerificationShards(
    verificationLaneScripts(registry.scripts, lane), { count: verificationShardCounts[lane], policyOf })]))
  plan = verificationPlan()
  const lanes = argumentValues('--lane')
  const laneFlagCount = process.argv.filter((arg) => arg === '--lane').length
  if (laneFlagCount > 1 || laneFlagCount !== lanes.length) {
    throw new Error('Expected exactly one --lane value')
  }
  const lane = lanes[0] ?? 'all'
  const shards = argumentValues('--shard')
  const shardFlagCount = process.argv.filter((arg) => arg === '--shard').length
  if (shardFlagCount > 1 || shardFlagCount !== shards.length) {
    throw new Error('Expected exactly one --shard value')
  }
  const shard = shards[0] ?? 'all'
  if (shard !== 'all' && !['verify', 'e2e'].includes(lane)) throw new Error('--shard requires --lane verify or e2e')
  plan = { ...plan, lane, shard,
    scripts: verificationShardScripts(verificationLaneScripts(plan.scripts, lane), shard, shardAllocations[lane]) }
  concurrency = verificationConcurrency()
} catch (error) {
  console.error(error.message)
  process.exit(1)
}

if (process.argv.includes('--list-json')) {
  console.log(JSON.stringify({
    ...registry,
    packs,
    splitChecks,
    scheduling: {
      availableParallelism: availableParallelism(),
      concurrency,
      resources: ['browser-render', 'port:<number>', 'source-only-import-ledger'],
    },
  }, null, 2))
  process.exit(0)
}

if (process.argv.includes('--plan-json')) {
  console.log(JSON.stringify({ ...plan, concurrency }, null, 2))
  process.exit(0)
}

// A verify script exits with this code to signal "skipped" (its off-repo
// fixture is absent, e.g. on a clean CI checkout). Skipped != passed: it is
// counted and listed separately so a missing-data gap stays visible.
const SKIP_EXIT_CODE = 2
const suiteStartedAt = performance.now()
const abortController = new AbortController()
setMaxListeners(concurrency + 2, abortController.signal)
let interruptedSignal = null
const interrupt = (signal) => {
  if (interruptedSignal) return
  interruptedSignal = signal
  abortController.abort(signal)
}
const onSigint = () => interrupt('SIGINT')
const onSigterm = () => interrupt('SIGTERM')
process.once('SIGINT', onSigint)
process.once('SIGTERM', onSigterm)

async function run(command, args, label, options = {}) {
  console.log(`\n==> ${label}`)
  return runVerificationCommand(command, args, {
    abortSignal: abortController.signal,
    cwd: options.cwd || rootDir,
  })
}

// Preflight stays hard-fail: a broken build makes the script results meaningless.
for (const step of plan.preflight) {
  const status = await run(step.command, step.args, step.label)
  if (status !== 0) {
    console.error(`\nPreflight failed: ${step.label} (exit ${status})`)
    process.exit(status)
  }
}

// Scripts run in collect mode: run every script, never exit early, so one
// failure cannot hide the status of the scripts after it.
const scheduledScripts = plan.scripts.map((script) => verificationSchedulingPolicy(
  script,
  readFileSync(path.join(rootDir, script), 'utf8'),
))
const renderScriptCount = scheduledScripts.filter(
  (script) => script.resourceKeys.includes('browser-render'),
).length
const fixedPortScriptCount = scheduledScripts.filter(
  (script) => script.resourceKeys.some((resource) => resource.startsWith('port:')),
).length
const exclusiveScriptCount = scheduledScripts.filter((script) => script.exclusive).length
console.log(
  `\nVERIFY SCHEDULER jobs=${concurrency} cores=${availableParallelism()} scripts=${scheduledScripts.length}`
    + ` render-lane=${renderScriptCount} fixed-port=${fixedPortScriptCount}`
    + ` exclusive=${exclusiveScriptCount}`,
)

const logRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-ci-'))
const flushResult = createOrderedResultFlusher((_index, result) => {
  console.log(`\n==> ${result.script}`)
  const output = readFileSync(result.logPath)
  if (output.length > 0) {
    process.stdout.write(output)
    if (output.at(-1) !== 10) process.stdout.write('\n')
  }
  rmSync(result.logPath, { force: true })
})
let results = []
let retries = []
let scheduleFailure = null
const progress = createVerificationProgress({ emit: (line) => console.log(line) })
const heartbeat = setInterval(() => progress.snapshot(), 30_000)
heartbeat.unref()
const reportInterrupt = () => progress.snapshot('interrupted')
abortController.signal.addEventListener('abort', reportInterrupt, { once: true })
try {
  results = await runVerificationSchedule(scheduledScripts, {
    concurrency,
    signal: abortController.signal,
    onStart: progress.start,
    async run(item, index) {
      const logPath = path.join(logRoot, `${String(index).padStart(3, '0')}.log`)
      const logFd = openSync(logPath, 'wx', 0o600)
      let status
      try {
        const writeLog = (chunk) => {
          progress.output(index, chunk)
          writeSync(logFd, chunk)
        }
        status = await runVerificationCommand(process.execPath, [item.script], {
          abortSignal: abortController.signal,
          cwd: rootDir,
          stdout: writeLog,
          stderr: writeLog,
        })
      } finally {
        closeSync(logFd)
      }
      return { script: item.script, status, logPath }
    },
    onSettled(index, result) {
      progress.settled(index, result.status)
      return flushResult(index, result)
    },
  })
  // Known-flaky browser checks (scripts/lib/retryOnceChecks.json) get one rerun, alone, after
  // the shard has finished. The first failure above stays in the log and its settled event.
  const retried = await retryFlakyFailures(results, {
    skipExitCode: SKIP_EXIT_CODE,
    aborted: () => abortController.signal.aborted,
    log: (event) => console.log(`VERIFY PROGRESS ${JSON.stringify(event)}`),
    async runOnce(script) {
      console.log(`\n==> retry ${script}`)
      const write = (chunk) => process.stdout.write(chunk)
      return runVerificationCommand(process.execPath, [script], {
        abortSignal: abortController.signal, cwd: rootDir, stdout: write, stderr: write,
      })
    },
  })
  results = retried.results
  retries = retried.retries
  // Interrupted during a rerun: exit 130/143 like an interrupted schedule, not as a failure.
  if (interruptedSignal) throw new Error(`interrupted by ${interruptedSignal} during a rerun`)
} catch (error) {
  scheduleFailure = error
  progress.snapshot('scheduler-error')
} finally {
  clearInterval(heartbeat)
  abortController.signal.removeEventListener('abort', reportInterrupt)
  rmSync(logRoot, { force: true, recursive: true })
}
if (scheduleFailure) {
  if (interruptedSignal) {
    process.exit(interruptedSignal === 'SIGINT' ? 130 : 143)
  }
  console.error(`\nVerification scheduler failed: ${scheduleFailure.message}`)
  process.exit(1)
}

const passed = results.filter((r) => r.status === 0)
const skipped = results.filter((r) => r.status === SKIP_EXIT_CODE)
const failed = results.filter((r) => r.status !== 0 && r.status !== SKIP_EXIT_CODE)

console.log('\n===== verify summary =====')
console.log(`MODE ${plan.mode} / RISK ${plan.risk} / PACK ${plan.pack} / LANE ${plan.lane} / SHARD ${plan.shard}`)
console.log(
  `JOBS ${concurrency} / CORES ${availableParallelism()}`
    + ` / WALL ${((performance.now() - suiteStartedAt) / 1_000).toFixed(1)}s`,
)
console.log(`PASS ${passed.length} / SKIP ${skipped.length} / FAIL ${failed.length}`)
if (skipped.length > 0) {
  console.log('SKIPPED (declared limitation — not actually tested):')
  for (const r of skipped) console.log(`  - ${r.script}`)
}
if (retries.length > 0) {
  console.log('RETRIED (failed once, rerun alone at the end; scripts/lib/retryOnceChecks.json):')
  const summaryLines = []
  for (const retry of retries) {
    const outcome = retry.status === 0 ? 'passed on retry' : `failed again (exit ${retry.status})`
    console.log(`  - ${retry.script} (first exit ${retry.firstStatus}, ${outcome})`)
    console.log(retryAnnotation(retry))
    summaryLines.push(`- \`${retry.script}\`: first exit ${retry.firstStatus}, ${outcome}`)
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Retried checks\n\n${summaryLines.join('\n')}\n`)
  }
}
if (failed.length > 0) {
  console.log('FAILED:')
  for (const r of failed) console.log(`  - ${r.script} (exit ${r.status})`)
}

process.removeListener('SIGINT', onSigint)
process.removeListener('SIGTERM', onSigterm)
process.exit(failed.length > 0 ? 1 : 0)
